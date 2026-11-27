import { modelName } from './model-name.js';
// Bulle de contexte, micro et voix : les petits outils autour de la saisie.
//
// ---------------------------------------------------------------------------
// BRANCHEMENT POUR s1 (app.js / index.html / styles)
// Les anciens exports (initTools, refreshContext, speak, stopSpeaking, voiceChoice,
// setVoiceChoice, autoRead, setAutoRead) fonctionnent comme avant. Nouveautes :
//
// 1. Dictee (bouton #mic-btn, deja branche par initTools) :
//    - s'arrete seule apres ~1,5 s de silence (reglable : getSilenceMs/setSilenceMs, 0 = jamais) ;
//    - Echap pendant l'enregistrement : annule sans transcrire ;
//    - fichier trop court : ignore avec un message ; refus / micro occupe / navigateur sans
//      MediaRecorder : messages clairs.
//    - Anneau de niveau : pendant l'enregistrement, initTools ecrit la variable CSS --mic-level (0 a 1)
//      sur #mic-btn (ex. box-shadow: 0 0 0 calc(var(--mic-level) * 8px) ... ou transform: scale()).
//      Pour un dessin libre (canvas), appeler getLevel() dans requestAnimationFrame (renvoie 0 a 1,
//      0 si aucun micro n'est ouvert) ; micIsLive() dit si un micro est ouvert.
//
// 2. Lecture au fil de l'eau (reponse streamee) :
//      const sp = createSpeaker({ onState: s => ..., onError: msg => toast(msg, 'error') });
//      // a chaque morceau de texte recu (evenement SSE de texte) : sp.push(chunk)
//      // a la fin du tour : sp.end()   (promesse resolue quand tout est lu)
//      // bouton stop : sp.stop()       (immediat)
//    Les phrases sont lues dans l'ordre, la suivante est pre-chargee, le Markdown est nettoye et
//    les blocs de code sautes. Vitesse : getSpeed()/setSpeed(0.7 a 1.5), voix : voiceChoice().
//    speak(texte) (bouton « Ecouter ») utilise le meme moteur et le meme cache.
//
// 3. Mode conversation mains libres :
//      onConversation('state', s => ...);   // 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking'
//      onConversation('transcript', t => ...); onConversation('error', m => toast(m, 'error'));
//      onConversation('end', reason => ...); // 'stopped' | 'silence' | 'error'
//      startConversation({ send: async text => { ... } });
//    send(text) envoie le texte comme un message utilisateur. Trois facons de rendre la reponse :
//      a) retourner la chaine complete ; b) retourner un iterable asynchrone de morceaux ;
//      c) ne rien retourner et appeler feedReply(chunk) a chaque morceau puis endReply() a la fin.
//    stopConversation() ; conversationState() ; conversationActive(). Si l'utilisateur parle pendant
//    que la voix lit, la lecture s'interrompt et l'ecoute reprend (desactivable : bargeIn: false).
//
// 4. Appui long pour parler (ex. maintenir Espace quand la saisie est vide) :
//      keydown -> pttKeyDown({ onResult: text => insererDansLaSaisie(text), onError: m => toast(m) })
//      keyup   -> pttKeyUp()
//    Un appui de moins de 250 ms est un « tap » (rien n'est envoye). Les repetitions clavier sont ignorees.
//
// 5. Preferences memorisees (localStorage) : voiceChoice/setVoiceChoice, getSpeed/setSpeed,
//    getSilenceMs/setSilenceMs, autoRead/setAutoRead.
//
// Tout est injectable pour les tests : chaque fabrique prend un objet `deps`
// ({ fetch, Audio, AudioContext, MediaRecorder, mediaDevices, URL, now, setInterval, ... }).
// ---------------------------------------------------------------------------

