// Automatisations : une consigne que l'assistant exécute seul, à heure fixe ou toutes les N minutes.
//
// Chaque passage crée une conversation ordinaire (Discuter, ou Travailler dans un dossier), y envoie la consigne
// et la laisse travailler ; elle arrive « non lue » dans la liste, au nom de l'automatisation. Règles :
//   - jamais pendant une autre réponse : le passage attend RETRY_BUSY_MS et réessaie ;
//   - jamais quand un jeu tient la carte graphique (le moteur le dit) : nouvel essai dans RETRY_PAUSED_MS ;
//   - pas de rattrapage : un PC éteint pendant trois passages en fait un seul au réveil, puis reprend le rythme ;
//   - la permission de chaque automatisation s'applique comme dans une conversation (sur accord : une commande attend ton accord).
// Fichier : <dataDir>/automations.json (écrit en entier, de façon atomique).
//
//   const autos = new Automations({ file, store, harness, pickModel, folder });
//   autos.start(); autos.create({ name, prompt, schedule: { kind: 'daily', time: '09:00', days: [1,2,3,4,5] } });
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

export const MIN_EVERY = 15; const MAX_EVERY = 7 * 24 * 60;
const RETRY_BUSY_MS = 2 * 60_000; const RETRY_PAUSED_MS = 15 * 60_000;
const PERMISSIONS = ['ask', 'plan', 'auto'];
const DAY_NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const bad = message => Object.assign(new Error(message), { status: 400 });

/** Checks a schedule; returns a clean copy or throws a French message. */
export function normalizeSchedule(s) {
  if (s?.kind === 'every') {
    const minutes = Number(s.minutes);
    if (!Number.isInteger(minutes) || minutes < MIN_EVERY || minutes > MAX_EVERY) throw bad(`Fréquence : entre ${MIN_EVERY} minutes et 7 jours.`);
    return { kind: 'every', minutes };
  }
  if (s?.kind === 'daily') {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s.time || ''));
    if (!m) throw bad('Heure : au format HH:MM, par exemple 09:00.');
    const days = [...new Set((Array.isArray(s.days) ? s.days : []).map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    return { kind: 'daily', time: s.time, days: days.length === 7 ? [] : days };
  }
  throw bad('Fréquence inconnue : « toutes les N minutes » ou « chaque jour à une heure ».');
}

/** The first time strictly after `from` (ms, local time of this PC) when the schedule fires. */
export function nextRun(schedule, from) {
  if (schedule.kind === 'every') return from + schedule.minutes * 60_000;
  const [hh, mm] = schedule.time.split(':').map(Number);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(from); d.setDate(d.getDate() + i); d.setHours(hh, mm, 0, 0);
    if (d.getTime() > from && (!schedule.days.length || schedule.days.includes(d.getDay()))) return d.getTime();
  }
  return from + 24 * 3600_000;
}

/** « Chaque jour à 09:00 », « Du lundi au vendredi à 08:30 », « Toutes les 2 h »… */
export function describeSchedule(s) {
  if (s.kind === 'every') {
    if (s.minutes % 1440 === 0) return s.minutes === 1440 ? 'Toutes les 24 heures' : `Tous les ${s.minutes / 1440} jours`;
    if (s.minutes % 60 === 0) return s.minutes === 60 ? 'Toutes les heures' : `Toutes les ${s.minutes / 60} heures`;
    return `Toutes les ${s.minutes} minutes`;
  }
  const at = s.time.replace(':', ' h ').replace(/ h 00$/, ' h');
  if (!s.days.length) return `Chaque jour à ${at}`;
  if (s.days.join() === '1,2,3,4,5') return `Du lundi au vendredi à ${at}`;
  if (s.days.join() === '0,6') return `Le week-end à ${at}`;
  const names = [...s.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => DAY_NAMES[d]);
  return `Le ${names.length > 1 ? names.slice(0, -1).join(', ') + ' et ' + names.at(-1) : names[0]} à ${at}`;
}

