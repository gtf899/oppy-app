import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWithin } from './containment.mjs';
import { parseToml } from './toml.mjs';

// What a project (or the user) has already written down for an assistant: instructions
// (AGENTS.md / CLAUDE.md / CLAUDE.local.md / .claude/rules/*.md / opencode.json "instructions"),
// skills (<dir>/<name>/SKILL.md) and slash commands (<dir>/<name>.md).
// The formats are the ones Claude Code and OpenCode share, so existing files work as they are.
//
// Frontmatter (the block between two "---" lines) understands: strings (plain, 'single', "double"),
// numbers, booleans, null, "# comments", inline lists [a, b], block lists ("- a"), one-level maps
// (OpenCode "tools:\n  write: false"), and folded/literal scalars (> and |).
//
// Tool names: Claude Code names (Read, Bash(git:*), WebFetch…) and OpenCode names (read, bash, webfetch…)
// are mapped to OPPY's own (read_file, run_command, web_fetch…) by mapToolNames().

const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', path.join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.local.md')];
// Read only when the project has none of the files above: the same instructions written for Gemini CLI, Copilot, Cursor, Windsurf or Cline.
const FALLBACK_FILES = ['GEMINI.md', path.join('.github', 'copilot-instructions.md'), '.cursorrules', '.windsurfrules', '.clinerules'];
const FALLBACK_RULE_DIRS = ['.cursor/rules', '.windsurf/rules', '.clinerules', '.github/instructions'];
// Instructions of a folder inside the project (or above it, up to the git root): Codex's override first.
const FOLDER_FILES = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md'];
export const PROJECT_SKILL_DIRS = ['.claude/skills', '.agents/skills', '.opencode/skill', '.opencode/skills', '.codex/skills', '.gemini/skills', '.github/skills'];
export const PROJECT_COMMAND_DIRS = ['.claude/commands', '.opencode/command', '.opencode/commands', '.gemini/commands', '.github/prompts', '.cursor/commands'];
export const PROJECT_RULE_DIRS = ['.claude/rules'];
const FILE_LIMIT = 20_000;
const EXPANDED_LIMIT = 40_000;
const SKILL_LIMIT = 30_000;
const IMPORT_DEPTH = 3;
const IMPORT_COUNT = 24;

// ---------------------------------------------------------------- frontmatter

function stripComment(value) {
  let quote = null;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = null; }
    else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(value[i - 1]))) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(value[i - 1]))) return value.slice(0, i).trimEnd();
  }
  return value;
}

function splitTop(text, separator = ',') {
  const parts = []; let depth = 0; let quote = null; let current = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { current += c; if (c === '\\' && quote === '"') current += text[++i] ?? ''; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; current += c; continue; }
    if ('[{('.includes(c)) depth++; else if (']})'.includes(c)) depth = Math.max(0, depth - 1);
    if (c === separator && depth === 0) { parts.push(current); current = ''; } else current += c;
  }
  parts.push(current);
  return parts.map(p => p.trim()).filter(p => p !== '');
}

// True when the first opener is closed by the last character ("[a] [b]" is not one list).
function wrapped(v, open, close) {
  if (!v.startsWith(open) || !v.endsWith(close)) return false;
  let depth = 0; let quote = null;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === open) depth++; else if (c === close && --depth === 0) return i === v.length - 1;
  }
  return false;
}

