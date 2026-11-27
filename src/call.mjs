import fs from 'node:fs';
import path from 'node:path';

// Voice call: a full-screen « phone call » with the assistant (public/call.js).
//
// A call happens in the open chat, or in an ephemeral chat (src/store.mjs) for a line marked ephemeral: that one
// lives in the server's memory only, is never listed, saved, searched or exported, and disappears when the person
// hangs up.
//
// During a call the assistant only talks: no tools (a tool call would leave a long silence on the line),
// no thinking (a spoken answer must start at once), short spoken sentences without markdown.
//
// Lines:
//   voice : the ordinary call, available whenever the voice service answers;
//   then the lines the person writes in Réglages › Voix (data/call-lines.json), and those a profile declares
//   (assistant.callLines). A line has a name, a description, instructions added to the persona during the call,
//   an optional reminder stuck to each sentence heard, a colour, and may be ephemeral. A profile may keep its
//   texts in files (instructionsFile, reminderFile). The code itself defines no other line.

export const VOICE_LINE = 'voice';
const LINE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const LINE_COLORS = ['accent', 'rose', 'ok', 'warn', 'info'];
const MAX_LINES = 8;
/** True for an identifier a line may have (the server still checks that the line exists). */
export const isLineId = id => typeof id === 'string' && (id === VOICE_LINE || LINE_ID.test(id));
export const PICKUP = 'L’utilisateur t’appelle au téléphone et tu décroches. Réponds comme on décroche, en une ou deux phrases, puis laisse-lui la parole.';

const SPOKEN = (name) => `[Appel vocal] Tu es au téléphone avec l’utilisateur : il t’entend avec ta voix, il ne lit rien. ` +
  `Parle comme au téléphone : des phrases courtes et naturelles, une à quatre à la fois, puis laisse-lui la parole. ` +
  `Jamais de liste, de titre, de lien, de markdown, d’emoji, ni d’action entre astérisques ou entre parenthèses : tout ce que tu écris est prononcé. ` +
  `Pas d’onomatopées longues ni de lettres répétées (« mmmmh », « ahhh ») : la voix les prononce mal ; dis plutôt ce que tu ressens avec des mots. ` +
  `Tu n’as pas d’outils pendant l’appel : si on te demande une recherche ou un travail, propose de le faire après avoir raccroché. ` +
  `Ce qu’il dit passe par une transcription qui peut se tromper : si une phrase n’a pas de sens, demande-lui de répéter. ` +
  `S’il dit au revoir, réponds par un au revoir court. Tu es ${name}, avec ta personnalité habituelle.`;

const SPOKEN_REMINDER = '[Appel en cours : réponse orale, courte et naturelle, sans markdown, sans emoji, sans astérisques.]';

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const readText = (file, max) => { if (!file) return ''; try { return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim().slice(0, max); } catch { return ''; } };

/** One line as written in the Réglages or a profile; null when unusable (no name, or the ordinary call's id). */
export function normalizeLine(raw, { source = 'réglages' } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = clean(raw.name, 40); if (!name) return null;
  const id = typeof raw.id === 'string' && LINE_ID.test(raw.id) ? raw.id : slug(name);
  if (!id || id === VOICE_LINE || !LINE_ID.test(id)) return null;
  const line = { id, name, description: clean(raw.description, 300), instructions: clean(raw.instructions, 8000), reminder: clean(raw.reminder, 2000),
    ephemeral: raw.ephemeral !== false, color: LINE_COLORS.includes(raw.color) ? raw.color : 'accent', source };
  if (source === 'profil') {
    if (typeof raw.instructionsFile === 'string' && raw.instructionsFile) line.instructionsFile = raw.instructionsFile;
    if (typeof raw.reminderFile === 'string' && raw.reminderFile) line.reminderFile = raw.reminderFile;
  }
  return line;
}

/** The lines the person writes in Réglages › Voix, kept in data/call-lines.json. */
export class CallLineStore {
  constructor(dataDir = null) {
    this.file = dataDir ? path.join(dataDir, 'call-lines.json') : null; this.lines = [];
    if (this.file) {
      try { const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.lines = (Array.isArray(raw?.lines) ? raw.lines : []).map(l => normalizeLine(l)).filter(Boolean).slice(0, MAX_LINES); }
      catch { /* absent or unreadable: no line of its own */ }
    }
  }
  #save() {
    if (!this.file) return;
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ lines: this.lines }, null, 2)); fs.renameSync(tmp, this.file);
  }
  list() { return this.lines.map(l => ({ ...l })); }
  /** Creates a line, or replaces the one named `id`. Returns it. */
  save(raw, id = null) {
    const line = normalizeLine({ ...raw, ...(id ? { id } : {}) });
    if (!line) throw new Error('Une ligne a besoin d’un nom.');
    if (id) {
      const at = this.lines.findIndex(l => l.id === id); if (at < 0) throw new Error('Ligne introuvable.');
      this.lines[at] = line;
    } else {
      if (this.lines.length >= MAX_LINES) throw new Error(`${MAX_LINES} lignes au plus.`);
      let unique = line.id; for (let n = 2; this.lines.some(l => l.id === unique); n++) unique = `${line.id.slice(0, 36)}-${n}`;
      line.id = unique; this.lines.push(line);
    }
    this.#save(); return { ...line };
  }
  remove(id) {
    const before = this.lines.length; this.lines = this.lines.filter(l => l.id !== id);
    if (this.lines.length === before) return false;
    this.#save(); return true;
  }
}

const ORDINARY = { id: VOICE_LINE, name: 'appel', description: 'Dans cette conversation : ce qui se dit s’écrit en dessous.', ephemeral: false, color: 'accent', source: 'intégrée' };

/**
 * The lines this installation offers: the ordinary call, then the profile's, then the person's. [] without a voice
 * service. A profile line whose instructions file is missing is left out.
 */
export function availableLines({ voiceConfigured, profile = [], user = [] }) {
  if (!voiceConfigured) return [];
  const out = [ORDINARY]; const seen = new Set([VOICE_LINE]);
  for (const line of [...profile, ...user]) {
    if (!line || seen.has(line.id)) continue;
    if (line.instructionsFile && !line.instructions && !readText(line.instructionsFile, 1)) continue;
    seen.add(line.id); out.push(line);
  }
  return out;
}

/** What the page receives about a line: never its instructions nor file paths. */
export const publicLine = l => ({ id: l.id, name: l.name, description: l.description, ephemeral: l.ephemeral, color: l.color, source: l.source });

/** What the call adds to the persona, and the reminder stuck to each sentence heard. `line`: a line of availableLines(). */
export function callText(line, name = 'l’assistant') {
  const own = line && line.id !== VOICE_LINE
    ? { prompt: line.instructions || readText(line.instructionsFile, 8000), reminder: line.reminder || readText(line.reminderFile, 2000) }
    : { prompt: '', reminder: '' };
  return {
    prompt: '\n\n' + SPOKEN(name) + (own.prompt ? '\n\n' + own.prompt : ''),
    reminder: [SPOKEN_REMINDER, own.reminder].filter(Boolean).join('\n'),
  };
}