const h = (tag, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const k = n => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')}k` : String(n));
const store = {
  get: key => { try { return localStorage.getItem(key); } catch { return null; } },
  set: (key, value) => { try { localStorage.setItem(key, value); } catch {} },
};
const kw = n => `${Math.round(n / 1024)}k`;
let ctx;
let companionEvents = Promise.resolve();
function companionAudio(name, sessionId, playbackId, turnId) {
  if (!ctx?.api || !sessionId) return;
  const data = { name, session_id: sessionId, ...(playbackId ? { playback_id: playbackId } : {}), ...(turnId ? { turn_id: turnId } : {}) };
  companionEvents = companionEvents.then(() => ctx.api('/api/companion/event', { method: 'POST', signal: globalThis.AbortSignal?.timeout?.(2000), body: JSON.stringify(data) })).catch(() => {});
}

export function initTools(c) {
  ctx = c;
  const { $ } = ctx;
  $('#ctx-btn').addEventListener('click', e => { e.stopPropagation(); const pop = $('#ctx-pop'); pop.hidden ? openContext() : closeContext(); });
  document.addEventListener('click', e => { const pop = $('#ctx-pop'); if (!pop.hidden && !pop.contains(e.target)) closeContext(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('#ctx-pop').hidden) { closeContext(); $('#ctx-btn').focus(); }
    else if (dictation) { e.preventDefault(); dictation.cancel(); }
    else if (conversationActive()) { e.preventDefault(); stopConversation(); }
  });
  $('#mic-btn').addEventListener('click', ctx.action(toggleMic));
  refreshContext();
}

// ---------------------------------------------------------------- contexte
function windowOf(session) {
  const { state } = ctx; const id = session?.model || state.status?.selectedModel;
  return state.status?.models.find(m => m.id === id)?.window || null;
}
export function refreshContext() {
  if (!ctx) return;
  const { state, $ } = ctx; const c = state.session?.context; const win = windowOf(state.session);
  const used = c?.tokens || 0; const pct = win && used ? Math.min(100, used / win * 100) : 0;
  const btn = $('#ctx-btn');
  $('#ctx-ring').setAttribute('stroke-dasharray', `${pct.toFixed(1)} 100`);
  btn.classList.toggle('warn', pct >= 70 && pct < 90); btn.classList.toggle('hot', pct >= 90);
  btn.title = used ? `Contexte : ${k(used)}${win ? ` / ${kw(win)} (${Math.round(pct)} %)` : ''}` : 'Contexte';
  if (!$('#ctx-pop').hidden) renderContext();
  // Le micro et la conversation vocale n'apparaissent que si le service de voix répond.
  $('#mic-btn').hidden = !state.status?.voice?.ok;
  // La vue en direct du PC de l'assistant : seulement si le profil en donne l'adresse, et seulement
  // depuis ce PC (127.0.0.1 n'existe pas sur un téléphone).
  const pc = $('#pc-view-btn'), view = state.status?.pcView;
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  pc.hidden = !view || !here; if (view) pc.href = '/pc-view.html';
}
function openContext() { const { $ } = ctx; renderContext(); $('#ctx-pop').hidden = false; $('#ctx-btn').setAttribute('aria-expanded', 'true'); }
function closeContext() { const { $ } = ctx; $('#ctx-pop').hidden = true; $('#ctx-btn').setAttribute('aria-expanded', 'false'); }
function renderContext() {
  const { state, $ } = ctx; const s = state.session; const c = s?.context; const win = windowOf(s);
  const pop = $('#ctx-pop'); pop.replaceChildren();
  const used = c?.tokens || 0; const pct = win && used ? Math.round(used / win * 100) : 0;
  const line = h('div', 'ctx-line'); line.append(h('strong', '', 'Fenêtre de contexte'), h('span', '', used ? `${k(used)}${win ? ` / ${kw(win)} (${pct} %)` : ''}` : win ? `0 / ${kw(win)}` : '—'));
  pop.append(line);
  // Les parts sont estimées en caractères puis ramenées au vrai nombre de tokens rapporté par le modèle.
  const total = c ? c.system + c.tools + c.summary + c.messages : 0; const per = total ? used / total : 0;
  const parts = c ? [['Instructions et skills', c.system, '#c9a27e'], ['Définitions des outils', c.tools, '#e2a656'], ['Résumé', c.summary, '#8fbf7f'], ['Conversation', c.messages, '#dccfbf']] : [];
  const bar = h('div', 'ctx-bar'); bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', 'Répartition du contexte');
  for (const [, chars, color] of parts) { if (!chars) continue; const i = h('i'); i.style.width = `${win ? Math.max(0.5, chars * per / win * 100) : 0}%`; i.style.background = color; bar.append(i); }
  pop.append(bar);
  if (!c) { pop.append(h('div', 'ctx-rows', 'Le détail apparaît après la première réponse.')); }
  else {
    const rows = h('div', 'ctx-rows');
    for (const [name, chars, color] of parts) {
      if (!chars) continue;
      const r = h('div'); const dot = h('span', 'sw'); dot.style.background = color; r.append(dot, h('span', '', name), h('b', '', `~${k(Math.round(chars * per))}`)); rows.append(r);
    }
    pop.append(rows);
  }
  if (state.emotions) pop.append(moodBlock());
  const foot = h('div', 'ctx-foot');
  foot.append(h('span', '', s?.model ? modelName(s.model) : 'Aucune conversation'));
  const compact = h('button', 'btn-secondary', 'Résumer'); compact.type = 'button'; compact.title = 'Résume l’ancienne partie de la conversation (/compact)';
  compact.disabled = ctx.state.busy || !(s?.messages.length > 12);
  compact.addEventListener('click', () => { closeContext(); ctx.$('#prompt').value = '/compact'; ctx.$('#prompt').dispatchEvent(new Event('input')); ctx.send(); });
  foot.append(compact); pop.append(foot);
}

// L'humeur de l'assistante (profil avec presence.emotions) : relue à chaque ouverture de la fenêtre.
function moodBlock() {
  const { state, api } = ctx;
  const box = h('section', 'ctx-mood'); box.setAttribute('aria-label', `Humeur de ${state.assistant}`);
  box.append(h('div', 'ctx-mood-head', `Humeur de ${state.assistant}`));
  api('/api/emotions').then(m => {
    if (!m?.emotions?.length) { box.append(h('p', 'ctx-mood-reason', 'Humeur indisponible (Anima ne répond pas).')); return; }
    const head = box.firstChild; head.append(h('strong', '', m.mood || '—'));
    if (m.reason) box.append(h('p', 'ctx-mood-reason', m.reason));
    const list = h('div', 'ctx-emotions');
    for (const e of m.emotions) {
      const row = h('div', 'ctx-emotion'); row.title = e.usual === null ? `${e.name} : ${e.value} %` : `${e.name} : ${e.value} % (d’habitude ${e.usual} %)`;
      const bar = h('span', 'ctx-emotion-bar'); const fill = h('i'); fill.style.width = `${e.value}%`; bar.append(fill);
      if (e.usual !== null) { const usual = h('b'); usual.style.left = `${e.usual}%`; bar.append(usual); }
      row.append(h('span', 'ctx-emotion-name', e.name), bar, curve((m.history || []).map(s => s.values?.[e.name]).filter(Number.isFinite)),
        h('span', 'ctx-emotion-value', `${e.value} %`)); list.append(row);
    }
    box.append(list);
  }).catch(() => box.append(h('p', 'ctx-mood-reason', 'Humeur indisponible.')));
  return box;
}

// Her day for one emotion: the samples of the last 24 hours (0-100 %), oldest on the left.
function curve(values) {
  const box = h('span', 'ctx-emotion-curve');
  if (values.length < 2) return box;
  const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 64 16');
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('preserveAspectRatio', 'none');
  const line = document.createElementNS(NS, 'polyline');
  line.setAttribute('points', values.map((v, i) => `${(i / (values.length - 1) * 62 + 1).toFixed(1)},${(15 - v / 100 * 14).toFixed(1)}`).join(' '));
  svg.append(line); box.append(svg);
  box.title = `Dernières 24 h : de ${Math.min(...values)} à ${Math.max(...values)} %`;
  return box;
}

// ---------------------------------------------------------------- préférences
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const voiceChoice = () => store.get('atelier-voice') || '';
export const setVoiceChoice = v => store.set('atelier-voice', v);
export const autoRead = () => store.get('atelier-autoread') === '1';
export const setAutoRead = v => store.set('atelier-autoread', v ? '1' : '0');
export const getSpeed = () => { const n = Number(store.get('atelier-voice-speed')); return Number.isFinite(n) && n > 0 ? clamp(n, 0.7, 1.5) : 1; };
export const setSpeed = v => { const n = Number(v); if (Number.isFinite(n) && n > 0) store.set('atelier-voice-speed', String(clamp(n, 0.7, 1.5))); };
export const getSilenceMs = () => { const raw = store.get('atelier-voice-silence'); if (raw === null || raw === '') return 1500; const n = Number(raw); return Number.isFinite(n) ? (n <= 0 ? 0 : clamp(n, 500, 5000)) : 1500; };
export const setSilenceMs = v => { const n = Number(v); if (Number.isFinite(n)) store.set('atelier-voice-silence', String(n <= 0 ? 0 : clamp(n, 500, 5000))); };

// ---------------------------------------------------------------- environnement injectable
export class VoiceError extends Error {
  constructor(code, message) { super(message); this.name = 'VoiceError'; this.code = code; }
}
const defaults = () => ({
  fetch: globalThis.fetch?.bind(globalThis), Audio: globalThis.Audio, Blob: globalThis.Blob, URL: globalThis.URL,
  AudioContext: globalThis.AudioContext || globalThis.webkitAudioContext, MediaRecorder: globalThis.MediaRecorder,
  mediaDevices: globalThis.navigator?.mediaDevices, AbortController: globalThis.AbortController,
  now: () => Date.now(), setInterval: (f, ms) => globalThis.setInterval(f, ms), clearInterval: t => globalThis.clearInterval(t),
  setTimeout: (f, ms) => globalThis.setTimeout(f, ms), clearTimeout: t => globalThis.clearTimeout(t),
  token: () => ctx?.state?.token || '',
});
const env = deps => ({ ...defaults(), ...(deps || {}) });

const MIC_ERRORS = {
  unsupported: 'Ce navigateur ne peut pas enregistrer.',
  denied: 'Micro refusé : autorise-le dans la barre d’adresse du navigateur.',
  nomic: 'Aucun micro détecté.',
  busy: 'Le micro est déjà utilisé par une autre application.',
  insecure: 'Le micro exige une page sécurisée (localhost ou https).',
  error: 'Le micro ne répond pas.',
};
const micError = code => new VoiceError(code, MIC_ERRORS[code]);
function classifyMicError(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'PermissionDeniedError') return micError('denied');
  if (n === 'SecurityError') return micError('insecure');
  if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return micError('nomic');
  if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return micError('busy');
  return micError('error');
}

