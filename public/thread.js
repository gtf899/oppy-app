// Le fil de la conversation : messages, lignes d'outil, demandes d'accord et questions, groupes d'actions,
// et le suivi du bas du fil pendant qu'une réponse arrive.
import { $, $$, state, node, icon, button, clock, baseName, setMarkdown, toast, api, action, toolMeta } from './core.js';

// Actions qui vivent dans app.js (elles rechargent la conversation) : branchées au démarrage.
let hooks = { openRewind: () => {}, openFile: () => {}, undo: () => {} };
function initThread(h) { hooks = { ...hooks, ...h }; }
const openRewind = (...a) => hooks.openRewind(...a);
const openFile = (...a) => hooks.openFile(...a);
const undo = (...a) => hooks.undo(...a);

function attachmentView(list) {
  const wrap = node('div', 'message-attachments');
  for (const a of list) {
    if (a.kind === 'image') {
      // Juste envoyee, l'image n'a pas encore d'adresse serveur : apercu local.
      const src = a.dataUrl || `/api/attachments/${a.file}`;
      const link = node('a', 'attach-thumb'); link.href = src; link.target = '_blank'; link.title = a.name;
      const img = node('img'); img.src = src; img.alt = a.name; img.loading = 'lazy'; link.append(img); wrap.append(link);
    } else { const chip = node('span', 'attach-file'); chip.append(icon('doc'), node('span', '', a.name)); wrap.append(chip); }
  }
  return wrap;
}

// ---------------------------------------------------------------- rendu du fil
function messageElement(message, streaming = false, index = -1) {
  const e = node('article', `message ${message.role}${message.interrupted ? ' interrupted' : ''}`);
  if (message.at) e.dataset.at = message.at;
  const body = node('div', 'message-body');
  if (message.role === 'user') {
    body.textContent = message.shown ?? message.content;
    const col = node('div', 'user-col');
    if (message.attachments?.length) col.append(attachmentView(message.attachments));
    col.append(body); e.append(col);
    // « Revenir ici » : retire ce message et les suivants pour repartir de là.
    if (index >= 0 && !message.synthetic) {
      const back = node('button', 'icon-btn sm rewind-btn'); back.type = 'button'; back.disabled = state.busy;
      back.title = 'Revenir ici'; back.setAttribute('aria-label', 'Revenir à ce message'); back.append(icon('undo'));
      back.addEventListener('click', action(() => openRewind(index, message)));
      e.prepend(back);
    }
    return e;
  }
  const column = node('div', 'message-col');
  const head = node('div', 'message-head'); head.append(node('strong', '', state.assistant));
  if (message.mood) { const mood = node('span', 'message-mood', message.mood); mood.title = `Son humeur quand elle a répondu : ${message.mood}`; head.append(mood); }
  if (message.interrupted) head.append(node('small', '', 'réponse interrompue'));
  else if (message.at) head.append(node('small', '', clock(message.at)));
  column.append(head);
  if (message.reasoning || streaming) {
    const thinking = node('details', 'thinking'); thinking.hidden = !message.reasoning;
    const summary = node('summary'); summary.append(node('span', 'thinking-label', streaming ? 'Réfléchit…' : 'Réflexion'), node('span', 'thinking-preview'));
    thinking.append(summary, node('div', 'thinking-body', message.reasoning || ''));
    column.append(thinking);
  }
  if (streaming && !message.content) { const dots = node('span', 'typing'); dots.append(node('i'), node('i'), node('i')); body.append(dots); }
  else setMarkdown(body, message.content || '');
  column.append(body);
  e.append(column);
  return e;
}

