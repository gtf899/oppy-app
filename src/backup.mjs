// Full backup and restore of OPPY's own data: conversations, profiles, recent folders, preferences, disabled tools.
// Attached images live in data/attachments and are not part of the file (the backup says so).
// A backup file is untrusted input: whatever it contains is validated before it can reach the store.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { USER_LEVELS } from './store.mjs';
import { systemRoots } from './system.mjs';
import { isWithin } from './containment.mjs';

export const BACKUP_FORMAT = 'atelier-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const MAX_USERS = 20;
const ID = /^[a-f0-9-]{36}$/;
// A system message is never stored with a conversation (it is rebuilt for each request): one in a file would be an injection.
const ROLES = ['user', 'assistant', 'tool'];
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const low = p => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const within = (child, parent) => isWithin(parent, child);

export function buildBackup({ store, prefs, appVersion, now = Date.now() }) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, appVersion, exported: now,
    counts: { sessions: store.state.sessions.length, users: store.state.users.length, folders: store.state.folders.length },
    includes: { attachments: false },
    notes: ['Les images jointes (dossier data/attachments) ne sont pas incluses : une conversation restaurée garde le texte, pas les images.'],
    data: { sessions: store.state.sessions, users: store.state.users, folders: store.state.folders, mcpDisabled: store.state.mcpDisabled || [], prefs: prefs ? prefs.get() : null },
  };
}

/**
 * Decides whether a folder named by a backup may come back: null when fine, otherwise the reason it is refused.
 * Private folders and OPPY's own data are refused by their path alone, so a folder that does not exist yet cannot slip through;
 * a folder that simply no longer exists is kept (it is checked again, and refused, when it is used).
 */
export function folderGuard({ privateFolders = [], dataDir, check, system = systemRoots(), home = process.env.USERPROFILE || process.env.HOME || '' }) {
  const roots = [...privateFolders, dataDir].filter(Boolean).map(low);
  const forbidden = system.filter(Boolean).map(low);
  return value => {
    if (typeof value !== 'string' || !path.isAbsolute(value)) return 'chemin invalide';
    const p = low(value);
    if (roots.some(r => within(p, r) || within(r, p))) return 'dossier privé';
    // Also by path alone: a system folder that does not exist would otherwise be created by the workspace on first use.
    if (forbidden.some(r => within(p, r))) return 'dossier système';
    if (path.dirname(p) === p || (home && p === low(home))) return 'dossier trop large';
    try { check?.(value); return null; } catch (e) { return /n’existe pas/.test(e.message) ? null : e.message; }
  };
}

const interruptedResult = id => ({ role: 'tool', tool_call_id: id, content: '{"error":"Action interrompue : résultat inconnu. Elle a pu avoir des effets ; vérifie leur état avant de la relancer."}', at: Date.now() });