// Niveau sonore de tout micro ouvert (0 à 1) pour dessiner l'anneau.
const levelSources = new Set();
export const getLevel = () => { let m = 0; for (const f of levelSources) m = Math.max(m, f()); return m; };
export const micIsLive = () => levelSources.size > 0;

// Ouvre le micro et un analyseur de niveau ; l'analyseur est facultatif (sans AudioContext, pas de VAD).
async function openMic(e, { echo = true } = {}) {
  if (!e.mediaDevices?.getUserMedia) throw micError('unsupported');
  let stream;
  try { stream = await e.mediaDevices.getUserMedia({ audio: echo ? { echoCancellation: true, noiseSuppression: true } : true }); }
  catch (err) { throw classifyMicError(err); }
  let ac = null; let analyser = null; let buf = null; let smooth = 0; let rawLevel = 0;
  try {
    if (e.AudioContext) {
      ac = new e.AudioContext(); const src = ac.createMediaStreamSource(stream);
      analyser = ac.createAnalyser(); analyser.fftSize = 1024; src.connect(analyser); buf = new Uint8Array(analyser.fftSize);
    }
  } catch { analyser = null; }
  const level = () => {
    if (!analyser) return 0;
    analyser.getByteTimeDomainData(buf);
    let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
    rawLevel = Math.min(1, Math.sqrt(sum / buf.length) * 4);
    smooth = Math.max(rawLevel, smooth * 0.8); return smooth;
  };
  const read = () => level();
  levelSources.add(read);
  const companionSession = ctx?.state?.session?.mode === 'chat' ? ctx.state.session.id : null;
  companionAudio('listening_start', companionSession);
  let closed = false;
  return {
    stream, hasAnalyser: Boolean(analyser), level, rawLevel: () => rawLevel,
    close() {
      if (closed) return; closed = true; levelSources.delete(read);
      if (!levelSources.size) companionAudio('listening_end', companionSession);
      try { stream.getTracks().forEach(t => t.stop()); } catch {}
      try { ac?.close?.(); } catch {}
    },
  };
}

