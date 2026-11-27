// Panneau d'activité : titre et état du travail, plan, étapes, fichiers modifiés (avec « Tout annuler »)
// et processus lancés en arrière-plan. Sur écran étroit, le même contenu passe au-dessus de la saisie.
import { $, state, LABELS, PILL, node, icon, button, clock, store, toast, api, action, toolMeta } from './core.js';

let hooks = { openFile: () => {}, renderSession: () => {}, loadFiles: async () => {} };
function initActivity(h) { hooks = { ...hooks, ...h }; }
const openFile = (...a) => hooks.openFile(...a);
const renderSession = (...a) => hooks.renderSession(...a);
const loadFiles = (...a) => hooks.loadFiles(...a);

// ---------------------------------------------------------------- activite
function renderRun() {
  const s = state.session; const status = s?.status || 'idle';
  $('#conversation-title').textContent = s?.title || ''; $('#conversation-title').title = s?.title || '';
  const pill = $('#run-state'); pill.className = `pill ${PILL[status] || ''}`; pill.textContent = LABELS[status] || ''; pill.hidden = status === 'idle';
  $('#mobile-run-dot').className = `status-dot ${PILL[status] || ''}`;
}
function renderPlan(items) {
  const has = Array.isArray(items) && items.length > 0;
  $('#plan-block').hidden = !has; $('#mobile-plan-list').hidden = !has;
  if (!has) return;
  const done = items.filter(i => i.status === 'done').length;
  $('#plan-count').textContent = `${done}/${items.length}`;
  const build = () => items.map(i => { const li = node('li', i.status); li.append(node('span', 'plan-box'), node('span', '', i.text)); return li; });
  $('#plan-list').replaceChildren(...build()); $('#mobile-plan-list').replaceChildren(...build());
}
function eventItem(event) {
  const kind = { tool_start: 'run', tool_end: event.ok ? 'ok' : 'error', done: 'ok', error: 'error', interrupted: 'error', start: 'start', approval: 'run', undo: 'start', compact: '', subagent: 'run' }[event.type] || '';
  const meta = toolMeta(event.name);
  let text = event.text || event.type;
  if (event.type === 'tool_start') text = meta.label;
  if (event.type === 'tool_end') text = event.ok ? meta.done : `${meta.label} : ${event.text}`;
  if (event.type === 'approval') text = 'Attend ton accord';
  if (event.target && event.type.startsWith('tool_')) text += ` · ${event.target.slice(0, 120)}`;
  const li = node('li', kind); li.append(node('span', '', text));
  // No time known (an event replayed from an old history): no column of dashes.
  if (Number.isFinite(new Date(event.at).getTime())) { const time = node('time', '', clock(event.at)); time.dateTime = new Date(event.at).toISOString(); li.append(time); }
  return li;
}
function renderEvents(events) {
  // Une ligne par action : la fin d'un outil remplace son depart et sa demande d'accord.
  const visible = [];
  for (const e of events) {
    if (!['tool_start', 'tool_end', 'approval', 'error', 'interrupted', 'undo', 'subagent'].includes(e.type) || e.name === 'update_plan' || (e.name === 'ask_user' && (e.type !== 'tool_end' || e.ok))) continue;
    if (e.type === 'tool_end' || e.type === 'approval') {
      const i = visible.findLastIndex(v => (e.callId ? v.callId === e.callId : v.type === 'tool_start' && v.name === e.name) && v.type !== 'tool_end');
      if (i !== -1) { visible[i] = e.type === 'approval' ? { ...visible[i], type: 'approval' } : e; continue; }
    }
    visible.push(e);
  }
  const items = visible.slice(-40).map(eventItem);
  $('#event-list').replaceChildren(...items);
  $('#mobile-event-list').replaceChildren(...items.map(i => i.cloneNode(true)));
  $('#events-block').hidden = !items.length;
  // Recovery chatter stays available on demand, without covering the conversation.
  const diagnostics = events.filter(e => e.type === 'notice' && e.background).slice(-40);
  for (const id of ['run-details', 'mobile-run-details']) {
    const details = $(`#${id}`); details.hidden = !diagnostics.length;
    details.querySelector('ol').replaceChildren(...diagnostics.map(eventItem));
  }
  $('#event-count').textContent = $('#mobile-event-count').textContent = visible.length;
  $('#mobile-event-count').hidden = !visible.length;
  const scroller = $('#event-list').closest('.inspector-scroll'); if (scroller) scroller.scrollTop = scroller.scrollHeight;
  applyInspector();
}

