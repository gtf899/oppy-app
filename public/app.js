// OPPY : interface. Aucun cadriciel. Ce fichier tient la saisie, l'envoi d'un message et son flux,
// la navigation entre conversations et modes, les dialogues et les raccourcis. Le fil est dans thread.js,
// le panneau d'activité dans activity.js, ce qui est partagé dans core.js.
import { initTools, refreshContext, speak, stopSpeaking, autoRead, createReplyStream } from './voice.js';
import { initSettings, renderSettings, open as openSettingsSection, modelName, sectionFromHash, clearSettingsHash } from './settings.js';
import { initSidebar, loadFolders, renderSidebar } from './sidebar.js';
import { initExplorer, openExplorer } from './explorer.js';
import { PromptHistory, Drafts } from './history.js';
import { createNotifier } from './notify.js';
import { initBoard } from './board.js';
import { initLife, showLife, hideLife } from './life.js';
import { initImages, showImages } from './images.js';
import { initCall, refreshCall } from './call.js';
import { initCodeHome, renderCodeHome } from './code-home.js';
import { initSetup, openSetup } from './setup.js';
import { helpContent } from './help.js';
import { matchShortcut, cyclePermission, helpMarkdown, withSendKey, SHORTCUTS } from './shortcuts.js';
import { appearance } from './appearance.js';
import { initI18n, t, text as localizedText } from './i18n.js';
import { $, $$, state, announce, node, icon, button, size, baseName, setMarkdown, store, toast, humanize, friendly, api, action, workFolder, filesQuery } from './core.js';
import { markTurns, messageElement, toolStarts, toolLine, appendToolProgress, argsOf, targetOf, approvalCard, questionCard, groupTools, roveThread, scrollToEnd, selectingIn, initThread, holdAt, isFollowing } from './thread.js';
import { hideMenus, renderAttachments, autosize, slash, loadCommands, initComposer } from './composer.js';
import { renderRun, renderPlan, renderEvents, refreshChanges, refreshJobs, applyInspector, setInspector, initActivity, toggleInspector } from './activity.js';

const storage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
const promptHistory = new PromptHistory(storage);
const drafts = new Drafts(storage);
const notifier = createNotifier({ Notification: globalThis.Notification, AudioContext: globalThis.AudioContext,
  isHidden: () => document.hidden || !document.hasFocus(), prefs: () => state.prefs });

let navigationVersion = 0;
const attachmentDrafts = new Map();
// Ephemeral conversations must not reuse or persist ordinary conversation drafts.
const ghostDrafts = new Map();
const isGhost = () => Boolean(state.ghost || state.session?.ephemeral);
const draftKey = () => isGhost() ? `ghost:${state.session?.id || 'new'}` : state.session?.id || `new:${state.mode}:${state.mode === 'work' ? state.folder || '' : ''}`;
function saveDraft() {
  const key = draftKey();
  if (isGhost()) ghostDrafts.set(key, $('#prompt').value); else drafts.set(key, $('#prompt').value);
  attachmentDrafts.set(key, [...state.attachments]);
}
function restoreDraft() {
  const key = draftKey();
  $('#prompt').value = isGhost() ? ghostDrafts.get(key) || '' : drafts.get(key); state.attachments = [...(attachmentDrafts.get(key) || [])];
  promptHistory.reset(); renderAttachments(); autosize(); updateSend(); hideMenus();
}
const PERMISSION_LABELS = { ask: 'Sur accord', plan: 'Lecture seule', auto: 'Automatique' };
function renderPermission() {
  const mode = state.session?.permission || state.permission;
  const chip = $('#perm-chip'); chip.hidden = state.mode !== 'work'; chip.dataset.perm = mode;
  $('#perm-label').textContent = PERMISSION_LABELS[mode] || PERMISSION_LABELS.ask;
  chip.title = 'Changer de permission (Maj+Tab)'; chip.setAttribute('aria-label', `Permissions : ${PERMISSION_LABELS[mode]}. Changer avec Maj+Tab.`);
  if (!state.busy) $('#composer-status').textContent = idle();
}
async function changePermission(requested) {
  if (state.mode !== 'work') return;
  const session = state.session; const mode = ['ask', 'plan', 'auto'].includes(requested) ? requested : cyclePermission(session?.permission || state.permission);
  if (session) {
    const changed = await api(`/api/sessions/${session.id}`, { method: 'PATCH', body: JSON.stringify({ permission: mode }) });
    // Do not replace the object owned by an ongoing stream.
    session.permission = changed.permission;
  } else state.permission = mode;
  renderPermission();
}
function choosePermission() {
  let dialog = $('#permission-dialog');
  if (!dialog) {
    dialog = node('dialog', 'dialog small-dialog'); dialog.id = 'permission-dialog'; dialog.setAttribute('aria-labelledby', 'permission-title');
    const header = node('header', 'dialog-head'); const heading = node('h2', '', 'Autorisations'); heading.id = 'permission-title';
    const stack = node('div', 'stack'); stack.append(heading);
    const close = button('', 'icon-btn', () => dialog.close(), 'close'); close.setAttribute('aria-label', 'Fermer'); header.append(stack, close);
    const list = node('div', 'folder-body list');
    for (const [mode, label, text] of [
      ['ask', 'Sur accord', 'Les fichiers peuvent être modifiés. Les commandes demandent ton accord, sauf autorisation déjà enregistrée.'],
      ['plan', 'Lecture seule', 'Lire et préparer un plan, sans modifier les fichiers ni lancer de commandes.'],
      ['auto', 'Automatique', 'Les commandes autorisées se lancent sans confirmation, avec les droits de ton compte.'],
    ]) {
      const pick = button('', 'list-row permission-choice', action(async () => { await changePermission(mode); dialog.close(); })); pick.dataset.mode = mode;
      const textNode = node('span', 'main-text'); textNode.append(node('strong', '', label), node('small', '', text)); pick.append(textNode); list.append(pick);
    }
    dialog.append(header, list); document.body.append(dialog);
  }
  for (const choice of dialog.querySelectorAll('.permission-choice')) choice.setAttribute('aria-pressed', String(choice.dataset.mode === (state.session?.permission || state.permission)));
  dialog.showModal();
}
function renderResume() {
  const stopped = !state.busy && ['error', 'interrupted'].includes(state.session?.status);
  $('#resume-bar').hidden = !stopped;
  const cause = humanize(state.session?.events?.findLast(e => ['error', 'interrupted'].includes(e.type))?.text);
  $('#resume-text').textContent = `${state.session?.status === 'error' ? 'Le travail a rencontré un problème.' : 'Ce travail a été interrompu.'}${cause ? ` ${cause}` : ''} Tu peux le reprendre.`;
}
// Waiting messages survive a reload (the turn itself keeps running on the server).
const saveQueue = () => store.set('atelier-queue', JSON.stringify(state.queue.filter(item => !item.ephemeral).map(({ sending, ...item }) => item)));
const queueRequests = new Map(); const queueLanes = new Map();
function loadQueue() {
  try { const q = JSON.parse(store.get('atelier-queue') || '[]'); return Array.isArray(q) ? q.filter(x => x && typeof x.sessionId === 'string' && typeof x.text === 'string') : []; } catch { return []; }
}
function renderQueue() {
  const list = $('#queue'); const entries = queuedEntries();
  list.hidden = !entries.length; list.replaceChildren();
  for (const item of entries) {
    const li = node('li');
    const text = node('span', 'queue-text', item.text); text.title = item.text;
    const remove = button('', 'icon-btn sm', action(() => removeQueued(item)), 'close');
    remove.setAttribute('aria-label', 'Retirer ce message de la file');
    const edit = button('Modifier', 'btn-ghost sm', action(() => takeQueued([item])));
    edit.setAttribute('aria-label', 'Modifier ce message en attente');
    const sending = item.id && queueRequests.has(item.id);
    edit.disabled = remove.disabled = Boolean(sending);
    li.append(node('small', '', sending ? 'Envoi…' : state.busy ? 'En attente' : 'À envoyer'), text, edit, remove);
    li.title = item.later ? 'Sera envoyé après le travail en cours.' : 'Sera lu après les outils en cours, ou à la réponse suivante.';
    if (!state.busy && item === entries[0]) {
      const sendNext = button('Envoyer le suivant', 'btn-secondary sm', action(() => sendPending(item)));
      sendNext.disabled = Boolean($('#prompt').value.trim()); li.append(sendNext);
      if (sendNext.disabled) sendNext.title = 'La saisie contient déjà un message : envoie-le ou vide-la d’abord.';
    }
    list.append(li);
  }
}
async function sendPending(item) {
  if (item.serverQueue) return submitQueued(item);
  if (!item.id) return dispatchQueued(item.sessionId, true);
  const id = state.session.id;
  const data = await api(`/api/sessions/${id}/steer`, { method: 'POST', body: JSON.stringify({ id: item.id, text: item.text }) });
  setPending(id, data.pending, data.pendingVersion); await attachQueued(id);
}
function queuedEntries() {
  const session = state.session; if (!session) return [];
  const pending = session.pending || [];
  const ids = new Set(pending.map(item => item.id));
  return [...pending, ...state.queue.filter(item => item.sessionId === session.id && !ids.has(item.id))];
}
function setPending(id, items, version = 0) {
  const targets = new Set([state.session?.id === id ? state.session : null, state.runs.get(id)?.session].filter(Boolean));
  for (const session of targets) {
    if (version < (session.pendingVersion || 0)) continue;
    const consumed = new Set(session.messages.filter(m => m.queued_id).map(m => m.queued_id));
    session.pending = items.filter(item => !consumed.has(item.id)); session.pendingVersion = version;
    state.queue = state.queue.filter(item => item.sessionId !== id || !consumed.has(item.id));
  }
  saveQueue(); if (state.session?.id === id) renderQueue();
}
async function attachQueued(id) {
  if (state.runs.has(id)) return;
  const session = await api(`/api/sessions/${id}`);
  if (state.session?.id === id) { refreshThread(session); renderQueue(); }
  if (session.live) followAttached(id, session);
}
function submitQueued(item) {
  if (queueRequests.has(item.id)) return queueRequests.get(item.id);
  const previous = queueLanes.get(item.sessionId) || Promise.resolve();
  const request = previous.catch(() => {}).then(async () => {
    if (!state.queue.includes(item)) return;
    const data = await api(`/api/sessions/${item.sessionId}/steer`, { method: 'POST', body: JSON.stringify({
      id: item.id, text: item.text, attachments: (item.attachments || []).map(({ preview, ...a }) => a), includeLife: item.includeLife, later: item.later,
    }) });
    state.queue = state.queue.filter(q => q !== item); saveQueue();
    setPending(item.sessionId, data.pending || [], data.pendingVersion);
    await attachQueued(item.sessionId);
  }).catch(e => { if (state.session?.id === item.sessionId) toast(`Message conservé en attente : ${friendly(e)}`, 'info'); })
    .finally(() => { queueRequests.delete(item.id); if (queueLanes.get(item.sessionId) === request) queueLanes.delete(item.sessionId); if (state.session?.id === item.sessionId) renderQueue(); });
  queueRequests.set(item.id, request); queueLanes.set(item.sessionId, request);
  renderQueue(); return request;
}
function enqueue({ later = false } = {}) {
  if (!state.prefs.queue || !state.session) return toast('Attends la fin du travail avant d’envoyer.', 'info');
  const text = $('#prompt').value.trim(); if (!text) return;
  if (queuedEntries().length >= 10) return toast('10 messages en attente au maximum. Retire un message pour en ajouter un autre.', 'info');
  const item = { id: crypto.randomUUID(), serverQueue: true, sessionId: state.session.id, text, later, attachments: [...state.attachments], includeLife: $('#include-life').checked, at: Date.now(), ...(state.session.ephemeral ? { ephemeral: true } : {}) };
  state.queue.push(item);
  if (!state.session.ephemeral) promptHistory.add(text);
  saveQueue(); $('#prompt').value = ''; state.attachments = []; saveDraft(); renderAttachments(); autosize(); renderQueue();
  return submitQueued(item);
}
async function removeQueued(item) {
  const session = state.session; if (!session) return;
  if (item.id && queueRequests.has(item.id)) return;
  if (state.queue.includes(item)) { state.queue = state.queue.filter(q => q !== item); saveQueue(); renderQueue(); return; }
  try {
    const data = await api(`/api/sessions/${session.id}/steer`, { method: 'DELETE', body: JSON.stringify({ ids: [item.id] }) });
    setPending(session.id, data.pending, data.pendingVersion);
  } catch (e) { const fresh = await api(`/api/sessions/${session.id}`).catch(() => null); if (fresh) setPending(session.id, fresh.pending || [], fresh.pendingVersion); throw e; }
}
async function takeQueued(items = queuedEntries()) {
  const session = state.session; if (!session || !items.length || items.some(item => queueRequests.has(item.id))) return;
  const field = $('#prompt');
  const previousDraft = field.value; const previousAttachments = [...state.attachments];
  if (items.flatMap(item => item.attachments || []).length + state.attachments.length > 8 || items.map(item => item.text).join('\n').length + field.value.length + 1 > 24_000) {
    return toast('Reprends ces messages un par un avec « Modifier » pour conserver leur texte et leurs fichiers.', 'info');
  }
  const remote = items.filter(item => !state.queue.includes(item));
  if (remote.length) {
    const data = await api(`/api/sessions/${session.id}/steer`, { method: 'DELETE', body: JSON.stringify({ ids: remote.map(item => item.id) }) });
    setPending(session.id, data.pending, data.pendingVersion);
  }
  state.queue = state.queue.filter(item => !items.includes(item)); saveQueue();
  const text = items.map(item => item.text).join('\n');
  // Navigation or typing during the request must not overwrite another draft.
  const draft = state.session?.id === session.id ? field.value : previousDraft;
  const restored = text + (draft ? '\n' + draft : '');
  const attachments = items.flatMap(item => item.attachments || []);
  if (state.session?.id !== session.id) {
    if (session.ephemeral) ghostDrafts.set(`ghost:${session.id}`, restored); else drafts.set(session.id, restored);
    if (attachments.length || previousAttachments.length) attachmentDrafts.set(session.ephemeral ? `ghost:${session.id}` : session.id, [...attachments, ...previousAttachments]);
    return;
  }
  field.value = restored; state.attachments = [...attachments, ...state.attachments];
  $('#include-life').checked = items[0].includeLife !== false;
  saveDraft(); renderAttachments(); autosize(); updateSend(); renderQueue(); field.focus(); field.setSelectionRange(0, 0);
}
function dispatchQueued(id, explicit = false) {
  for (const item of state.queue.filter(item => item.sessionId === id && item.serverQueue)) submitQueued(item);
  if (state.session?.id !== id || state.busy || state.submitting || $('#prompt').value.trim()) return;
  if (!explicit && state.session?.status !== 'done') return;
  const index = state.queue.findIndex(q => q.sessionId === id && !q.serverQueue); if (index < 0) return;
  const item = state.queue[index];
  if (!currentModel()) return toast('Aucun modèle disponible pour le message en attente. Démarre le serveur du modèle, puis réessaie.', 'info');
  // Model and thinking are the ones of the Réglages at the moment it leaves, not those of the moment it was queued.
  state.queue.splice(index, 1); saveQueue(); $('#prompt').value = item.text; state.attachments = item.attachments;
  $('#include-life').checked = item.includeLife;
  renderAttachments(); autosize(); saveDraft(); renderQueue(); send();
}