// Une ligne par outil. Diff d'une modification et sortie d'une commande se deplient dessous.
// Long generation tools (profile `longTools`) carry a stopwatch; a video they produced plays under the line.
const toolStarts = new Map();
const MP4 = /([A-Za-z]:\\[^\r\n"<>|]*?\.mp4)/i;
const elapsed = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, '0')} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
setInterval(() => { for (const t of $$('#thread .tool-timer[data-start]')) t.textContent = `${elapsed(Date.now() - Number(t.dataset.start))} · peut durer plusieurs minutes`; }, 1000);
function mediaPlayer(file) {
  const box = node('div', 'tool-media'); const name = file.split('\\').pop();
  const video = node('video'); video.controls = true; video.preload = 'metadata'; video.playsInline = true;
  video.src = `/api/media?path=${encodeURIComponent(file)}`; video.setAttribute('aria-label', name);
  video.addEventListener('error', () => { video.remove(); box.querySelector('.tool-media-note').textContent = `Vidéo gardée sur le PC : ${file}`; }, { once: true });
  box.append(video, node('p', 'tool-media-note', name));
  return box;
}
function diffBlock(text) {
  const pre = node('pre', 'code diff');
  for (const line of text.split('\n')) {
    const kind = line.startsWith('@@') ? 'hunk' : line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : '';
    pre.append(node('span', kind, line + '\n'));
  }
  return pre;
}
function toolLine(name, target, status = 'running', extra = {}) {
  const meta = toolMeta(name);
  const wrap = node('div', `tool ${status}`);
  if (extra.callId) wrap.dataset.callId = extra.callId;
  wrap.dataset.name = name; wrap.dataset.target = target || '';
  const line = node('div', `tool-line ${status}`);
  line.append(icon(status === 'error' ? 'alert' : meta.icon), node('span', 'tool-label', status === 'running' ? meta.label : meta.done));
  if (target) line.append(node('span', 'target', target));
  if (extra.diff) {
    const stats = node('span', 'diff-stat');
    stats.append(node('span', 'add', `+${extra.diff.added}`), node('span', 'del', `−${extra.diff.removed}`));
    line.append(stats);
  }
  if (name === 'run_command' && extra.exit !== undefined) line.append(node('span', `exit ${extra.exit === 0 ? 'ok' : 'error'}`, extra.exit === 0 ? 'OK' : `code ${extra.exit}`));
  if (state.longTools?.test(name)) {
    const start = toolStarts.get(extra.callId);
    if (status === 'running' && start) { const timer = node('span', 'tool-timer'); timer.dataset.start = start; line.append(timer); }
    else if (status !== 'running' && extra.duration) line.append(node('span', 'tool-timer', `en ${elapsed(extra.duration)}`));
  }
  if (extra.undone) line.append(node('span', 'tool-note', 'annulée'));
  else if (extra.note) line.append(node('span', 'tool-note', extra.note));
  wrap.append(line);
  for (const entry of extra.progress || []) appendToolProgress(wrap, entry);
  if (status !== 'error' && target && meta.file) {
    line.classList.add('file'); line.tabIndex = 0; line.setAttribute('role', 'button');
    line.setAttribute('aria-label', `Ouvrir ${target}`);
    const open = action(() => openFile(target));
    line.addEventListener('click', open);
    line.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }
  // Captures rendues par l'outil (son PC, le navigateur…) : ce que le modele a vu. Elles restent
  // visibles sous la ligne, pas repliees : on ne devrait pas avoir a ouvrir un volet pour voir l'ecran.
  if (extra.images?.length) {
    const shots = attachmentView(extra.images.map(file => ({ kind: 'image', file, name: file })));
    shots.classList.add('tool-shots'); wrap.append(shots);
  }
  if (extra.diff?.text || extra.output || extra.error) {
    const details = node('details', 'tool-detail');
    details.append(node('summary', '', extra.diff?.text ? 'Voir le changement' : extra.error ? 'Voir l’erreur' : 'Voir le résultat'));
    if (extra.diff?.text) details.append(diffBlock(extra.diff.text));
    else details.append(node('pre', 'code', extra.output || extra.error || '(rien)'));
    if (extra.undo && !extra.undone && extra.callId) {
      const row = node('div', 'tool-actions');
      row.append(button(extra.undo.created ? 'Supprimer ce fichier créé' : 'Annuler cette modification', 'btn-ghost danger', () => undo(extra.callId), 'undo'));
      details.append(row);
    }
    wrap.append(details);
  }
  const video = status !== 'running' && MP4.exec(extra.output || '');
  if (video) wrap.append(mediaPlayer(video[1]));
  return wrap;
}
function appendToolProgress(tool, entry) {
  if (!tool || (!entry.text && !entry.images?.length)) return;
  let list = tool.querySelector(':scope > .tool-progress');
  if (!list) { list = node('div', 'tool-progress'); list.setAttribute('aria-live', 'polite'); tool.append(list); }
  const row = node('div', 'tool-progress-row');
  if (entry.text) row.append(node('span', '', entry.text));
  if (entry.images?.length) row.append(attachmentView(entry.images.map(file => ({ kind: 'image', file, name: entry.text || 'Capture du plan' }))));
  list.append(row);
}
function argsOf(call) { try { return JSON.parse(call.function?.arguments || '{}'); } catch { return {}; } }
const targetOf = (name, a) => String(name === 'run_command' ? a.command || ''
  : name === 'update_plan' ? `${(Array.isArray(a.items) ? a.items : []).filter(i => i?.status === 'done').length}/${Array.isArray(a.items) ? a.items.length : 0}`
    : a.path || a.pattern || a.query || a.url || a.uri || a.group || Object.values(a).find(v => typeof v === 'string') || '');