// ---------------------------------------------------------------- détection de silence (pur, testable)
// feed(level, now) renvoie 'speech' (début de parole), 'silence' (fin de parole), 'nospeech' ou null.
export function createVad({ silenceMs = 1500, noSpeechMs = 0, minSpeechMs = 120, calibrateMs = 300, minThreshold = 0.06 } = {}) {
  let start = null; let floor = 0.02; let calibSum = 0; let calibN = 0; let speaking = false; let firstLoud = null; let lastLoud = null; let lastVoice = null; let ended = false;
  const threshold = () => Math.max(minThreshold, floor * 2.5);
  return {
    get speaking() { return speaking; },
    get threshold() { return threshold(); },
    feed(level, t) {
      if (ended) return null;
      if (start === null) start = t;
      if (t - start < calibrateMs) { calibSum += level; calibN += 1; floor = Math.min(0.15, calibSum / calibN); return null; }
      const loud = level > threshold();
      if (loud) {
        if (firstLoud === null || t - lastLoud > 200) firstLoud = t;
        lastLoud = t; lastVoice = t;
        if (!speaking && t - firstLoud >= minSpeechMs) { speaking = true; return 'speech'; }
      } else if (!speaking) floor = Math.min(0.15, floor + (level - floor) * 0.05);
      if (speaking && silenceMs > 0 && t - lastVoice >= silenceMs) { ended = true; return 'silence'; }
      if (!speaking && noSpeechMs > 0 && t - start >= noSpeechMs) { ended = true; return 'nospeech'; }
      return null;
    },
  };
}

// ---------------------------------------------------------------- enregistrement
const PREFERRED_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
// Démarre un enregistrement. Rejette avec VoiceError si le micro est inutilisable.
// Retourne { done, stop, cancel, level }. done -> { status: 'ok'|'cancelled'|'short'|'nospeech', blob?, durationMs, reason }.
export async function startRecording(opts = {}, deps) {
  const e = env(deps);
  const { silenceMs = 1500, noSpeechMs = 0, minMs = 500, maxMs = 3 * 60_000, onLevel, onSpeech } = opts;
  if (!e.MediaRecorder || !e.mediaDevices?.getUserMedia) throw micError('unsupported');
  const mic = await openMic(e);
  let rec;
  try {
    const type = PREFERRED_TYPES.find(t => e.MediaRecorder.isTypeSupported?.(t)) || '';
    rec = new e.MediaRecorder(mic.stream, type ? { mimeType: type } : undefined);
  } catch { mic.close(); throw micError('unsupported'); }
  const chunks = []; const t0 = e.now(); let reason = 'manual'; let cancelled = false; let finished = false;
  const vad = mic.hasAnalyser && (silenceMs > 0 || noSpeechMs > 0) ? createVad({ silenceMs, noSpeechMs }) : null;
  let timer = null; let limit = null;
  let resolve; const done = new Promise(r => { resolve = r; });
  const finish = result => { if (finished) return; finished = true; e.clearInterval(timer); e.clearTimeout(limit); mic.close(); resolve(result); };
  const request = why => { if (finished) return; if (rec.state === 'inactive') return; reason = why; try { rec.stop(); } catch { finish({ status: 'cancelled', durationMs: 0, reason: 'error' }); } };
  rec.ondataavailable = ev => { if (ev.data?.size) chunks.push(ev.data); };
  rec.onerror = () => finish({ status: 'cancelled', durationMs: e.now() - t0, reason: 'error' });
  rec.onstop = () => {
    const durationMs = e.now() - t0;
    if (cancelled) return finish({ status: 'cancelled', durationMs, reason: 'cancel' });
    if (reason === 'nospeech') return finish({ status: 'nospeech', durationMs, reason });
    const BlobCtor = e.Blob || Blob; const blob = new BlobCtor(chunks, { type: rec.mimeType || 'audio/webm' });
    if (durationMs < minMs || blob.size < 800) return finish({ status: 'short', durationMs, reason });
    finish({ status: 'ok', blob, durationMs, reason });
  };
  rec.start();
  limit = e.setTimeout(() => request('max'), maxMs);
  timer = e.setInterval(() => {
    const level = mic.level(); onLevel?.(level);
    if (!vad) return;
    const ev = vad.feed(mic.rawLevel(), e.now());
    if (ev === 'speech') onSpeech?.();
    else if (ev === 'silence') request('silence');
    else if (ev === 'nospeech') request('nospeech');
  }, 50);
  return {
    done, level: mic.level,
    stop: () => request('manual'),
    cancel: () => { cancelled = true; if (rec.state === 'inactive') finish({ status: 'cancelled', durationMs: 0, reason: 'cancel' }); else request('cancel'); },
  };
}