// ---------------------------------------------------------------- modifications et processus
const usedTool = (session, names) => Boolean(session.events?.some(e => e.type === 'tool_start' && names.includes(e.name)));
// Files touched by the conversation (engine view, undone edits excluded) with a single « Tout annuler ».
let changesTicket = 0;
async function refreshChanges() {
  const session = state.session; const ticket = ++changesTicket;
  const block = $('#changes-block');
  // A conversation codes in its sandbox too: its files get the same list and the same « Tout annuler ».
  if (!session || (session.mode !== 'work' && !usedTool(session, ['write_file', 'edit_file']))) { block.hidden = true; return; }
  let files = [];
  try { files = (await api(`/api/sessions/${session.id}/changes`)).files || []; } catch { files = []; }
  if (ticket !== changesTicket || state.session?.id !== session.id) return;
  block.hidden = !files.length; $('#changes-count').textContent = files.length || '';
  $('#revert-all').disabled = state.busy;
  $('#changes-list').replaceChildren(...files.map(f => {
    const li = node('li'); const row = node('button', 'file-row'); row.type = 'button'; row.title = f.edits > 1 ? `${f.edits} modifications` : '';
    row.append(icon('pen'), node('span', '', f.path));
    const stat = node('span', 'diff-stat'); if (f.created) stat.append(node('span', 'tool-note', 'créé'));
    stat.append(node('span', 'add', `+${f.added}`), node('span', 'del', `−${f.removed}`));
    row.append(stat); row.addEventListener('click', action(() => openFile(f.path))); li.append(row); return li;
  }));
}
async function revertAll() {
  const session = state.session; const n = $('#changes-list').children.length;
  if (!session || state.busy || !n) return;
  if (!confirm(`Annuler toutes les modifications de fichiers de cette session (${n} fichier${n > 1 ? 's' : ''}) ?`)) return;
  const r = await api(`/api/sessions/${session.id}/revert`, { method: 'POST', body: '{}' });
  state.session = await api(`/api/sessions/${session.id}`); renderSession(); await loadFiles().catch(() => {});
  toast(r.skipped ? `${r.reverted} fichier(s) restauré(s), ${r.skipped} à vérifier à la main.` : `${r.reverted} fichier${r.reverted > 1 ? 's' : ''} restauré${r.reverted > 1 ? 's' : ''}.`, r.skipped ? 'info' : 'ok');
}
// Background processes started by the model, with a stop button.
let jobsTicket = 0;
async function refreshJobs() {
  const session = state.session; const ticket = ++jobsTicket; const block = $('#jobs-block');
  if (!session || (session.mode !== 'work' && !usedTool(session, ['start_background']))) { block.hidden = true; return; }
  let jobs = [];
  try { jobs = (await api('/api/jobs')).filter(j => j.session === session.id); } catch { return; }
  if (ticket !== jobsTicket || state.session?.id !== session.id) return;
  jobs.sort((a, b) => Number(b.running) - Number(a.running) || b.started - a.started); jobs = jobs.slice(0, 5);
  block.hidden = !jobs.length; $('#jobs-count').textContent = jobs.filter(j => j.running).length || '';
  $('#jobs-list').replaceChildren(...jobs.map(j => {
    const li = node('li', j.running ? 'running' : ''); const cmd = node('code', 'path', j.command); cmd.title = j.command;
    li.append(cmd, node('small', '', j.running ? (j.seconds < 90 ? `${j.seconds} s` : `${Math.round(j.seconds / 60)} min`) : j.exit_code === 0 ? 'terminé' : `code ${j.exit_code ?? '?'}`));
    if (j.running) { const stop = button('Arrêter', 'btn-ghost sm danger', async () => { await api(`/api/jobs/${j.id}/stop`, { method: 'POST' }); await refreshJobs(); }); stop.setAttribute('aria-label', `Arrêter ${j.command.slice(0, 60)}`); li.append(stop); }
    return li;
  }));
}
setInterval(() => { if (!document.hidden && state.session && (state.session.mode === 'work' || usedTool(state.session, ['start_background'])) && state.view === 'chat') refreshJobs(); }, 3000);
$('#revert-all').addEventListener('click', action(revertAll));

let inspectorOpen = true;
// The activity panel belongs to the conversation: pages (settings, memory, jobs) hide it without changing the preference.
// In chat it only appears when there are actions, a failure or diagnostics to inspect.
function applyInspector() {
  const useful = state.mode === 'work' || Boolean(state.session?.events?.some(e => ['tool_start', 'error', 'interrupted'].includes(e.type) || e.background));
  const shown = inspectorOpen && state.view === 'chat' && useful;
  $('#app').classList.toggle('inspector-closed', !shown);
  $('#inspector-toggle').setAttribute('aria-expanded', String(shown));
  $('#inspector-toggle').hidden = state.view !== 'chat' || !useful;
  $('#mobile-activity').hidden = !state.session?.plan?.length && !state.session?.events?.some(e => ['tool_start', 'tool_end', 'error', 'interrupted'].includes(e.type) || e.background);
}
export const toggleInspector = () => setInspector(!inspectorOpen);
function setInspector(open) { inspectorOpen = open; applyInspector(); store.set('atelier-inspector', open ? '1' : '0'); }

export { renderRun, renderPlan, renderEvents, refreshChanges, refreshJobs, applyInspector, setInspector, initActivity };