let rewindTarget = null;
async function openRewind(index, message) {
  if (state.busy || !state.session) return;
  rewindTarget = { sessionId: state.session.id, index };
  $('#rewind-text').textContent = `Reprendre à partir de « ${String(message.shown ?? message.content).slice(0, 100)} ». Les messages suivants seront retirés.`;
  const at = message.at || 0;
  const changes = state.session.events.filter(e => e.type === 'tool_end' && e.undo && e.ok && !e.undone && e.at >= at);
  $('#rewind-all').hidden = !changes.length; $('#rewind-files').hidden = !changes.length;
  $('#rewind-chat').textContent = changes.length ? 'Revenir, garder les fichiers' : 'Revenir ici';
  $('#rewind-files').textContent = `${changes.length} modification${changes.length > 1 ? 's' : ''} de fichiers peuvent aussi être annulées.`;
  $('#rewind-dialog').showModal();
}
async function confirmRewind(revertFiles) {
  if (!rewindTarget || state.session?.id !== rewindTarget.sessionId) return;
  const { sessionId, index } = rewindTarget;
  const back = await api(`/api/sessions/${sessionId}/rewind-to`, { method: 'POST', body: JSON.stringify({ index, revertFiles }) });
  state.session = await api(`/api/sessions/${sessionId}`); $('#rewind-dialog').close(); rewindTarget = null;
  renderSession(); $('#prompt').value = back.text; state.attachments = back.attachments || [];
  renderAttachments(); autosize(); saveDraft(); updateSend(); $('#prompt').focus();
  if (back.skipped) toast(`${back.skipped} modification(s) n’ont pas pu être annulées. Relis les fichiers avant de reprendre.`);
  await refreshSessions(); await loadFiles();
}

function showHelp() {
  setSidebar(false);
  const commands = slash.items.map(c => `- \`/${c.name}${c.hint ? ' ' + c.hint : ''}\` : ${c.description}`).join('\n');
  $('#help-body').replaceChildren(helpContent({ shortcuts: helpMarkdown(withSendKey(SHORTCUTS, appearance().sendKey)), commands,
    onExample: action(async text => {
      $('#help-dialog').close();
      if (state.busy || state.submitting || $('#prompt').value.trim() || state.attachments.length) return toast('Ton message en cours est conservé. Envoie-le ou libère la saisie avant de choisir un exemple.', 'info');
      await switchMode('chat');
      if ($('#prompt').value.trim() || state.attachments.length) return toast('Ton brouillon de discussion est conservé. Libère la saisie avant de choisir un exemple.', 'info');
      $('#prompt').value = text; saveDraft(); autosize(); updateSend(); $('#prompt').focus();
    }),
    onWork: action(async () => { $('#help-dialog').close(); await fresh('work'); await openFolderDialog(); }),
    onConnect: () => { $('#help-dialog').close(); setView('connections'); openSettingsSection('model'); },
  }));
  $('#help-dialog').showModal();
}
async function clientCommand(name, args, original) {
  const clear = () => { if ($('#prompt').value.trim() === original) { $('#prompt').value = ''; saveDraft(); hideMenus(); autosize(); updateSend(); } };
  if (name === 'help') { await loadCommands(); showHelp(); clear(); return; }
  if (name === 'clear') { clear(); await fresh(state.mode); return; }
  if (!state.session && name !== 'memory') return toast('Ouvre une conversation pour utiliser cette commande.', 'info');
  if (name === 'rename') {
    if (!args) { openRename(); clear(); return; }
    const session = state.session;
    const updated = await api(`/api/sessions/${session.id}`, { method: 'PATCH', body: JSON.stringify({ title: args }) });
    session.title = updated.title; renderRun(); await refreshSessions();
  }
  if (name === 'export') location.assign(`/api/sessions/${state.session.id}/export?format=md`);
  if (name === 'copy') {
    const text = state.session.messages.findLast(m => m.role === 'assistant' && m.content)?.content;
    if (!text) return toast('Aucune réponse à copier dans cette conversation.', 'info');
    await navigator.clipboard.writeText(text); announce('Réponse copiée.');
  }
  if (name === 'memory') await openFile('AGENTS.md');
  clear();
}

function notice(text = '', kind = 'error') {
  // Clearing a notice brings back the standing one (model unreachable) instead of leaving the composer unexplained.
  if (!text && state.modelNotice) { text = state.modelNotice; kind = 'info'; }
  const n = $('#chat-notice');
  n.replaceChildren(); n.hidden = !text; n.classList.toggle('info', kind === 'info');
  n.classList.toggle('model', Boolean(text) && text === state.modelNotice);
  if (text) n.append(node('span', 'notice-text', text));
  if (text && text === state.modelNotice) n.append(node('span', 'notice-short', 'Modèle injoignable.'));
  if (text && text === state.modelNotice) {
    const actions = node('span', 'notice-actions');
    actions.append(button('Réessayer', 'btn-ghost sm', async () => {
      const retry = actions.querySelector('button'); retry.disabled = true; retry.textContent = 'Vérification…';
      try { await refreshStatus(); } finally { retry.disabled = false; retry.textContent = 'Réessayer'; }
    }), button('Réglages du modèle', 'btn-ghost sm', () => { setView('connections'); openSettingsSection('model'); }));
    n.append(actions);
  }
}
// Ténacité: a work turn ended with a check still failing. One click turns it into a défi (src/challenges.mjs) that goes on
// alone, attempt after attempt, until the check passes; « toujours » already started it (data.challenge).
function challengeOffer(data, sessionId) {
  if (state.session?.id !== sessionId || (state.prefs?.tenacity === 'jamais' && !data.challenge)) return;
  notice(data.text, 'info');
  const n = $('#chat-notice'); const actions = node('span', 'notice-actions');
  const see = button('Voir les défis', 'btn-ghost sm', () => { setView('connections'); openSettingsSection('challenges'); });
  if (data.challenge) actions.append(see);
  else actions.append(button('Continuer jusqu’à réussite', 'btn-primary sm', async () => {
    const go = actions.querySelector('button'); go.disabled = true; go.textContent = 'Lancement…';
    try {
      const c = await api('/api/challenges', { method: 'POST', body: JSON.stringify({ session: sessionId }) });
      notice(`Défi « ${c.name} » lancé : je continue seule, quand le PC est libre. Tu peux suivre le carnet dans Réglages › Défis.`, 'info');
      $('#chat-notice').append((() => { const a = node('span', 'notice-actions'); a.append(see); return a; })());
    } catch (e) { go.disabled = false; go.textContent = 'Continuer jusqu’à réussite'; toast(e.message, 'error'); }
  }), see);
  n.append(actions);
}
// The permission chip already names the mode and explains it on hover.
const idle = () => '';
// While a turn runs, the line under the composer names what is being done right now.
function busyText() {
  return $('#thread .approval.question') ? 'Réponse attendue' : `${state.assistant} répond…`;
}
function renderGenerationSpeed() {
  const el = $('#composer-speed'); const speed = state.session?.generationSpeed;
  const known = Number.isFinite(speed?.tps) && speed.tps > 0;
  el.hidden = !known;
  el.textContent = known ? `${speed.estimated ? '≈ ' : ''}${speed.tps.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} tokens/s` : '— tokens/s';
  el.title = known ? `${speed.estimated ? 'Estimation pendant la génération' : 'Vitesse mesurée de génération'}${state.busy ? '' : ' · dernière réponse'}`
    : 'Vitesse de génération disponible pendant la réponse';
}

