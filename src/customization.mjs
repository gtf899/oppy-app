// User-owned settings live beside the history, independently of installation profiles.
// The view deliberately contains no MCP environment or header values.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { TOOL_DEFINITIONS, TOOL_INFO, TOOL_SETS } from './harness.mjs';
import { composePersona, recommendedPrompt } from './system-prompt.mjs';

const own = (value, key) => Object.hasOwn(value, key);
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const reserved = name => ['__proto__', 'prototype', 'constructor'].includes(name);
const reject = message => { throw Object.assign(new Error(message), { status: 400 }); };
const clone = value => structuredClone(value);
function text(value, name, max, { trim = false } = {}) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) reject(`${name} : texte de ${max} caractères au plus requis.`);
  return trim ? value.trim() : value;
}
function checkKeys(value, keys, name) {
  if (!plain(value)) reject(`${name} : objet requis.`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) reject(`${name} : champ inconnu « ${key} ».`);
}
function modes(value, allowed = ['chat', 'work']) {
  if (!Array.isArray(value) || value.some(mode => !allowed.includes(mode))) reject('Modes invalides : chat et work uniquement.');
  return [...new Set(value)];
}
const serverName = name => {
  if (typeof name !== 'string' || !/^[\w.-]{1,64}$/.test(name) || reserved(name)) reject('Nom de serveur invalide (lettres, chiffres, point, tiret, 64 caractères au plus).');
  return name;
};
function secrets(value, before = {}, field) {
  if (!plain(value) || Object.keys(value).length > 100) reject(`${field} : objet de 100 entrées au plus requis.`);
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (reserved(key) || !key || key.length > 120 || /[\r\n\0]/.test(key)) reject(`${field} : nom de variable ou d’en-tête invalide.`);
    if (v === null) continue;
    const next = text(v, field, 8000);
    // The settings form sends empty masked values back without erasing the secret.
    if (!next && own(before, key)) out[key] = before[key];
    else if (next) {
      if (field === 'headers' && /[\r\n]/.test(next)) reject('En-tête HTTP invalide.');
      out[key] = next;
    }
  }
  return out;
}

