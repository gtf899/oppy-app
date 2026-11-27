import { parseToml } from './toml.mjs';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs';
import path from 'node:path';

// Model Context Protocol client. Tools, resources and prompts over stdio (newline-delimited JSON-RPC),
// streamable HTTP, or the older HTTP+SSE transport. Servers start on first use and stay alive; one that
// fails is reported, never fatal to OPPY, and one that drops is reconnected with a growing delay.
//
// PUBLIC API (everything the engine / server needs)
//   new McpHub(globalServers, options?)      globalServers = profile config { name: { command, args, env, url, type, headers, … } }
//       options: { env, trusted: [fingerprints], trustAll: false }
//   Folder-aware calls take the project folder LAST and add the servers of its .mcp.json (and OpenCode's
//   opencode.json "mcp") to the global ones. Project servers are only started once trusted (see trust()).
//   hub.active(mode, folder?)                servers usable now ('chat' | 'work')
//   hub.prepare(mode, waitMs?, folder?)      starts what the mode needs without holding the message hostage
//   hub.defaults(mode, folder?)              names loaded by default in a new conversation
//   hub.definitions(mode, names?, folder?)   OpenAI function definitions, named mcp__<server>__<tool> (<= 64 chars, unique)
//   hub.resolve(fnName, folder?)             { server, tool, approval } or null
//   hub.metaDefinitions(mode, names?, folder?) / hub.callMeta(fnName, args, folder?, signal?)
//                                            mcp_list_resources, mcp_read_resource, mcp_list_prompts, mcp_get_prompt
//   hub.listResources(folder?) / hub.listPrompts(folder?) / hub.readResource(server, uri, folder?) / hub.getPrompt(server, name, args, folder?)
//   hub.status(folder?)                      per server: name, label, state (idle|starting|ready|error|off|untrusted), scope, tools,
//                                            resources, prompts, reconnecting, warnings, error, fingerprint, …
//   hub.trust(folder, name) / hub.trusted()  approve a project server (fingerprint of its config) / list to persist
//   hub.setDisabled(names), hub.warm(), hub.close() (async: resolves once every process tree is gone)
//   server.call(tool, args, signal?, { timeout? })  -> { server, tool, content | error, images? }
//
// A tool result is cut to config.maxResult characters (default 30 000) keeping its start and end;
// at most 4 images (each under 6 MB) are returned.

const PROTOCOL = '2025-03-26';
const CLIENT = { name: 'atelier', version: '0.4.0' };
const MAX_NAME = 64;
// A result may contain four base64 images of up to 8 million characters each.
// Bound the raw protocol message while keeping room for those images and JSON.
const MAX_MESSAGE = 40_000_000;
const safe = s => String(s).replace(/[^a-zA-Z0-9_-]/g, '_');
const hash = s => createHash('sha1').update(String(s)).digest('hex').slice(0, 6);

// ---------------------------------------------------------------- configuration

/** Expands ${VAR} and ${VAR:-default} in strings, recursively. Unknown variables without default become '' and are listed in `missing`. */
export function expandEnv(value, env = process.env, missing = []) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-((?:[^}\\]|\\.)*))?\}/g, (_, name, fallback) => {
      const v = env[name];
      if (v !== undefined && v !== '') return v;
      if (fallback !== undefined) return fallback;
      if (v === undefined) missing.push(name);
      return v ?? '';
    });
  }
  if (Array.isArray(value)) return value.map(v => expandEnv(v, env, missing));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env, missing)]));
  return value;
}

const fingerprint = config => createHash('sha1').update(JSON.stringify(config)).digest('hex').slice(0, 16);