// Envoie un enregistrement à Whisper ; retourne le texte (vide si rien entendu).
export async function transcribe(blob, deps) {
  const e = env(deps);
  const response = await e.fetch('/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0], 'X-Atelier-Token': e.token() }, body: blob });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Transcription impossible.');
  return String(data.text || '').trim();
}

// ---------------------------------------------------------------- moniteur (interruption de la voix)
// Surveille le micro sans enregistrer ; appelle onSpeech() quand l'utilisateur se met à parler.
export async function createVoiceMonitor({ onSpeech, minSpeechMs = 200 } = {}, deps) {
  const e = env(deps);
  const mic = await openMic(e);
  if (!mic.hasAnalyser) { mic.close(); throw micError('unsupported'); }
  const vad = createVad({ silenceMs: 0, noSpeechMs: 0, minSpeechMs, calibrateMs: 300 });
  const timer = e.setInterval(() => { mic.level(); if (vad.feed(mic.rawLevel(), e.now()) === 'speech') { e.clearInterval(timer); onSpeech?.(); } }, 50);
  return { close() { e.clearInterval(timer); mic.close(); } };
}

// ---------------------------------------------------------------- dictée dans la saisie (bouton micro)
let dictation = null;
async function toggleMic() {
  const { $, toast } = ctx; const btn = $('#mic-btn');
  if (dictation) { dictation.stop(); return; }
  let session;
  try { session = await startRecording({ silenceMs: getSilenceMs(), onLevel: l => btn.style.setProperty('--mic-level', l.toFixed(2)) }); }
  catch (e) { return toast(e.message, 'error'); }
  dictation = session; btn.classList.add('live'); btn.setAttribute('aria-label', 'Arrêter la dictée');
  const r = await session.done;
  dictation = null; btn.classList.remove('live'); btn.style.setProperty('--mic-level', '0'); btn.setAttribute('aria-label', 'Dicter avec le micro');
  if (r.status === 'cancelled') return toast('Dictée annulée.', 'info');
  if (r.status === 'short') return toast('Enregistrement trop court, ignoré.', 'info');
  if (r.status === 'nospeech') return toast('Rien entendu. Réessaie plus près du micro.', 'info');
  btn.classList.add('busy');
  try {
    const text = await transcribe(r.blob);
    if (!text) return toast('Rien entendu. Réessaie plus près du micro.', 'info');
    const prompt = $('#prompt'); prompt.value = (prompt.value.trim() ? prompt.value.trimEnd() + ' ' : '') + text;
    prompt.dispatchEvent(new Event('input')); prompt.focus();
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.classList.remove('busy'); }
}

// La conversation vocale mains libres passe par l'appel (public/call.js), qui utilise createConversation ci-dessous.

// Réponse en morceaux pour la conversation : push() à chaque morceau reçu, close() à la fin du tour.
// L'objet se parcourt avec for await, morceau par morceau, et s'arrête après close().
export function createReplyStream() {
  const chunks = []; let closed = false; let wake = null;
  const ping = () => { if (wake) { const w = wake; wake = null; w(); } };
  return {
    push(chunk) { if (!closed && chunk) { chunks.push(String(chunk)); ping(); } },
    close() { closed = true; ping(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (chunks.length) { yield chunks.shift(); continue; }
        if (closed) return;
        await new Promise(r => { wake = r; });
      }
    },
  };
}