// ---------------------------------------------------------------- outils externes
const modeOf = () => (state.session ? state.session.mode : state.mode);
const mcpServers = () => (state.status?.mcp || []).filter(s => s.state !== 'off' && s.modes.includes(modeOf()));
function mcpActive() {
  const chosen = state.session ? state.session.mcpActive : state.mcpPending;
  const servers = mcpServers();
  return Array.isArray(chosen) ? chosen.filter(n => servers.some(s => s.name === n)) : servers.filter(s => s.default).map(s => s.name);
}
function renderToolsChip() {
  const servers = mcpServers(); const chip = $('#tools-chip');
  chip.hidden = !servers.length; chip.disabled = state.busy;
  const active = mcpActive();
  $('#tools-count').textContent = active.length ? `${active.length} chargé${active.length > 1 ? 's' : ''}` : 'aucun';
  chip.title = active.length ? `Chargés : ${servers.filter(s => active.includes(s.name)).map(s => s.label).join(', ')}` : 'Aucun outil externe chargé';
}
function openTools() {
  const list = $('#tools-list'); list.replaceChildren();
  const active = mcpActive();
  for (const s of mcpServers()) {
    const row = node('label', 'list-row top tool-choice');
    const text = node('div', 'main-text');
    text.append(node('strong', '', s.label), node('p', '', [s.description, s.state === 'ready' ? `${s.tools} outil${s.tools > 1 ? 's' : ''}` : s.state === 'error' ? 'en panne' : 'démarrage…', s.approval ? 'accord à chaque appel' : ''].filter(Boolean).join(' · ')));
    const input = node('input'); input.type = 'checkbox'; input.checked = active.includes(s.name); input.disabled = s.state === 'error';
    input.addEventListener('change', action(async () => {
      const next = [...$$('#tools-list input')].map((box, i) => (box.checked ? mcpServers()[i].name : null)).filter(Boolean);
      if (state.session) state.session = await api(`/api/sessions/${state.session.id}`, { method: 'PATCH', body: JSON.stringify({ mcpActive: next }) });
      else state.mcpPending = next;
      renderToolsChip();
    }));
    const toggle = node('span', 'chip toggle-chip'); toggle.append(input, node('span', 'switch'));
    row.append(text, toggle); list.append(row);
  }
  $('#tools-dialog').showModal();
}

// ---------------------------------------------------------------- dossier de travail
function renderFolder() {
  const folder = workFolder();
  const chip = $('#folder-chip');
  chip.hidden = state.mode !== 'work';
  chip.disabled = state.busy;
  renderToolsChip();
  $('#folder-name').textContent = baseName(folder);
  chip.title = folder || 'Espace d’essai : les fichiers créés ici restent séparés de tes dossiers personnels.';
  if (!state.session) renderWelcome();
}
async function openFolderDialog() {
  $('#folder-error').hidden = true;
  // A distance (téléphone, portable), la fenêtre de Windows s'ouvrirait sur le PC : seulement l'explorateur.
  $('#pick-folder').hidden = location.protocol === 'https:';
  $('#folder-dialog').showModal();
  openExplorer(workFolder());
  const { recent } = await api('/api/folders');
  const list = $('#folder-recent'); list.replaceChildren();
  if (!recent.length) list.append(node('p', 'ex-empty', 'Aucun dossier récent.'));
  for (const folder of recent) {
    const row = node('div', 'folder-row ex-recent-row');
    const pick = node('button', 'folder-pick'); pick.type = 'button'; pick.title = folder;
    pick.append(icon('folder'), node('span', 'ex-label', baseName(folder)));
    pick.addEventListener('click', action(() => chooseFolder(folder)));
    const forget = node('button', 'icon-btn sm'); forget.type = 'button'; forget.title = 'Retirer des récents'; forget.setAttribute('aria-label', `Retirer ${folder} des récents`);
    forget.append(icon('close'));
    forget.addEventListener('click', action(async () => { await api('/api/folders/forget', { method: 'POST', body: JSON.stringify({ path: folder }) }); row.remove(); }));
    row.append(pick, forget); list.append(row);
  }
}
initExplorer({ choose: folder => chooseFolder(folder), error: message => folderError(message) });
function folderError(message) { const e = $('#folder-error'); e.textContent = message; e.hidden = false; }
async function chooseFolder(folder) {
  try {
    if (folder) folder = (await api('/api/folders/check', { method: 'POST', body: JSON.stringify({ path: folder }) })).path;
    if (state.session && state.session.mode === 'work') {
      state.session = await api(`/api/sessions/${state.session.id}`, { method: 'PATCH', body: JSON.stringify({ folder }) });
    } else {
      state.folder = folder;
    }
    state.filePath = '.';
    $('#folder-dialog').close();
    renderFolder(); renderRun(); await loadFiles();
  } catch (e) { folderError(e.message); }
}