export function validateServer(value, before = {}) {
  checkKeys(value, ['type', 'command', 'args', 'env', 'cwd', 'url', 'headers', 'label', 'description', 'modes', 'enabled', 'approval', 'default', 'timeout', 'callTimeout', 'startTimeout', 'maxResult', 'dropArgs', 'reconnect', 'maxReconnect', 'retryBase', 'reconnectBase'], 'Serveur MCP');
  const out = {};
  const type = value.type || (value.url ? 'http' : 'stdio');
  if (!['stdio', 'http', 'sse'].includes(type)) reject('Transport MCP invalide.');
  if (type === 'stdio') {
    if (own(value, 'headers') && Object.keys(value.headers || {}).length) reject('En-têtes HTTP interdits pour un serveur stdio.');
    out.command = text(value.command, 'Commande', 4096, { trim: true });
    if (!out.command || /[\r\n]/.test(out.command)) reject('Commande MCP requise, sur une ligne.');
    if (value.url) reject('Un serveur stdio ne doit pas contenir d’adresse HTTP.');
    const args = value.args ?? [];
    if (!Array.isArray(args) || args.length > 100) reject('Arguments MCP : liste de 100 textes au plus requise.');
    out.args = args.map(v => text(v, 'Argument', 8000));
    out.env = own(value, 'env') ? secrets(value.env, before.env, 'env') : clone(before.env || {});
    if (value.cwd) out.cwd = text(value.cwd, 'Dossier', 4096, { trim: true });
  } else {
    let url;
    try { url = new URL(value.url); } catch { reject('Adresse MCP HTTP(S) requise.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) reject('Adresse MCP HTTP(S) sans identifiants, paramètres ni fragment requise.');
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) reject('Un serveur MCP distant doit utiliser HTTPS.');
    if (value.command) reject('Un serveur HTTP ne doit pas contenir de commande.');
    if (before.url && new URL(before.url).href !== url.href) {
      const supplied = plain(value.headers) ? value.headers : null;
      const inheritedSecrets = Object.entries(before.headers || {}).some(([key, old]) => old && (!own(value, 'headers') || (supplied && own(supplied, key) && supplied[key] === '')));
      if (inheritedSecrets) reject('L’adresse MCP a changé : ressaisis les en-têtes secrets ou supprime-les avant d’enregistrer.');
    }
    out.url = url.href;
    if (type === 'sse') out.type = 'sse';
    out.headers = own(value, 'headers') ? secrets(value.headers, before.headers, 'headers') : clone(before.headers || {});
  }
  for (const [key, max] of [['label', 120], ['description', 2000]]) if (own(value, key)) out[key] = text(value[key], key, max, { trim: true });
  for (const key of ['enabled', 'approval']) {
    if (own(value, key) && typeof value[key] !== 'boolean') reject(`${key} : booléen requis.`);
    out[key] = value[key] ?? true;
  }
  out.modes = own(value, 'modes') ? modes(value.modes) : ['chat', 'work'];
  if (own(value, 'default')) {
    if (typeof value.default !== 'boolean' && !Array.isArray(value.default)) reject('Chargement par défaut invalide.');
    out.default = Array.isArray(value.default) ? modes(value.default) : value.default;
  }
  for (const key of ['timeout', 'callTimeout', 'startTimeout', 'maxResult']) if (own(value, key)) {
    if (!Number.isInteger(value[key]) || value[key] < 100 || value[key] > 600_000) reject(`${key} : entier de 100 à 600000 requis.`);
    out[key] = value[key];
  }
  if (own(value, 'dropArgs')) {
    if (!plain(value.dropArgs) || Object.keys(value.dropArgs).length > 100) reject('dropArgs : objet requis.');
    out.dropArgs = {};
    for (const [name, args] of Object.entries(value.dropArgs)) {
      if (reserved(name) || !Array.isArray(args) || args.length > 100) reject('dropArgs invalide.');
      out.dropArgs[text(name, 'Nom d’outil', 200)] = args.map(arg => text(arg, 'Nom d’argument', 200));
    }
  }
  if (own(value, 'reconnect')) { if (typeof value.reconnect !== 'boolean') reject('reconnect : booléen requis.'); out.reconnect = value.reconnect; }
  for (const [key, max] of [['maxReconnect', 20], ['retryBase', 60_000], ['reconnectBase', 30_000]]) if (own(value, key)) {
    if (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > max) reject(`${key} : entier de 0 à ${max} requis.`);
    out[key] = value[key];
  }
  return out;
}

export class Customization {
  constructor({ directory, config = {}, mcp = null, connections = null }) {
    this.file = path.join(directory, 'customization.json');
    this.mcp = mcp; this.connections = connections;
    this.baseServers = clone(config.mcpServers || {});
    this.defaults = { name: config.assistant?.name || connections?.name || 'OPPY', systemPrompt: config.assistant?.systemPrompt || '',
      promptMode: config.assistant?.promptMode === 'replace' ? 'replace' : 'append', chatInstructions: config.assistant?.chatInstructions || '', workInstructions: config.assistant?.workInstructions || '' };
    this.state = { version: 1, assistant: {}, mcpServers: {}, tools: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
      checkKeys(raw, ['version', 'assistant', 'mcpServers', 'tools'], 'Personnalisation');
      if (raw.version !== 1) reject('Version de personnalisation inconnue.');
      const assistant = this.cleanAssistant(raw.assistant || {});
      if (!plain(raw.mcpServers || {}) || Object.keys(raw.mcpServers || {}).length > 100 || !plain(raw.tools || {})) reject('Personnalisation invalide.');
      const servers = {};
      for (const [name, value] of Object.entries(raw.mcpServers || {})) servers[serverName(name)] = value === null ? null : validateServer(value);
      const tools = {};
      for (const [name, value] of Object.entries(raw.tools || {})) tools[name] = this.cleanTool(name, value);
      this.state = { version: 1, assistant, mcpServers: servers, tools };
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`Personnalisation illisible : ${e.message}`);
    }
  }
  cleanAssistant(value) {
    checkKeys(value, ['name', 'systemPrompt', 'promptMode', 'chatInstructions', 'workInstructions'], 'Assistant');
    const out = {};
    for (const [key, max] of [['name', 80], ['systemPrompt', 100_000], ['chatInstructions', 30_000], ['workInstructions', 30_000]]) if (own(value, key)) {
      out[key] = text(value[key], key, max, { trim: key === 'name' });
      if (key === 'name' && (!out[key] || /[\r\n]/.test(out[key]))) reject('Nom de l’assistant requis, sur une ligne.');
    }
    if (own(value, 'promptMode')) {
      if (!['append', 'replace'].includes(value.promptMode)) reject('Mode du prompt : append ou replace.');
      out.promptMode = value.promptMode;
    }
    return out;
  }
  cleanTool(name, value) {
    if (!own(TOOL_DEFINITIONS, name)) reject(`Outil intégré inconnu : ${name}`);
    checkKeys(value, ['description', 'enabled', 'modes'], 'Outil');
    const out = {};
    if (own(value, 'description')) out.description = text(value.description, 'Description', 4000, { trim: true });
    if (own(value, 'enabled')) { if (typeof value.enabled !== 'boolean') reject('enabled : booléen requis.'); out.enabled = value.enabled; }
    if (own(value, 'modes')) out.modes = modes(value.modes, Object.keys(TOOL_SETS).filter(mode => TOOL_SETS[mode].includes(name)));
    return out;
  }
  assistant() { return { ...this.defaults, ...this.state.assistant }; }
  servers() {
    const servers = clone(this.baseServers);
    for (const [name, value] of Object.entries(this.state.mcpServers)) {
      if (value === null) delete servers[name]; else servers[name] = clone(value);
    }
    return servers;
  }
  commit(next) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, this.file); }
    finally { try { fs.unlinkSync(tmp); } catch { /* renamed */ } }
    this.state = next;
  }
  async apply() {
    if (this.connections) this.connections.name = this.assistant().name;
    await this.mcp?.setServers?.(this.servers());
    return this.view();
  }
  persona(base, mode) {
    return composePersona(base, this.assistant(), mode);
  }
  toolEnabled(name, mode) {
    const value = this.state.tools[name];
    return value?.enabled !== false && (!value?.modes || value.modes.includes(mode));
  }
  toolDefinition(definition) {
    const description = this.state.tools[definition.function.name]?.description;
    return description ? { ...definition, function: { ...definition.function, description } } : definition;
  }
  view() {
    const status = new Map((this.mcp?.status() || []).map(s => [s.name, s]));
    let defaultPrompt = '';
    try { defaultPrompt = this.connections?.persona(false) || ''; } catch { /* an absent persona should not block settings */ }
    const mcpServers = Object.entries(this.servers()).map(([name, value]) => {
      const config = clone(value); const secretKeys = {};
      for (const field of ['env', 'headers']) {
        secretKeys[field] = Object.keys(config[field] || {});
        config[field] = Object.fromEntries(secretKeys[field].map(key => [key, '']));
      }
      config.enabled = config.enabled !== false && !this.mcp?.disabled?.has(name);
      config.type ||= config.url ? 'http' : 'stdio';
      config.modes ||= ['chat', 'work']; config.approval = config.approval !== false;
      const server = this.mcp?.servers?.get(name);
      const toolSchemas = (server?.tools || []).map(tool => ({ name: tool.name, description: tool.description || '', parameters: clone(tool.inputSchema || { type: 'object', properties: {} }) }));
      return { name, config, secretKeys, inherited: own(this.baseServers, name), status: status.get(name) || { state: config.enabled ? 'idle' : 'off', tools: 0 }, toolSchemas };
    });
    const tools = Object.entries(TOOL_DEFINITIONS).map(([name, definition]) => {
      const value = this.state.tools[name] || {};
      const nativeModes = Object.keys(TOOL_SETS).filter(mode => TOOL_SETS[mode].includes(name));
      return { name, label: TOOL_INFO[name]?.[0] || name, description: value.description || definition.function.description,
        defaultDescription: definition.function.description, enabled: value.enabled !== false, modes: value.modes || nativeModes,
        availableModes: nativeModes, parameters: clone(definition.function.parameters), customized: own(this.state.tools, name) };
    });
    const assistant = this.assistant();
    const basePrompt = composePersona(defaultPrompt, { ...assistant, chatInstructions: '', workInstructions: '' }, 'chat');
    return { assistant, defaultPrompt, basePrompt, recommended: recommendedPrompt(assistant.name),
      preview: { chat: this.persona(defaultPrompt, 'chat'), work: this.persona(defaultPrompt, 'work') }, mcpServers, tools, file: path.basename(this.file) };
  }
  patchAssistant(body) {
    const next = clone(this.state); next.assistant = body === null ? {} : { ...next.assistant, ...this.cleanAssistant(body) };
    this.commit(next); if (this.connections) this.connections.name = this.assistant().name;
    return this.view();
  }
  async saveServer(name, body) {
    serverName(name);
    const next = clone(this.state); next.mcpServers[name] = validateServer(body, this.servers()[name]);
    if (Object.keys(next.mcpServers).length > 100) reject('100 serveurs MCP personnalisés au plus.');
    this.commit(next); return this.apply();
  }
  async deleteServer(name) {
    serverName(name);
    if (!own(this.servers(), name)) throw Object.assign(new Error('Serveur MCP inconnu.'), { status: 404 });
    const next = clone(this.state);
    if (own(this.baseServers, name)) next.mcpServers[name] = null; else delete next.mcpServers[name];
    this.commit(next); return this.apply();
  }
  async importServers(body) {
    checkKeys(body, ['mcpServers', 'mcp', 'servers'], 'Import MCP');
    if (Object.keys(body).length !== 1) reject('Une seule section mcpServers, mcp ou servers est requise.');
    const block = body.mcpServers ?? body.servers ?? body.mcp?.servers ?? body.mcp;
    if (!plain(block) || Object.keys(block).length > 100) reject('Objet MCP de 100 serveurs au plus requis.');
    const next = clone(this.state); const existing = this.servers();
    for (const [name, value] of Object.entries(block)) {
      if (!plain(value)) reject(`Serveur MCP invalide : ${name}`);
      const server = clone(value);
      if (server.type === 'local' || Array.isArray(server.command)) {
        if (!Array.isArray(server.command) || !server.command.length) reject('Commande MCP locale : liste non vide requise.');
        const [command, ...args] = server.command; server.command = command; server.args = args; server.type = 'stdio';
      } else if (server.type === 'remote' || server.type === 'streamable-http') server.type = 'http';
      if (own(server, 'environment')) { server.env = server.environment; delete server.environment; }
      if (own(server, 'disabled')) { if (typeof server.disabled !== 'boolean') reject('disabled : booléen requis.'); server.enabled = !server.disabled; delete server.disabled; }
      next.mcpServers[serverName(name)] = validateServer(server, existing[name]);
    }
    if (Object.keys(next.mcpServers).length > 100) reject('100 serveurs MCP personnalisés au plus.');
    this.commit(next); return this.apply();
  }
  patchTool(name, body) {
    const next = clone(this.state);
    if (!own(TOOL_DEFINITIONS, name)) reject(`Outil intégré inconnu : ${name}`);
    if (body === null) delete next.tools[name]; else next.tools[name] = { ...next.tools[name], ...this.cleanTool(name, body) };
    this.commit(next); return this.view();
  }
}