/** One server entry of a .mcp.json (Claude Code) or opencode.json "mcp" block, as a OPPY config; null if unusable. */
export function normalizeServer(raw, { env = process.env, folder = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const missing = [];
  const r = expandEnv(raw, env, missing);
  const config = {};
  const type = String(r.type || '').toLowerCase();
  if (type === 'local' || (Array.isArray(r.command) && r.command.length)) {
    const [command, ...args] = Array.isArray(r.command) ? r.command : [r.command];
    if (!command) return null;
    Object.assign(config, { command: String(command), args: args.map(String), env: r.environment || r.env || {} });
  } else if ((r.url || r.httpUrl || r.serverUrl) && type !== 'stdio') {
    Object.assign(config, { url: String(r.url || r.httpUrl || r.serverUrl), headers: r.headers && typeof r.headers === 'object' ? r.headers : {} });
    if (type === 'sse') config.type = 'sse';
  } else if (r.command) {
    Object.assign(config, { command: String(r.command), args: (Array.isArray(r.args) ? r.args : []).map(String), env: r.env && typeof r.env === 'object' ? r.env : {} });
  } else return null;
  if (r.cwd) config.cwd = String(r.cwd); else if (folder && config.command) config.cwd = folder;
  if (r.enabled === false || r.disabled === true) config.enabled = false;
  for (const key of ['label', 'description']) if (typeof r[key] === 'string') config[key] = r[key];
  for (const key of ['timeout', 'callTimeout', 'startTimeout', 'maxResult']) if (Number.isFinite(r[key])) config[key] = r[key];
  // true: loaded in every new conversation; ['chat'] or ['work']: only in that part.
  if (typeof r.default === 'boolean') config.default = r.default;
  else if (Array.isArray(r.default)) config.default = r.default.filter(m => ['chat', 'work'].includes(m));
  if (typeof r.approval === 'boolean') config.approval = r.approval;
  if (Array.isArray(r.modes)) config.modes = r.modes.filter(m => ['chat', 'work'].includes(m));
  if (missing.length) config.warnings = [...new Set(missing)].map(n => `Variable d’environnement absente : ${n}`);
  return config;
}

/** Parses the text (or object) of a .mcp.json: { servers: { name: config }, skipped: [names] }. */
export function parseMcpConfig(input, options = {}) {
  let data = input;
  if (typeof input === 'string') { try { data = JSON.parse(input.replace(/^﻿/, '')); } catch (e) { return { servers: {}, skipped: [], error: `JSON invalide : ${e.message}` }; } }
  const block = data?.mcpServers ?? data?.mcp_servers ?? data?.servers ?? data?.mcp ?? {};
  const servers = {}; const skipped = [];
  if (block && typeof block === 'object') for (const [name, raw] of Object.entries(block)) {
    if (!/^[\w.-]{1,64}$/.test(name)) { skipped.push(name); continue; }
    const config = normalizeServer(raw, options);
    if (config) servers[name] = config; else skipped.push(name);
  }
  return { servers, skipped };
}

/** Files where a project declares MCP servers: Claude Code, OpenCode, Cursor, VS Code, Gemini CLI, Codex. The first file wins on a name clash. */
export const PROJECT_MCP_FILES = ['.mcp.json', 'opencode.json', 'opencode.jsonc', path.join('.opencode', 'opencode.json'), path.join('.cursor', 'mcp.json'),
  path.join('.vscode', 'mcp.json'), path.join('.gemini', 'settings.json'), path.join('.codex', 'config.toml')];

/** Servers a project declares in any of PROJECT_MCP_FILES. */
export function loadProjectMcp(folder, env = process.env) {
  const result = { servers: {}, skipped: [], errors: [], files: [] };
  if (!folder) return result;
  const fullEnv = { ...env, CLAUDE_PROJECT_DIR: folder, workspaceFolder: folder, GEMINI_PROJECT_DIR: folder };
  for (const rel of PROJECT_MCP_FILES) {
    const file = path.join(folder, rel); let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    let input = text;
    if (rel.endsWith('.toml')) { try { input = parseToml(text); } catch (e) { result.errors.push(`${rel} : ${e.message}`); continue; } }
    else if (!rel.endsWith('.mcp.json')) input = text.replace(/^\s*\/\/.*$/gm, '');
    const parsed = parseMcpConfig(input, { env: fullEnv, folder });
    if (parsed.error) { result.errors.push(`${rel} : ${parsed.error}`); continue; }
    if (!Object.keys(parsed.servers).length && !parsed.skipped.length) continue;
    result.files.push(file);
    result.skipped.push(...parsed.skipped);
    for (const [name, config] of Object.entries(parsed.servers)) if (!result.servers[name]) result.servers[name] = config;
  }
  return result;
}

/** Delay before reconnection attempt n (0-based): base * 2^n, capped, with a little jitter. */
export function backoffMs(attempt, base = 1000, max = 30_000) {
  return Math.min(max, base * 2 ** attempt) + Math.floor(Math.random() * Math.min(250, base / 4));
}

/** mcp__<key>__<tool>, at most 64 characters; a long or colliding tool name is cut and gets a short hash. */
export function toolFunctionName(key, toolName, taken = new Set()) {
  const prefix = `mcp__${key}__`;
  let name = prefix + safe(toolName);
  if (name.length > MAX_NAME || taken.has(name)) {
    const room = Math.max(8, MAX_NAME - prefix.length - 7);
    name = `${prefix}${safe(toolName).slice(0, room)}_${hash(toolName)}`.slice(0, MAX_NAME);
    for (let n = 2; taken.has(name); n++) name = `${name.slice(0, MAX_NAME - 3)}_${n}`.slice(0, MAX_NAME);
  }
  return name;
}

// ---------------------------------------------------------------- transports

const liveChildren = new Set(); let exitHook = false;
function killTreeSync(pid) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else { try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); } }
  } catch { /* already gone */ }
}
function trackChild(child) {
  liveChildren.add(child); child.once('close', () => liveChildren.delete(child));
  if (!exitHook) { exitHook = true; process.once('exit', () => { for (const c of liveChildren) if (c.exitCode === null && c.pid) killTreeSync(c.pid); }); }
}

/** npx, uvx… are npx.cmd / uvx.exe on Windows: find the real file on PATH. */
export function resolveCommand(command, env = process.env, platform = process.platform) {
  if (platform !== 'win32' || path.extname(command)) return command;
  const dirs = /[\\/]/.test(command) ? [''] : String(env.Path || env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) for (const ext of ['.exe', '.cmd', '.bat', '.com']) {
    const candidate = dir ? path.join(dir, command + ext) : command + ext;
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* next */ }
  }
  return command;
}

