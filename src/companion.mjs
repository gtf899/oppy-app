import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const error = (message, status = 400) => Object.assign(new Error(message), { status });
const UUID = /^[a-f0-9]{32}$/;
const execFileAsync = promisify(execFile);
const EXPRESSIONS = ['idle', 'greeting', 'listening', 'thinking', 'presenting', 'agree', 'refuse', 'happy', 'farewell'];
export const COMPANION_TOOL = { type: 'function', function: {
  name: 'desktop_companion',
  description: 'Ton corps visible sur le bureau. Fais un geste avec express (greeting=salut, agree=accord, refuse=non, happy=joie, farewell=au revoir), déplace-toi avec move_to et position, oriente-toi avec look_at, ou affiche une bulle avec bubble. La réponse confirme directement applied (action commencée), deferred (geste après écoute/parole) ou un refus expliqué. Pas besoin de status puis results à chaque geste. status reste utile pour un diagnostic. Le démarrage appartient à la personne.',
  parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: { type: 'string', enum: ['status', 'express', 'move_to', 'look_at', 'bubble', 'results'] },
    state: { type: 'string', enum: EXPRESSIONS },
    x: { type: 'integer', minimum: 0, maximum: 100, description: 'Position horizontale en pourcentage de l’espace disponible.' },
    y: { type: 'integer', minimum: 0, maximum: 100, description: 'Position verticale en pourcentage ; 100 est en bas.' },
    position: { type: 'string', enum: ['bottom_left', 'bottom_center', 'bottom_right', 'top_left', 'top_right', 'left', 'center', 'right'], description: 'Destination : bottom_left=EN BAS À GAUCHE, bottom_center=EN BAS AU CENTRE, bottom_right=EN BAS À DROITE, top_left=EN HAUT À GAUCHE, top_right=EN HAUT À DROITE. Remplace x et y. left/center/right sont des alias du bas.' },
    duration_ms: { type: 'integer', minimum: 100, maximum: 20000 },
    text: { type: 'string', maxLength: 180 },
    id: { type: 'string', maxLength: 32, description: 'Identifiant renvoyé par une commande.' },
  } },
} };

export function companionIntention(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw error('Objet de commande requis.');
  const fields = { status: [], results: ['id'], express: ['state', 'duration_ms'], move_to: ['x', 'y', 'position', 'duration_ms'], look_at: ['x', 'y', 'duration_ms'], bubble: ['text', 'duration_ms'] };
  if (!Object.hasOwn(fields, args.action) || Object.keys(args).some(k => k !== 'action' && !fields[args.action].includes(k))) throw error('Commande du compagnon invalide.');
  if (['status', 'results'].includes(args.action)) {
    if (args.id !== undefined && (typeof args.id !== 'string' || !UUID.test(args.id))) throw error('Identifiant invalide.');
    return null;
  }
  const command = { kind: args.action };
  if (args.duration_ms !== undefined && (!Number.isInteger(args.duration_ms) || args.duration_ms < 100 || args.duration_ms > 20000)) throw error('Durée comprise entre 100 et 20 000 ms requise.');
  command.duration = (args.duration_ms ?? 2000) / 1000;
  if (args.action === 'express') {
    if (!EXPRESSIONS.includes(args.state)) throw error('Expression inconnue.');
    command.state = args.state;
  } else if (['move_to', 'look_at'].includes(args.action)) {
    const positions = { bottom_left: [15, 100], bottom_center: [50, 100], bottom_right: [85, 100], left: [15, 100], center: [50, 100], right: [85, 100], top_left: [15, 0], top_right: [85, 0] };
    if (args.position !== undefined) {
      if (!Object.hasOwn(positions, args.position) || args.x !== undefined || args.y !== undefined) throw error('Choisis une position ou des coordonnées, pas les deux.');
      [command.x, command.y] = positions[args.position].map(n => n / 100);
      return command;
    }
    for (const axis of ['x', 'y']) {
      if (!Number.isInteger(args[axis]) || args[axis] < 0 || args[axis] > 100) throw error('Coordonnées entières de 0 à 100 requises.');
      command[axis] = args[axis] / 100;
    }
  } else {
    if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 180 || /[\x00-\x09\x0B-\x1F]/.test(args.text)) throw error('Message court de 180 caractères au maximum requis.');
    command.text = args.text;
  }
  return command;
}