export class Automations {
  constructor({ file, store, harness, pickModel, think = () => false, folder = v => v, now = Date.now } = {}) {
    Object.assign(this, { file, store, harness, pickModel, think, folder, now });
    this.items = this.#load(); this.running = new Set(); this.timer = null;
    // A run cut by a restart of OPPY: say so instead of « en cours » for ever.
    let changed = false;
    for (const a of this.items) if (a.lastStatus === 'running') { a.lastStatus = 'error'; a.lastMessage = 'Interrompu par un redémarrage d’OPPY.'; changed = true; }
    if (changed) this.#save();
  }
  #load() {
    try { const list = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(list) ? list.filter(a => a?.id && a.schedule) : []; } catch { return []; }
  }
  #save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 1)); fs.renameSync(tmp, this.file);
  }
  #clean(input, previous = {}) {
    const name = String(input.name ?? previous.name ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 60) throw bad('Nom : de 1 à 60 caractères.');
    const prompt = String(input.prompt ?? previous.prompt ?? '').trim();
    if (!prompt || prompt.length > 8000) throw bad('Consigne : de 1 à 8 000 caractères.');
    const mode = input.mode ?? previous.mode ?? 'chat';
    if (!['chat', 'work'].includes(mode)) throw bad('Mode : Discuter ou Travailler.');
    let folder = null;
    if (mode === 'work') {
      const raw = input.folder !== undefined ? input.folder : previous.folder;
      if (!raw) throw bad('Travailler : choisis le dossier du projet.');
      try { folder = this.folder(raw); } catch (e) { throw bad(e.message); }
    }
    const permission = input.permission ?? previous.permission ?? 'ask';
    if (!PERMISSIONS.includes(permission)) throw bad('Permission : sur accord, lecture seule ou automatique.');
    const schedule = normalizeSchedule(input.schedule ?? previous.schedule);
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : previous.enabled ?? true;
    return { name, prompt, mode, folder, permission, schedule, enabled };
  }
  view(a) {
    return { ...a, describe: describeSchedule(a.schedule), running: this.running.has(a.id) };
  }
  list() { return this.items.map(a => this.view(a)); }
  get(id) { const a = this.items.find(x => x.id === id); if (!a) throw Object.assign(new Error('Automatisation introuvable.'), { status: 404 }); return a; }
  create(input) {
    if (this.items.length >= 50) throw bad('50 automatisations au plus.');
    const clean = this.#clean(input);
    const a = { id: randomUUID(), ...clean, created: this.now(), nextRun: nextRun(clean.schedule, this.now()), lastRun: null, lastStatus: null, lastMessage: '', lastSession: null };
    this.items.push(a); this.#save(); return this.view(a);
  }
  update(id, input) {
    const a = this.get(id); const clean = this.#clean(input, a);
    const timing = JSON.stringify(clean.schedule) !== JSON.stringify(a.schedule) || (clean.enabled && !a.enabled);
    Object.assign(a, clean); if (timing) a.nextRun = nextRun(a.schedule, this.now());
    this.#save(); return this.view(a);
  }
  remove(id) { this.get(id); this.items = this.items.filter(a => a.id !== id); this.#save(); }

  start(everyMs = 30_000) { this.timer = setInterval(() => this.tick().catch(() => {}), everyMs); this.timer.unref?.(); }
  close() { clearInterval(this.timer); this.timer = null; }

  // Starts every automation that is due. Returns the runs started (their promises), for tests.
  async tick() {
    const now = this.now(); const started = [];
    for (const a of this.items) {
      if (!a.enabled || this.running.has(a.id) || !(a.nextRun <= now)) continue;
      if (this.harness.active.size > 0 || started.length) { a.nextRun = now + RETRY_BUSY_MS; a.lastMessage = 'Une autre réponse était en cours : nouvel essai dans 2 minutes.'; this.#save(); continue; }
      started.push(this.#run(a));
    }
    return Promise.all(started);
  }
  // « Lancer maintenant » : starts at once (refused while another answer is being written); resolves with the conversation id.
  async runNow(id) {
    const a = this.get(id);
    if (this.running.has(a.id)) throw Object.assign(new Error('Elle est déjà en train de faire cette automatisation.'), { status: 409 });
    if (this.harness.active.size > 0) throw Object.assign(new Error('Une autre réponse est en cours : réessaie quand elle sera finie.'), { status: 409 });
    let resolveSession; const session = new Promise(r => { resolveSession = r; });
    const done = this.#run(a, { manual: true, onSession: resolveSession });
    return { session: await session, done };
  }
  async #run(a, { manual = false, onSession = () => {} } = {}) {
    this.running.add(a.id);
    const startedAt = this.now(); let errorText = '';
    try {
      const model = await this.pickModel();
      if (!model) throw new Error('Aucun modèle disponible : le serveur du modèle ne répond pas.');
      const s = this.store.create(a.mode, a.mode === 'work' ? a.folder : null);
      s.title = a.name; s.autoTitled = true; s.permission = a.permission; s.automation = { id: a.id, name: a.name };
      this.store.touch(s); onSession(s.id);
      Object.assign(a, { lastRun: startedAt, lastSession: s.id, lastStatus: 'running', lastMessage: '' }); this.#save();
      await this.harness.run(s, { text: a.prompt, model, think: Boolean(this.think()), includeLife: false }, (type, data) => {
        if (['error', 'interrupted', 'blocked'].includes(type)) errorText = data?.text || errorText;
      });
      s.unread = true; this.store.touch(s);
      const paused = /en pause/i.test(errorText);
      a.lastStatus = s.status === 'done' ? 'ok' : paused ? 'paused' : 'error';
      a.lastMessage = s.status === 'done' ? '' : errorText || `Arrêtée : ${s.status}.`;
      // A run started by hand leaves the planned time alone. Paused by a game: try again a little later,
      // unless the next planned run comes first anyway.
      if (!manual) a.nextRun = paused ? Math.min(this.now() + RETRY_PAUSED_MS, nextRun(a.schedule, startedAt)) : nextRun(a.schedule, this.now());
    } catch (e) {
      Object.assign(a, { lastRun: startedAt, lastStatus: 'error', lastMessage: e.message });
      if (!manual) a.nextRun = nextRun(a.schedule, this.now());
    } finally {
      this.running.delete(a.id); this.#save(); onSession(null);
    }
  }
}