// ---------------------------------------------------------------- nettoyage du texte à lire
const plain = text => String(text).replace(/```[\s\S]*?```/g, ' (code) ').replace(/`([^`]*)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s{0,3}(#{1,6}|[-*+>]|\d+\.)\s+/gm, '').replace(/[*_~|]/g, '').replace(/https?:\/\/\S+/g, ' lien ').replace(/\s+/g, ' ').trim();
const cleanSentence = s => plain(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const speakable = s => /[\p{L}\p{N}]/u.test(s);

// Découpe un texte reçu par morceaux en phrases à lire. Saute les blocs de code (même coupés entre deux morceaux).
export function createSplitter({ minLen = 12, maxLen = 300 } = {}) {
  let pending = ''; let inFence = false; let carry = ''; let hold = '';
  const out = [];
  const emit = raw => {
    const s = cleanSentence(raw); if (!s || !speakable(s)) return;
    const full = carry ? `${carry} ${s}` : s;
    if (full.length < minLen) { carry = full; return; }
    carry = ''; out.push(full);
  };
  // Pull complete sentences out of `pending`; a sentence mark at the very end waits for more text.
  const extract = () => {
    for (;;) {
      const m = /[.!?…]+["'”»)\]]*(?:\s+|$)|\n+/.exec(pending);
      let end = -1;
      if (m) {
        const atEnd = m.index + m[0].length >= pending.length;
        if (!atEnd || /\s$/.test(m[0])) end = m.index + m[0].length;
      }
      if (end < 0 && pending.length > maxLen) {
        const cut = Math.max(pending.lastIndexOf(', ', maxLen), pending.lastIndexOf(' ', maxLen)); end = cut > 40 ? cut + 1 : maxLen;
      }
      if (end < 0) break;
      const piece = pending.slice(0, end); pending = pending.slice(end); emit(piece);
    }
  };
  const drain = () => {
    const rest = cleanSentence(pending); pending = '';
    if (rest && speakable(rest)) { out.push(carry ? `${carry} ${rest}` : rest); carry = ''; }
    else if (carry) { out.push(carry); carry = ''; }
  };
  const take = () => out.splice(0);
  return {
    push(chunk) {
      let buf = hold + String(chunk); hold = '';
      while (buf) {
        const i = buf.indexOf('```');
        if (inFence) {
          if (i < 0) { hold = /`{1,2}$/.exec(buf)?.[0] || ''; break; }
          buf = buf.slice(i + 3); inFence = false; continue;
        }
        if (i < 0) {
          const tail = /`{1,2}$/.exec(buf)?.[0] || ''; hold = tail;
          pending += buf.slice(0, buf.length - tail.length); extract(); break;
        }
        pending += buf.slice(0, i); extract(); drain(); buf = buf.slice(i + 3); inFence = true;
      }
      return take();
    },
    flush() { if (!inFence) pending += hold; hold = ''; extract(); drain(); inFence = false; return take(); },
    reset() { pending = ''; inFence = false; carry = ''; hold = ''; out.length = 0; },
  };
}
// ---------------------------------------------------------------- sortie audio déverrouillée
// Les navigateurs n'autorisent le son que juste après un clic ; en conversation, la voix arrive des
// secondes plus tard et un nouvel élément <audio> serait bloqué. unlockAudio(), appelé au clic, ouvre un
// contexte audio qui reste autorisé : toutes les phrases y passent. Son analyseur donne le niveau de la voix.
let output = null;
export function unlockAudio(deps) {
  const e = env(deps);
  if (!output) {
    if (!e.AudioContext) return null;
    try {
      const ac = new e.AudioContext(); const analyser = ac.createAnalyser(); analyser.fftSize = 512; analyser.connect(ac.destination);
      output = { ac, analyser, buf: new Uint8Array(analyser.fftSize), playing: 0 };
    } catch { return null; }
  }
  try { output.ac.resume?.()?.catch?.(() => {}); } catch {}
  return output;
}
// Niveau de la voix qui sort (0 à 1), 0 quand rien ne joue.
export function outputLevel() {
  if (!output?.playing) return 0;
  output.analyser.getByteTimeDomainData(output.buf);
  let sum = 0; for (let i = 0; i < output.buf.length; i++) { const v = (output.buf[i] - 128) / 128; sum += v * v; }
  return Math.min(1, Math.sqrt(sum / output.buf.length) * 4);
}

// ---------------------------------------------------------------- lecture au fil de l'eau
// Cache mémoire des phrases déjà synthétisées (clé : voix, vitesse, texte).
const synthCache = new Map();
export function clearSpeechCache() { synthCache.clear(); }
export const speechCacheSize = () => synthCache.size;

export function createSpeaker(opts = {}, deps) {
  const e = env(deps);
  const companionSession = opts.sessionId || (ctx?.state?.session?.mode === 'chat' ? ctx.state.session.id : null);
  const companionTurn = opts.turnId || ctx?.state?.session?.companionTurn || null;
  const { voice = voiceChoice, speed = getSpeed, onState, onError, prefetch = 2, cacheSize = 80 } = opts;
  const splitter = createSplitter();
  let gen = 0; let queue = []; let ended = false; let running = false; let state = 'idle';
  let audio = null; let audioEnd = null; let wake = null; let finished = null; let speedOverride = null; let voiceOverride = null;
  const setState = s => { if (s !== state) { state = s; try { onState?.(s); } catch {} } };
  const newFinished = () => { let resolve; const p = new Promise(r => { resolve = r; }); return { p, resolve }; };
  const curVoice = () => voiceOverride ?? (typeof voice === 'function' ? voice() : voice);
  const curSpeed = () => speedOverride ?? (typeof speed === 'function' ? speed() : speed);

  async function synth(item) {
    const hit = synthCache.get(item.key);
    if (hit) { synthCache.delete(item.key); synthCache.set(item.key, hit); return hit; }
    const ctrl = e.AbortController ? new e.AbortController() : null; item.ctrl = ctrl;
    const response = await e.fetch('/api/voice/speak', { method: 'POST', signal: ctrl?.signal,
      headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': e.token() },
      body: JSON.stringify({ text: item.text, voice: item.voice || undefined, speed: item.speed }) });
    if (!response.ok) { const d = await response.json().catch(() => ({})); throw new Error(d.error || 'Lecture impossible.'); }
    const blob = await response.blob();
    synthCache.set(item.key, blob); while (synthCache.size > cacheSize) synthCache.delete(synthCache.keys().next().value);
    return blob;
  }
  function ahead() { queue.slice(0, prefetch).forEach(item => { if (!item.promise) { item.promise = synth(item); item.promise.catch(() => {}); } }); }
  function enqueue(sentences) {
    for (const text of sentences) {
      const v = curVoice(); const sp = curSpeed();
      queue.push({ text, voice: v, speed: sp, key: `${v}|${sp}|${text}`, promise: null, ctrl: null });
    }
    if (sentences.length) { ahead(); if (wake) { const w = wake; wake = null; w(); } if (!running) run(); }
  }
  const notifier = () => {
    const playbackId = globalThis.crypto?.randomUUID?.() || `play-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return name => { companionAudio(name, companionSession, playbackId, companionTurn); try { opts.onPlayback?.({ name, session_id: companionSession, playback_id: playbackId, turn_id: companionTurn }); } catch {} };
  };
  // Through the unlocked audio context (conversation): allowed long after the click, and measurable.
  function playThrough(out, blob, myGen) {
    return new Promise(resolve => {
      const notify = notifier(); let over = false; let started = false; let source = null;
      const end = ok => {
        if (over) return; over = true; audioEnd = null;
        if (started) { out.playing = Math.max(0, out.playing - 1); notify('speech_end'); }
        try { source?.disconnect(); } catch {} resolve(ok);
      };
      audioEnd = () => { try { source?.stop(); } catch {} end(false); };
      Promise.resolve().then(() => blob.arrayBuffer()).then(bytes => out.ac.decodeAudioData(bytes)).then(buffer => {
        if (over || gen !== myGen) return end(false);
        source = out.ac.createBufferSource(); source.buffer = buffer; source.connect(out.analyser);
        source.onended = () => end(true);
        source.start(); started = true; out.playing += 1; notify('speech_start'); setState('speaking');
      }).catch(() => { end(false); if (gen === myGen) fail('Lecture impossible : le son de cette phrase n’a pas pu être lu.'); });
    });
  }
  function playBlob(blob, myGen) {
    if (opts.output) return playThrough(opts.output, blob, myGen);
    return new Promise(resolve => {
      const url = e.URL.createObjectURL(blob); const a = new e.Audio(url); audio = a; let over = false;
      let playbackReported = false;
      const notify = notifier();
      const end = ok => { if (over) return; over = true; if (playbackReported) notify('speech_end'); if (audio === a) audio = null; try { e.URL.revokeObjectURL?.(url); } catch {} audioEnd = null; resolve(ok); };
      audioEnd = () => end(false);
      a.onended = () => end(true); a.onerror = () => end(false);
      Promise.resolve().then(() => a.play()).then(() => { if (gen === myGen && !over) { playbackReported = true; notify('speech_start'); setState('speaking'); } }).catch(() => { end(false); if (gen === myGen) fail('Le navigateur a bloqué la lecture : clique sur « Écouter ».'); });
    });
  }
  function fail(message) { const f = finished; finished = null; stopAll(); try { onError?.(message); } catch {} f?.resolve(false); }
  async function run() {
    running = true; const myGen = gen;
    try {
      for (;;) {
        if (gen !== myGen) return;
        const item = queue[0];
        if (!item) { if (ended) break; await new Promise(r => { wake = r; }); continue; }
        ahead(); if (state !== 'speaking') setState('loading');
        let blob;
        try { blob = await item.promise; } catch (err) { if (gen !== myGen) return; return fail(err.message || 'Lecture impossible.'); }
        if (gen !== myGen) return;
        queue.shift(); ahead();
        await playBlob(blob, myGen);
        if (gen === myGen && queue.length) setState('loading');
      }
      if (gen === myGen) { const f = finished; finished = null; ended = false; setState('idle'); f?.resolve(true); }
    } finally { if (gen === myGen) running = false; }
  }
  function stopAll() {
    gen += 1; running = false; ended = false;
    for (const item of queue) { try { item.ctrl?.abort(); } catch {} }
    queue = []; splitter.reset();
    const end = audioEnd;
    if (audio) { try { audio.pause(); } catch {} audio = null; }
    end?.();
    if (wake) { const w = wake; wake = null; w(); }
    setState('idle');
  }
  return {
    get state() { return state; },
    get speaking() { return state !== 'idle'; },
    setSpeed(v) { const n = Number(v); if (Number.isFinite(n) && n > 0) speedOverride = clamp(n, 0.7, 1.5); },
    setVoice(v) { voiceOverride = v; },
    push(text) { if (!finished) finished = newFinished(); enqueue(splitter.push(text)); },
    end() {
      enqueue(splitter.flush());
      if (!running && !queue.length) { const f = finished; finished = null; ended = false; setState('idle'); f?.resolve(true); return Promise.resolve(true); }
      if (!finished) finished = newFinished();
      ended = true;
      if (wake) { const w = wake; wake = null; w(); } if (!running) run();
      return finished.p;
    },
    stop() { const f = finished; finished = null; stopAll(); f?.resolve(false); },
  };
}

// ---------------------------------------------------------------- lecture d'un texte complet (bouton « Écouter »)
let current = null;
export function stopSpeaking() { if (current) { const s = current; current = null; s.stop(); } }
export async function speak(text) {
  if (current) { stopSpeaking(); return; }
  const sp = createSpeaker({ onError: m => ctx?.toast?.(m, 'error') }); current = sp;
  sp.push(String(text).slice(0, 8000));
  try { await sp.end(); } finally { if (current === sp) current = null; }
}

// ---------------------------------------------------------------- appui long pour parler
// pttKeyDown / pttKeyUp : à appeler sur keydown / keyup de la touche choisie.
export function createPushToTalk({ onResult, onError, onState, holdMs = 250 } = {}, deps) {
  const e = env(deps);
  let held = false; let session = null; let pressedAt = 0; let result = null;
  async function cycle() {
    onState?.('listening');
    try { session = await startRecording({ silenceMs: 0, maxMs: 60_000 }, deps); }
    catch (err) { held = false; session = null; onState?.('idle'); onError?.(err.message); return { status: 'error' }; }
    if (!held) { // released while the microphone was opening
      session.cancel(); await session.done; session = null; onState?.('idle'); return { status: 'tap' };
    }
    const r = await session.done; session = null;
    if (r.status !== 'ok') { onState?.('idle'); if (r.status === 'short') onError?.('Enregistrement trop court, ignoré.'); return { status: r.status }; }
    onState?.('transcribing');
    try { const text = await transcribe(r.blob, deps); onState?.('idle'); if (text) onResult?.(text); else onError?.('Rien entendu.'); return { status: text ? 'ok' : 'empty', text }; }
    catch (err) { onState?.('idle'); onError?.(err.message); return { status: 'error' }; }
  }
  return {
    get held() { return held; },
    keydown(ev) { if (ev?.repeat || held) return result; held = true; pressedAt = e.now(); result = cycle(); return result; },
    keyup() {
      if (!held) return result; held = false;
      if (session) { if (e.now() - pressedAt < holdMs) session.cancel(); else session.stop(); }
      return result;
    },
  };
}
let pttShared = null;
export function pttKeyDown(handlers, ev) { if (!pttShared || handlers) pttShared = createPushToTalk(handlers); return pttShared.keydown(ev); }
export function pttKeyUp() { return pttShared?.keyup(); }

// ---------------------------------------------------------------- mode conversation mains libres
export function createConversation({ send, deps, bargeIn = true, maxEmpty = 2, silenceMs = getSilenceMs, noSpeechMs = 15_000, speakerOptions } = {}) {
  const listeners = {}; let state = 'idle'; let active = false; let session = null; let monitor = null; let speaker = null;
  let reply = null; let empties = 0; let interrupted = false;
  const emit = (name, value) => { for (const f of listeners[name] || []) { try { f(value); } catch {} } };
  const setState = s => { if (s !== state) { state = s; emit('state', s); } };
  const closeMonitor = () => { monitor?.close(); monitor = null; };
  const finishReply = () => { if (reply) { const r = reply; reply = null; r(); } };

  async function armMonitor() {
    if (!bargeIn || monitor) return;
    try { monitor = await createVoiceMonitor({ onSpeech: () => { if (!active || !reply) return; interrupted = true; speaker?.stop(); emit('interrupt'); finishReply(); } }, deps); }
    catch { monitor = null; }
  }
  function ensureSpeaker() {
    if (speaker) return speaker;
    speaker = createSpeaker({ ...speakerOptions, onState: s => { if (s === 'speaking' && active && reply) { setState('speaking'); armMonitor(); } speakerOptions?.onState?.(s); }, onError: m => emit('error', m) }, deps);
    return speaker;
  }
  const feed = chunk => { if (!active || !reply || interrupted || !chunk) return; ensureSpeaker().push(chunk); };
  const endReply = () => { if (!active || !reply) return; if (interrupted) return finishReply(); ensureSpeaker().end().then(() => finishReply()); };

  async function turn(text) {
    interrupted = false; setState('thinking');
    await new Promise(resolve => {
      reply = resolve;
      Promise.resolve().then(() => send(text)).then(async value => {
        if (typeof value === 'string') { feed(value); endReply(); }
        else if (value && typeof value[Symbol.asyncIterator] === 'function') { for await (const part of value) { if (!active || interrupted) break; feed(String(part)); } endReply(); }
        else if (value && typeof value[Symbol.iterator] === 'function') { for (const part of value) feed(String(part)); endReply(); }
        else if (value === false) finishReply(); // caller declined to answer
      }).catch(err => { emit('error', err?.message || 'Envoi impossible.'); finishReply(); });
    });
    reply = null; closeMonitor(); speaker?.stop();
  }

  async function loop() {
    while (active) {
      setState('listening');
      try { session = await startRecording({ silenceMs: typeof silenceMs === 'function' ? silenceMs() : silenceMs, noSpeechMs, onLevel: l => emit('level', l) }, deps); }
      catch (err) { emit('error', err.message); return end('error'); }
      const r = await session.done; session = null;
      if (!active) return;
      if (r.status === 'cancelled') return end('stopped');
      if (r.status !== 'ok') { empties += 1; if (empties >= maxEmpty) return end('silence'); continue; }
      setState('transcribing');
      let text = '';
      try { text = await transcribe(r.blob, deps); } catch (err) { emit('error', err.message); return end('error'); }
      if (!active) return;
      if (!text) { empties += 1; if (empties >= maxEmpty) return end('silence'); continue; }
      empties = 0; emit('transcript', text);
      await turn(text);
    }
  }
  function end(reason) {
    if (!active && state === 'idle') return;
    active = false; session?.cancel(); session = null; closeMonitor(); speaker?.stop(); finishReply(); setState('idle'); emit('end', reason);
  }
  return {
    get state() { return state; },
    get active() { return active; },
    level: () => session?.level?.() || 0,
    on(name, fn) { (listeners[name] ||= new Set()).add(fn); return () => listeners[name].delete(fn); },
    start() { if (active) return; active = true; empties = 0; loop().catch(err => { emit('error', err?.message || 'Conversation interrompue.'); end('error'); }); },
    stop() { end('stopped'); },
    feed, endReply,
  };
}

let conversation = null; const conversationHandlers = {};
export function onConversation(name, fn) { (conversationHandlers[name] ||= new Set()).add(fn); return () => conversationHandlers[name].delete(fn); }
export function startConversation({ send, ...rest } = {}) {
  if (conversation?.active) return conversation;
  conversation = createConversation({ send, ...rest });
  for (const name of ['state', 'transcript', 'error', 'end', 'interrupt', 'level']) conversation.on(name, v => { for (const f of conversationHandlers[name] || []) f(v); });
  conversation.start(); return conversation;
}
export function stopConversation() { conversation?.stop(); }
export const conversationActive = () => Boolean(conversation?.active);
export const conversationState = () => conversation?.state || 'idle';
export const feedReply = chunk => conversation?.feed(chunk);
export const endReply = () => conversation?.endReply();
