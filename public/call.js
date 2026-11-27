// Appel vocal : un seul bouton pour parler avec la voix (src/call.mjs côté serveur).
//
// L'appel se passe dans la conversation ouverte de Discuter : un bandeau en haut (ligne, durée, état,
// oscilloscope, micro, raccrocher), le fil en dessous, où tes phrases et ses réponses s'écrivent comme
// d'habitude. D'autres lignes viennent de Réglages › Voix ou du profil (nom, description, consignes, couleur) ; une
// ligne éphémère ouvre une discussion jamais écrite sur le disque, effacée quand on la quitte.
//
// Déroulé : choisir la ligne → « ça sonne… » pendant que le modèle prépare son « allô » (message caché du fil)
// → l'assistant décroche et parle le premier → mains libres (voice.js : écoute, transcription, réponse lue
// phrase par phrase, on peut lui couper la parole) → raccrocher. Aucun son n'est généré ici (ni sonnerie ni
// bips, retirés le 25/11) : seule la voix.
//
// Touches (hors champ de saisie) : 1 à 9 choisir la ligne, Entrée appeler, m micro ; Échap raccroche partout.

import { createConversation, createSpeaker, unlockAudio, outputLevel, getLevel, getSilenceMs } from './voice.js';

const h = (tag, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const svg = (paths) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = paths; return s; };
const ICON_PHONE = '<path d="M7.2 3.5h-2a1.7 1.7 0 00-1.7 1.9 15.5 15.5 0 0015.1 15.1 1.7 1.7 0 001.9-1.7v-2a1.2 1.2 0 00-.9-1.1l-3.3-.9a1.2 1.2 0 00-1.2.4l-1.2 1.4a11.6 11.6 0 01-5.3-5.3l1.4-1.2a1.2 1.2 0 00.4-1.2l-.9-3.3a1.2 1.2 0 00-1.1-.9z"/>';
const ICON_HANGUP = '<path d="M3.2 14.6l-.1-1.9a1.7 1.7 0 011.3-1.8 22 22 0 0115.2 0 1.7 1.7 0 011.3 1.8l-.1 1.9a1.2 1.2 0 01-1.1 1.1l-3 .2a1.2 1.2 0 01-1.2-.8l-.5-1.7a12 12 0 00-6 0l-.5 1.7a1.2 1.2 0 01-1.2.8l-3-.2a1.2 1.2 0 01-1.1-1.1z"/>';
const ICON_MIC = '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5"/>';
const ICON_MIC_OFF = '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5M4 4l16 16"/>';
const ICON_CLOSE = '<path d="M6 6l12 12M18 6L6 18"/>';

// What the state line says for each moment of the call.
const STATES = {
  ringing: () => 'ça sonne…', listening: name => `${name} t’écoute`, transcribing: () => 'transcription…',
  thinking: () => 'réponse en préparation…', speaking: name => `${name} parle`, muted: () => 'micro coupé',
};
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); const m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const typingIn = t => t?.closest?.('input, textarea, select, [contenteditable="true"]');

let ctx; let bar; let btn; let call = null; let line = 'voice';
const el = {};
const name = () => ctx.state.assistant || 'OPPY';
// The lines come from the server (src/call.mjs): { id, name, description, ephemeral, color }. « {nom} » in a description is the assistant's name.
const lineList = () => (ctx.state.status?.voice?.ok ? ctx.state.status?.call?.lines || [] : []);
const lines = () => lineList().map(l => l.id);
function lineOf(id) {
  const list = lineList(); const i = list.findIndex(l => l.id === id); const l = list[i] || { id, name: id, description: '', color: 'accent' };
  const desc = (l.description || (l.ephemeral ? 'Dans une discussion éphémère, effacée quand tu la quittes.' : '')).replaceAll('{nom}', name());
  return { ...l, n: i + 1, label: l.name, desc };
}

export function initCall(c) {
  ctx = c;
  btn = document.getElementById('call-btn');
  build();
  btn?.addEventListener('click', () => (call ? hangUp() : bar.hidden ? open() : close()));
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('pagehide', () => { if (call) hangUp(); });
}

/** Shows the call button only where a voice service answers and the server offers a line. */
export function refreshCall() {
  if (!btn) return;
  btn.hidden = !lines().length && !call;
  const label = call ? 'Raccrocher' : `Appeler ${name()}`; btn.title = label; btn.setAttribute('aria-label', label);
  btn.classList.toggle('live', Boolean(call)); btn.setAttribute('aria-pressed', String(Boolean(call)));
}
export const callActive = () => Boolean(call);