// One conversation of the file, cleaned; null when it cannot be one.
function cleanSession(s, stats) {
  if (!isObject(s) || !ID.test(String(s.id)) || !['chat', 'work'].includes(s.mode) || !Array.isArray(s.messages)) return null;
  const copy = structuredClone(s);
  copy.title = String(copy.title || 'Conversation restaurée').slice(0, 120);
  const messages = copy.messages.filter(m => isObject(m) && ROLES.includes(m.role) && (m.role !== 'tool' || typeof m.tool_call_id === 'string'));
  for (const m of messages) {
    // Text only reaches the page: a part list becomes its text, anything else is emptied; the other fields keep their expected types.
    if (Array.isArray(m.content)) m.content = m.content.map(x => (isObject(x) && typeof x.text === 'string' ? x.text : '')).join(' ');
    else if (typeof m.content !== 'string') m.content = m.content == null ? '' : String(isObject(m.content) ? '' : m.content);
    for (const key of ['shown', 'reasoning']) if (m[key] !== undefined && typeof m[key] !== 'string') delete m[key];
    if (m.tool_calls !== undefined && (m.role !== 'assistant' || !Array.isArray(m.tool_calls))) delete m.tool_calls;
    // Image files are not in a backup, and a file name from a backup is not to be trusted: only text attachments come back.
    if (m.attachments !== undefined) m.attachments = Array.isArray(m.attachments) ? m.attachments.filter(a => isObject(a) && a.kind === 'text' && typeof a.text === 'string' && typeof a.name === 'string') : undefined;
    if (m.attachments === undefined) delete m.attachments;
  }
  stats.droppedMessages += copy.messages.length - messages.length;
  // Each result must immediately follow its own assistant call batch. A
  // result from a later batch cannot repair an earlier interrupted batch.
  const repairedMessages = []; const seenCalls = new Set();
  let repaired = false;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'tool') { stats.droppedMessages++; continue; }
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) { repairedMessages.push(m); continue; }
    m.tool_calls = m.tool_calls.filter(c => {
      if (!isObject(c) || typeof c.id !== 'string' || !c.id || seenCalls.has(c.id) || !isObject(c.function) || typeof c.function.name !== 'string' || !c.function.name) return false;
      seenCalls.add(c.id); return true;
    });
    const expected = new Set(m.tool_calls.map(c => c.id)); const answered = new Set();
    if (!m.tool_calls.length) delete m.tool_calls;
    repairedMessages.push(m);
    while (i + 1 < messages.length && messages[i + 1].role === 'tool') {
      const result = messages[++i];
      if (!expected.has(result.tool_call_id) || answered.has(result.tool_call_id)) { stats.droppedMessages++; continue; }
      answered.add(result.tool_call_id); repairedMessages.push(result);
    }
    for (const id of expected) if (!answered.has(id)) { repairedMessages.push(interruptedResult(id)); repaired = true; }
  }
  copy.messages = repairedMessages;
  // Waiting entries are user text too. A backup carries no image files and
  // must not introduce unvalidated attachment paths through the new queue.
  if (Array.isArray(copy.pending)) {
    const ids = new Set();
    copy.pending = copy.pending.filter(item => isObject(item) && ID.test(String(item.id)) && !ids.has(item.id) &&
      typeof item.text === 'string' && item.text.trim() && item.text.length <= 24_000 && (ids.add(item.id), true)).slice(0, 10).map(item => {
      let remaining = 200_000;
      const attachments = (Array.isArray(item.attachments) ? item.attachments : []).filter(a => isObject(a) && a.kind === 'text' && typeof a.name === 'string' && typeof a.text === 'string').slice(0, 8)
        .map(a => { const text = a.text.slice(0, remaining); remaining -= text.length; return { kind: 'text', name: a.name.slice(0, 120), text }; });
      return { id: item.id, text: item.text.trim(), attachments, includeLife: item.includeLife !== false, later: true, at: Number.isFinite(item.at) ? item.at : Date.now() };
    });
    copy.pendingVersion = 0;
  } else { delete copy.pending; delete copy.pendingVersion; }
  copy.events = (Array.isArray(copy.events) ? copy.events : []).filter(e => isObject(e) && typeof e.type === 'string');
  if (copy.status === 'running' || repaired) {
    copy.status = 'interrupted';
    copy.events.push({ type: 'interrupted', text: 'Ce travail était interrompu au moment de la sauvegarde.', at: Date.now() });
  }
  // File versions are not in a backup, so an undo could not work; and nothing imported may carry an approval.
  for (const e of copy.events) delete e.undo;
  delete copy.autoApprove; delete copy.allowPatterns;
  // Explicit, so that nothing inherits this installation's default: only the read-only plan mode is kept.
  copy.permission = copy.permission === 'plan' ? 'plan' : 'ask';
  return copy;
}

// Accepts the full backup and the older /api/export file ({ version, exported, users, sessions }).
export function readBackup(input, { guard = null } = {}) {
  if (!isObject(input)) throw fail('Ce fichier n’est pas une sauvegarde OPPY.');
  const legacy = input.format === undefined;
  if (!legacy && input.format !== BACKUP_FORMAT) throw fail('Ce fichier n’est pas une sauvegarde OPPY.');
  if (!legacy && input.version !== BACKUP_VERSION) throw fail(`Version de sauvegarde inconnue (${input.version}) : mets OPPY à jour.`);
  const data = legacy ? input : input.data;
  if (!isObject(data) || !Array.isArray(data.sessions)) throw fail('La sauvegarde ne contient pas de conversations lisibles.');
  const stats = { invalid: 0, duplicates: 0, droppedMessages: 0 };
  const byId = new Map(); const refused = [];
  for (const raw of data.sessions) {
    const s = cleanSession(raw, stats);
    if (!s) { stats.invalid++; continue; }
    const reason = s.mode === 'work' && s.folder != null && s.folder !== '' ? guard?.(s.folder) ?? null : null;
    if (reason) { refused.push({ title: s.title, reason }); continue; }
    if (s.mode === 'work' && !s.folder) s.folder = null;
    if (byId.has(s.id)) { stats.duplicates++; if ((Number(s.updated) || 0) <= (Number(byId.get(s.id).updated) || 0)) continue; }
    byId.set(s.id, s);
  }
  const ids = new Set(); const names = new Set(); const users = [];
  for (const u of Array.isArray(data.users) ? data.users : []) {
    if (!(isObject(u) && ID.test(String(u.id)) && typeof u.name === 'string' && u.name.trim() && USER_LEVELS.includes(u.level))) { stats.invalid++; continue; }
    const name = u.name.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (ids.has(u.id) || names.has(name.toLowerCase())) { stats.duplicates++; continue; }
    ids.add(u.id); names.add(name.toLowerCase());
    users.push({ id: u.id, name, level: u.level, created: Number(u.created) || Date.now() });
  }
  const seen = new Set(); let foldersRefused = 0; const folders = [];
  for (const f of Array.isArray(data.folders) ? data.folders : []) {
    if (typeof f !== 'string' || !f.trim() || seen.has(f.toLowerCase())) continue;
    seen.add(f.toLowerCase());
    if (guard?.(f)) { foldersRefused++; continue; }
    folders.push(f);
  }
  const mcpDisabled = [...new Set((Array.isArray(data.mcpDisabled) ? data.mcpDisabled : []).filter(n => typeof n === 'string'))].slice(0, 100);
  // Settings never carry an execution authorisation across: allowed commands and automatic approval stay as they are here.
  const prefs = isObject(data.prefs) ? { ...data.prefs } : null;
  if (prefs) { delete prefs.allow; if (prefs.permission === 'auto') prefs.permission = 'ask'; }
  return { legacy, exported: Number(input.exported) || null, sessions: [...byId.values()], refused, users, folders: folders.slice(0, 12), foldersRefused, mcpDisabled, prefs, ...stats };
}