// ---------------------------------------------------------------- vues et modes
function setView(view) {
  state.view = view;
  for (const name of ['chat', 'images', 'life', 'connections']) $(`#${name}-view`).hidden = view !== name;
  $$('[data-view]').forEach(b => b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#mode-seg').hidden = view !== 'chat'; $('#ghost-chat').hidden = view !== 'chat' || state.mode === 'work';
  $('#conversation-heading').hidden = view !== 'chat' || !state.session;  // the title belongs to the open conversation, not to the pages
  $('#app').classList.toggle('settings-open', view === 'connections');  // the settings take the whole window and have their own way back
  for (const id of ['#export-session', '#delete-session', '#rename-session']) $(id).hidden = view !== 'chat';
  setSidebar(false); renderSessions(); applyInspector();
  // Touch screens: no focus on the first field, it would open the keyboard.
  if (view !== 'chat' && matchMedia('(hover: none)').matches) document.activeElement?.blur?.();
  if (view === 'images') showImages().catch(e => toast(friendly(e)));
  if (view === 'life') showLife(); else hideLife();
  if (view === 'connections') { renderConnections(); refreshStatus().catch(() => {}); } else clearSettingsHash();
}
// A link such as /#reglages/permissions opens that page of the Réglages (the address follows the open page).
function openLinkedSettings() {
  const linked = sectionFromHash(); if (!linked) return false;
  openSettingsSection(linked); if (state.view !== 'connections') setView('connections');
  return true;
}
addEventListener('hashchange', openLinkedSettings);
function setMode(mode) {
  state.mode = mode; store.set('atelier-mode', mode);
  $('#mode-seg').dataset.mode = mode;
  for (const name of ['chat', 'work']) $(`#mode-${name}`).setAttribute('aria-pressed', String(name === mode));
  const who = state.assistant;
  const promptSource = mode === 'work' ? 'Décris ce que {nom} doit faire…' : 'Écris à {nom}…';
  $('#prompt').dataset.i18nPlaceholder = promptSource; $('#prompt').dataset.i18nName = who;
  $('#prompt').placeholder = t(promptSource).replaceAll('{nom}', who);
  renderWelcome();
  localizedText($('#new-chat-label'), mode === 'work' ? 'Nouvelle session' : 'Nouvelle conversation');
  $('#new-chat').title = `${t(mode === 'work' ? 'Nouvelle session' : 'Nouvelle conversation')} (N)`;
  $('#ghost-chat').hidden = state.view !== 'chat' || mode === 'work';  // ephemeral chats belong to the Discuter page only
  renderFolder(); renderPermission(); renderSessions();
}
// Empty conversation: what the next message will start, and where.
function renderWelcome() {
  const work = state.mode === 'work';
  localizedText($('#welcome-title'), work ? 'Nouvelle session' : 'Nouvelle conversation');
  $('#welcome-actions').hidden = !work;
  localizedText($('#welcome-folder'), workFolder() ? 'Changer de dossier' : 'Choisir un dossier');
  $('#welcome-chat').setAttribute('aria-pressed', String(!work));
  $('#welcome-work').setAttribute('aria-pressed', String(work));
  $('#welcome').classList.toggle('is-work', work);
  renderCodeHome(work && !state.session?.messages?.length);
}
// Passer dans un mode ouvre une page vierge (demande du 07/11) : les sessions passées restent dans la liste.
// Exception : la dernière session de ce mode encore au travail (ou qui attend ton accord) se retrouve.
// Recliquer le mode déjà affiché ne change rien.
const lastKey = mode => `atelier-last-${mode}`;
async function switchMode(mode) {
  if (state.submitting) return;
  if (state.mode === mode && state.view === 'chat') { navigationVersion++; return setMode(mode); }
  if (state.session?.mode === mode) { navigationVersion++; setMode(mode); return setView('chat'); }
  const id = store.get(lastKey(mode));
  const busy = id && (state.runs.has(id) || state.sessions.some(s => s.id === id && s.mode === mode && !s.archived && (s.status === 'running' || s.awaiting)));
  if (busy) { try { return await loadSession(id); } catch { /* session disparue : page vierge */ } }
  await fresh(mode);
}
// Nouvelle session de travail dans un dossier de projet (null = bac à sable).
async function newSessionIn(folder) {
  if (state.submitting) return;
  if (folder) folder = (await api('/api/folders/check', { method: 'POST', body: JSON.stringify({ path: folder }) })).path;
  await fresh('work');
  saveDraft(); state.folder = folder || null; state.filePath = '.'; restoreDraft();
  renderFolder(); renderSessions(); await loadFiles().catch(() => {});
  $('#prompt').focus();
}
async function fresh(mode = 'chat') {
  if (state.submitting) return;
  saveDraft(); dropGhost();
  // Le dossier du travail ouvert reste propose pour le suivant.
  if (state.session?.mode === 'work') state.folder = state.session.folder || null;
  navigationVersion++; state.session = null; state.filePath = '.'; state.mcpPending = null;
  state.permission = state.prefs.permission;
  try { localStorage.removeItem('atelier-session'); } catch {}
  setMode(mode); setView('chat'); renderSession(); restoreDraft(); renderSessions(); notice(); loadFiles().catch(() => {}); $('#prompt').focus();
}
async function loadSession(id) {
  if (state.submitting) return;
  saveDraft(); if (state.session?.ephemeral && state.session.id !== id) dropGhost(); const ticket = ++navigationVersion; const asked = Date.now();
  // A conversation deleted from another window leaves a stale row: refresh the list before reporting it.
  const session = await api(`/api/sessions/${id}`).catch(async e => { if (/introuvable/i.test(e.message)) await refreshSessions().catch(() => {}); throw e; });
  if (ticket !== navigationVersion) return;
  const listed = state.sessions.find(s => s.id === id); if (listed) listed.unread = false; // the server marks it read on opening
  const active = state.runs.get(id);
  // A snapshot asked for before the turn started would overwrite its live state (status, events): keep the live object then.
  state.session = active ? (active.startedAt > asked ? active.session : Object.assign(active.session, session)) : session; state.filePath = '.';
  store.set('atelier-session', id); store.set(lastKey(state.session.mode), id);
  setMode(state.session.mode); setView('chat');
  renderSession(); restoreDraft(); renderSessions(); notice(); loadFiles().catch(() => {});
  const lastOffer = (state.session.events || []).findLast(e => ['start', 'challenge_offer'].includes(e.type));
  if (lastOffer?.type === 'challenge_offer' && state.session.status !== 'running') challengeOffer(lastOffer, id);
  if (!active && session.status === 'running' && session.live) followAttached(id, state.session);
}
async function refreshSessions() { state.sessions = await api('/api/sessions'); await loadFolders(); renderSessions(); }
// A conversation the assistant opened by itself (it wrote first) shows up within half a minute, with a notification.
setInterval(async () => {
  if (state.submitting) return;
  const before = new Set(state.sessions.filter(s => s.unread).map(s => s.id));
  let list; try { list = await api('/api/sessions'); } catch { return; }
  const fresh = list.filter(s => s.unread && !before.has(s.id));
  if (!fresh.length && list.length === state.sessions.length) return;
  state.sessions = list; renderSessions();
  for (const s of fresh) { notifier.notify(`${state.assistant} t’a écrit`, s.title, { tag: s.id + '-unread' }); announce(`${state.assistant} t’a écrit.`); }
}, 30_000);

// La barre latérale (sidebar.js) ne montre que les sessions du mode courant.
function renderSessions() {
  for (const [id, run] of state.runs) {
    const item = state.sessions.find(s => s.id === id);
    if (item) {
      item.status = run.session.status; item.title = run.session.title;
      item.awaiting = run.session.status === 'running' && run.session.events.some(e => e.type === 'approval' && !run.session.events.some(end => end.callId === e.callId && ['tool_running', 'tool_end'].includes(end.type)));
    }
  }
  renderSidebar(); renderTabTitle(); renderGhost();
}
// Tab title carries the state, so a background tab shows when a turn needs an answer.
function renderTabTitle() {
  const prefix = state.sessions.some(s => s.awaiting) ? 'Accord demandé · ' : state.sessions.some(s => s.status === 'running') ? 'En cours · '
    : state.sessions.some(s => s.unread) ? 'Nouveau message · ' : '';
  document.title = `${prefix}OPPY${state.assistant === 'OPPY' ? '' : ' · ' + state.assistant}`;
}
let searchTimer = 0;
function onSearch() {
  state.search = $('#session-search').value; state.searchResults = null; renderSessions();
  clearTimeout(searchTimer);
  if (state.search.trim().length < 2) return;
  searchTimer = setTimeout(action(async () => {
    const q = state.search;
    const results = await api('/api/search?q=' + encodeURIComponent(q));
    if (q === state.search) { state.searchResults = results; renderSessions(); }
  }), 250);
}

async function undo(callId) {
  if (state.busy) return toast('Attends la fin du travail.', 'info');
  const r = await api(`/api/sessions/${state.session.id}/undo`, { method: 'POST', body: JSON.stringify({ callId }) });
  state.session = await api(`/api/sessions/${state.session.id}`); renderSession(); loadFiles().catch(() => {});
  toast(`${r.path} : modification annulée.`, 'ok');
}
// Actions sous les derniers messages : copier, regenerer, modifier.
function messageActions() {
  $$('#thread .message-actions').forEach(e => e.remove());
  if (state.busy || !state.session) return;
  const messages = $$('#thread .message');
  const lastAssistant = messages.filter(m => m.classList.contains('assistant')).at(-1);
  const lastUser = messages.filter(m => m.classList.contains('user')).at(-1);  // les messages d'images d'outils ne sont pas affiches
  const stored = state.session.messages.filter(m => m.role === 'assistant' && m.content).at(-1);
  if (lastAssistant && stored && messages.at(-1) === lastAssistant) {
    const bar = node('div', 'message-actions');
    bar.append(button('', 'icon-btn sm', async () => { await navigator.clipboard.writeText(stored.content); announce('Réponse copiée.'); }, 'copy'),
      button('', 'icon-btn sm', regenerate, 'redo'),
      ...(state.status?.voice?.ok ? [button('', 'icon-btn sm', action(() => speak(stored.content)), 'speaker')] : []));
    bar.children[0].title = 'Copier'; bar.children[0].setAttribute('aria-label', 'Copier la réponse');
    bar.children[1].title = 'Régénérer'; bar.children[1].setAttribute('aria-label', 'Régénérer la réponse');
    if (bar.children[2]) { bar.children[2].title = 'Écouter'; bar.children[2].setAttribute('aria-label', 'Écouter la réponse'); }
    lastAssistant.querySelector('.message-col').append(bar);
  }
  if (lastUser) {
    const bar = node('div', 'message-actions user-actions');
    const edit = button('', 'icon-btn sm', editLast, 'pen'); edit.title = 'Modifier et renvoyer'; edit.setAttribute('aria-label', 'Modifier le dernier message');
    bar.append(edit); lastUser.querySelector('.user-col').append(bar);
  }
}
async function rewind() {
  const back = await api(`/api/sessions/${state.session.id}/rewind`, { method: 'POST', body: '{}' });
  state.session = await api(`/api/sessions/${state.session.id}`); renderSession();
  return back;
}
async function regenerate() {
  const back = await rewind();
  $('#prompt').value = back.text; state.attachments = back.attachments.map(a => ({ ...a, preview: null })); renderAttachments(); autosize();
  await send();
}
async function editLast() {
  const back = await rewind();
  $('#prompt').value = back.text; state.attachments = back.attachments.map(a => ({ ...a, preview: null }));
  renderAttachments(); autosize(); updateSend(); $('#prompt').focus();
  saveDraft();
}

function renderSession() {
  setBusy(Boolean(state.submitting || state.session?.status === 'running'));
  queueMicrotask(refreshContext);
  const thread = $('#thread');
  const opened = new Set($$('#thread .tool-detail[open]').map(d => d.closest('.tool')?.dataset.callId).filter(Boolean));
  const groups = new Map($$('#thread .tool-group').map(g => [g.dataset.firstCall, { open: g.open, busy: g.dataset.busy === 'true' }]));
  thread.querySelectorAll('.message,.tool,.approval,.tool-group').forEach(e => e.remove());
  const messages = state.session?.messages || [];
  $('#conversation-title').textContent = state.session?.title || '';
  $('#conversation-title').title = state.session?.title || '';
  $('#conversation-heading').hidden = !state.session;
  $('#welcome').hidden = messages.length > 0;
  // Les appels d'outils sont rejoues depuis l'historique : ils restent visibles apres un rechargement.
  const results = new Map(messages.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m.content]));
  const ends = new Map((state.session?.events || []).filter(e => e.type === 'tool_end' && e.callId).map(e => [e.callId, e]));
  for (const e of state.session?.events || []) if (e.type === 'tool_start' && e.callId && e.at && !toolStarts.has(e.callId)) toolStarts.set(e.callId, e.at);
  for (const [index, message] of messages.entries()) {
    // A /resume is never shown, even one saved before the « quiet » mark existed.
    const quiet = message.quiet || /^\/resume\s*$/i.test(message.shown || '');
    if (['user', 'assistant'].includes(message.role) && message.content && !message.synthetic && !quiet) thread.append(messageElement(message, false, index));
    if (message.role === 'assistant' && message.tool_calls) {
      for (const c of message.tool_calls) {
        if (c.function.name === 'update_plan' || (c.function.name === 'ask_user' && ends.get(c.id)?.ok !== false)) continue;
        const end = ends.get(c.id); const raw = results.get(c.id) || '';
        const ok = end ? end.ok : !raw.startsWith('{"error"');
        const running = !end && !results.has(c.id) && state.busy;
        thread.append(toolLine(c.function.name, targetOf(c.function.name, argsOf(c)), running ? 'running' : ok ? 'ok' : 'error',
          { callId: c.id, progress: (state.session?.events || []).filter(e => e.type === 'tool_progress' && e.callId === c.id), diff: end?.diff, output: end?.output, exit: end?.exit, undo: end?.undo, undone: end?.undone, images: end?.images, duration: end?.at && toolStarts.has(c.id) ? end.at - toolStarts.get(c.id) : 0,
            error: !ok && end?.text, note: raw.includes('"refused":true') ? 'refusée' : '' }));
      }
    }
  }
  $$('#thread .tool').filter(t => opened.has(t.dataset.callId)).forEach(t => { const d = t.querySelector('.tool-detail'); if (d) d.open = true; });
  for (const id of ['#export-session', '#rename-session']) $(id).disabled = !state.session;
  $('#delete-session').disabled = !state.session || state.busy;
  renderEvents(state.session?.events || []); renderPlan(state.session?.plan); refreshChanges(); refreshJobs(); renderRun(); renderFolder(); renderPermission(); renderResume(); renderQueue(); messageActions(); roveThread(); applyInspector();
  // Une page vide (l'accueil) se lit depuis le haut ; une conversation s'ouvre sur sa fin.
  if (messages.length) scrollToEnd(true); else $('#transcript').scrollTop = 0;
  const pending = state.session?.events?.filter(e => e.type === 'approval' && !state.session.events.some(end => end.callId === e.callId && ['tool_end', 'tool_running'].includes(end.type))) || [];
  if (state.busy) for (const entry of pending) thread.append(approvalCard(entry, state.session.id));
  const asked = state.session?.events?.filter(e => e.type === 'question' && !state.session.events.some(end => end.callId === e.callId && end.type === 'tool_end')) || [];
  if (state.busy) for (const entry of asked) thread.append(questionCard(entry, state.session.id));
  groupTools(groups); markTurns();
  if (state.busy) state.runs.get(state.session?.id)?.renderLive?.();
}
// ---------------------------------------------------------------- envoi
function setBusy(busy) {
  if (busy !== state.busy) announce(busy ? `${state.assistant} répond.` : 'Réponse terminée.');
  state.busy = busy; $('#stop').disabled = false; $('#transcript').setAttribute('aria-busy', String(busy));
  $('#composer-status').hidden = busy;
  $('#send').hidden = busy && !state.prefs.queue; $('#stop').hidden = !busy;
  $('#send').setAttribute('aria-label', busy ? 'Ajouter un message en attente' : 'Envoyer'); $('#send').title = busy ? 'Sera lu après les outils en cours, sans les interrompre' : 'Envoyer';
  $('#include-life').disabled = busy;
  $('#delete-session').disabled = busy || !state.session;
  $('#prompt').disabled = busy && !state.prefs.queue;
  $('#attach-btn').disabled = busy && !state.prefs.queue;
  $('#composer-status').textContent = busy ? busyText() : idle();
  renderGenerationSpeed();
  renderFolder(); updateSend(); renderSessions(); messageActions();
}
function updateSend() { $('#send').disabled = (state.busy && !state.prefs.queue) || state.submitting || !currentModel() || !$('#prompt').value.trim(); }
// Voice call (call.js): the sentence heard leaves as a message of the open conversation, without thinking (a spoken reply
// must start at once), and the answer reaches the voice chunk by chunk while it is written in the thread below.
// { call, pickup }: the line of the call, and the hidden first message where the assistant picks up. The draft being
// typed is put back afterwards. An answer cut short (you spoke over it) may still be closing: it is awaited first.
function voiceSend(text, { call = null, pickup = false } = {}) {
  const reply = createReplyStream();
  (async () => {
    for (let i = 0; i < 40 && (state.busy || state.submitting); i++) await new Promise(r => setTimeout(r, 150));
    const draft = $('#prompt').value;
    $('#prompt').value = text;
    await send({ voice: { onDelta: chunk => reply.push(chunk), call, pickup } }).finally(() => {
      if (draft && !$('#prompt').value) { $('#prompt').value = draft; $('#prompt').dispatchEvent(new Event('input')); }
    });
  })().catch(() => {}).finally(() => reply.close());
  return reply;
}
// Where a call takes place: the open conversation of Discuter, or a new ephemeral one for a line marked ephemeral.
async function prepareCall(line) {
  const ephemeral = Boolean((state.status?.call?.lines || []).find(l => l.id === line)?.ephemeral);
  if (ephemeral ? !isGhost() : state.mode !== 'chat' || state.view !== 'chat') {
    await fresh('chat');
    if (ephemeral) { state.ghost = true; restoreDraft(); renderGhost(); }
  }
}
// Suit le direct d'un travail : celui que cette page vient de lancer (response), ou un travail déjà en route
// (after = dernier numéro compris dans la conversation enregistrée, started = la phrase en train de s'écrire).
// Une connexion coupée se rebranche seule : le travail, lui, continue dans le serveur (src/runs.mjs).
async function follow(id, runSession, { response = null, after = 0, live: started = null, voice = null } = {}) {
  // Chaque etape du modele ouvre une reponse qui attend en trois points ;
  // une etape qui n'a produit que des outils ne laisse pas de bulle vide.
  const selected = () => state.session?.id === id && state.view === 'chat';
  let live = null; let liveText = ''; let liveThought = ''; let frame = 0; let thoughtStarted = 0; let thoughtStopped = 0;
  const updateThought = () => {
    const thinking = live?.querySelector('.thinking'); if (!thinking || !liveThought) return;
    thinking.hidden = false;
    const seconds = Math.max(0, Math.round(((thoughtStopped || Date.now()) - thoughtStarted) / 1000));
    thinking.querySelector('.thinking-label').textContent = `${thoughtStopped ? 'A réfléchi' : 'Réfléchit…'} ${seconds} s`;
    thinking.querySelector('.thinking-preview').textContent = liveThought.replace(/\s+/g, ' ').trim().slice(-100);
    const body = thinking.querySelector('.thinking-body'); body.textContent = liveThought;
    body.scrollTop = body.scrollHeight; // the thought box keeps its last lines in view too
  };
  state.runs.get(id).thoughtTimer = setInterval(updateThought, 1000);
  const paint = (force = false) => {
    frame = 0; if (!live || !selected() || !live.isConnected) return;
    if (!force && selectingIn(live)) { frame = setTimeout(() => { frame = 0; schedule(); }, 250); return; }
    setMarkdown(live.querySelector('.message-body'), liveText);
    updateThought();
    scrollToEnd();
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => paint()); };
  const openLive = () => { live = messageElement({ role: 'assistant', content: '' }, true); liveText = ''; liveThought = ''; thoughtStarted = 0; thoughtStopped = 0; if (selected()) { $('#thread').append(live); markTurns(); scrollToEnd(); } };
  const closeLive = () => {
    if (!live) return;
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (liveThought && !thoughtStopped) thoughtStopped = Date.now();
    if (liveText.trim() || liveThought.trim()) paint(true); else live.remove();
    if (!liveText.trim() && liveThought.trim()) live.querySelector('.message-body').remove();
    live = null;
  };
  const toolOf = callId => $$('#thread .tool').find(t => t.dataset.callId === callId);
  openLive(); scrollToEnd(true);
  state.runs.get(id).renderLive = () => {
    if (!live || !selected()) return;
    const text = liveText, thought = liveThought, started = thoughtStarted, stopped = thoughtStopped; openLive(); liveText = text; liveThought = thought; thoughtStarted = started; thoughtStopped = stopped;
    if (text || thought) paint();
  };
  if (started?.text || started?.thought) {
    liveText = started.text || ''; liveThought = started.thought || '';
    if (liveThought) { thoughtStarted = started.startedAt || Date.now(); if (liveText) thoughtStopped = Date.now(); }
    schedule();
  }
  for await (const { type, data } of runEvents(id, response, after)) {
    if (type === 'resync') break;
    if (data.companion_turn) runSession.companionTurn = data.companion_turn;
    // A message sent during the turn has reached the model: it takes its place in the thread, between the steps.
    if (type === 'steer') {
      const message = { role: 'user', content: data.text, at: Date.now(), ...(!data.next ? { steered: true } : {}), ...(data.queuedId ? { queued_id: data.queuedId } : {}), ...(data.attachments?.length ? { attachments: data.attachments } : {}) };
      const already = data.queuedId && runSession.messages.some(m => m.queued_id === data.queuedId);
      if (!already) runSession.messages.push(message);
      setPending(id, data.pending || [], data.pendingVersion);
      if (selected() && !already) { closeLive(); $('#thread').append(messageElement(message)); markTurns(); openLive(); scrollToEnd(true); }
      continue;
    }
    if (type === 'pending') { setPending(id, data.items || [], data.version); continue; }
    if (type === 'start') { runSession.status = 'running'; if (selected()) setBusy(true); }
    if (type === 'delta') { if (selected() && (!live || !live.isConnected)) { const text = liveText, thought = liveThought, started = thoughtStarted, stopped = thoughtStopped; openLive(); liveText = text; liveThought = thought; thoughtStarted = started; thoughtStopped = stopped; } if (liveThought && !thoughtStopped) thoughtStopped = Date.now(); liveText += data.text; voice?.onDelta(data.text); if (selected()) schedule(); continue; }
    if (type === 'reasoning') { if (!thoughtStarted) thoughtStarted = Date.now(); liveThought += data.text; if (selected()) schedule(); continue; }
    if (type === 'generation_reset') { if (frame) { cancelAnimationFrame(frame); frame = 0; } live?.remove(); live = null; openLive(); continue; }
    if (type === 'step') { closeLive(); openLive(); continue; }
    if (type === 'speed') { runSession.generationSpeed = data; if (selected()) renderGenerationSpeed(); continue; }
    if (type === 'usage') { if (data.context) { runSession.context = data.context; if (selected()) refreshContext(); } continue; }
    runSession.events.push({ type, ...data });
    if (type === 'plan') runSession.plan = data.items;
    if (type === 'tools') runSession.mcpActive = data.active;
    if (type === 'title') runSession.title = data.title;
    if (type === 'permission') runSession.permission = data.mode;
    if (['done', 'error', 'interrupted'].includes(type)) runSession.status = type;
    if (type === 'approval') announce(`${state.assistant} attend ton accord.`);
    if (type === 'approval') notifier.notify(`${state.assistant} attend ton accord`, runSession.title, { tag: id + '-approval' });
    if (type === 'approval' && !selected()) {
      const alert = toast(`${runSession.title.slice(0, 60)} : accord demandé.`, 'info');
      alert.dataset.approval = id + ':' + data.callId;
      alert.append(button('Ouvrir', 'btn-secondary sm', () => loadSession(id)));
    }
    if (['tool_running', 'tool_end'].includes(type)) $$('#toasts .toast').filter(t => t.dataset.approval === id + ':' + data.callId).forEach(t => t.remove());
    if (!selected()) { renderSessions(); continue; }
    renderEvents(runSession.events);
    if (['approval', 'tool_running', 'tool_end'].includes(type)) renderSessions();
    if (['done', 'error', 'interrupted'].includes(type)) { runSession.status = type; closeLive(); }
    renderRun();
    if (type === 'permission') renderPermission();
    if (type === 'title') renderRun();
    if (type === 'plan') { runSession.plan = data.items; renderPlan(data.items); }
    if (type === 'tools') { runSession.mcpActive = data.active; renderToolsChip(); }
    if (type === 'tool_start' && ['update_plan', 'ask_user'].includes(data.name)) { closeLive(); continue; }
    if (type === 'tool_end' && data.name === 'update_plan') continue;
    if (type === 'tool_start') { closeLive(); toolStarts.set(data.callId, Date.now()); $('#thread').append(toolLine(data.name, data.target, 'running', { callId: data.callId })); scrollToEnd(); }
    if (type === 'approval') {
      const card = approvalCard(data, id); const tool = toolOf(data.callId);
      tool ? tool.after(card) : $('#thread').append(card);
      scrollToEnd(true);
      // Never take the focus from a message being typed: a stray space would approve the command.
      if (!$('#prompt').value.trim()) card.querySelector('.btn-primary')?.focus();
      if (document.hidden || !document.hasFocus()) toast(`${state.assistant} attend ton accord.`, 'info');
    }
    if (type === 'question') {
      const card = questionCard(data, id); const tool = toolOf(data.callId);
      tool ? tool.after(card) : $('#thread').append(card);
      scrollToEnd(true);
      if (!$('#prompt').value.trim()) card.querySelector('.question-input')?.focus();
      $('#composer-status').textContent = busyText();
      announce(`${state.assistant} te pose une question.`);
      notifier.notify(`${state.assistant} te pose une question`, runSession.title, { tag: id + '-question' });
      if (document.hidden || !document.hasFocus()) toast(`${state.assistant} te pose une question.`, 'info');
    }
    if (type === 'tool_running') $$('#thread .approval:not(.question)').filter(c => c.dataset.callId === data.callId).forEach(c => c.remove());
    if (type === 'tool_progress') { appendToolProgress(toolOf(data.callId), data); scrollToEnd(); }
    if (type === 'tool_end') {
      $$('#thread .approval').filter(c => c.dataset.callId === data.callId).forEach(c => c.remove());
      const tool = toolOf(data.callId);
      const next = data.name === 'ask_user' && data.ok ? null : toolLine(data.name, data.target, data.ok ? 'ok' : 'error', { callId: data.callId, progress: runSession.events.filter(e => e.type === 'tool_progress' && e.callId === data.callId), diff: data.diff, output: data.output, exit: data.exit, images: data.images, duration: toolStarts.has(data.callId) ? Date.now() - toolStarts.get(data.callId) : 0,
        undo: data.undo, error: !data.ok && data.text, note: data.text === 'Refusé.' ? 'refusée' : '' });
      if (next) tool ? tool.replaceWith(next) : $('#thread').append(next);
      if (['write_file', 'edit_file', 'run_command'].includes(data.name)) { loadFiles().catch(() => {}); refreshChanges(); }
      if (data.name === 'run_command' || data.name === 'start_background') refreshJobs();
    }
    if (['tool_start', 'tool_end', 'approval', 'tool_running', 'done', 'error', 'interrupted'].includes(type)) groupTools();
    if (['tool_start', 'tool_end'].includes(type) && state.busy) $('#composer-status').textContent = busyText();
    if (['error', 'interrupted'].includes(type)) { notice(humanize(data.text)); announce(humanize(data.text)); }
    if (type === 'notice' && !data.background) notice(data.text, 'info');
    if (type === 'challenge_offer') challengeOffer(data, id);
    // The server keeps the replacement in the Réglages (the chosen model did not load).
    if (type === 'model' && data.model) { state.prefs.model = data.model; if (state.status) state.status.selectedModel = data.model; renderModelChip(); }
  }
  closeLive(); runSession = await api(`/api/sessions/${id}`);
  if (state.session?.id === id) refreshThread(runSession);
  return runSession;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Les événements d'un travail, numérotés par le serveur. Un flux coupé avant « end » (réseau, veille du téléphone,