// ---------------------------------------------------------------- construction
function build() {
  bar = h('section', 'call-bar'); bar.id = 'call-bar'; bar.hidden = true; bar.setAttribute('aria-label', 'Appel');
  bar.dataset.stage = 'choose'; bar.dataset.line = 'voice';

  // Choosing the line.
  const choose = h('div', 'call-choose');
  el.options = h('div', 'call-lines'); el.options.setAttribute('role', 'radiogroup'); el.options.setAttribute('aria-label', 'Ligne');
  el.dial = h('button', 'call-dial'); el.dial.type = 'button'; el.dial.append(svg(ICON_PHONE), h('span', '', 'appeler'), h('kbd', '', 'entrée'));
  el.dial.addEventListener('click', () => dial());
  el.close = h('button', 'call-close'); el.close.type = 'button'; el.close.setAttribute('aria-label', 'Fermer'); el.close.title = 'Fermer (Échap)'; el.close.append(svg(ICON_CLOSE));
  el.close.addEventListener('click', () => close());
  el.desc = h('p', 'call-desc');
  choose.append(h('span', 'call-tag', 'appel'), el.options, el.dial, el.close, el.desc);

  // The call itself.
  const live = h('div', 'call-live');
  const who = h('div', 'call-id');
  el.who = h('span', 'call-who'); el.where = h('span', 'call-where');
  el.state = h('span', 'call-state'); el.state.setAttribute('role', 'status'); el.state.setAttribute('aria-live', 'polite');
  who.append(el.who, el.where, el.state);
  el.scope = h('canvas', 'call-scope'); el.scope.setAttribute('aria-hidden', 'true');
  el.timer = h('span', 'call-timer', '00:00'); el.timer.setAttribute('aria-hidden', 'true');
  el.mute = h('button', 'call-ctl'); el.mute.type = 'button'; el.mute.setAttribute('aria-pressed', 'false');
  el.mute.addEventListener('click', () => setMuted(!call?.muted));
  el.hang = h('button', 'call-hang'); el.hang.type = 'button'; el.hang.append(svg(ICON_HANGUP), h('span', '', 'raccrocher'), h('kbd', '', 'échap'));
  el.hang.addEventListener('click', () => hangUp());
  live.append(who, el.scope, el.timer, el.mute, el.hang);

  bar.append(choose, live);
  const view = document.getElementById('chat-view');
  view.insertBefore(bar, view.firstChild);
  renderMute(false);
}

function renderChoice() {
  const available = lines(); if (!available.includes(line)) line = available[0] || 'voice';
  el.options.replaceChildren(...available.map(id => {
    const def = lineOf(id); const b = h('button', 'call-line'); b.type = 'button'; b.dataset.line = id; b.dataset.tone = def.color || 'accent';
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(id === line)); b.tabIndex = id === line ? 0 : -1;
    b.append(h('span', 'call-line-key', String(def.n)), h('span', 'call-line-name', def.label));
    b.addEventListener('click', () => pick(id));
    return b;
  }));
  const current = lineOf(line); bar.dataset.line = line; bar.dataset.tone = current.color || 'accent'; el.desc.textContent = current.desc;
}
function pick(id) {
  if (call || !lines().includes(id)) return;
  line = id; renderChoice(); el.options.querySelector(`[data-line="${id}"]`)?.focus();
}

function open() {
  if (!lines().length) return ctx.toast('L’appel demande le service de voix.', 'info');
  bar.hidden = false; bar.dataset.stage = 'choose'; renderChoice();
  requestAnimationFrame(() => (el.options.querySelector('[aria-checked="true"]') || el.dial).focus());
}
function close() {
  if (call) return;
  bar.hidden = true; btn?.focus();
}

function onKey(e) {
  if (bar.hidden) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); return call ? hangUp() : close(); }
  if (e.ctrlKey || e.metaKey || e.altKey || typingIn(e.target)) return;
  if (bar.dataset.stage === 'choose') {
    const digit = /^[1-9]$/.test(e.key);
    if (!bar.contains(e.target) && !digit) return;
    const ids = lines();
    if (digit) { const id = ids[Number(e.key) - 1]; if (!id) return; pick(id); }
    else if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(e.key) && e.target.closest?.('.call-line')) {
      const i = ids.indexOf(line); pick(ids[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]);
    } else if (e.key === 'Enter' && e.target.closest?.('.call-line, .call-dial')) dial();
    else return;
    e.preventDefault(); e.stopImmediatePropagation(); return;
  }
  if (e.key === 'm' || e.key === 'M') { e.preventDefault(); e.stopImmediatePropagation(); setMuted(!call?.muted); }
}