/**
 * Applies a backup. mode 'merge' (default) only adds what is missing and never changes what exists or the settings;
 * mode 'replace' swaps everything after writing a safety copy, and refuses while a conversation is working.
 * dryRun reports the same numbers without writing anything. `guard` (see folderGuard) vets every folder the file names.
 */
export async function restore({ store, prefs, mcp = null, dataDir, appVersion, active = 0, guard = null, now = Date.now() }, input, { mode = 'merge', dryRun = false } = {}) {
  if (!['merge', 'replace'].includes(mode)) throw fail('Mode inconnu : « merge » (ajouter ce qui manque) ou « replace » (tout remplacer).');
  const backup = readBackup(input, { guard });
  const state = store.state;
  const report = { ok: true, mode, dryRun, applied: false, source: { legacy: backup.legacy, exported: backup.exported, appVersion: input.appVersion || null },
    invalid: backup.invalid, duplicates: backup.duplicates, droppedMessages: backup.droppedMessages,
    sessions: { added: 0, skipped: 0, removed: 0, refused: backup.refused.length, refusedList: backup.refused.slice(0, 5) },
    users: { added: 0, skipped: 0, removed: 0 }, folders: 0, foldersRefused: backup.foldersRefused, prefsReplaced: false, safetyCopy: null };
  if (mode === 'replace' && backup.users.length && !backup.users.some(u => u.level === 'owner')) throw fail('La sauvegarde n’a aucun propriétaire : elle te bloquerait l’accès. Choisis « ajouter ce qui manque ».');
  if (mode === 'replace' && active > 0 && !dryRun) throw fail('Un travail est en cours : attends sa fin ou arrête-le avant de tout remplacer.', 409);

  if (mode === 'merge') {
    const known = new Set(state.sessions.map(s => s.id));
    const added = backup.sessions.filter(s => !known.has(s.id));
    report.sessions.added = added.length; report.sessions.skipped = backup.sessions.length - added.length;
    const names = new Set(state.users.map(u => u.name.toLowerCase())); const ids = new Set(state.users.map(u => u.id));
    const newUsers = backup.users.filter(u => !ids.has(u.id) && !names.has(u.name.toLowerCase())).slice(0, Math.max(0, MAX_USERS - state.users.length));
    report.users.added = newUsers.length; report.users.skipped = backup.users.length - newUsers.length;
    const folders = backup.folders.filter(f => !state.folders.some(x => x.toLowerCase() === f.toLowerCase()));
    report.folders = Math.min(folders.length, Math.max(0, 12 - state.folders.length));
    if (dryRun) return report;
    state.sessions.push(...added); state.users.push(...newUsers);
    state.folders = [...state.folders, ...folders].slice(0, 12);
    // Which tools are switched off is a setting: a merge leaves it alone (only a full replacement brings it back).
  } else {
    const users = backup.users.slice(0, MAX_USERS);
    report.sessions.added = backup.sessions.length; report.sessions.removed = state.sessions.length;
    report.users.added = users.length; report.users.skipped = backup.users.length - users.length; report.users.removed = state.users.length;
    report.folders = backup.folders.length; report.prefsReplaced = Boolean(backup.prefs && prefs);
    if (dryRun) return report;
    // Keep the snapshot and replacement in the same event-loop turn: a new
    // conversation must not start between the busy check and replacement.
    // Exclusive unique names also preserve every prior safety copy.
    const dir = path.join(dataDir, 'sauvegardes'); fs.mkdirSync(dir, { recursive: true });
    const name = `avant-restauration-${new Date(now).toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`;
    fs.writeFileSync(path.join(dir, name), JSON.stringify(buildBackup({ store, prefs, appVersion, now }), null, 2), { mode: 0o600, flag: 'wx' });
    report.safetyCopy = path.join('sauvegardes', name);
    state.sessions = backup.sessions; state.users = users; state.folders = backup.folders; state.mcpDisabled = backup.mcpDisabled;
    if (backup.prefs && prefs) { try { prefs.patch(backup.prefs); } catch { report.prefsReplaced = false; } }
  }
  store.save(); if (mode === 'replace') mcp?.setDisabled(state.mcpDisabled || []);
  report.applied = true;
  return report;
}
