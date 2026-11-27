import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { normalizeTool, parseJSONC, globToRegex } from './project.mjs';
import { normalizeHooks } from './hooks.mjs';
import { fromExternalMode } from './tool-names.mjs';
import { parseToml } from './toml.mjs';

export { parseToml };

// The settings other harnesses keep next to a project (and in the user's home), read as they are:
//
//   Claude Code   .claude/settings.json, .claude/settings.local.json, ~/.claude/settings.json
//                 { permissions: { allow, deny, ask, defaultMode }, hooks, env }
//   Gemini CLI    .gemini/settings.json, ~/.gemini/settings.json
//                 { hooks, tools: { allowed, exclude }, allowedTools, excludeTools, mcpServers }
//   Codex         .codex/config.toml, ~/.codex/config.toml (CODEX_HOME)
//                 approval_policy, sandbox_mode, [mcp_servers.<name>]
//   Cursor        .cursor/hooks.json, ~/.cursor/hooks.json
//   OpenCode      opencode.json(c), .opencode/opencode.json, ~/.config/opencode/opencode.json
//                 { permission: { edit, bash: { "git push": "ask", "*": "allow" }, webfetch } }
//
// What only restricts (deny and ask rules) applies at once. What gives power — a project's hooks (commands run
// automatically), its allow rules, its default mode, its environment and its MCP servers — applies only once the
// person has approved that project (src/trust.mjs), tied to a fingerprint: editing those files asks again. The
// user's own files in the home folder are read only when the preference « userToolFiles » is on.

const READ_LIMIT = 400_000;

// ---------------------------------------------------------------- permission rules

const FILE_RULE_TOOLS = { read_file: ['read_file'], write_file: ['write_file', 'edit_file'], edit_file: ['edit_file', 'write_file'] };

/**
 * One permission rule written for another harness, in OPPY's terms; null when unusable.
 *   Bash, Bash(npm test), Bash(git log:*), run_shell_command(git)   -> { kind: 'command', pattern }
 *   Read(./.env), Edit(src/**), Write(//abs/path)                  -> { kind: 'path', tools, glob }
 *   WebFetch(domain:example.com)                                     -> { kind: 'fetch', domain }
 *   mcp__server, mcp__server__tool                                   -> { kind: 'mcp', name }
 *   WebSearch, Read, Task…                                           -> { kind: 'tool', tool }
 * `dialect` 'gemini': run_shell_command(git) covers every git command (a prefix), as Gemini CLI reads it.
 */
export function convertRule(raw, dialect = 'claude') {
  const text = String(raw ?? '').trim(); if (!text || text.length > 500) return null;
  const m = /^([^()\s]+)\s*(?:\(([\s\S]*)\))?$/.exec(text); if (!m) return null;
  const tool = m[1]; const inner = m[2] === undefined ? null : m[2].trim();
  if (/^mcp__/i.test(tool)) return { kind: 'mcp', name: tool.replace(/__\*$/, ''), raw: text };
  const name = normalizeTool(tool)?.name; if (!name) return null;
  if (name === 'run_command') {
    if (!inner || inner === '*') return { kind: 'command', pattern: '*', raw: text };
    let pattern = inner.endsWith(':*') ? `${inner.slice(0, -2).trimEnd()} *` : inner;
    if (dialect === 'gemini' && !/[*?]/.test(pattern)) pattern += ' *';
    return { kind: 'command', pattern, raw: text };
  }
  if (name === 'web_fetch' && inner && /^domain:/i.test(inner)) return { kind: 'fetch', domain: inner.slice(7).trim().toLowerCase(), raw: text };
  if (FILE_RULE_TOOLS[name] && inner) return { kind: 'path', tools: FILE_RULE_TOOLS[name], glob: inner, raw: text };
  return { kind: 'tool', tool: name, raw: text };
}

/**
 * True when a path rule's glob covers `file` (absolute). The glob follows Claude Code: "//x" absolute, "~/x" in the
 * home folder, "/x" from the settings file's project, "./x" or "x" from the project; without "/" it matches a file
 * name anywhere ("*.env", ".env").
 */