// ---------------------------------------------------------------- l'appel
async function dial() {
  if (call || !lines().includes(line)) return;
  const out = unlockAudio(); // inside the click or the key: the only moment sound may start later
  const c = call = { line, out, muted: false, streams: new Set(), started: 0, sessionId: null, conversation: null, frame: 0, wake: null, ended: false };
  const current = lineOf(line); bar.dataset.stage = 'live'; bar.dataset.line = line; bar.dataset.tone = current.color || 'accent';
  el.who.textContent = name(); el.where.textContent = `ligne ${current.n} · ${current.label}`; el.timer.textContent = '00:00';
  setState('ringing'); refreshCall(); el.hang.focus();
  try { c.wake = await navigator.wakeLock?.request('screen'); } catch {}
  startScope(c);
  try {
    await ctx.prepareCall(line);
    if (c.ended) return;
    // The « allô »: « ça sonne… » while the model prepares it, then she picks up. Its message stays hidden in the thread.
    const speaker = createSpeaker({ output: out || undefined, onState: s => { if (s === 'speaking') setState('speaking'); }, onError: m => ctx.toast(m, 'error') });
    c.greeting = speaker; let picked = false;
    for await (const part of ctx.voiceSend('…', { call: line, pickup: true })) {
      if (c.ended) break;
      if (!picked) { picked = true; c.started = Date.now(); c.sessionId = ctx.state.session?.id || null; }
      speaker.push(part);
    }
    if (c.ended) { speaker.stop(); return; }
    if (!picked) throw new Error(ctx.state.session?.status === 'error' ? 'La réponse a échoué : regarde le message dans la conversation.' : 'Pas de réponse.');
    c.sessionId ||= ctx.state.session?.id || null;
    await speaker.end(); c.greeting = null;
    if (c.ended) return;
    // Then hands free, until you hang up: silences never end a call.
    c.conversation = createConversation({
      send: text => { if (moved(c)) { hangUp({ reason: 'conversation quittée' }); return false; } return ctx.voiceSend(text, { call: c.line }); },
      bargeIn: true, maxEmpty: Infinity, silenceMs: getSilenceMs, noSpeechMs: 30_000,
      speakerOptions: { ...(out ? { output: out } : {}), ...(c.sessionId ? { sessionId: c.sessionId } : {}) },
      deps: { mediaDevices: mutableMic(c) },
    });
    c.conversation.on('state', s => { if (s !== 'idle') setState(s); });
    c.conversation.on('interrupt', () => cancelRun(c));
    c.conversation.on('error', m => ctx.toast(m, 'error'));
    c.conversation.on('end', reason => { if (!c.ended && reason === 'error') hangUp({ reason: 'ligne coupée' }); });
    c.conversation.start();
  } catch (e) {
    if (c.ended) return;
    ctx.toast(e?.message || 'L’appel n’a pas abouti.', 'error');
    hangUp({ reason: 'pas de réponse' });
  }
}
// Leaving the conversation of the call (another one opened, a new page) ends the call.
const moved = c => Boolean(c.sessionId) && ctx.state.session?.id !== c.sessionId;

// The microphone of the call: muting disables its tracks, so listening hears silence instead of stopping.
function mutableMic(c) {
  const real = navigator.mediaDevices;
  return { getUserMedia: async constraints => {
    const stream = await real.getUserMedia(constraints); c.streams.add(stream);
    for (const t of stream.getAudioTracks()) { t.enabled = !c.muted; t.addEventListener('ended', () => c.streams.delete(stream)); }
    return stream;
  } };
}
function setMuted(on) {
  if (!call) return;
  call.muted = on;
  for (const s of call.streams) for (const t of s.getAudioTracks()) t.enabled = !on;
  renderMute(on);
  setState(on ? 'muted' : call.conversation?.state && call.conversation.state !== 'idle' ? call.conversation.state : bar.dataset.state);
}
function renderMute(on) {
  el.mute.replaceChildren(svg(on ? ICON_MIC_OFF : ICON_MIC), h('span', '', on ? 'micro coupé' : 'micro'), h('kbd', '', 'm'));
  el.mute.setAttribute('aria-pressed', String(on)); el.mute.classList.toggle('on', on);
  el.mute.setAttribute('aria-label', on ? 'Rallumer le micro' : 'Couper le micro');
}
function setState(s) {
  if (!call) return;
  if (call.muted && s !== 'muted' && s !== 'speaking' && s !== 'thinking' && s !== 'ringing') s = 'muted';
  bar.dataset.state = s; el.state.textContent = (STATES[s] || (() => ''))(name());
}