class StdioTransport {
  constructor({ command, args = [], env = {}, cwd }) {
    const full = { ...process.env, ...env };
    const exe = resolveCommand(command, full);
    const options = { cwd, env: full, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' };
    // A .cmd (npx.cmd…) needs cmd.exe, with every part quoted: "C:\Program Files\…" has spaces.
    this.child = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[exe, ...args].map(a => `"${String(a).replace(/"/g, '""')}"`).join(' ')}"`], { ...options, windowsVerbatimArguments: true })
      : spawn(exe, args, options);
    trackChild(this.child);
    this.buffer = ''; this.decoder = new StringDecoder('utf8'); this.stderr = ''; this.onMessage = () => {}; this.onClose = () => {}; this.closing = null;
    this.child.stdin.on('error', () => {});
    this.child.stdout.on('data', chunk => {
      if (this.oversized) return;
      this.buffer += this.decoder.write(chunk); let i;
      while ((i = this.buffer.indexOf('\n')) !== -1) {
        if (i > MAX_MESSAGE) { this.tooLarge(); return; }
        const line = this.buffer.slice(0, i).trim(); this.buffer = this.buffer.slice(i + 1);
        if (!line) continue;
        try { this.onMessage(JSON.parse(line)); } catch { /* not JSON-RPC: a log line on stdout */ }
      }
      if (this.buffer.length > MAX_MESSAGE) this.tooLarge();
    });
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000); });
    this.child.on('error', e => { this.stderr += '\n' + e.message; this.onClose(e); });
    this.child.on('close', code => { if (!this.oversized) this.onClose(new Error(`Serveur arrêté (code ${code}). ${this.stderr.trim().split('\n').slice(-3).join(' ')}`)); });
  }
  tooLarge() {
    if (this.oversized) return;
    this.oversized = true; this.buffer = '';
    this.onClose(new Error('Message du serveur MCP trop volumineux.'));
    this.close();
  }
  async send(message) {
    if (!this.child.stdin.writable) throw new Error('Serveur arrêté.');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  // Kills the whole process tree (npx -> node -> …) and resolves once the child is gone.
  close() {
    if (this.closing) return this.closing;
    const child = this.child;
    this.closing = new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode || !child.pid) return resolve();
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(resolve, 4000); timer.unref?.();
      child.once('close', done);
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { try { child.kill(); } catch { /* gone */ } });
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
        setTimeout(() => { if (child.exitCode === null) killTreeSync(child.pid); }, 2000).unref?.();
      }
    });
    return this.closing;
  }
}

async function readEvents(body, onEvent) {
  const reader = body.getReader(); const decoder = new TextDecoder(); let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let m;
      while ((m = /\r?\n\r?\n/.exec(buffer))) {
        if (m.index > MAX_MESSAGE) throw new Error('Message du serveur MCP trop volumineux.');
        const frame = buffer.slice(0, m.index); buffer = buffer.slice(m.index + m[0].length);
        const lines = frame.split(/\r?\n/);
        const event = lines.find(l => l.startsWith('event:'))?.slice(6).trim() || 'message';
        const data = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (data && onEvent(event, data) === false) return;
      }
      if (buffer.length > MAX_MESSAGE) throw new Error('Message du serveur MCP trop volumineux.');
    }
  } finally { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* closed */ } }
}

async function readJsonMessage(response) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_MESSAGE) {
    try { Promise.resolve(response.body?.cancel()).catch(() => {}); } catch { /* closed */ }
    throw new Error('Message du serveur MCP trop volumineux.');
  }
  if (!response.body) throw new Error('Réponse JSON MCP vide.');
  const reader = response.body.getReader(), pieces = []; let bytes = 0, done = false;
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) { done = true; break; }
      bytes += part.value.byteLength;
      if (bytes > MAX_MESSAGE) throw new Error('Message du serveur MCP trop volumineux.');
      pieces.push(Buffer.from(part.value));
    }
    try { return JSON.parse(Buffer.concat(pieces, bytes).toString('utf8')); }
    catch { throw new Error('Réponse JSON MCP invalide.'); }
  } finally {
    if (!done) { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* closed */ } }
    try { reader.releaseLock(); } catch { /* pending read */ }
  }
}

const authHint = status => status === 401 || status === 403 ? ' (authentification requise : ajoute un en-tête Authorization dans « headers »)' : '';

class HttpTransport {
  constructor({ url, headers = {} }) { this.url = url; this.headers = headers; this.session = null; this.onMessage = () => {}; this.onClose = () => {}; }
  async send(message, { signal } = {}) {
    const response = await fetch(this.url, { method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(600_000)]) : AbortSignal.timeout(600_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(this.session ? { 'Mcp-Session-Id': this.session } : {}), ...this.headers },
      body: JSON.stringify(message) });
    this.session = response.headers.get('mcp-session-id') || this.session;
    if (response.status === 202 || message.id === undefined) { try { await response.body?.cancel(); } catch { /* nothing */ } return; }
    if (response.status === 404 && this.session) { this.session = null; this.onClose(new Error('Session expirée côté serveur.')); throw new Error('Session expirée côté serveur.'); }
    if (!response.ok) throw new Error(`HTTP ${response.status}${authHint(response.status)}`);
    const type = response.headers.get('content-type') || '';
    if (type.includes('text/event-stream') && response.body) {
      await readEvents(response.body, (_, data) => {
        let parsed; try { parsed = JSON.parse(data); } catch { return true; }
        this.onMessage(parsed);
        return !(parsed.id === message.id && (parsed.result !== undefined || parsed.error));
      });
    } else this.onMessage(await readJsonMessage(response));
  }
  close() {
    if (!this.session) return Promise.resolve();
    return fetch(this.url, { method: 'DELETE', redirect: 'error', headers: { 'Mcp-Session-Id': this.session, ...this.headers }, signal: AbortSignal.timeout(3000) }).then(() => {}, () => {});
  }
}