// Demande d'accord : rien ne tourne tant que tu n'as pas repondu.
function approvalCard(data, sessionId = state.session?.id) {
  const card = node('div', 'approval'); card.dataset.callId = data.callId;
  const head = node('div', 'approval-head');
  head.append(icon('shield'), node('strong', '', data.kind === 'tool' ? `${state.assistant} veut utiliser ${data.tool}` : `${state.assistant} veut lancer une commande`));
  if (data.cwd) { const where = node('small', '', baseName(data.cwd)); where.title = data.cwd; head.append(where); }
  const cmd = node('pre', 'code', data.command);
  const actions = node('div', 'approval-actions');
  const decide = decision => async () => {
    actions.querySelectorAll('button').forEach(b => { b.disabled = true; });
    let r;
    try { r = await api(`/api/sessions/${sessionId}/approve`, { method: 'POST', body: JSON.stringify({ callId: data.callId, decision }) }); }
    catch (error) { actions.querySelectorAll('button').forEach(b => { b.disabled = false; }); throw error; }
    if (!r.ok) toast('Cette demande n’attend plus de réponse.', 'info');
    card.remove();
  };
  actions.append(button('Autoriser', 'btn-primary', decide('allow'), 'check'),
    button('Toujours pour cette conversation', 'btn-secondary', decide('always')),
    button('Refuser', 'btn-ghost', decide('deny')));
  card.append(head, cmd, actions);
  return card;
}

// Question de l'assistant (ask_user) : des reponses toutes pretes, ou ta propre phrase. Rien n'avance tant que tu n'as pas repondu.
function questionCard(data, sessionId = state.session?.id) {
  const card = node('div', 'approval question'); card.dataset.callId = data.callId;
  const head = node('div', 'approval-head'); head.append(node('strong', '', `${state.assistant} te pose une question`));
  const text = node('p', 'question-text', data.question);
  const actions = node('div', 'approval-actions');
  const input = node('input', 'question-input'); input.type = 'text'; input.placeholder = 'Écris ta réponse…'; input.maxLength = 500;
  input.setAttribute('aria-label', 'Ta réponse');
  const send = answer => async () => {
    const value = String(answer ?? input.value).trim(); if (!value) return;
    card.querySelectorAll('button,input').forEach(b => { b.disabled = true; });
    let r;
    try { r = await api(`/api/sessions/${sessionId}/answer`, { method: 'POST', body: JSON.stringify({ callId: data.callId, answer: value }) }); }
    catch (error) { card.querySelectorAll('button,input').forEach(b => { b.disabled = false; }); submit.disabled = !input.value.trim(); throw error; }
    if (!r.ok) toast('Cette question n’attend plus de réponse.', 'info');
    card.remove();
  };
  (data.options || []).forEach((o, i) => actions.append(button(o, i === 0 ? 'btn-primary' : 'btn-secondary', send(o))));
  const own = node('form', 'question-own');
  const submit = button('Répondre', 'btn-secondary', () => {}); submit.type = 'submit'; submit.disabled = true;
  input.addEventListener('input', () => { submit.disabled = !input.value.trim(); });
  own.addEventListener('submit', e => { e.preventDefault(); action(send())(); });
  own.append(input, submit);
  card.append(head, text);
  if (actions.childElementCount) card.append(actions);
  card.append(own);
  return card;
}