export function pathRuleMatches(glob, file, { root, home = os.homedir() } = {}) {
  const g = String(glob || '').trim().replaceAll('\\', '/'); if (!g || !file) return false;
  const target = path.resolve(file).replaceAll('\\', '/');
  let base; let pattern;
  if (g.startsWith('//')) { base = ''; pattern = g.slice(1); }
  else if (g.startsWith('~/')) { base = home; pattern = g.slice(2); }
  else if (g.startsWith('/')) { base = root; pattern = g.slice(1); }
  else { base = root; pattern = g.replace(/^\.\//, ''); }
  if (!pattern.includes('/') && base === root) return globToRegex(pattern).test(path.basename(target));
  if (base === '') return globToRegex(pattern.replace(/^\//, '')).test(target.replace(/^\//, ''));
  if (!base) return false;
  const rel = path.relative(base, target).replaceAll('\\', '/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const re = globToRegex(pattern.replace(/\/$/, '/**'));
  return re.test(rel) || globToRegex(`${pattern.replace(/\/$/, '')}/**`).test(rel);
}

const domainMatches = (rule, url) => {
  let host; try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  const d = rule.replace(/^\*\./, '');
  return host === d || host.endsWith(`.${d}`);
};

const OPENCODE_TOOLS = { edit: 'Edit', write: 'Write', bash: 'Bash', webfetch: 'WebFetch', read: 'Read', websearch: 'WebSearch',
  glob: 'Glob', grep: 'Grep', list: 'LS', task: 'Task', skill: 'Skill', todowrite: 'TodoWrite' };

function opencodeRules(permission, add) {
  if (typeof permission === 'string') { for (const t of ['Bash', 'Edit', 'WebFetch']) add(permission, t); return; }
  if (!permission || typeof permission !== 'object') return;
  for (const [key, value] of Object.entries(permission)) {
    const tool = OPENCODE_TOOLS[key.toLowerCase()]; if (!tool) continue;
    if (typeof value === 'string') add(value, tool);
    else if (value && typeof value === 'object') for (const [pattern, v] of Object.entries(value)) add(v, pattern === '*' ? tool : `${tool}(${pattern})`);
  }
}

// ---------------------------------------------------------------- reading the files

function readFile(file) {
  try { const s = fs.statSync(file); if (!s.isFile() || s.size > READ_LIMIT) return null; return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; }
}

function readJson(file, errors) {
  const text = readFile(file); if (text === null) return null;
  try { return parseJSONC(text); } catch (e) { errors.push(`${file} : ${e.message}`); return null; }
}

function readToml(file, errors) {
  const text = readFile(file); if (text === null) return null;
  try { return parseToml(text); } catch (e) { errors.push(`${file} : ${e.message}`); return null; }
}

/** Folders of the user's own files for the other harnesses (read only when the preference is on). */
export function userToolPaths(home = os.homedir(), env = process.env) {
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const opencode = path.join(xdg, 'opencode');
  const codexAgents = fs.existsSync(path.join(codex, 'AGENTS.override.md')) ? path.join(codex, 'AGENTS.override.md') : path.join(codex, 'AGENTS.md');
  return {
    instructions: [path.join(home, '.claude', 'CLAUDE.md'), codexAgents, path.join(opencode, 'AGENTS.md'), path.join(home, '.gemini', 'GEMINI.md')],
    rules: [path.join(home, '.claude', 'rules')],
    skills: [path.join(home, '.claude', 'skills'), path.join(home, '.agents', 'skills'), path.join(codex, 'skills'),
      path.join(opencode, 'skill'), path.join(opencode, 'skills'), path.join(home, '.gemini', 'skills')],
    commands: [path.join(home, '.claude', 'commands'), path.join(codex, 'prompts'), path.join(opencode, 'command'),
      path.join(opencode, 'commands'), path.join(home, '.gemini', 'commands')],
    agents: [path.join(home, '.claude', 'agents'), path.join(opencode, 'agent'), path.join(opencode, 'agents'), path.join(home, '.gemini', 'agents')],
    settings: {
      claude: [path.join(home, '.claude', 'settings.json')],
      gemini: [path.join(home, '.gemini', 'settings.json')],
      codex: [path.join(codex, 'config.toml')],
      cursor: [path.join(home, '.cursor', 'hooks.json')],
      opencode: [path.join(opencode, 'opencode.json'), path.join(opencode, 'opencode.jsonc')],
    },
    mcp: [
      { file: path.join(home, '.claude.json'), kind: 'json' }, { file: path.join(home, '.gemini', 'settings.json'), kind: 'json' },
      { file: path.join(home, '.cursor', 'mcp.json'), kind: 'json' }, { file: path.join(codex, 'config.toml'), kind: 'toml' },
      { file: path.join(opencode, 'opencode.json'), kind: 'json' }, { file: path.join(opencode, 'opencode.jsonc'), kind: 'json' },
    ],
  };
}

/** Settings files of a project, by harness. Earlier files win (local before shared). */
export function projectSettingsPaths(folder) {
  const at = (...p) => path.join(folder, ...p);
  return {
    claude: [at('.claude', 'settings.local.json'), at('.claude', 'settings.json')],
    gemini: [at('.gemini', 'settings.json')],
    codex: [at('.codex', 'config.toml')],
    cursor: [at('.cursor', 'hooks.json')],
    opencode: [at('opencode.json'), at('opencode.jsonc'), at('.opencode', 'opencode.json')],
  };
}

function readSettings(paths, scope, out) {
  const label = file => (scope === 'project' && out.folder ? path.relative(out.folder, file).replaceAll('\\', '/') : file.replace(os.homedir(), '~').replaceAll('\\', '/'));
  const addRule = (list, raw, file, dialect) => {
    const rule = convertRule(raw, dialect); if (!rule) return;
    out.rules[list].push({ ...rule, source: label(file), scope });
  };
  const setMode = (value, file) => {
    const mode = fromExternalMode(value);
    if (mode && !out.defaultMode.some(m => m.scope === scope)) out.defaultMode.push({ mode, source: label(file), scope, raw: String(value) });
  };
  for (const file of paths.claude) {
    const data = readJson(file, out.errors); if (!data) continue;
    out.files.push({ file, scope, kind: 'claude' });
    const perms = data.permissions && typeof data.permissions === 'object' ? data.permissions : {};
    for (const list of ['allow', 'deny', 'ask']) for (const raw of Array.isArray(perms[list]) ? perms[list] : []) addRule(list, raw, file, 'claude');
    if (perms.defaultMode) setMode(perms.defaultMode, file);
    out.hooks.push(...normalizeHooks(data.hooks && typeof data.hooks === 'object' ? { hooks: data.hooks } : {}, { source: label(file), scope }));
    if (data.env && typeof data.env === 'object' && !Array.isArray(data.env)) {
      for (const [k, v] of Object.entries(data.env)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && (typeof v === 'string' || typeof v === 'number') && !(k in out.env[scope])) out.env[scope][k] = String(v);
    }
  }
  for (const file of paths.gemini) {
    const data = readJson(file, out.errors); if (!data) continue;
    out.files.push({ file, scope, kind: 'gemini' });
    const tools = data.tools && typeof data.tools === 'object' ? data.tools : {};
    for (const raw of [...(Array.isArray(tools.allowed) ? tools.allowed : []), ...(Array.isArray(data.allowedTools) ? data.allowedTools : [])]) addRule('allow', raw, file, 'gemini');
    for (const raw of [...(Array.isArray(tools.exclude) ? tools.exclude : []), ...(Array.isArray(data.excludeTools) ? data.excludeTools : [])]) addRule('deny', raw, file, 'gemini');
    const mode = data.general?.defaultApprovalMode ?? data.defaultApprovalMode; if (mode) setMode(mode, file);
    out.hooks.push(...normalizeHooks(data.hooks && typeof data.hooks === 'object' ? { hooks: data.hooks } : {}, { source: label(file), scope }));
  }
  for (const file of paths.codex) {
    const data = readToml(file, out.errors); if (!data) continue;
    out.files.push({ file, scope, kind: 'codex' });
    if (data.sandbox_mode === 'read-only') setMode('read-only', file);
    else if (data.approval_policy) setMode(data.approval_policy, file);
  }
  for (const file of paths.cursor) {
    const data = readJson(file, out.errors); if (!data) continue;
    out.files.push({ file, scope, kind: 'cursor' });
    out.hooks.push(...normalizeHooks(data, { source: label(file), scope }));
  }
  for (const file of paths.opencode) {
    const data = readJson(file, out.errors); if (!data || data.permission === undefined) continue;
    out.files.push({ file, scope, kind: 'opencode' });
    opencodeRules(data.permission, (value, rule) => { if (['allow', 'deny', 'ask'].includes(value)) addRule(value, rule, file, 'claude'); });
  }
}

/**
 * Everything the other harnesses' settings say for this project (and, with userFiles, for this user):
 * { files, errors, hooks, rules: { allow, deny, ask }, defaultMode: [{ mode, source, scope }], env: { user, project },
 *   powers: { hooks, allow, env, mode }, fingerprint }. `fingerprint` covers what needs approval; null when there is none.
 * `mcpFingerprint`: the project's MCP servers (src/mcp.mjs), included in the same approval.
 */
export function loadToolSettings(folder, { home = os.homedir(), env = process.env, userFiles = false, mcpServers = null } = {}) {
  const out = { folder, files: [], errors: [], hooks: [], rules: { allow: [], deny: [], ask: [] }, defaultMode: [], env: { user: {}, project: {} } };
  if (folder) readSettings(projectSettingsPaths(folder), 'project', out);
  if (userFiles) readSettings(userToolPaths(home, env).settings, 'user', out);
  const project = x => x.scope === 'project';
  const projectMcp = mcpServers && Object.keys(mcpServers).length ? mcpServers : null;
  const powers = {
    hooks: out.hooks.filter(project).length, allow: out.rules.allow.filter(project).length,
    env: Object.keys(out.env.project).length, mode: out.defaultMode.some(project) ? 1 : 0, mcp: projectMcp ? Object.keys(projectMcp).length : 0,
  };
  const material = {
    hooks: out.hooks.filter(project).map(h => [h.event, h.match, h.command, h.timeoutMs]),
    allow: out.rules.allow.filter(project).map(r => r.raw), env: out.env.project,
    mode: out.defaultMode.filter(project).map(m => m.mode), mcp: projectMcp,
  };
  const any = Object.values(powers).some(Boolean);
  out.powers = powers;
  out.fingerprint = folder && any ? createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 24) : null;
  return out;
}

/**
 * The rules in force for a conversation: user rules always; the project's restrictions always; the project's
 * powers only when `trusted`. Returns { hooks, allow, deny, ask, mode, env, trusted, pending }.
 */
export function effectivePolicy(settings, trusted) {
  const take = x => x.scope !== 'project' || trusted;
  const s = settings || { hooks: [], rules: { allow: [], deny: [], ask: [] }, defaultMode: [], env: { user: {}, project: {} }, fingerprint: null };
  const mode = (trusted ? s.defaultMode.find(m => m.scope === 'project') : null) || s.defaultMode.find(m => m.scope === 'user') || null;
  return {
    hooks: s.hooks.filter(take),
    allow: s.rules.allow.filter(take), deny: s.rules.deny, ask: s.rules.ask,
    mode: mode?.mode || null,
    env: { ...s.env.user, ...(trusted ? s.env.project : {}) },
    trusted: Boolean(trusted), pending: Boolean(s.fingerprint && !trusted), fingerprint: s.fingerprint,
  };
}

/** Command patterns of a list of rules (for checkCommand). */
export const commandPatterns = rules => (rules || []).filter(r => r.kind === 'command').map(r => r.pattern);

/**
 * The verdict of the rules on a non-command call: 'deny', 'ask', 'allow' or null (no rule).
 * `call`: { tool, file (absolute), url, mcp (function name) }. Deny wins, then ask, then allow.
 */
export function ruleVerdict(policy, call, { root, home } = {}) {
  const hits = rule => {
    if (rule.kind === 'tool') return rule.tool === call.tool;
    if (rule.kind === 'path') return rule.tools.includes(call.tool) && Boolean(call.file) && pathRuleMatches(rule.glob, call.file, { root, home });
    if (rule.kind === 'fetch') return call.tool === 'web_fetch' && Boolean(call.url) && domainMatches(rule.domain, call.url);
    if (rule.kind === 'mcp') return Boolean(call.mcp) && (call.mcp === rule.name || call.mcp.startsWith(`${rule.name}__`));
    return false;
  };
  for (const list of ['deny', 'ask', 'allow']) {
    const rule = (policy?.[list] || []).find(hits);
    if (rule) return { decision: list, rule };
  }
  return null;
}

/** MCP servers declared in the user's own files of other harnesses (Claude Code ~/.claude.json, Gemini, Cursor, Codex, OpenCode). */
export function userMcpServers(home = os.homedir(), env = process.env) {
  const servers = {}; const errors = [];
  for (const { file, kind } of userToolPaths(home, env).mcp) {
    const data = kind === 'toml' ? readToml(file, errors) : readJson(file, errors); if (!data) continue;
    const block = data.mcpServers ?? data.mcp_servers ?? data.mcp ?? data.servers;
    if (!block || typeof block !== 'object') continue;
    for (const [name, raw] of Object.entries(block)) if (!(name in servers) && raw && typeof raw === 'object') servers[name] = raw;
  }
  return { servers, errors };
}