function cancelRun(c) {
  const id = c.sessionId || ctx.state.session?.id; if (!id) return;
  fetch(`/api/sessions/${id}/cancel`, { method: 'POST', headers: { 'X-Atelier-Token': ctx.state.token } }).catch(() => {});
}

function hangUp({ reason = '' } = {}) {
  const c = call; if (!c || c.ended) return;
  c.ended = true; c.greeting?.stop(); c.conversation?.stop();
  // An answer still being written stops too: what was said stays in the conversation.
  if (ctx.state.busy && (!c.sessionId || ctx.state.session?.id === c.sessionId)) cancelRun(c);
  for (const s of c.streams) for (const t of s.getTracks()) t.stop();
  try { c.wake?.release(); } catch {}
  const length = c.started ? clock(Date.now() - c.started) : '';
  if (length) el.timer.textContent = length;
  bar.dataset.state = 'ended'; el.state.textContent = `${reason || 'appel terminé'}${length ? ' · ' + length : ''}`;
  call = null; refreshCall(); renderMute(false);
  setTimeout(() => {
    cancelAnimationFrame(c.frame);
    if (call) return; // a new call already started
    bar.hidden = true; bar.dataset.stage = 'choose'; bar.dataset.state = '';
  }, 1800);
}

// ---------------------------------------------------------------- oscilloscope
// One trace across the band, like an old scope: flat with a faint hum when nobody speaks, your voice in cyan
// while listening, the assistant's in the line's colour while speaking. The amplitude is the real level.
function startScope(c) {
  const canvas = el.scope; const g = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let phase = 0; let shown = 0; let colors = null; let colorKey = '';
  const readColors = () => { const cs = getComputedStyle(bar); return { grid: cs.getPropertyValue('--border').trim(), you: cs.getPropertyValue('--you').trim(), her: cs.getPropertyValue('--call-tone').trim(), idle: cs.getPropertyValue('--text-faint').trim() }; };
  const draw = () => {
    if (c.ended && bar.dataset.state !== 'ended') return;
    const dpr = Math.min(2, window.devicePixelRatio || 1); const w = canvas.clientWidth; const hgt = canvas.clientHeight;
    if (!w || !hgt) { c.frame = requestAnimationFrame(draw); return; }
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr); }
    const key = bar.dataset.line + document.documentElement.dataset.theme + document.documentElement.dataset.accent;
    if (!colors || key !== colorKey) { colors = readColors(); colorKey = key; }
    const s = bar.dataset.state; const talking = s === 'speaking'; const hearing = s === 'listening';
    const target = talking ? outputLevel() : hearing ? getLevel() : 0;
    shown += (target - shown) * 0.3;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hgt);
    g.strokeStyle = colors.grid; g.lineWidth = 1; g.beginPath();
    for (let x = 0; x <= w; x += Math.max(32, w / 14)) { g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, hgt); }
    g.moveTo(0, Math.round(hgt / 2) + 0.5); g.lineTo(w, Math.round(hgt / 2) + 0.5); g.stroke();
    const amp = (hgt / 2 - 3) * Math.min(1, shown * 1.6) + (s === 'ringing' || s === 'thinking' ? 2 : 0.8);
    g.strokeStyle = talking && shown > 0.01 ? colors.her : hearing && shown > 0.02 ? colors.you : colors.idle;
    g.lineWidth = 1.6; g.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const t = x / w; const env = Math.sin(Math.PI * t);
      const y = hgt / 2 + amp * env * (0.6 * Math.sin(t * 22 + phase) + 0.3 * Math.sin(t * 57 - phase * 1.7) + 0.1 * Math.sin(t * 131 + phase * 3.1));
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
    if (!still) phase += 0.12 + shown * 0.5;
    if (c.started && !c.ended) el.timer.textContent = clock(Date.now() - c.started);
    if (!c.ended) c.frame = requestAnimationFrame(draw);
  };
  c.frame = requestAnimationFrame(draw);
}