// Older HTTP+SSE transport: GET opens an event stream whose "endpoint" event says where to POST; answers come back on the stream.
class SseTransport {
  constructor({ url, headers = {} }) { this.url = url; this.headers = headers; this.endpoint = null; this.onMessage = () => {}; this.onClose = () => {}; this.abort = new AbortController(); this.closed = false; }
  async open() {
    const response = await fetch(this.url, { redirect: 'error', signal: this.abort.signal, headers: { Accept: 'text/event-stream', ...this.headers } });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}${authHint(response.status)}`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Le serveur SSE n’a pas annoncé de point d’envoi.')), 15_000); timer.unref?.();
      readEvents(response.body, (event, data) => {
        if (event === 'endpoint') {
          // The server controls this event: never send credentials or tool arguments to
          // a different origin, and never let a later event replace an established endpoint.
          if (this.endpoint) return true;
          let target;
          try { target = new URL(data.trim(), this.url); } catch { /* rejected below */ }
          if (!target || target.origin !== new URL(this.url).origin || target.username || target.password) {
            clearTimeout(timer); reject(new Error('Point d’envoi MCP SSE invalide ou d’une autre origine.')); return false;
          }
          this.endpoint = target.href; clearTimeout(timer); resolve(); return true;
        }
        try { this.onMessage(JSON.parse(data)); } catch { /* not JSON */ }
        return true;
      }).then(() => { clearTimeout(timer); if (!this.endpoint) reject(new Error('Flux SSE fermé avant le point d’envoi.')); else if (!this.closed) this.onClose(new Error('Flux SSE fermé par le serveur.')); }, e => { clearTimeout(timer); if (!this.endpoint) reject(e); else if (!this.closed) this.onClose(e); });
    });
  }
  async send(message) {
    const response = await fetch(this.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'Content-Type': 'application/json', ...this.headers }, body: JSON.stringify(message) });
    if (!response.ok) throw new Error(`HTTP ${response.status}${authHint(response.status)}`);
    try { await response.body?.cancel(); } catch { /* nothing */ }
  }
  close() { this.closed = true; this.abort.abort(); return Promise.resolve(); }
}

// ---------------------------------------------------------------- one server

const truncateText = (text, max) => {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.75); const tail = max - head;
  return `${text.slice(0, head)}\n\n[… ${text.length - max} caractères omis sur ${text.length} …]\n\n${text.slice(-tail)}`;
};
const MAX_IMAGES = 4; const MAX_IMAGE_CHARS = 8_000_000;

export class McpServer {
  constructor(name, config, { scope = 'global', folder = null } = {}) {
    this.name = name; this.config = config; this.scope = scope; this.folder = folder; this.key = safe(name);
    this.tools = []; this.toolNames = new Map(); this.resources = null; this.resourceTemplates = []; this.prompts = null;
    this.capabilities = {}; this.instructions = ''; this.state = 'idle'; this.error = null;
    this.pending = new Map(); this.nextId = 1; this.transport = null; this.starting = null;
    this.failures = 0; this.retryAfter = 0; this.attempt = 0; this.reconnectTimer = null; this.reconnecting = false;
    this.fingerprint = fingerprint(config);
  }
  get label() { return this.config.label || this.name; }
  get warnings() { return this.config.warnings || []; }
  safeError(error) {
    let message = String(error?.message || error || 'Erreur du serveur MCP.');
    // Servers sometimes echo their environment or authorization header on stderr
    // or in JSON-RPC errors. Status and errors can reach the UI and the model.
    const values = [...Object.values(this.config.env || {}), ...Object.values(this.config.headers || {})]
      .filter(value => typeof value === 'string' && value.length >= 4);
    for (const value of [...values]) {
      const token = /^(?:bearer|basic)\s+(.+)$/i.exec(value)?.[1];
      if (token && token.length >= 4) values.push(token);
    }
    for (const secret of values.sort((a, b) => b.length - a.length)) message = message.split(secret).join('[secret masqué]');
    return new Error(message);
  }
  /** Function names of the tools: stable, <= 64 characters, unique. Rebuilt whenever the tool list changes. */
  buildNames() {
    const taken = new Set(); this.toolNames = new Map();
    for (const t of this.tools) { const fn = toolFunctionName(this.key, t.name, taken); taken.add(fn); this.toolNames.set(fn, t.name); }
  }
  request(method, params, { timeout = this.config.timeout || 60_000, signal, onProgress } = {}) {
    const id = this.nextId++; const transport = this.transport;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason || new Error('Arrêt demandé.'));
      const requestAbort = new AbortController();
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); this.pending.delete(id); requestAbort.abort(); };
      const cancel = reason => { transport?.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } }).catch(() => {}); };
      const onAbort = () => { cleanup(); cancel('abort'); reject(signal.reason || new Error('Arrêt demandé.')); };
      const timer = setTimeout(() => { cleanup(); cancel('timeout'); reject(new Error(`${this.label} : délai de ${Math.round(timeout / 1000)} s dépassé.`)); }, timeout);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve: v => { cleanup(); resolve(v); }, reject: e => { cleanup(); reject(e); }, onProgress });
      const requestParams = onProgress ? { ...params, _meta: { ...params?._meta, progressToken: id } } : params;
      transport.send({ jsonrpc: '2.0', id, method, params: requestParams }, { signal: requestAbort.signal }).catch(e => { cleanup(); reject(this.safeError(e)); });
    });
  }
  receive(message) {
    if (message.method === 'notifications/progress') {
      const pending = this.pending.get(message.params?.progressToken);
      if (pending?.onProgress) pending.onProgress(message.params);
      return;
    }
    if (message.id === undefined || !this.pending.has(message.id)) {
      if (message.method && message.id !== undefined) {
        // Requests from the server: ping is answered, sampling and the rest are not supported.
        const reply = message.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Non pris en charge par OPPY.' } };
        this.transport?.send({ jsonrpc: '2.0', id: message.id, ...reply }).catch(() => {});
      } else if (message.method === 'notifications/tools/list_changed') this.refresh('tools');
      else if (message.method === 'notifications/resources/list_changed') this.resources = null;
      else if (message.method === 'notifications/prompts/list_changed') this.prompts = null;
      return;
    }
    const { resolve, reject } = this.pending.get(message.id); this.pending.delete(message.id);
    if (message.error) reject(this.safeError(message.error.message || 'Erreur du serveur MCP.')); else resolve(message.result);
  }
  async refresh() { try { await this.listAll('tools'); } catch { /* keep the old list */ } }
  async listAll(kind) {
    const key = { tools: 'tools', resources: 'resources', prompts: 'prompts', templates: 'resourceTemplates' }[kind];
    const method = { tools: 'tools/list', resources: 'resources/list', prompts: 'prompts/list', templates: 'resources/templates/list' }[kind];
    const items = []; let cursor; const seen = new Set(); let pages = 0;
    do {
      if (++pages > 100) throw new Error('Pagination MCP trop longue.');
      const page = await this.request(method, cursor ? { cursor } : {});
      if (!page || !Array.isArray(page[key])) throw new Error('Liste MCP invalide.');
      items.push(...page[key].slice(0, 2000 - items.length)); cursor = page.nextCursor;
      if (cursor && (typeof cursor !== 'string' || seen.has(cursor))) throw new Error('Pagination MCP invalide ou cyclique.');
      if (cursor) seen.add(cursor);
    } while (cursor && items.length < 2000);
    if (kind === 'tools') { this.tools = items; this.buildNames(); }
    return items;
  }
  /** Starts the server (idempotent). After a failed start, further attempts within the cool-down fail fast unless `force`. */
  start({ force = false } = {}) {
    if (this.state === 'ready') return Promise.resolve();
    if (this.starting) return this.starting;
    if (!force && this.failures && Date.now() < this.retryAfter) return Promise.reject(new Error(this.error || 'Serveur indisponible.'));
    this.state = 'starting'; this.error = null; clearTimeout(this.reconnectTimer);
    const promise = this.starting = (async () => {
      let transport;
      try {
        transport = this.config.url ? (this.config.type === 'sse' ? new SseTransport(this.config) : new HttpTransport(this.config)) : new StdioTransport(this.config);
        this.transport = transport;
        transport.onMessage = m => { if (this.transport === transport) this.receive(m); };
        transport.onClose = e => {
          if (this.transport !== transport) return;
          e = this.safeError(e);
          for (const { reject } of this.pending.values()) reject(e); this.pending.clear();
          const wasReady = this.state === 'ready';
          if (this.state !== 'closed') { this.state = 'error'; this.error = e.message; this.starting = null; if (wasReady) this.scheduleReconnect(); }
        };
        await transport.open?.();
        const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT }, { timeout: this.config.startTimeout || 120_000 });
        this.capabilities = init?.capabilities || {}; this.instructions = String(init?.instructions || '').slice(0, 4000);
        await transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        await this.listAll('tools');
        this.resources = null; this.prompts = null;
        this.state = 'ready'; this.failures = 0; this.attempt = 0; this.reconnecting = false; this.retryAfter = 0;
      } catch (e) {
        e = this.safeError(e);
        this.state = 'error'; this.error = e.message; this.failures++; this.retryAfter = Date.now() + backoffMs(this.failures - 1, this.config.retryBase || 2000, 60_000);
        const old = this.transport; this.transport = null; old?.close(); throw e;
      } finally { if (this.starting === promise) this.starting = null; }
    })();
    return promise;
  }
  // A server that was working and dropped: try again after 1 s, 2 s, 4 s… (at most 6 times).
  scheduleReconnect() {
    if (this.config.reconnect === false || this.attempt >= (this.config.maxReconnect ?? 6)) { this.reconnecting = false; return; }
    const delay = backoffMs(this.attempt++, this.config.reconnectBase || 1000, 30_000);
    this.reconnecting = true; clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (this.state === 'closed') return;
      this.start({ force: true }).catch(() => { if (this.state !== 'closed') this.scheduleReconnect(); });
    }, delay);
    this.reconnectTimer.unref?.();
  }
  formatResult(result) {
    const max = this.config.maxResult || 30_000;
    const images = []; const parts = []; let skippedImages = 0;
    const addImage = (mime, data) => { if (images.length < MAX_IMAGES && data.length <= MAX_IMAGE_CHARS) images.push({ mime: mime || 'image/png', data }); else skippedImages++; };
    for (const p of result?.content || []) {
      const blob = p.type === 'resource' && p.resource?.blob && /^image\//.test(p.resource.mimeType || '') ? p.resource : null;
      if (p.type === 'image' && p.data) addImage(p.mimeType, p.data);
      else if (blob) addImage(blob.mimeType, blob.blob);
      else parts.push(p.type === 'text' ? String(p.text ?? '') : p.type === 'resource' ? (p.resource?.text || `[ressource ${p.resource?.uri}]`) : p.type === 'resource_link' ? `[ressource ${p.uri}${p.name ? ' : ' + p.name : ''}]` : `[${p.type}${p.mimeType ? ' ' + p.mimeType : ''}]`);
    }
    if (!parts.length && result?.structuredContent) parts.push(JSON.stringify(result.structuredContent, null, 1));
    if (skippedImages) parts.push(`[${skippedImages} image(s) non transmise(s) : trop nombreuses ou trop lourdes]`);
    return { text: truncateText(parts.join('\n'), max), images };
  }
  async call(tool, args, signal, { timeout, onProgress, sessionId } = {}) {
    await this.start();
    // dropArgs: { tool: [arguments] } removed before the call. A screenshot given a filename is saved to disk and NOT returned
    // as an image, so the model never saw it and spent its steps hunting for the file.
    const drop = this.config.dropArgs?.[tool];
    if (Array.isArray(drop) && args && typeof args === 'object') { args = { ...args }; for (const k of drop) delete args[k]; }
    const meta = sessionId ? { sessionId } : undefined;
    const result = await this.request('tools/call', { name: tool, arguments: args || {}, ...(meta ? { _meta: meta } : {}) }, { timeout: timeout || this.config.callTimeout || this.config.timeout || 60_000, signal, onProgress });
    const { text, images } = this.formatResult(result);
    return { server: this.label, tool, ...(result?.isError ? { error: text.slice(0, 4000) || 'Erreur de l’outil.' } : { content: text }), ...(images.length ? { images } : {}) };
  }
  async listResources() {
    await this.start();
    if (!this.capabilities.resources) return [];
    if (!this.resources) { this.resources = await this.listAll('resources'); try { this.resourceTemplates = await this.listAll('templates'); } catch { this.resourceTemplates = []; } }
    return this.resources;
  }
  async listPrompts() {
    await this.start();
    if (!this.capabilities.prompts) return [];
    if (!this.prompts) this.prompts = await this.listAll('prompts');
    return this.prompts;
  }
  async readResource(uri, signal) {
    await this.start();
    const result = await this.request('resources/read', { uri }, { signal });
    const images = []; const parts = [];
    for (const c of result?.contents || []) {
      if (typeof c.text === 'string') parts.push(c.text);
      else if (c.blob && /^image\//.test(c.mimeType || '') && images.length < MAX_IMAGES) images.push({ mime: c.mimeType, data: c.blob });
      else parts.push(`[${c.mimeType || 'binaire'} : ${c.uri || uri}]`);
    }
    return { server: this.label, uri, content: truncateText(parts.join('\n'), this.config.maxResult || 30_000), ...(images.length ? { images } : {}) };
  }
  async getPrompt(name, args = {}, signal) {
    await this.start();
    const result = await this.request('prompts/get', { name, arguments: args }, { signal });
    const text = (result?.messages || []).map(m => `${m.role === 'assistant' ? 'Assistant' : 'Utilisateur'} : ${m.content?.type === 'text' ? m.content.text : m.content?.resource?.text || `[${m.content?.type || 'contenu'}]`}`).join('\n\n');
    return { server: this.label, prompt: name, description: result?.description || '', text: truncateText(text, this.config.maxResult || 30_000) };
  }
  close() {
    this.state = 'closed'; clearTimeout(this.reconnectTimer); this.reconnecting = false;
    for (const { reject } of this.pending.values()) reject(new Error('Serveur fermé.')); this.pending.clear();
    const transport = this.transport; this.transport = null; this.starting = null;
    return transport ? transport.close() : Promise.resolve();
  }
}

// ---------------------------------------------------------------- the hub

const BOTH = ['chat', 'work'];
const META_NAMES = ['mcp_list_resources', 'mcp_read_resource', 'mcp_list_prompts', 'mcp_get_prompt'];

/** All configured servers (global, plus a project's own); exposes their tools as OpenAI functions named mcp__server__tool. */
export class McpHub {
  constructor(servers = {}, { env = process.env, trusted = [], trustAll = false } = {}) {
    this.env = env; this.trustAll = trustAll; this.trustedSet = new Set(trusted);
    this.servers = new Map();
    for (const [name, c] of Object.entries(servers)) {
      if (!c || c.enabled === false) continue;
      const missing = []; const config = expandEnv(c, env, missing);
      if (missing.length) config.warnings = [...new Set(missing)].map(n => `Variable d’environnement absente : ${n}`);
      this.servers.set(name, new McpServer(name, config));
    }
    this.disabled = new Set(); this.projects = new Map();
  }
  // Replace global definitions live. Unchanged servers retain their connection and discovered tools.
  // Removed, disabled or edited servers are detached before their old process is closed.
  async setServers(servers = {}) {
    const next = new Map(); const closing = [];
    for (const [name, value] of Object.entries(servers)) {
      if (!value || value.enabled === false) continue;
      const missing = []; const config = expandEnv(value, this.env, missing);
      if (missing.length) config.warnings = [...new Set(missing)].map(n => `Variable d’environnement absente : ${n}`);
      const old = this.servers.get(name);
      if (old && old.fingerprint === fingerprint(config)) next.set(name, old);
      else next.set(name, new McpServer(name, config));
    }
    for (const [name, old] of this.servers) if (next.get(name) !== old) closing.push(old.close());
    this.servers = next;
    await Promise.allSettled(closing);
  }
  // Servers of the user's own files of other harnesses (preference « userToolFiles »): after the profile's, same name loses.
  setUserServers(servers = {}) {
    const next = new Map();
    for (const [name, raw] of Object.entries(servers || {})) {
      if (!/^[\w.-]{1,64}$/.test(name)) continue;
      const config = normalizeServer(raw, { env: this.env }); if (!config || config.enabled === false) continue;
      const old = this.userServers?.get(name);
      next.set(name, old && old.fingerprint === fingerprint(config) ? old : new McpServer(name, config, { scope: 'user' }));
    }
    for (const [name, old] of this.userServers || []) if (next.get(name) !== old) old.close();
    this.userServers = next;
  }
  setDisabled(names) {
    const before = this.disabled; this.disabled = new Set(names);
    for (const s of this.servers.values()) if (before.has(s.name) && !this.disabled.has(s.name)) { s.failures = 0; s.retryAfter = 0; }
  }
  // Project servers: re-read when the files change; an unchanged server keeps its process.
  projectServers(folder) {
    if (!folder) return new Map();
    const files = PROJECT_MCP_FILES.map(f => path.join(folder, f));
    const stamp = files.map(f => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
    let entry = this.projects.get(folder);
    if (entry && entry.stamp === stamp) return entry.servers;
    const loaded = loadProjectMcp(folder, this.env);
    const servers = new Map();
    for (const [name, config] of Object.entries(loaded.servers)) {
      if (config.enabled === false) continue;
      const old = entry?.servers.get(name);
      if (old && old.fingerprint === fingerprint(config)) { servers.set(name, old); continue; }
      old?.close();
      servers.set(name, new McpServer(name, config, { scope: 'project', folder }));
    }
    for (const [name, old] of entry?.servers || []) if (!servers.has(name)) old.close();
    entry = { stamp, servers, errors: loaded.errors, skipped: loaded.skipped, files: loaded.files };
    this.projects.set(folder, entry);
    return servers;
  }
  projectInfo(folder) { this.projectServers(folder); const e = this.projects.get(folder); return e ? { files: e.files, errors: e.errors, skipped: e.skipped } : { files: [], errors: [], skipped: [] }; }
  // A project's servers run only once that project is approved (src/trust.mjs, through trustCheck) or the server itself was.
  isTrusted(server) { return server.scope !== 'project' || this.trustAll || this.trustedSet.has(`${server.folder}|${server.name}|${server.fingerprint}`) || Boolean(this.trustCheck?.(server.folder)); }
  /** Approve a project server (tied to the exact config: editing the file asks again). Returns false when it does not exist. */
  trust(folder, name) {
    const server = this.projectServers(folder).get(name); if (!server) return false;
    this.trustedSet.add(`${folder}|${name}|${server.fingerprint}`); server.failures = 0; server.retryAfter = 0; return true;
  }
  trusted() { return [...this.trustedSet]; }
  // Global servers overridden, by name, by the project's trusted ones; function-name keys made unique.
  effective(folder) {
    const map = new Map(this.servers);
    for (const [name, s] of this.userServers || []) if (!map.has(name)) map.set(name, s);
    for (const [name, s] of this.projectServers(folder)) if (this.isTrusted(s) || !map.has(name)) map.set(name, s);
    const used = new Set();
    for (const s of map.values()) {
      let key = safe(s.name); if (key.length > 28) key = `${key.slice(0, 20)}_${hash(s.name)}`;
      if (used.has(key)) key = `${key.slice(0, 22)}_${hash(s.name)}`;
      used.add(key); if (s.key !== key) { s.key = key; s.buildNames(); }
    }
    return map;
  }
  all(folder) { return [...this.effective(folder).values()]; }
  server(name, folder) { return this.effective(folder).get(name) || null; }
  // Servers switched off for one part only (« chat:name » or « work:name »), from the Réglages.
  setModeOff(list = []) { this.modeOff = new Set(list.filter(x => /^(chat|work):mcp:/.test(x)).map(x => x.replace(':mcp:', ':'))); }
  active(mode, folder) { return this.all(folder).filter(s => !this.disabled.has(s.name) && !this.modeOff?.has(`${mode}:${s.name}`) && this.isTrusted(s) && (s.config.modes || BOTH).includes(mode)); }
  // Starts what the mode needs, in parallel, without holding a message hostage: a server
  // still starting after waitMs (npx downloading a package…) joins on a later message.
  async prepare(mode, waitMs = 4000, folder = null) {
    const all = Promise.allSettled(this.active(mode, folder).map(s => s.start()));
    await Promise.race([all, new Promise(resolve => setTimeout(resolve, waitMs).unref?.())]);
  }
  warm() { for (const s of this.servers.values()) if (!this.disabled.has(s.name)) s.start().catch(() => {}); }
  // Servers loaded by default in a new conversation: `default: true` in the profile,
  // or small ones (a few tools) when the profile does not say.
  defaults(mode, folder) {
    const wanted = s => { const d = s.config.default; return Array.isArray(d) ? d.includes(mode) : d ?? (s.state === 'ready' && s.tools.length <= 4); };
    return this.active(mode, folder).filter(wanted).map(s => s.name);
  }
  definitions(mode, names = null, folder = null) {
    const defs = [];
    for (const s of this.active(mode, folder)) {
      if (names && !names.includes(s.name)) continue;
      if (s.state !== 'ready') continue;
      for (const [fn, toolName] of s.toolNames) {
        const t = s.tools.find(x => x.name === toolName);
        const parameters = t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} };
        defs.push({ type: 'function', function: { name: fn, description: `[${s.label}] ${(t.description || t.name).slice(0, 900)}`, parameters } });
      }
    }
    return defs;
  }
  resolve(fnName, folder = null) {
    for (const s of this.all(folder)) {
      if (this.disabled.has(s.name) || !this.isTrusted(s)) continue;
      const tool = s.toolNames.get(fnName);
      if (tool) return { server: s, tool, approval: s.config.approval !== false };
    }
    return null;
  }
  // Resources and prompts, only offered when a ready server advertises them.
  metaDefinitions(mode, names = null, folder = null) {
    const ready = this.active(mode, folder).filter(s => s.state === 'ready' && (!names || names.includes(s.name)));
    const hasRes = ready.some(s => s.capabilities.resources); const hasPrompts = ready.some(s => s.capabilities.prompts);
    const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
    const server = { type: 'string', description: 'Nom du serveur externe.' };
    return [
      ...(hasRes ? [fn('mcp_list_resources', 'Liste les ressources (fichiers, données) proposées par les serveurs externes branchés.', { server: { ...server, description: 'Nom du serveur (facultatif : tous sinon).' } }),
        fn('mcp_read_resource', 'Lit une ressource d’un serveur externe à partir de son URI.', { server, uri: { type: 'string' } }, ['server', 'uri'])] : []),
      ...(hasPrompts ? [fn('mcp_list_prompts', 'Liste les modèles de consigne proposés par les serveurs externes.', { server: { ...server, description: 'Nom du serveur (facultatif : tous sinon).' } }),
        fn('mcp_get_prompt', 'Obtient le texte d’un modèle de consigne d’un serveur externe.', { server, name: { type: 'string' }, arguments: { type: 'object', additionalProperties: { type: 'string' } } }, ['server', 'name'])] : []),
    ];
  }
  isMeta(fnName) { return META_NAMES.includes(fnName); }
  async callMeta(fnName, args = {}, folder = null, signal) {
    switch (fnName) {
      case 'mcp_list_resources': return { resources: await this.listResources(folder, args.server) };
      case 'mcp_list_prompts': return { prompts: await this.listPrompts(folder, args.server) };
      case 'mcp_read_resource': return this.readResource(args.server, args.uri, folder, signal);
      case 'mcp_get_prompt': return this.getPrompt(args.server, args.name, args.arguments, folder, signal);
      default: throw new Error(`Outil inconnu : ${fnName}`);
    }
  }
  async listResources(folder = null, only = null) {
    const out = [];
    for (const s of this.all(folder).filter(x => (!only || x.name === only) && !this.disabled.has(x.name) && this.isTrusted(x))) {
      try { for (const r of await s.listResources()) out.push({ server: s.name, uri: r.uri, name: r.name || r.uri, description: r.description || '', mimeType: r.mimeType || '' }); } catch { /* server down */ }
    }
    return out;
  }
  async listPrompts(folder = null, only = null) {
    const out = [];
    for (const s of this.all(folder).filter(x => (!only || x.name === only) && !this.disabled.has(x.name) && this.isTrusted(x))) {
      try { for (const p of await s.listPrompts()) out.push({ server: s.name, name: p.name, description: p.description || '', arguments: p.arguments || [] }); } catch { /* server down */ }
    }
    return out;
  }
  #usable(name, folder) {
    const s = this.server(name, folder);
    if (!s || this.disabled.has(s.name) || !this.isTrusted(s)) throw new Error(`Serveur externe indisponible : ${name}`);
    return s;
  }
  readResource(server, uri, folder = null, signal) { return this.#usable(server, folder).readResource(String(uri || ''), signal); }
  getPrompt(server, name, args = {}, folder = null, signal) { return this.#usable(server, folder).getPrompt(String(name || ''), args || {}, signal); }
  status(folder = null) {
    return this.all(folder).map(s => ({ name: s.name, label: s.label, scope: s.scope,
      state: this.disabled.has(s.name) ? 'off' : !this.isTrusted(s) ? 'untrusted' : s.state, error: s.error,
      tools: s.tools.length, resources: s.resources ? s.resources.length : null, prompts: s.prompts ? s.prompts.length : null,
      modes: s.config.modes || BOTH, approval: s.config.approval !== false, description: s.config.description || '',
      reconnecting: s.reconnecting, warnings: s.warnings, fingerprint: s.fingerprint, folder: s.folder || undefined,
      default: Array.isArray(s.config.default) ? s.config.default.length > 0 : s.config.default ?? (s.state === 'ready' && s.tools.length <= 4) }));
  }
  /** Stops every server and its whole process tree; resolves when they are gone. */
  async close() {
    const all = [...this.servers.values(), ...[...this.projects.values()].flatMap(e => [...e.servers.values()])];
    await Promise.allSettled(all.map(s => s.close()));
  }
}