// serveur relancé) se rebranche au dernier numéro reçu, sans doublon. « idle » : plus aucun travail à suivre ;
// « resync » : les événements manqués ne sont plus gardés. Dans les deux cas la page relit la conversation enregistrée.
async function* runEvents(id, response, after = 0) {
  let last = after; let failures = 0;
  while (true) {
    if (!response) {
      try { response = await fetch(`/api/sessions/${id}/stream?after=${last}`, { headers: { 'X-Atelier-Token': state.token } }); }
      catch { response = null; }
      if (response?.status === 404) return;
      if (!response?.ok) {
        if (response && response.status < 500 && response.status !== 429) { const error = await response.json().catch(() => ({})); throw new Error(error.error || `Erreur HTTP ${response.status}.`); }
        response = null;
        if (++failures > 60) throw new TypeError('La connexion avec OPPY ne revient pas.');
        await pause(Math.min(5000, 500 * failures)); continue;
      }
    }
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; response = null;
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        failures = 0;
        buffer += decoder.decode(value, { stream: true }); let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frameText = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const type = frameText.match(/^event: (.+)$/m)?.[1]; const raw = frameText.match(/^data: (.+)$/m)?.[1];
          if (!type || !raw) continue;
          if (type === 'end' || type === 'idle') return;
          if (type === 'resync') { yield { type, data: {} }; return; }
          const n = Number(frameText.match(/^id: (\d+)$/m)?.[1] || 0);
          if (n) { if (n <= last) continue; last = n; }
          yield { type, data: JSON.parse(raw) };
        }
      }
    } catch (e) { if (!(e instanceof TypeError) && !/terminated|network|abort/i.test(e?.message || '')) throw e; }
    // Coupé avant « end » : le travail continue dans le serveur, on reprend où on en était.
    if (++failures > 60) throw new TypeError('La connexion avec OPPY ne revient pas.');
    await pause(Math.min(5000, 300 * failures));
  }
}