export class DesktopCompanion {
  constructor(config = {}, { spawnImpl = spawn, platform = process.platform, now = () => Date.now(), ackTimeout = 1000 } = {}) {
    this.directory = config.directory || null; this.python = config.python || null;
    this.spawn = spawnImpl; this.platform = platform; this.now = now; this.launching = null;
    this.serial = Promise.resolve(); this.active = null; this.endTimer = null; this.lastStamp = 0n;
    this.latestTurns = new Map();
    this.ackTimeout = ackTimeout; this.settingsSerial = Promise.resolve();
  }
  get configured() { return Boolean(this.directory && this.python); }
  async read(file) {
    const stat = await fs.stat(file); if (stat.size > 65536) throw error('État du compagnon trop volumineux.');
    return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  }
  async live() {
    if (!this.configured) return null;
    try {
      const { session } = await this.read(path.join(this.directory, '.local', 'session.json'));
      if (!UUID.test(session)) return null;
      const dir = path.join(this.directory, '.local', session);
      const state = await this.read(path.join(dir, 'frame.json'));
      const age = this.now() / 1000 - state.generated_at;
      if (state.session !== session || state.running !== true || !Number.isFinite(age) || age < -2 || age > 5) return null;
      return { dir, session, state };
    } catch { return null; }
  }
  async status() {
    let available = false; let missing = [];
    if (this.configured) {
      try {
        await fs.access(path.join(this.directory, 'main.py'));
        await fs.access(this.python);
        const manifest = await this.read(path.join(this.directory, 'assets', 'animations.json'));
        missing = Object.entries(manifest.clips).filter(([, c]) => !c.ready).map(([n]) => n);
        available = true;
      } catch { /* The settings show an unavailable installation, never auto-install it. */ }
    }
    const live = await this.live(); const s = live?.state;
    const settings = await this.settings();
    return { configured: this.configured, available, supported: this.platform === 'win32', running: Boolean(live),
      starting: Boolean(this.launching), visible: Boolean(s?.visible), paused: Boolean(s?.paused), state: s?.state || 'stopped',
      asset_mode: s?.asset_mode || (available && !missing.length ? 'pose' : 'static_preview'), missing_clips: missing, x: s?.x ?? null, y: s?.y ?? null,
      settings, height: s?.height ?? settings.height };
  }
  async settings() {
    let settings = { height: 500, ambient: true, motion: 1 };
    if (!this.directory) return settings;
    for (const name of ['config.json', 'preferences.json']) {
      try { const data = await this.read(path.join(this.directory, name)); for (const k of Object.keys(settings)) if (data[k] !== undefined) settings[k] = data[k]; } catch {}
    }
    return settings;
  }
  configure(values) {
    if (!this.configured) throw error('Aucun compagnon configuré.', 409);
    if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length || Object.keys(values).some(k => !['height', 'ambient', 'motion'].includes(k))) throw error('Réglage inconnu.');
    if (values.height !== undefined && (!Number.isInteger(values.height) || values.height < 180 || values.height > 900)) throw error('Taille entre 180 et 900 pixels requise.');
    if (values.ambient !== undefined && typeof values.ambient !== 'boolean') throw error('Le déplacement au repos doit être activé ou désactivé.');
    if (values.motion !== undefined && ![.5, 1, 1.4].includes(values.motion)) throw error('Rythme de mouvement inconnu.');
    const result = this.settingsSerial.then(async () => {
      const settings = { ...(await this.settings()), ...values };
      const file = path.join(this.directory, 'preferences.json'); const temp = file + '.' + randomUUID() + '.tmp';
      try { await fs.writeFile(temp, JSON.stringify(settings), { flag: 'wx' }); await fs.rename(temp, file); }
      finally { await fs.unlink(temp).catch(() => {}); }
      const receipt = await this.queue({ kind: 'configure', ...settings });
      return { settings, running: receipt.accepted, saved: true, ...(receipt.accepted ? await this.confirm(receipt) : { applied: false }) };
    });
    this.settingsSerial = result.catch(() => {}); return result;
  }
  async context() {
    const s = await this.status();
    if (!s.configured) return '';
    return '\n\n[Ton corps de bureau — état réel, fourni par OPPY]\n' +
      `Ce personnage est ta représentation visible : parle de toi (« je me déplace », « je te fais signe »), avec ton ton habituel. État : ${s.running ? s.paused ? 'en pause' : s.visible ? s.state : 'masquée' : 'arrêtée'} ; taille ${s.height}px ; position ${s.x === null ? 'inconnue' : Math.round(s.x * 100) + '% horizontal, ' + Math.round(s.y * 100) + '% vertical'}. ` +
      (s.missing_clips.length ? `Certains visuels manquent encore : ${s.missing_clips.join(', ')}. ` : 'Chaque état a son visuel ; la marche alterne de vrais pas. ') +
      'Cet état présent remplace les anciens diagnostics de l’historique : ne répète pas qu’un visuel manque s’il est maintenant disponible. ' +
      'L’écoute, la réflexion, la parole et le retour au repos suivent automatiquement la conversation : ne les redemande pas avec un outil. Ajoute spontanément un geste bref quand il accompagne réellement ce que tu dis, sans en faire à chaque phrase ni commenter la mécanique. ' +
      'Si la personne demande un geste ou un déplacement, utilise directement desktop_companion : express avec state ou move_to avec position bottom_left/bottom_center/bottom_right pour EN BAS ; top_left/top_right signifient EN HAUT. Respecte exactement la destination demandée. Attends le retour applied ou deferred et réponds naturellement. Ne vérifie pas le statut et les résultats en boucle. Une action applied est commencée, pas forcément terminée. Un geste deferred attend la fin de l’écoute/parole. ' +
      'Si ton corps est arrêté, masqué ou en pause, respecte ce choix et indique seulement comment le réafficher si la personne te le demande. Ne prétends pas voir l’écran par ce personnage ; tes actions PC utilisent les outils PC disponibles.';
  }
  async confirm(receipt) {
    if (!receipt.accepted) return receipt;
    const deadline = Date.now() + this.ackTimeout;
    do {
      const live = await this.live();
      const result = live?.state.results?.find(r => r.id === receipt.id);
      if (result) {
        const reasons = { paused: 'Tes mouvements sont en pause.', busy: 'La personne parle : attends la fin de son écoute.', user_positioned: 'La personne vient de te placer ici ; respecte temporairement sa position.', rejected: result.reason || 'Commande refusée.' };
        return { ...receipt, accepted: ['applied', 'deferred'].includes(result.status), applied: result.status === 'applied', status: result.status,
          ...(!['applied', 'deferred'].includes(result.status) ? { reason: reasons[result.status] || result.reason || result.status } : {}),
          note: result.status === 'applied' ? 'Action commencée par ton corps.' : result.status === 'deferred' ? 'Geste programmé après le mouvement ou la parole en cours.' : reasons[result.status] || result.status };
      }
      if (Date.now() >= deadline) break;
      await new Promise(r => setTimeout(r, 35));
    } while (true);
    return receipt;
  }
  async enqueue(command) {
    const live = await this.live();
    if (!live) return { accepted: false, running: false, reason: 'Le compagnon est arrêté. La personne peut le démarrer dans Réglages › Personnalisation › Compagnon de bureau.' };
    const inbox = path.join(live.dir, 'inbox');
    if ((await fs.readdir(inbox)).filter(n => /^cmd-.*\.json$/.test(n)).length >= 64) throw error('Le compagnon reçoit trop de commandes.', 429);
    const id = randomUUID().replaceAll('-', '');
    const packet = { version: 1, id, session: live.session, issued_at: this.now() / 1000, ttl: 10, command };
    const clockStamp = BigInt(this.now()) * 1000000n;
    this.lastStamp = clockStamp > this.lastStamp ? clockStamp : this.lastStamp + 1n;
    const stamp = this.lastStamp.toString().padStart(20, '0');
    const file = path.join(inbox, `cmd-${stamp}-${id}.json`); const temporary = file + '.tmp';
    try { await fs.writeFile(temporary, JSON.stringify(packet), { flag: 'wx' }); await fs.rename(temporary, file); }
    finally { await fs.unlink(temporary).catch(() => {}); }
    return { accepted: true, id, applied: false, note: 'Commande mise en file ; results confirme son application.' };
  }
  queue(command) {
    const result = this.serial.then(() => this.enqueue(command));
    this.serial = result.catch(() => {}); return result;
  }
  async act(args) {
    const command = companionIntention(args);
    if (args.action === 'status') return this.status();
    if (args.action === 'results') {
      const live = await this.live();
      return { running: Boolean(live), results: (live?.state.results || []).slice(-32).filter(r => !args.id || r.id === args.id) };
    }
    if (command.kind === 'move_to' && args.duration_ms === undefined) {
      const live = await this.live();
      if (live) command.duration = Math.max(2, Math.min(12, Math.hypot(command.x - live.state.x, command.y - live.state.y) * 14));
    }
    return this.confirm(await this.queue(command));
  }
  async start() {
    if (this.launching) return this.launching;
    this.launching = (async () => {
      const state = await this.status();
      if (state.running) return state;
      if (!state.available) throw error('Le dossier du compagnon ou Python est introuvable.', 409);
      if (!state.supported) throw error('Le compagnon de bureau nécessite Windows.', 409);
      // Explicit UI action only. No shell, no profile installation, no autostart.
      const child = this.spawn(this.python, [path.join(this.directory, 'main.py'), 'run', '--activate'], {
        cwd: this.directory, detached: true, windowsHide: true, stdio: 'ignore',
      });
      let failed = null; child.on('error', e => { failed = e; }); child.unref();
      for (let n = 0; n < 60; n++) {
        if (failed) throw error('Le compagnon ne démarre pas : ' + failed.message, 502);
        const live = await this.live();
        if (live) {
          try { const stamp = await fs.stat(path.join(live.dir, 'renderer-heartbeat.txt')); if (this.now() - stamp.mtimeMs < 5000) return await this.status(); } catch {}
        }
        await new Promise(r => setTimeout(r, 200));
      }
      throw error('Le rendu n’a pas répondu. Vérifie le compagnon avec son lanceur (option -Verifier).', 504);
    })();
    try { return await this.launching; } finally { this.launching = null; }
  }
  async verify() {
    if (!this.configured) throw error('Aucun compagnon configuré.', 409);
    const { stdout } = await execFileAsync(this.python, [path.join(this.directory, 'main.py'), 'check'], {
      cwd: this.directory, windowsHide: true, timeout: 8000, maxBuffer: 65536,
    });
    return JSON.parse(stdout);
  }
  async preview(state) {
    if (![...EXPRESSIONS, 'speaking', 'walking'].includes(state)) throw error('Animation inconnue.');
    return this.confirm(await this.queue({ kind: 'preview', state, duration: 3 }));
  }
  async control(action) {
    if (action === 'start') return this.start();
    if (!['pause', 'resume', 'hide', 'show', 'quit'].includes(action)) throw error('Commande locale inconnue.');
    return this.queue({ kind: action });
  }
  notify(command) { this.queue(command).catch(() => {}); }
  beginTurn(sessionId) {
    clearTimeout(this.endTimer);
    const key = randomUUID().replaceAll('-', '');
    this.active = { sessionId, key, generating: true, playback: null };
    this.latestTurns.delete(sessionId); this.latestTurns.set(sessionId, key);
    if (this.latestTurns.size > 64) this.latestTurns.delete(this.latestTurns.keys().next().value);
    this.notify({ kind: 'event', name: 'turn_start', turn_id: key });
    return key;
  }
  finishTurn(key, ok) {
    if (this.active?.key !== key) return;
    this.active.generating = false;
    if (!ok) {
      this.latestTurns.set(this.active.sessionId, null);
      return this.endTurn(key);
    }
    this.notify({ kind: 'event', name: 'reply_ready', turn_id: key });
    if (!this.active.playback) {
      this.endTimer = setTimeout(() => { if (this.active?.key === key && !this.active.playback) this.endTurn(key); }, 1700);
      this.endTimer.unref?.();
    }
  }
  endTurn(key) {
    if (this.active?.key !== key) return;
    clearTimeout(this.endTimer);
    this.notify({ kind: 'event', name: 'turn_end', turn_id: key }); this.active = null;
  }
  audioEvent({ name, session_id, playback_id, turn_id }) {
    if (!['speech_start', 'speech_end', 'listening_start', 'listening_end'].includes(name)) throw error('Événement audio inconnu.');
    if (typeof session_id !== 'string' || !session_id || session_id.length > 100) throw error('Conversation requise.');
    if (this.active && this.active.sessionId !== session_id) return { accepted: false, reason: 'Une autre conversation occupe le personnage.' };
    if (name.startsWith('listening_')) {
      this.notify({ kind: 'event', name }); return { accepted: true };
    }
    if (this.latestTurns.has(session_id) && turn_id !== this.latestTurns.get(session_id)) return { accepted: false, reason: 'Lecture d’une ancienne réponse.' };
    if (typeof playback_id !== 'string' || !/^[\w-]{1,96}$/.test(playback_id)) throw error('Identifiant de lecture requis.');
    if (name === 'speech_start') {
      clearTimeout(this.endTimer);
      if (!this.active) {
        // Audio may arrive after the text-only grace period, or in several
        // sentences. Keep the public generation identity stable across them.
        const key = randomUUID().replaceAll('-', '');
        this.active = { sessionId: session_id, key, generating: false, playback: null };
        this.notify({ kind: 'event', name: 'turn_start', turn_id: key });
      }
      this.active.playback = playback_id;
      this.notify({ kind: 'event', name, turn_id: this.active.key });
    } else {
      if (!this.active || this.active.playback !== playback_id) return { accepted: false, reason: 'Lecture remplacée.' };
      this.active.playback = null;
      this.notify({ kind: 'event', name, turn_id: this.active.key });
      if (!this.active.generating) this.endTurn(this.active.key);
    }
    return { accepted: true };
  }
  close() {
    clearTimeout(this.endTimer);
    if (this.active) this.endTurn(this.active.key);
    for (const sessionId of this.latestTurns.keys()) this.latestTurns.set(sessionId, null);
    this.notify({ kind: 'event', name: 'listening_end' });
  }
}
