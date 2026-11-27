import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isLineId } from './call.mjs';

export const USER_LEVELS = ['owner', 'work', 'chat', 'read'];

// Complete each interrupted tool batch immediately after its existing results. Appending
// missing results at the end can leave an invalid transcript when later messages exist.
function repairToolCalls(messages) {
  const repaired = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]; repaired.push(message);
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls) || !message.tool_calls.length) continue;
    const answered = new Set();
    while (i + 1 < messages.length && messages[i + 1].role === 'tool') {
      const result = messages[++i]; repaired.push(result); answered.add(result.tool_call_id);
    }
    for (const call of message.tool_calls) if (call?.id && !answered.has(call.id)) {
      repaired.push({ role: 'tool', tool_call_id: call.id, content: '{"error":"Serveur arrêté avant la fin de cette action : résultat inconnu. Elle a pu avoir des effets ; vérifie leur état avant de la relancer."}', at: Date.now() });
      answered.add(call.id);
    }
  }
  return repaired;
}

export class Store {
  constructor(directory) {
    fs.mkdirSync(directory, { recursive: true });
    this.file = path.join(directory, 'atelier.json');
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { version: 1, sessions: [] };
    if (this.state.version !== 1 || !Array.isArray(this.state.sessions)) throw new Error('Format de données OPPY inconnu.');
    if (!Array.isArray(this.state.folders)) this.state.folders = [];
    if (!Array.isArray(this.state.users)) this.state.users = [];
    // An interrupted process cannot still own a running task.
    for (const s of this.state.sessions) {
      if (s.status === 'running') {
        s.status = 'interrupted';
        s.events.push({ type: 'interrupted', text: 'Le serveur a été arrêté pendant ce travail.', at: Date.now() });
        s.messages = repairToolCalls(s.messages);
      }
    }
    this.save();
  }
  save() {
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
  list() {
    // `preview`: the start of the last thing the person wrote, so two conversations with alike titles can be told apart.
    // Commands (« /resume », « !ls », « # note ») and hidden messages (a call's pick-up) are not what the conversation is about: the preview skips them.
    const previewOf = messages => {
      const m = messages.findLast(x => x.role === 'user' && !x.synthetic && !x.local && !x.quiet && typeof (x.shown ?? x.content) === 'string' && !/^[\/!#]/.test(String(x.shown ?? x.content).trim()));
      return m ? String(m.shown ?? m.content).replace(/\s+/g, ' ').trim().slice(0, 90) : '';
    };
    // A défi's attempts (src/challenges.mjs) live in the défi's view; only the winning one joins the list.
    return this.state.sessions.filter(s => !s.challenge || s.challenge.won).map(({ messages, events, verification: _verification, pending, ...s }) => ({ ...s, ...(pending?.length ? { pendingCount: pending.length } : {}), messageCount: messages.filter(m => m.role === 'user').length, preview: previewOf(messages) }))
      .sort((a, b) => b.updated - a.updated);
  }
  // Ephemeral conversations live in memory only: never saved, listed, searched, exported or journaled.
  ephemeral = [];
  get(id) { return this.state.sessions.find(s => s.id === id) || this.ephemeral.find(s => s.id === id); }
  // A voice call (src/call.mjs) is always an ephemeral conversation: nothing said on the phone is written to disk.
  create(mode = 'chat', folder = null, { ephemeral = false, call = null } = {}) {
    if (!['chat', 'work'].includes(mode)) throw new Error('Mode inconnu.');
    if (call && !isLineId(call)) throw new Error('Type d’appel inconnu.');
    if (call) ephemeral = true;
    if (ephemeral && mode !== 'chat') throw new Error('Seule une discussion peut être éphémère.');
    const s = { id: randomUUID(), title: call ? 'Appel' : mode === 'work' ? 'Nouveau travail' : 'Nouvelle conversation', mode, folder: mode === 'work' ? folder : null,
      created: Date.now(), updated: Date.now(), status: 'idle', messages: [], events: [], ...(ephemeral ? { ephemeral: true } : {}), ...(call ? { call } : {}) };
    if (ephemeral) { this.ephemeral.push(s); return s; }
    this.state.sessions.push(s);
    if (s.folder) this.remember(s.folder); else this.save();
    return s;
  }
  // A copy of a conversation to explore another direction, keeping the original untouched.
  duplicate(id) {
    const from = this.get(id); if (!from) throw new Error('Conversation introuvable.');
    const copy = structuredClone(from);
    delete copy.pending;
    Object.assign(copy, { id: randomUUID(), title: `${from.title} (copie)`.slice(0, 120), created: Date.now(), updated: Date.now(), status: 'idle', pinned: false, archived: false });
    if (from.status === 'running') copy.messages = repairToolCalls(copy.messages);
    for (const e of copy.events || []) delete e.undone;
    if (copy.ephemeral) { this.ephemeral.push(copy); return copy; }
    this.state.sessions.push(copy); this.save(); return copy;
  }
  // Profiles of the people who use this OPPY. The level is what the profile may do once access from other devices is in use.
  addUser(name, level = 'chat') {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) throw new Error('Un nom est requis.');
    if (!USER_LEVELS.includes(level)) throw new Error('Niveau inconnu.');
    if (this.state.users.length >= 20) throw new Error('20 utilisateurs au plus.');
    if (this.state.users.some(u => u.name.toLowerCase() === name.toLowerCase())) throw new Error('Ce nom existe déjà.');
    const user = { id: randomUUID(), name, level, created: Date.now() };
    this.state.users.push(user); this.save(); return user;
  }
  updateUser(id, { name, level }) {
    const user = this.state.users.find(u => u.id === id); if (!user) throw new Error('Utilisateur introuvable.');
    if (level !== undefined) { if (!USER_LEVELS.includes(level)) throw new Error('Niveau inconnu.'); if (user.level === 'owner' && level !== 'owner' && this.state.users.filter(u => u.level === 'owner').length === 1) throw new Error('Il faut au moins un propriétaire.'); user.level = level; }
    if (name !== undefined) { const n = String(name).replace(/\s+/g, ' ').trim().slice(0, 40); if (!n) throw new Error('Un nom est requis.'); user.name = n; }
    this.save(); return user;
  }
  removeUser(id) {
    const user = this.state.users.find(u => u.id === id); if (!user) throw new Error('Utilisateur introuvable.');
    if (user.level === 'owner' && this.state.users.filter(u => u.level === 'owner').length === 1) throw new Error('Il faut au moins un propriétaire.');
    this.state.users = this.state.users.filter(u => u.id !== id); this.save();
  }
  // Recent errors and interruptions across conversations, newest first.
  journal(limit = 30) {
    const out = [];
    for (const s of this.state.sessions) for (const e of s.events || []) if (['error', 'interrupted', 'undo', 'compact'].includes(e.type)) out.push({ at: e.at, type: e.type, text: e.text, session: s.id, title: s.title });
    return out.sort((a, b) => b.at - a.at).slice(0, limit);
  }
  // Recent project folders, most recent first.
  remember(folder) {
    this.state.folders = [folder, ...this.state.folders.filter(f => f.toLowerCase() !== folder.toLowerCase())].slice(0, 12);
    this.save();
  }
  forget(folder) { this.state.folders = this.state.folders.filter(f => f.toLowerCase() !== String(folder).toLowerCase()); this.save(); }
  // Conversations whose title or text contains every word of the query, with a short excerpt.
  search(query) {
    const fold = t => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const words = fold(query).split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return [];
    const found = [];
    for (const s of this.state.sessions) {
      const texts = [s.title, ...s.messages.filter(m => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string').map(m => m.content)];
      const all = fold(texts.join('\n'));
      if (!words.every(w => all.includes(w))) continue;
      // Excerpts read as text: Markdown marks are dropped.
      const plain = t => t.replace(/```[\w-]*|[*_`#>|~]|^\s*[-+]\s+(\[[ xX]\]\s*)?|\[([^\]]*)\]\([^)]*\)/gm, (m, _t, label) => label ?? '');
      const hit = plain(texts.find(t => fold(t).includes(words[0])) || s.title);
      const i = Math.max(0, fold(hit).indexOf(words[0]) - 40);
      found.push({ id: s.id, title: s.title, mode: s.mode, updated: s.updated, excerpt: (i ? '…' : '') + hit.slice(i, i + 140).replace(/\s+/g, ' ') });
    }
    return found.sort((a, b) => b.updated - a.updated).slice(0, 40);
  }
  touch(s) { s.updated = Date.now(); if (!s.ephemeral) this.save(); }
  remove(id) {
    this.ephemeral = this.ephemeral.filter(s => s.id !== id);
    this.state.sessions = this.state.sessions.filter(s => s.id !== id); this.save();
  }
}