// Un travail en route sans flux dans cette page (lancé depuis un autre écran, ou avant un rechargement) : on suit son direct.
async function followAttached(id, runSession) {
  if (state.runs.has(id)) return;
  state.runs.set(id, { session: runSession, startedAt: Date.now() });
  let final = runSession;
  try {
    if (state.session?.id === id && state.session !== runSession) refreshThread(runSession);
    if (state.session?.id === id) setBusy(true);
    final = await follow(id, runSession, { after: runSession.live.seq, live: runSession.live });
  } catch (e) { if (state.session?.id === id) notice(friendly(e)); }
  finally {
    clearInterval(state.runs.get(id)?.thoughtTimer); state.runs.delete(id);
    if (state.session?.id === id) { setBusy(state.session?.status === 'running'); renderResume(); renderQueue(); }
    await refreshSessions().catch(() => {});
    if (final?.status === 'done') dispatchQueued(id);
  }
}

async function send({ later = false, voice = null } = {}) {
  if (state.submitting) return;
  const local = /^\/(help|clear|rename|export|copy|memory)(?:[ \t]+([^\n]*))?$/.exec($('#prompt').value.trim());
  if (local && (local[1] !== 'memory' || state.mode === 'work')) return action(() => clientCommand(local[1], local[2] || '', local[0]))();
  if (state.busy || state.session?.pending?.length) return enqueue({ later });
  const draftId = draftKey();
  const text = $('#prompt').value.trim();
  if (!text) return;
  if (!currentModel()) return toast('Aucun modèle disponible. Démarre le serveur du modèle, puis actualise dans les Réglages.', 'info');
  stopSpeaking();
  const attachments = state.attachments.map(({ preview, ...a }) => a);
  const includeLife = $('#include-life').checked;
  const submission = {}; state.submitting = submission; setBusy(true); notice(); let accepted = false, id = state.session?.id, runSession = state.session;
  try {
    if (!state.session) {
      state.session = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ mode: state.mode, ...(state.ghost && state.mode === 'chat' ? { ephemeral: true } : {}), folder: state.mode === 'work' ? state.folder : null,
        ...(state.mcpPending ? { mcpActive: state.mcpPending } : {}), ...(state.mode === 'work' ? { permission: state.permission } : {}) }) });
      state.ghost = false; renderGhost(); await refreshSessions().catch(() => {});
    }
    id = state.session.id; runSession = state.session;
    state.runs.set(id, { session: runSession, startedAt: Date.now() });
    if (!runSession.ephemeral) { store.set(lastKey(runSession.mode), id); store.set('atelier-session', id); }
    const response = await fetch(`/api/sessions/${id}/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': state.token },
      // No model and no thinking switch here: the server reads them from the Réglages, the same for chat and work.
      // A voice conversation is the one exception: it always answers without thinking.
      body: JSON.stringify({ text, includeLife, attachments, ...(voice ? { think: false, ...(voice.call ? { call: voice.call, pickup: Boolean(voice.pickup) } : {}) } : {}) }),
    });
    if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error || `Erreur HTTP ${response.status}.`); }
    accepted = true; state.submitting = false;
    if (runSession.ephemeral) ghostDrafts.delete(draftId); else { promptHistory.add(text); drafts.clear(draftId); }
    attachmentDrafts.delete(draftId); $('#prompt').value = ''; autosize();
    state.attachments = []; renderAttachments();
    // /resume asks to go on: like on the server, it never appears in the thread.
    runSession.messages.push({ role: 'user', content: text, at: Date.now(), ...(/^\/resume\s*$/i.test(text) || voice?.pickup ? { quiet: true } : {}), ...(attachments.length ? { attachments } : {}) });
    runSession.status = 'running'; runSession.generationSpeed = null;
    if (runSession.title.startsWith('Nouve')) runSession.title = voice?.pickup ? 'Appel' : text.replace(/\s+/g, ' ').slice(0, 65);
    renderSession(); renderSessions();

    runSession = await follow(id, runSession, { response, voice });
    const spoken = runSession.messages.findLast(m => m.role === 'assistant' && m.content);
    if (!voice && state.session?.id === id && state.view === 'chat' && autoRead() && state.status?.voice?.ok && spoken && runSession.status === 'done') speak(spoken.content).catch(() => {});
  } catch (e) {
    if (state.session?.id === id || !id) notice(accepted && e instanceof TypeError || /terminated|network/i.test(e?.message || '')
      ? 'La connexion avec OPPY s’est coupée. Le travail peut continuer côté serveur : il se met à jour ici dès que la connexion revient.' : friendly(e));
    if (accepted && id) {
      runSession = await api(`/api/sessions/${id}`).catch(() => runSession);
      if (state.session?.id === id) refreshThread(runSession);
    }
  } finally {
    if (state.submitting === submission) state.submitting = false;
    if (id) { clearInterval(state.runs.get(id)?.thoughtTimer); state.runs.delete(id); }
    if (state.session?.id === id || !id) {
      setBusy(state.session?.status === 'running'); renderResume(); renderQueue();
      await loadFiles().catch(() => {});
      if (state.view === 'chat') $('#prompt').focus();
    }
    if (accepted && runSession?.status === 'done' && !runSession.ephemeral) notifier.notify('Travail terminé', runSession.title, { tag: id + '-done' });
    // A temporary conversation left while it was running can now be removed.
    if (id && runSession?.ephemeral && state.session?.id !== id) {
      state.queue = state.queue.filter(item => item.sessionId !== id); saveQueue();
      ghostDrafts.delete(`ghost:${id}`); attachmentDrafts.delete(`ghost:${id}`);
      fetch(`/api/sessions/${id}`, { method: 'DELETE', keepalive: true, headers: { 'X-Atelier-Token': state.token } }).catch(() => {});
    }
    await refreshSessions().catch(() => {});
    if (accepted && runSession?.status === 'done') dispatchQueued(id);
  }
}

// Shows the server's copy of the open conversation once its turn is over. A reader who left the end during the turn stays where they were.
function refreshThread(session) {
  const top = $('#transcript').scrollTop; const reading = !isFollowing();
  state.session = session; renderSession();
  if (reading) holdAt(top); else scrollToEnd(true);
}

// The stop button answers at once: the engine takes a moment to wind the turn down.
async function stopRun() {
  if (!state.session) return;
  $('#stop').disabled = true; $('#composer-status').textContent = 'Arrêt en cours…';
  try { await api(`/api/sessions/${state.session.id}/cancel`, { method: 'POST' }); } catch (e) { $('#stop').disabled = false; throw e; }
}

// ---------------------------------------------------------------- renommer
let renaming = null;
function renameSession(session) {
  if (!session) return;
  renaming = session.id;
  $('#rename-input').value = session.title;
  $('#rename-dialog').showModal(); $('#rename-input').select();
}
const openRename = () => renameSession(state.session);
async function rename(e) {
  e.preventDefault();
  const title = $('#rename-input').value.trim(); if (!title || !renaming) return;
  const updated = await api(`/api/sessions/${renaming}`, { method: 'PATCH', body: JSON.stringify({ title }) });
  if (state.session?.id === renaming) state.session = updated;
  renaming = null;
  $('#rename-dialog').close(); renderRun(); await refreshSessions();
}

// ---------------------------------------------------------------- connexions
let statusTicket = 0;
async function refreshStatus() {
  statusAt = Date.now(); const hadNotice = Boolean(state.modelNotice); const ticket = ++statusTicket;
  $('#refresh-status').disabled = true; $('#connection-summary').textContent = 'Vérification…';
  $('#connection-dot').className = 'status-dot warn';
  try {
    const latest = await api('/api/status');
    if (ticket !== statusTicket) return;  // a newer check is in flight: this answer is stale
    state.status = latest; const s = state.status;
    $('#connection-dot').className = `status-dot ${s.router.ok ? 'ok' : 'error'}`;
    $('#model-status').textContent = !s.router.ok ? 'Modèle injoignable' : s.selectedModel ? modelLabel(s.selectedModel) : 'Aucun modèle choisi';
    $('#model-status').title = s.selectedModel || '';
    // A feature the profile does not provide is not offered: no entry leading to « not configured ».
    $('.side-row[data-view="images"]').hidden = !s.images;
    // La vie autonome de l'assistant (src/autonomy.mjs) : seulement si le profil la relie.
    $('.side-row[data-view="life"]').hidden = !s.autonomy;
    $('#life-label').textContent = `Vie de ${state.assistant}`;
    refreshCall();
    const tools = (s.mcp || []).filter(m => m.state === 'ready').length;
    $('#connection-summary').textContent = s.router.ok
      ? `${s.models.length} modèle${s.models.length > 1 ? 's' : ''}${s.models.some(m => m.loaded) ? ' · un chargé' : ''}${tools ? ` · ${tools} outil${tools > 1 ? 's' : ''} externe${tools > 1 ? 's' : ''}` : ''}`
      : 'Modèle à démarrer';
    // The server resolves the model from the Réglages (the choice, else the loaded one, else the profile's default).
    renderModelChip();
    state.modelNotice = s.router.ok ? '' : `Le serveur du modèle (${s.router.url}) ne répond pas. Démarre-le, ou choisis une autre connexion dans Réglages › Modèles.`;
    // Leave other messages (an interruption, an error) alone unless the model warning changes.
    if (!state.busy && (hadNotice || state.modelNotice)) notice();
    renderConnections(); renderToolsChip(); updateSend(); refreshContext();
  } catch (e) { $('#model-status').textContent = 'OPPY injoignable'; $('#connection-summary').textContent = 'Serveur inaccessible'; $('#connection-dot').className = 'status-dot error'; notice(e.message); }
  finally { $('#refresh-status').disabled = false; }
}
function renderConnections() { renderSettings().catch(() => {}); }

// ---------------------------------------------------------------- fichiers
function fileRow(file, onOpen) {
  const b = node('button', 'file-row'); b.type = 'button';
  b.append(icon(file.type === 'directory' ? 'folder' : 'doc'), node('span', '', file.name));
  if (file.type === 'directory') b.append(icon('chevron'));
  b.addEventListener('click', action(onOpen));
  return b;
}
async function loadFiles() {
  const inspector = $('#file-list');
  const query = filesQuery(); const requestedPath = state.filePath;
  let files;
  try { files = await api(`/api/files?path=${encodeURIComponent(state.filePath)}${query ? '&' + query : ''}`); }
  catch (e) { inspector.replaceChildren(node('p', 'empty-files', e.message)); return; }
  if (query !== filesQuery() || requestedPath !== state.filePath) return;
  $('#files-up').hidden = state.filePath === '.';
  files.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  const open = file => async () => {
    if (file.type === 'directory') { state.filePath = file.path; await loadFiles(); } else await openFile(file.path);
  };
  inspector.replaceChildren(...(files.length ? files.map(f => fileRow(f, open(f))) : [node('p', 'empty-files', 'Dossier vide.')]));
}
async function openFile(file) {
  const query = filesQuery();
  state.currentFile = await api(`/api/file?path=${encodeURIComponent(file)}${query ? '&' + query : ''}`);
  $('#file-title').textContent = file;
  const lines = state.currentFile.lines ? ` · lignes ${state.currentFile.from}–${state.currentFile.to} sur ${state.currentFile.lines}` : '';
  $('#file-meta').textContent = `${size(state.currentFile.bytes ?? state.currentFile.content.length)}${lines} · lecture seule`;
  $('#file-content').textContent = state.currentFile.content;
  $('#file-dialog').showModal();
}

// ---------------------------------------------------------------- panneaux
const narrow = () => matchMedia('(max-width: 720px)').matches;
function setSidebar(open, restoreFocus = false) {
  $('#sidebar').classList.toggle('open', open);
  $('#scrim').hidden = !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#sidebar').inert = narrow() && !open;
  if (open && narrow()) $('#new-chat').focus();
  if (restoreFocus && narrow()) $('#menu-toggle').focus();
}
// ---------------------------------------------------------------- evenements
$('#new-chat').addEventListener('click', action(() => fresh(state.mode)));
// Ephemeral chat: the conversation is created with `ephemeral` and lives in the server's memory only; leaving it deletes it.
$('#ghost-chat').addEventListener('click', action(async () => { await fresh('chat'); state.ghost = true; restoreDraft(); renderGhost(); $('#prompt').focus(); }));
function renderGhost() {
  const on = Boolean(state.ghost || state.session?.ephemeral);
  $('#ghost-bar').hidden = !on; $('#ghost-chat').setAttribute('aria-pressed', String(on)); $('#ghost-chat').classList.toggle('on', on);
}
// Drops the open ephemeral conversation (called before leaving it).
function dropGhost() {
  const s = state.session;
  if (isGhost()) {
    const key = draftKey(); ghostDrafts.delete(key); attachmentDrafts.delete(key);
    if (s?.id) { state.queue = state.queue.filter(item => item.sessionId !== s.id); saveQueue(); }
  }
  state.ghost = false;
  if (s?.ephemeral) fetch(`/api/sessions/${s.id}`, { method: 'DELETE', keepalive: true, headers: { 'X-Atelier-Token': state.token } }).catch(() => {});
}
addEventListener('pagehide', dropGhost);
$$('[data-view]').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
$('#refresh-status').addEventListener('click', action(refreshStatus));
$('#mode-chat').addEventListener('click', action(() => switchMode('chat')));
$('#mode-work').addEventListener('click', action(() => switchMode('work')));
for (const mode of ['chat', 'work']) $(`#welcome-${mode}`).addEventListener('click', action(async () => {
  await switchMode(mode);
  if (matchMedia('(hover: none)').matches) { if (document.activeElement === $('#prompt')) $('#prompt').blur(); }
  else if (state.mode === mode) $('#prompt').focus();
}));
$('#composer').addEventListener('submit', e => { e.preventDefault(); send(); });
// ---------------------------------------------------------------- menus de la saisie
// One « + » menu (attach, tools, options), instead of a row of chips that changes width.
// The model and the thinking switch are not chosen here: they live in the Réglages, for chat and work alike.
function currentModel() { return state.status?.selectedModel || ''; }
function modelLabel(id) {
  if (!id) return 'Aucun modèle';
  const name = modelName(id); return name.length > 28 ? name.slice(0, 26) + '…' : name;
}
function openModelSettings() { setView('connections'); openSettingsSection('model'); }
function renderModelChip() {
  const id = currentModel();
  $('#model-name').textContent = id ? modelLabel(id) : state.status ? 'Aucun modèle' : 'Connexion…';
  $('#model-chip').title = id ? `Modèle : ${id}. Il se choisit dans les Réglages.` : 'Aucun modèle disponible. Les Réglages montrent l’état du serveur.';
}
$('#stop').addEventListener('click', action(stopRun));
$('#export-session').addEventListener('click', () => { if (state.session) location.assign(`/api/sessions/${state.session.id}/export`); });
$('#rename-session').addEventListener('click', openRename);
$('#rename-form').addEventListener('submit', e => action(rename)(e));
$('#rename-cancel').addEventListener('click', () => $('#rename-dialog').close());
// Deleting is deferred for a few seconds so it can be undone; leaving the page commits it.
const pendingDeletes = new Map();
async function deleteSession(session) {
  if (!session || pendingDeletes.has(session.id)) return;
  if (state.runs.has(session.id) || session.status === 'running') return toast('Arrête le travail avant de supprimer cette conversation.', 'info');
  const commit = () => { clearTimeout(entry.timer); pendingDeletes.delete(session.id); return api(`/api/sessions/${session.id}`, { method: 'DELETE' }).then(refreshSessions).catch(() => {}); };
  const entry = { timer: setTimeout(commit, 7000), commit };
  pendingDeletes.set(session.id, entry);
  state.sessions = state.sessions.filter(s => s.id !== session.id);
  if (state.session?.id === session.id) await fresh(state.mode); else renderSessions();
  const t = toast(`« ${session.title.slice(0, 50)} » supprimée.`, 'info', 7000);
  t.append(button('Annuler', 'btn-secondary sm', async () => { clearTimeout(entry.timer); pendingDeletes.delete(session.id); t.remove(); await refreshSessions(); toast('Suppression annulée.', 'ok'); }));
}
addEventListener('pagehide', () => { for (const [id, entry] of pendingDeletes) { clearTimeout(entry.timer); fetch(`/api/sessions/${id}`, { method: 'DELETE', keepalive: true, headers: { 'X-Atelier-Token': state.token } }); } });
$('#delete-session').addEventListener('click', action(() => deleteSession(state.session)));
$('#session-search').addEventListener('input', onSearch);
$('#session-search').addEventListener('keydown', e => {
  if (e.key === 'Escape') { $('#session-search').value = ''; onSearch(); }
  // Enter opens the first hit; the arrow moves into the list.
  const first = document.querySelector('#session-list .session-item');
  if (e.key === 'Enter' && first) { e.preventDefault(); first.click(); }
  if (e.key === 'ArrowDown' && first) { e.preventDefault(); first.focus(); }
});
$('#welcome-folder').addEventListener('click', action(openFolderDialog));
$('#folder-chip').addEventListener('click', action(openFolderDialog));
$('#tools-chip').addEventListener('click', openTools);
$('#close-tools').addEventListener('click', () => $('#tools-dialog').close());
$('#close-folder').addEventListener('click', () => $('#folder-dialog').close());
$('#folder-dialog').addEventListener('click', e => { if (e.target === $('#folder-dialog')) $('#folder-dialog').close(); });
$('#use-sandbox').addEventListener('click', action(() => chooseFolder(null)));
$('#pick-folder').addEventListener('click', action(async () => {
  const b = $('#pick-folder'); b.disabled = true; $('#folder-error').hidden = true;
  try {
    // La fenetre de choix de Windows s'ouvre a cote : la reponse arrive quand tu la fermes.
    const r = await api('/api/folders/pick', { method: 'POST', body: JSON.stringify({ initial: workFolder() || '' }) });
    if (r.path) await chooseFolder(r.path);
  } catch (e) { folderError(e.message); }
  finally { b.disabled = false; }
}));
$('#refresh-files').addEventListener('click', action(loadFiles));
$('#files-up').addEventListener('click', action(() => { state.filePath = state.filePath.split('/').slice(0, -1).join('/') || '.'; return loadFiles(); }));
$('#close-file').addEventListener('click', () => $('#file-dialog').close());
for (const id of ['#file-dialog', '#rename-dialog', '#tools-dialog']) $(id).addEventListener('click', e => { if (e.target === $(id)) $(id).close(); });
$('#download-file').addEventListener('click', () => {
  if (!state.currentFile) return;
  const url = URL.createObjectURL(new Blob([state.currentFile.content], { type: 'text/plain;charset=utf-8' }));
  const a = node('a'); a.href = url; a.download = state.currentFile.path.split('/').at(-1); a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
});
$('#menu-toggle').addEventListener('click', () => setSidebar(!$('#sidebar').classList.contains('open')));
$('#sidebar-close').addEventListener('click', () => setSidebar(false, true));
$('#scrim').addEventListener('click', () => setSidebar(false, true));
$('#inspector-toggle').addEventListener('click', toggleInspector);
matchMedia('(max-width: 720px)').addEventListener('change', () => setSidebar(false));
addEventListener('resize', autosize);
document.addEventListener('keydown', e => {
  if (e.isComposing || e.defaultPrevented) return;
  if (e.key === 'Escape') {
    if (document.querySelector('dialog[open]')) return;
    if ($('#sidebar').classList.contains('open')) { setSidebar(false, true); return; }
    // A page (settings, images, life) closes back to the conversation, unless the key is for a field being typed in.
    if (state.view !== 'chat' && !e.target.closest?.('input, textarea, select')) { e.preventDefault(); setView('chat'); $('#prompt').focus(); return; }
    if (state.busy && state.session && !$('#stop').disabled) { e.preventDefault(); action(stopRun)(); } return;
  }
  if (document.querySelector('dialog[open]')) return;
  const shortcut = matchShortcut(e, { inField: Boolean(e.target.closest('input,textarea,select,[contenteditable]')) });
  if (!shortcut) return; e.preventDefault();
  if (shortcut === 'new') action(() => fresh(state.mode))();
  if (shortcut === 'search') { setSidebar(true); $('#session-search').focus(); $('#session-search').select(); }
  if (shortcut === 'focus') { setView('chat'); $('#prompt').focus(); }
  if (shortcut === 'help') showHelp();
  if (shortcut === 'settings') setView('connections');
  if (shortcut === 'export' && state.session) location.assign(`/api/sessions/${state.session.id}/export?format=md`);
  if (shortcut === 'copy-last') {
    const text = state.session?.messages.findLast(m => m.role === 'assistant' && m.content)?.content;
    if (text) action(async () => { await navigator.clipboard.writeText(text); announce('Réponse copiée.'); })();
  }
});
$('#perm-chip').addEventListener('click', choosePermission);
$('#resume-btn').addEventListener('click', action(async () => {
  if ($('#prompt').value.trim() || state.attachments.length) return toast('Envoie ou conserve ton brouillon avant de reprendre.', 'info');
  $('#prompt').value = '/resume'; await send();
}));
$('#close-help').addEventListener('click', () => $('#help-dialog').close());
$('#rewind-cancel').addEventListener('click', () => $('#rewind-dialog').close());
$('#rewind-chat').addEventListener('click', action(() => confirmRewind(false)));
$('#rewind-all').addEventListener('click', action(() => confirmRewind(true)));
addEventListener('pagehide', saveDraft);
// Closing or reloading the page no longer stops a turn: it goes on in the server and the page picks it up again (src/runs.mjs).
// Coming back to the window re-checks the model: starting its server elsewhere clears the warning by itself.
let statusAt = Date.now();
addEventListener('focus', () => {
  if (state.busy || Date.now() - statusAt < 3000) return;
  if (state.modelNotice || !state.status?.models?.length || Date.now() - statusAt > 60_000) refreshStatus().catch(() => {});
});
// A model change in the Réglages is resolved by the server (« automatic » picks the loaded one): ask for the status again.
let shownModelPref = '';
document.addEventListener('atelier-prefs', () => {
  if (!state.session) state.permission = state.prefs.permission; setBusy(state.busy); renderPermission();
  if ((state.prefs.model || '') !== shownModelPref) { shownModelPref = state.prefs.model || ''; refreshStatus().catch(() => {}); }
});
document.addEventListener('atelier-restored', action(async () => { await refreshSessions(); await loadFolders(); }));