function scalar(raw) {
  const v = raw.trim();
  if (wrapped(v, '[', ']')) return splitTop(v.slice(1, -1)).map(scalar);
  if (wrapped(v, '{', '}')) {
    const obj = {};
    for (const part of splitTop(v.slice(1, -1))) { const i = part.indexOf(':'); if (i > 0) obj[part.slice(0, i).trim().replace(/^['"]|['"]$/g, '')] = scalar(part.slice(i + 1)); }
    return obj;
  }
  if (v.length >= 2 && v[0] === '"' && v.at(-1) === '"') return v.slice(1, -1).replace(/\\(["\\nt])/g, (_, c) => ({ n: '\n', t: '\t' }[c] ?? c));
  if (v.length >= 2 && v[0] === "'" && v.at(-1) === "'") return v.slice(1, -1).replace(/''/g, "'");
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  if (/^(null|~)$/i.test(v)) return null;
  if (/^-?(\d+|\d*\.\d+)$/.test(v) && v.length < 16) return Number(v);
  return v;
}

export function frontmatter(text) {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {}; const lines = m[1].split(/\r?\n/);
  const indented = i => i < lines.length && /^[ \t]+\S/.test(lines[i]) && !/^[ \t]+#/.test(lines[i]);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(#.*)?$/.test(lines[i])) continue;
    const kv = /^([\w.-]+)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(lines[i]); if (!kv) continue;
    const key = kv[1]; const rest = (kv[2] ?? '').trim();
    if (/^[>|][+-]?$/.test(stripComment(rest))) {
      const parts = []; const literal = rest.startsWith('|');
      while (i + 1 < lines.length && (indented(i + 1) || lines[i + 1].trim() === '')) { i++; parts.push(lines[i].trim()); }
      while (parts.length && !parts.at(-1)) parts.pop();
      meta[key] = literal ? parts.join('\n') : parts.join(' ').replace(/\s+/g, ' ');
      continue;
    }
    const value = stripComment(rest);
    if (value === '') {
      const block = [];
      while (i + 1 < lines.length && (indented(i + 1) || /^-[ \t]/.test(lines[i + 1]) || /^\s*#/.test(lines[i + 1]))) { i++; if (!/^\s*#/.test(lines[i])) block.push(lines[i]); }
      if (!block.length) { meta[key] = ''; continue; }
      if (block.every(l => /^\s*-(\s|$)/.test(l))) { meta[key] = block.map(l => scalar(stripComment(l.replace(/^\s*-\s*/, '')))); continue; }
      if (block.every(l => /^\s*[\w.*/@-]+\s*:/.test(l) || /^\s{2,}/.test(l)) && block.some(l => /^\s*[\w.*/@-]+\s*:\s*\S/.test(l))) {
        const obj = {};
        for (const l of block) { const p = /^\s*([^:\s][^:]*?)\s*:\s*(.*)$/.exec(l); if (p) obj[p[1].replace(/^['"]|['"]$/g, '')] = p[2] === '' ? '' : scalar(stripComment(p[2])); }
        meta[key] = obj; continue;
      }
      meta[key] = block.map(l => l.trim()).join(' '); continue;
    }
    // A plain scalar may continue on the following indented lines (folded).
    if (!/^["'[{]/.test(value)) { const parts = [value]; while (indented(i + 1) && !/^\s*-\s/.test(lines[i + 1])) parts.push(stripComment(lines[++i].trim())); meta[key] = parts.length > 1 ? parts.join(' ') : scalar(value); }
    else meta[key] = scalar(value);
  }
  return { meta, body: m[2] ?? '' };
}

const asText = v => (v === undefined || v === null || typeof v === 'object') ? '' : String(v);

// ---------------------------------------------------------------- tool names

/** Claude Code and OpenCode tool names (lower-case) mapped to OPPY's own tools. */
export const TOOL_ALIASES = {
  read: 'read_file', write: 'write_file', edit: 'edit_file', multiedit: 'edit_file', patch: 'edit_file', notebookedit: 'edit_file',
  bash: 'run_command', shell: 'run_command', grep: 'search_text', glob: 'find_files', ls: 'list_files', list: 'list_files',
  webfetch: 'web_fetch', websearch: 'web_search', task: 'delegate_task', skill: 'load_skill', todowrite: 'update_plan', todoread: 'update_plan',
  bashoutput: 'read_background', killshell: 'stop_background', killbash: 'stop_background',
  // Gemini CLI
  run_shell_command: 'run_command', replace: 'edit_file', search_file_content: 'search_text', list_directory: 'list_files',
  read_many_files: 'read_file', google_web_search: 'web_search', write_todos: 'update_plan',
  // OPPY's own names, so that a rule may be written with them too
  read_file: 'read_file', write_file: 'write_file', edit_file: 'edit_file', run_command: 'run_command', search_text: 'search_text',
  find_files: 'find_files', list_files: 'list_files', web_fetch: 'web_fetch', web_search: 'web_search', delegate_task: 'delegate_task',
};

/** Splits a tool list written as "A, B(x:*)", "A B", or a YAML list; commas inside parentheses are kept. */
export function toolList(value) {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value.flatMap(v => toolList(v));
  if (typeof value === 'object') return Object.entries(value).filter(([, on]) => on !== false).map(([k]) => k);
  const out = []; let depth = 0; let current = '';
  for (const c of String(value)) {
    if (c === '(') depth++; else if (c === ')') depth = Math.max(0, depth - 1);
    if ((c === ',' || /\s/.test(c)) && depth === 0) { if (current) out.push(current); current = ''; } else current += c;
  }
  if (current) out.push(current);
  return out;
}

/** "Bash(git log:*)" -> { name: 'run_command', pattern: 'git log:*' } ; unknown names are kept as written. */
export function normalizeTool(entry) {
  const m = /^([^()\s]+)\s*(?:\((.*)\))?$/.exec(String(entry).trim());
  if (!m) return null;
  const raw = m[1];
  const name = TOOL_ALIASES[raw.toLowerCase()] || (raw.startsWith('mcp__') ? raw : raw.toLowerCase());
  return { name, pattern: m[2] ?? null };
}

/** { tools: [uniqu’OPPY names], patterns: [{ tool, pattern }] } from a frontmatter value. */
export function mapToolNames(value) {
  const tools = []; const patterns = [];
  for (const entry of toolList(value)) {
    const t = normalizeTool(entry); if (!t) continue;
    if (!tools.includes(t.name)) tools.push(t.name);
    if (t.pattern) patterns.push({ tool: t.name, pattern: t.pattern });
  }
  return { tools, patterns };
}

// ---------------------------------------------------------------- files

// Bound I/O as well as the returned text: project files can be arbitrarily large.
const readText = (file, limit) => {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const info = fs.fstatSync(fd); if (!info.isFile()) return null;
    const bytes = Buffer.alloc(Math.min(info.size, limit * 4 + 4));
    let count = 0;
    while (count < bytes.length) { const n = fs.readSync(fd, bytes, count, bytes.length - count, count); if (!n) break; count += n; }
    return bytes.toString('utf8', 0, count).slice(0, limit).replace(/^﻿/, '');
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
};
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const real = p => { try { return fs.realpathSync.native(p); } catch { return null; } };
const within = (root, target) => isWithin(root, target);

/** Real path of `candidate` when it is a file inside one of `roots`, else null. */
function confinedFile(candidate, roots) {
  const target = real(candidate); if (!target) return null;
  let stat; try { stat = fs.statSync(target); } catch { return null; }
  if (!stat.isFile()) return null;
  return roots.some(r => { const rr = real(r); return rr && within(rr, target); }) ? target : null;
}

const TOKEN = /(^|[\s(])@([^\s`'"<>)\]]+)/g;
const trimToken = t => t.replace(/[.,;:!?]+$/, '');

// Replaces @path tokens outside code (fences and `spans`) through `fn(path) -> string | null`.
function replaceTokens(text, fn) {
  let fenced = false;
  return text.split('\n').map(line => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
    if (fenced) return line;
    return line.split(/(`[^`]*`)/).map((part, i) => i % 2 ? part : part.replace(TOKEN, (all, lead, token) => {
      const p = trimToken(token); const tail = token.slice(p.length);
      const out = fn(p); return out === null ? all : lead + out + tail;
    })).join('');
  }).join('\n');
}

function resolveToken(token, baseDir, roots) {
  if (!token || /^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return null;
  const expanded = token.startsWith('~/') ? path.join(os.homedir(), token.slice(2)) : token;
  return confinedFile(path.resolve(baseDir, expanded), roots);
}

/**
 * Inlines "@other.md" imports of an instruction file. Depth 3, confined to `roots`,
 * a file already on the import chain is skipped (cycle), a file already emitted is not repeated.
 */
function expandImports(text, file, roots, state, depth) {
  if (depth >= IMPORT_DEPTH) return text;
  return replaceTokens(text, token => {
    if (state.count >= IMPORT_COUNT) return null;
    const target = resolveToken(token, path.dirname(file), roots); if (!target) return null;
    if (state.chain.includes(target)) return `(import circulaire ignoré : ${token})`;
    if (state.emitted.has(target)) return `(déjà inclus : ${token})`;
    const body = readText(target, FILE_LIMIT); if (body === null || body.includes('\0')) return null;
    state.count++; state.emitted.add(target); state.imports.push(token);
    const chain = state.chain;
    state.chain = [...chain, target];
    const inner = expandImports(body.trim(), target, roots, state, depth + 1);
    state.chain = chain;
    return `\n[Import ${token}]\n${inner}\n`;
  });
}

export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') { if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; } else re += '[^/]*'; }
    else if (c === '?') re += '[^/]'; else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

export function walkFiles(dir, depth, out, limit = 400) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= limit) break;
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0) walkFiles(full, depth - 1, out, limit); else if (e.isFile()) out.push(full);
  }
  return out;
}

// JSONC supports comments and trailing commas, including when a string contains // or /*.
export function parseJSONC(text) {
  let clean = ''; let inString = false; let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]; const next = text[i + 1];
    if (inString) {
      clean += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; clean += c; }
    else if (c === '/' && next === '/') {
      i += 2; while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
      clean += '\n';
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2); if (end < 0) throw new SyntaxError('Commentaire non terminé');
      clean += ' '; i = end + 1;
    } else clean += c;
  }
  let output = ''; inString = false; escaped = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (inString) {
      output += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; output += c; }
    else if (c === ',') {
      let j = i + 1; while (j < clean.length && /\s/.test(clean[j])) j++;
      if (clean[j] !== '}' && clean[j] !== ']') output += c;
    } else output += c;
  }
  return JSON.parse(output);
}

// OpenCode's "instructions": [paths or globs] in opencode.json (remote URLs are ignored).
function opencodeInstructionFiles(folder) {
  const found = [];
  for (const name of ['opencode.json', '.opencode/opencode.json', 'opencode.jsonc']) {
    const file = confinedFile(path.join(folder, name), [folder]);
    const raw = file && readText(file, 200_000); if (!raw) continue;
    let config; try { config = parseJSONC(raw); } catch { continue; }
    for (const entry of Array.isArray(config?.instructions) ? config.instructions : []) {
      if (typeof entry !== 'string' || /^[a-z][a-z0-9+.-]*:\/\//i.test(entry)) continue;
      const pattern = entry.replaceAll('\\', '/').replace(/^\.\//, '');
      if (!/[*?]/.test(pattern)) { found.push(path.resolve(folder, pattern)); continue; }
      const prefix = pattern.split('/').filter((_, i, a) => !/[*?]/.test(a.slice(0, i + 1).join('/'))).join('/');
      const base = path.resolve(folder, prefix);
      const realRoot = real(folder); const realBase = real(base);
      if (!realRoot || !realBase || !within(realRoot, realBase)) continue;
      const regex = globToRegex(pattern);
      for (const f of walkFiles(base, /\*\*/.test(pattern) ? 4 : 0, [])) if (regex.test(path.relative(folder, f).replaceAll('\\', '/'))) found.push(f);
    }
  }
  return found;
}

function ruleFiles(dir) { return isDir(dir) ? walkFiles(dir, 3, []).filter(f => f.toLowerCase().endsWith('.md') || f.toLowerCase().endsWith('.mdc')) : []; }

// Folders from the git root down to the parent of `folder`; [] when `folder` is itself a git root or outside any repository.
function parentFolders(folder) {
  const chain = []; let dir = path.resolve(folder);
  if (fs.existsSync(path.join(dir, '.git'))) return [];
  for (let n = 0; n < 12; n++) {
    const up = path.dirname(dir); if (up === dir) return [];
    dir = up; chain.unshift(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return chain;
  }
  return [];
}

/**
 * Instructions of the sub-folders a tool has just touched, as Claude Code and Codex load them: AGENTS.md / CLAUDE.md
 * of each folder between the project root (excluded) and `relative` (a file or folder of the project). `seen`: real
 * paths already given in this conversation (updated in place). Returns [{ source, text }].
 */
export function nestedInstructions(root, relative, seen = []) {
  const out = []; const base = real(root); if (!base) return out;
  let target = real(path.resolve(root, String(relative || '.')));
  if (!target || !within(base, target)) return out;
  if (!isDir(target)) target = path.dirname(target);
  const dirs = [];
  for (let d = target; d !== base && within(base, d); d = path.dirname(d)) { dirs.unshift(d); if (path.dirname(d) === d) break; }
  for (const dir of dirs) {
    const own = FOLDER_FILES.find(n => n !== 'CLAUDE.md' && fs.existsSync(path.join(dir, n)));
    for (const file of [own, 'CLAUDE.md'].filter(Boolean)) {
      const found = confinedFile(path.join(dir, file), [dir]); if (!found || seen.includes(found)) continue;
      const text = readText(found, FILE_LIMIT); if (!text?.trim()) continue;
      seen.push(found);
      out.push({ source: path.relative(base, found).replaceAll('\\', '/'), text: text.trim() });
    }
  }
  return out;
}

/**
 * Instruction files of a project folder, then the user's own files from the profile.
 * Order: user files, AGENTS.md, CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md, .claude/rules/*.md, opencode.json "instructions".
 * Returns [{ source, text, imports? }]. `options.ruleDirs`: extra rule folders (e.g. the user's ~/.claude/rules).
 */
export function loadInstructions(folder, extraFiles = [], options = {}) {
  const found = []; const seenText = new Set(); const emitted = new Set();
  const take = (file, label, roots, { strip = false, note = '', confined = false } = {}) => {
    const target = confined ? confinedFile(file, roots) : real(file); if (!target || emitted.has(target)) return;
    let text = readText(target, FILE_LIMIT); if (text === null || !text.trim()) return;
    if (strip) text = frontmatter(text).body;
    if (!text.trim()) return;
    emitted.add(target);
    const state = { chain: [target], emitted, count: 0, imports: [] };
    text = expandImports(text.trim(), target, roots, state, 0).trim().slice(0, EXPANDED_LIMIT);
    if (note) text = `${note}\n${text}`;
    if (seenText.has(text)) return; seenText.add(text);
    found.push({ source: label, text, ...(state.imports.length ? { imports: state.imports } : {}) });
  };
  const home = os.homedir();
  for (const file of extraFiles) take(file, path.basename(file) + ' (utilisateur)', [path.dirname(file), home]);
  for (const dir of options.ruleDirs || []) for (const f of ruleFiles(dir)) take(f, `${path.basename(f)} (règle utilisateur)`, [path.dirname(f), home], { strip: true });
  if (!folder) return found;
  const roots = [options.root || folder];
  if (!roots.some(root => { const actual = real(root), local = real(folder); return actual && local && within(actual, local); })) return found;
  // Folders above the project, up to its git root, as Codex and Claude Code read them (general before specific).
  if (options.parents !== false && !options.localOnly) for (const dir of parentFolders(folder)) {
    const label = `${path.relative(folder, dir).replaceAll('\\', '/') || '.'}/`;
    const own = FOLDER_FILES.find(n => n !== 'CLAUDE.md' && fs.existsSync(path.join(dir, n)));
    for (const name of [own, 'CLAUDE.md'].filter(Boolean)) take(path.join(dir, name), `${label}${name} (dossier parent)`, [dir], { confined: true });
  }
  const before = found.length;
  for (const name of INSTRUCTION_FILES) {
    // Codex: AGENTS.override.md replaces AGENTS.md in the same folder.
    const file = name === 'AGENTS.md' && fs.existsSync(path.join(folder, 'AGENTS.override.md')) ? 'AGENTS.override.md' : name;
    take(path.join(folder, file), file.replaceAll('\\', '/'), roots, { confined: true });
  }
  const ownFiles = found.length > before;
  if (options.localOnly) return found;
  for (const dir of PROJECT_RULE_DIRS) for (const f of ruleFiles(path.join(folder, dir))) {
    const target = confinedFile(f, roots); if (!target) continue;
    const { meta } = frontmatter(readText(target, FILE_LIMIT) || '');
    const globs = toolList(meta.paths ?? meta.globs);
    take(f, path.relative(folder, f).replaceAll('\\', '/'), roots, { strip: true, confined: true, note: globs.length ? `[Règle propre à : ${globs.join(', ')}]` : '' });
  }
  if (!ownFiles) {
    for (const name of FALLBACK_FILES) if (!isDir(path.join(folder, name))) take(path.join(folder, name), name.replaceAll('\\', '/'), roots, { confined: true });
    for (const dir of FALLBACK_RULE_DIRS) for (const f of ruleFiles(path.join(folder, dir))) {
      const target = confinedFile(f, roots); if (!target) continue;
      const { meta } = frontmatter(readText(target, FILE_LIMIT) || '');
      // Cursor: alwaysApply / globs; Copilot: applyTo ("**" = everywhere).
      const globs = toolList(meta.globs ?? meta.applyTo ?? meta.paths).filter(g => g !== '**' && g !== '**/*');
      take(f, path.relative(folder, f).replaceAll('\\', '/'), roots, { strip: true, confined: true, note: globs.length && meta.alwaysApply !== true ? `[Règle propre à : ${globs.join(', ')}]` : '' });
    }
  }
  for (const f of opencodeInstructionFiles(folder)) if (confinedFile(f, roots)) take(f, path.relative(folder, f).replaceAll('\\', '/'), roots);
  return found;
}

// ---------------------------------------------------------------- skills

export function findSkills(dirs) {
  const skills = new Map();
  for (const dir of dirs) {
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name, 'SKILL.md');
      const target = confinedFile(file, [path.dirname(file)]); if (!target) continue;
      const text = readText(target, 8000); if (text === null) continue;
      const { meta } = frontmatter(text);
      const name = asText(meta.name || entry.name).trim();
      if (!/^[\w.-]{1,64}$/.test(name) || skills.has(name)) continue;
      const allowed = mapToolNames(meta['allowed-tools'] ?? meta.allowed_tools ?? meta.allowedTools ?? meta.tools);
      const description = [asText(meta.description), asText(meta.when_to_use)].filter(Boolean).join(' ');
      skills.set(name, { name, description: description.slice(0, 400), file, dir: path.dirname(file),
        allowedTools: allowed.tools, allowedPatterns: allowed.patterns,
        ...(meta.model ? { model: asText(meta.model) } : {}),
        ...(meta['disable-model-invocation'] === true ? { disableModelInvocation: true } : {}),
        ...(meta['user-invocable'] === false ? { userInvocable: false } : {}) });
    }
  }
  return [...skills.values()];
}

/** Body of a skill, or one of its files (confined to the skill's folder). */
export function readSkill(skill, file = null) {
  if (file) {
    const target = path.resolve(skill.dir, file);
    if (!isWithin(skill.dir, target)) throw new Error('Ce fichier est hors du skill.');
    let realTarget; try { realTarget = fs.realpathSync.native(target); } catch { throw new Error(`Fichier introuvable dans le skill : ${file}`); }
    const base = fs.realpathSync.native(skill.dir);
    if (!isWithin(base, realTarget)) throw new Error('Ce fichier est hors du skill.');
    const text = readText(realTarget, SKILL_LIMIT); if (text === null) throw new Error(`Fichier illisible : ${file}`);
    return { skill: skill.name, file, content: text };
  }
  const target = confinedFile(skill.file, [skill.dir]);
  if (!target) throw new Error('Le fichier SKILL.md est hors du skill ou introuvable.');
  const text = readText(target, SKILL_LIMIT + 8000);
  if (text === null) throw new Error('Fichier SKILL.md illisible.');
  const { body } = frontmatter(text);
  const files = [];
  const walk = (dir, depth) => {
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= 40) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(full, depth + 1);
      else if (e.isFile() && e.name !== 'SKILL.md') files.push(path.relative(skill.dir, full).replaceAll('\\', '/'));
    }
  };
  walk(skill.dir, 0);
  return { skill: skill.name, content: body.slice(0, SKILL_LIMIT), truncated: body.length > SKILL_LIMIT || undefined,
    folder: skill.dir, files, note: files.length ? 'Autres fichiers : relis-en un avec load_skill { name, file }.' : undefined,
    ...(skill.allowedTools?.length ? { allowedTools: skill.allowedTools } : {}) };
}

// ---------------------------------------------------------------- commands

const hintText = v => Array.isArray(v) ? v.map(x => `[${x}]`).join(' ') : asText(v);

export function findCommands(dirs) {
  const commands = new Map();
  for (const dir of dirs) {
    const walk = (current, prefix, depth) => {
      let entries; try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(current, e.name);
        if (e.isDirectory() && depth < 2) { walk(full, prefix + e.name + ':', depth + 1); continue; }
        const lower = e.name.toLowerCase();
        const kind = lower.endsWith('.prompt.md') ? 'copilot' : lower.endsWith('.md') ? 'md' : lower.endsWith('.toml') ? 'gemini' : null;
        if (!e.isFile() || !kind) continue;
        const name = prefix + e.name.slice(0, -({ copilot: 10, md: 3, gemini: 5 }[kind]));
        if (!/^[\w:.-]{1,64}$/.test(name) || commands.has(name)) continue;
        const text = readText(full, 20_000); if (text === null) continue;
        let meta; let body;
        if (kind === 'gemini') {
          // Gemini CLI: a TOML prompt with {{args}}, @{file} and !{command} (shown, never run).
          let data; try { data = parseToml(text); } catch { continue; }
          if (typeof data.prompt !== 'string' || !data.prompt.trim()) continue;
          meta = { description: data.description };
          body = data.prompt.replace(/\{\{\s*args\s*\}\}/g, '$ARGUMENTS').replace(/@\{([^}\n]+)\}/g, (_, p) => `@${p.trim()}`)
            .replace(/!\{([^}\n]+)\}/g, (_, c) => `\`${c.trim()}\``);
        } else {
          ({ meta, body } = frontmatter(text));
          // Copilot prompt files: ${input:name} or ${input:name:placeholder} take the arguments.
          if (kind === 'copilot') body = body.replace(/\$\{input:[^}]*\}/g, '$ARGUMENTS').replace(/\$\{(?:file|fileBasename|selection|selectedText)\}/g, '');
        }
        const allowed = mapToolNames(meta['allowed-tools'] ?? meta.allowed_tools ?? meta.tools);
        const firstLine = body.trim().split('\n')[0] || '';
        commands.set(name, { name, description: (asText(meta.description) || firstLine).slice(0, 160), body: body.trim(),
          hint: hintText(meta['argument-hint'] ?? meta.argument_hint), allowedTools: allowed.tools, allowedPatterns: allowed.patterns,
          ...(meta.model ? { model: asText(meta.model) } : {}), ...(meta.agent ? { agent: asText(meta.agent) } : {}), file: full });
      }
    };
    if (isDir(dir)) walk(dir, '', 0);
  }
  return [...commands.values()];
}

/** Shell-like split: words, "double" and 'single' quotes group. */
export function splitArgs(text) {
  const out = []; const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g; let m;
  while ((m = re.exec(String(text || '')))) out.push(m[1] !== undefined ? m[1].replace(/\\(["\\])/g, '$1') : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

/** Inlines "@path" references (files, or a folder listing) found in a command body, confined to `folder`. */
export function includeFiles(text, folder, { max = 8, limit = 40_000 } = {}) {
  if (!folder) return text;
  let count = 0;
  return replaceTokens(text, token => {
    if (count >= max || token.startsWith('~')) return null;
    const target = real(path.resolve(folder, token)); const root = real(folder);
    if (!target || !root || !within(root, target)) return null;
    let stat; try { stat = fs.statSync(target); } catch { return null; }
    const shown = path.relative(root, target).replaceAll('\\', '/') || '.';
    if (stat.isDirectory()) {
      count++;
      const names = fs.readdirSync(target, { withFileTypes: true }).slice(0, 100).map(e => e.name + (e.isDirectory() ? '/' : ''));
      return `\n[Dossier ${shown}]\n${names.join('\n')}\n`;
    }
    if (!stat.isFile()) return null;
    const body = readText(target, limit); if (body === null || body.includes('\0')) return null;
    count++;
    return `\n[Fichier ${shown}]\n\`\`\`\n${body}\n\`\`\`\n`;
  });
}

/**
 * Text sent to the model for "/name args": $ARGUMENTS = everything, $1..$9 = quoted words,
 * and "@path" in the body is replaced by the file's content (needs options.folder).
 */
export function expandCommand(command, args, options = {}) {
  const rest = String(args || '').trim();
  const words = splitArgs(rest);
  let text = command.body;
  // Codex prompts: named placeholders ($FILE) filled by FILE=value words.
  const named = Object.fromEntries(words.filter(w => /^[A-Z][A-Z0-9_]*=/.test(w)).map(w => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]));
  const hasNamed = Object.keys(named).some(n => text.includes(`$${n}`));
  text = text.replace(/\$([A-Z][A-Z0-9_]*)\b/g, (all, n) => (n !== 'ARGUMENTS' && n in named ? named[n] : all));
  const has = /\$ARGUMENTS|\$[1-9]/.test(text) || hasNamed;
  text = text.replace(/\$ARGUMENTS/g, () => rest).replace(/\$([1-9])/g, (_, n) => words[Number(n) - 1] ?? '');
  text = includeFiles(text, options.folder);
  if (!has && rest) text += `\n\n${rest}`;
  return text.trim();
}

/** Skill and command folders: the profile's, then the project's own. Project ones win on a name clash. */
export function projectDirs(folder, list) {
  return folder ? list.map(d => path.join(folder, d)) : [];
}