// Consecutive tool actions share a disclosure; approvals and failures stay exposed.
function groupTools(saved = null) {
  const thread = $('#thread'); const active = document.activeElement;
  const previous = saved || new Map([...thread.querySelectorAll('.tool-group')].map(g => [g.dataset.firstCall, { open: g.open, busy: g.dataset.busy === 'true' }]));
  let sequence = [];
  const finish = () => {
    const children = sequence.flatMap(e => e.classList.contains('tool-group') ? [...e.children].filter(c => c.tagName !== 'SUMMARY') : [e]);
    const tools = children.filter(e => e.classList.contains('tool'));
    if (tools.length < 2) { sequence = []; return; }
    const firstCall = tools[0].dataset.callId || ''; const prior = previous.get(firstCall);
    let group = sequence.find(e => e.classList.contains('tool-group'));
    if (!group) {
      group = node('details', 'tool-group');
      const summary = node('summary'); summary.append(icon('chevron'), node('span', 'tool-group-count'), node('span', 'tool-group-last')); group.append(summary);
      group.addEventListener('toggle', () => { if (!group.open && group.querySelector('.approval')) group.open = true; });
    }
    group.dataset.firstCall = firstCall; group.dataset.busy = String(state.busy);
    const needsAttention = children.some(e => e.classList.contains('approval') || e.classList.contains('error'));
    group.open = needsAttention || (prior ? prior.busy && !state.busy ? false : prior.open : state.busy);
    const last = tools.at(-1).querySelector('.tool-line');
    const label = [last?.querySelector('.tool-label')?.textContent, last?.querySelector('.target')?.textContent].filter(Boolean).join(' ');
    const summary = group.querySelector(':scope > summary');
    summary.querySelector('.tool-group-count').textContent = `${tools.length} actions`;
    summary.querySelector('.tool-group-last').textContent = label;
    if (children.some(e => e.classList.contains('approval'))) summary.setAttribute('aria-label', `${tools.length} actions. Accord demandé : les actions restent visibles.`); else summary.removeAttribute('aria-label');
    if (group !== sequence[0]) sequence[0].before(group);
    for (const child of children) if (child.parentElement !== group) group.append(child);
    for (const old of sequence) if (old !== group && old.classList.contains('tool-group')) old.remove();
    sequence = [];
  };
  for (const child of [...thread.children]) { if (child.matches('.tool,.approval,.tool-group')) sequence.push(child); else finish(); }
  finish();
  if (active && thread.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
  markTurns();
}
const fromEnd = () => { const t = $('#transcript'); return t.scrollHeight - t.scrollTop - t.clientHeight; };
// Message buttons (go back here, copy code) form one tab stop, the one nearest the composer; Up and Down move between them.
const threadControls = () => $$('#thread .rewind-btn, #thread .code-copy');
function roveThread() { const all = threadControls(); all.forEach((c, i) => { c.tabIndex = i === all.length - 1 ? 0 : -1; }); }
$('#thread').addEventListener('keydown', e => {
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const all = threadControls(); const i = all.indexOf(document.activeElement); if (i < 0) return;
  e.preventDefault(); if (e.key === 'ArrowUp') leaveEnd();
  const next = all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
  all.forEach(c => { c.tabIndex = -1; }); next.tabIndex = 0; next.focus(); next.scrollIntoView({ block: 'nearest' });
});
// Following the end is a state set by the reader's own scrolling, not a distance: a long paragraph arriving at once must not strand them.
let following = true;
// Following jumps instantly: a smooth scroll restarted at every chunk of text falls far behind it (the end of the thread
// stayed out of sight until the answer was over). Only « Revenir en bas » glides, and not for those who asked for less motion.
function toEnd(smooth = false) {
  if (!$('#welcome').hidden) return;  // l'accueil d'une page vide se lit depuis le haut
  const t = $('#transcript'); const glide = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  t.scrollTo({ top: t.scrollHeight, behavior: glide ? 'smooth' : 'instant' });
}
function scrollToEnd(force = false) {
  if (force || following) { toEnd(); following = true; }
  updateJump();
}
// « Revenir en bas » appears once the reader has left the end of the thread.
function updateJump() { $('#jump-end').hidden = state.view !== 'chat' || following || fromEnd() < 160 || !$('#welcome').hidden; }
// Being at the end means following. Only the reader leaves it (wheel, touch, keys below, or dragging the scroll bar):
// a repaint that empties and refills the thread, or a group of actions closing, moves the position without them,
// and used to stop the following in the middle of a work turn (« Revenir en bas » with no gesture, 28/10).
let lastTop = 0; let dragging = false;
$('#transcript').addEventListener('pointerdown', e => { if (e.target === $('#transcript')) dragging = true; });
addEventListener('pointerup', () => { dragging = false; });
$('#transcript').addEventListener('scroll', () => {
  const top = $('#transcript').scrollTop;
  if (fromEnd() < 20) following = true; else if (dragging && top < lastTop - 2) following = false;
  // Still following but moved away without a gesture (a repaint of the same height): back to the end.
  if (following && fromEnd() >= 20) toEnd();
  lastTop = $('#transcript').scrollTop; updateJump();
}, { passive: true });
// The reader's own gestures end the following at once, before the browser's scrolling animation has moved anything.
const leaveEnd = () => { if ($('#transcript').scrollTop > 0) { following = false; updateJump(); } };
$('#transcript').addEventListener('wheel', e => { if (e.deltaY < 0) leaveEnd(); }, { passive: true });
let touchY = null;
$('#transcript').addEventListener('touchstart', e => { touchY = e.touches[0]?.clientY ?? null; }, { passive: true });
$('#transcript').addEventListener('touchmove', e => { const y = e.touches[0]?.clientY; if (touchY !== null && y !== undefined && y > touchY + 6) { touchY = y; leaveEnd(); } }, { passive: true });
document.addEventListener('keydown', e => {
  if (['PageUp', 'Home'].includes(e.key) && !e.target.closest?.('input, textarea, select, [contenteditable]')) leaveEnd();
});
// Opening a thought drops the view to the end, so its text is not read by scrolling down.
$('#transcript').addEventListener('toggle', e => { if (e.target.matches?.('details.thinking') && e.target.open) {
  const body = e.target.querySelector('.thinking-body'); if (body) body.scrollTop = body.scrollHeight;
  scrollToEnd(true);
} }, true);
// Anything that changes the height while following (late images, folding groups, a taller composer, a resized window) keeps the end in view.
const keepEnd = new ResizeObserver(() => { if (following) toEnd(); updateJump(); });
keepEnd.observe($('#thread')); keepEnd.observe($('#transcript'));
// Kept at the reader's place after a repaint (a turn ended, another window's turn moved on).
export function holdAt(top) { $('#transcript').scrollTo({ top, behavior: 'instant' }); following = false; updateJump(); }
export const isFollowing = () => following;
$('#jump-end').addEventListener('click', () => { following = true; toEnd(true); updateJump(); $('#prompt').focus(); });
// A selection inside the answer being written must survive the repaints of the stream.
function selectingIn(element) {
  const sel = getSelection(); return Boolean(sel && !sel.isCollapsed && element.contains(sel.anchorNode));
}

// One answer is one thread of nodes: each part of it (text, action, group of actions) is a node on a
// vertical line that starts at the first node after the person's message and stops at the last one. The name,
// mood and time head the answer once, on its first text part; an interrupted part keeps its head (it says so).
const NODE = '.message.assistant, .tool, .tool-group';
function markTurns() {
  let chain = []; let named = false;
  const close = () => {
    chain.forEach((e, i) => { e.classList.toggle('chain-start', i === 0); e.classList.toggle('chain-end', i === chain.length - 1); });
    chain = []; named = false;
  };
  for (const e of $('#thread').children) {
    if (e.matches('.message.user')) { close(); continue; }
    if (!e.matches(NODE)) continue;
    e.classList.add('chain'); chain.push(e);
    if (e.matches('.message.assistant')) { e.classList.toggle('turn-start', !named); named = true; }
  }
  close();
}

export { markTurns, attachmentView, messageElement, toolStarts, diffBlock, toolLine, appendToolProgress, argsOf, targetOf, approvalCard, questionCard, groupTools, roveThread, scrollToEnd, updateJump, selectingIn, initThread };