// A turn owned by another window has no stream here yet: join its live stream, or poll a server that has none.
let polling = false;
setInterval(async () => {
  const current = state.session; const ticket = navigationVersion;
  if (polling || !current || current.status !== 'running' || state.runs.has(current.id) || state.submitting) return;
  polling = true;
  try {
    const updated = await api(`/api/sessions/${current.id}`);
    if (ticket !== navigationVersion || state.session?.id !== current.id) return;
    // The server keeps the turn's live stream: follow it instead of polling.
    if (updated.status === 'running' && updated.live && !state.runs.has(current.id)) { followAttached(current.id, updated); return; }
    if (updated.status !== current.status || updated.events.length !== current.events.length || updated.messages.length !== current.messages.length) {
      // The follow state decides, not a distance: one big step (a long diff) already lies more than 160 px below.
      const t = $('#transcript'), top = t.scrollTop, follows = isFollowing() || t.scrollHeight - t.scrollTop - t.clientHeight < 160;
      state.session = updated; renderSession(); if (follows) scrollToEnd(true); else holdAt(top);
      if (updated.status !== 'running') { notice(); await refreshSessions(); dispatchQueued(updated.id); }
    }
  } catch { /* The next poll retries without interrupting the draft. */ }
  finally { polling = false; }
}, 2000);

// The model and the thinking switch used to be kept in this browser. They now belong to the Réglages (shared by every
// window and device): a choice made here moves there once, unless the Réglages already hold one.
async function adoptLocalChoices() {
  const model = store.get('atelier-model'), think = store.get('atelier-think');
  if (model === null && think === null) return;
  const change = {};
  if (model && !state.prefs.model) change.model = model;
  if (think === '1' && !state.prefs.think) change.think = true;
  try {
    if (Object.keys(change).length) state.prefs = { ...state.prefs, ...await api('/api/prefs', { method: 'PATCH', body: JSON.stringify(change) }) };
    store.remove('atelier-model'); store.remove('atelier-think');
  } catch { /* Kept for the next start: nothing is lost. */ }
}

async function boot() {
  setSidebar(false);
  setInspector((store.get('atelier-inspector') ?? '1') !== '0');
  try {
    const data = await api('/api/bootstrap'); state.token = data.token; state.sessions = data.sessions; state.prefs = { ...state.prefs, ...data.prefs }; state.permission = state.prefs.permission;
    await adoptLocalChoices();
    shownModelPref = state.prefs.model || '';
    state.assistant = data.assistant || 'OPPY'; state.emotions = Boolean(data.emotions);
    $('#folder-hint').textContent = 'Les outils de fichiers travaillent dans ce dossier. Les commandes autorisées ont les droits de ton compte.';
    $('#tools-hint').textContent = `Chaque groupe chargé coûte du contexte à chaque réponse. ${state.assistant} peut aussi en charger un au besoin.`;
    // « Sa vie » n'a de sens que si le profil fournit un instantané de vie.
    $('#include-life').checked = Boolean(data.life); $('#life-row').hidden = !data.life;
    const long = (data.longTools || []).filter(n => /^\w+$/.test(n));
    state.longTools = long.length ? new RegExp(`^mcp__.+__(${long.join('|')})$`) : null;
    $('#composer-status').textContent = idle();
    document.title = `OPPY${state.assistant === 'OPPY' ? '' : ' · ' + state.assistant}`;
    setMode(store.get('atelier-mode') === 'work' ? 'work' : 'chat'); await loadFolders(); renderSessions();
    const selected = store.get('atelier-session');
    state.queue = loadQueue().filter(q => data.sessions.some(x => x.id === q.sessionId));
    await refreshStatus().catch(() => {});
    // L'app s'ouvre sur une page vierge (07/11), sauf si la dernière session travaille encore, attend ton accord
    // ou a des messages qui attendent leur envoi.
    const last = selected && data.sessions.find(s => s.id === selected);
    if (last && (last.status === 'running' || last.awaiting || last.pendingCount || state.queue.some(q => q.sessionId === selected))) await loadSession(selected);
    else { try { localStorage.removeItem('atelier-session'); } catch {} }
    // A turn that ended while the page was closed leaves its waiting messages to send.
    if (state.session && state.queue.some(q => q.sessionId === state.session.id)) dispatchQueued(state.session.id);
    else { renderSession(); restoreDraft(); }
    await loadFiles().catch(() => {});
    // Les outils externes demarrent en arriere-plan : on rafraichit leur etat une fois.
    setTimeout(() => refreshStatus().catch(() => {}), 8000);
    openLinkedSettings();
    // Aucun modèle ne répond : l'aide au démarrage propose une connexion (jamais sous un navigateur piloté, où elle
    // couvrirait les parcours de test ; ceux-ci l'ouvrent eux-mêmes).
    if (!navigator.webdriver || /(^|[#&])connexion=openrouter/.test(location.hash)) openSetup().catch(() => {});
  } catch (e) {
    setMode('chat');
    notice(`${friendly(e)} Nouvelle tentative dans quelques secondes.`);
    $('#model-status').textContent = 'OPPY injoignable'; $('#connection-summary').textContent = 'Serveur inaccessible'; $('#connection-dot').className = 'status-dot error';
    setTimeout(boot, 4000);
  }
}
initComposer({ send, saveDraft, updateSend, setView, changePermission, renderQueue, takeQueued, hasQueued: () => queuedEntries().length > 0, history: promptHistory });
initThread({ openRewind, openFile, undo });
initActivity({ openFile, renderSession, loadFiles });
initSetup({ onConnected: () => refreshStatus().catch(() => {}), onRenamed: name => {
  // Le premier démarrage vient de lui donner un prénom : l'accueil, l'onglet et la page Vie suivent sans recharger.
  state.assistant = name || 'OPPY'; renderWelcome(); renderTabTitle(); $('#life-label').textContent = `Vie de ${state.assistant}`;
}, onChat: action(async () => { await switchMode('chat'); $('#prompt').focus(); }), onWork: action(async () => { await fresh('work'); await openFolderDialog(); }) });
initI18n();
initSettings({ $, $$, api, state, toast, action, refreshStatus, openSetup: () => openSetup({ force: true }), refreshSessions: () => refreshSessions().catch(() => {}), openSession: id => { setView('chat'); loadSession(id).catch(e => toast(e.message, 'error')); }, back: () => { setView('chat'); $('#prompt').focus(); } });
// Renommée depuis sa page de vie : la barre latérale, l'onglet et les aides suivent sans recharger.
initLife({ api, state, action, openSettings: () => { setView('connections'); openSettingsSection('mia'); }, onRename: () => {
  $('#life-label').textContent = `Vie de ${state.assistant}`; renderTabTitle();
  $('#folder-hint').textContent = 'Les outils de fichiers travaillent dans ce dossier. Les commandes autorisées ont les droits de ton compte.';
  refreshStatus().catch(() => {});
} });
// Une image de la page Images jointe au prochain message de la conversation ouverte.
initImages({ api, state, announce, attach: image => {
  if (state.attachments.length >= 8) return toast('8 pièces jointes au plus.', 'info');
  state.attachments.push({ name: image.name, kind: 'image', dataUrl: image.dataUrl, preview: image.dataUrl, bytes: image.bytes });
  renderAttachments(); saveDraft(); setView('chat'); $('#prompt').focus();
} });
initCodeHome({ open: action(id => loadSession(id)) });
initSidebar({ $, state, api, toast, action, loadSession, refreshSessions, renameSession, newSessionIn, fresh, switchMode, deleteSession });
initTools({ $, state, toast, action, api, send: () => send(), voiceSend });
initCall({ state, toast, api, voiceSend, prepareCall });
initBoard({ api });
boot();
