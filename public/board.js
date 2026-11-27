// La bulle des travaux, au-dessus de la saisie : ce que fait un travail en arrière-plan (un « chantier »
// mené par un agent de code), en direct, avec accepter / refuser ce qu'il demande sans quitter la
// conversation. Les données viennent de /api/board ; rien n'est gardé ici.
import { node } from './core.js';

const POLL_BUSY_MS = 2500;
const POLL_IDLE_MS = 6000;
const RECENT_MS = 30 * 60 * 1000;
const ACTIVE = ['travaille', 'en_pause', 'attend_accord', 'attend_reponse'];
const BADGE = { travaille: 'En cours', en_pause: 'En pause', attend_accord: 'Ton accord', attend_reponse: 'Une question', fini: 'Fini', erreur: 'Erreur', arrete: 'Arrêté' };
const SEEN_KEY = 'noeud-board-seen';

let enabled = true; let rushed = {};
let deps; let root; let jobs = []; let timer = null; let open = false; let busy = ''; let problem = ''; let sure = ''; let seen = [];
const baseTitle = () => (document.title || '').replace(/^(⚠|●) [^·]*· /, '');

const sentence = job => {
  const a = job.activite;
  switch (job.statut) {
    case 'travaille': return a ? `${a.verbe || ''} ${a.cible || ''}`.trim() || 'Au travail…' : 'Démarre…';
    case 'en_pause': return 'En pause pendant que vous parlez';
    case 'attend_accord': return `Veut lancer : ${job.accord?.quoi || ''}`;
    case 'attend_reponse': return 'Te pose une question';
    case 'fini': return job.fichiers?.length ? `Fini · ${job.fichiers.length} fichier${job.fichiers.length > 1 ? 's' : ''} modifié${job.fichiers.length > 1 ? 's' : ''}` : 'Fini';
    case 'erreur': return 'Arrêté sur une erreur';
    default: return 'Arrêté';
  }
};
const folderName = job => job.nom_dossier || String(job.dossier || '').split(/[\\/]/).filter(Boolean).pop() || '';

function visibleJobs() {
  const now = Date.now();
  return jobs.filter(j => ACTIVE.includes(j.statut) || (now - (j.cree || 0) < RECENT_MS && !seen.includes(j.session)));
}

async function post(path, body) {
  busy = path; problem = ''; render();
  try { await deps.api(path, { method: 'POST', body: JSON.stringify(body) }); }
  catch (e) { problem = e.message || String(e); }
  busy = ''; await load();
}

function approval(job) {
  const box = node('div', 'board-ask');
  box.append(node('div', 'board-ask-title', 'Il demande ton accord pour lancer :'), node('code', 'board-ask-cmd', job.accord.quoi || ''));
  const row = node('div', 'board-actions');
  const ask = (label, reply, cls) => {
    const b = node('button', cls, label); b.type = 'button'; b.disabled = Boolean(busy);
    b.addEventListener('click', () => post('/api/board/answer', { session: job.session, request: job.accord.id, reply }));
    row.append(b);
  };
  ask('Autoriser', 'once', 'board-yes');
  if ((job.accord.toujours || []).length) ask('Toujours', 'always', 'board-no');
  ask('Refuser', 'reject', 'board-no');
  box.append(row);
  return box;
}

function detail(job) {
  const panel = node('div', 'board-panel');
  panel.append(node('div', 'board-goal', job.objectif || ''));
  if (job.accord) panel.append(approval(job));
  if (job.question) panel.append(node('div', 'board-note', `Question : ${job.question.texte || ''} (réponds dans OpenCode)`));
  if (job.fichiers?.length) {
    const list = node('ul', 'board-files');
    for (const f of job.fichiers.slice(0, 10)) list.append(node('li', '', `${f.fichier}${f.ajouts != null ? ` +${f.ajouts}` : ''}${f.retraits != null ? ` −${f.retraits}` : ''}`));
    panel.append(list);
  }
  if (job.resume) panel.append(node('div', 'board-note', job.resume));
  if (job.erreur) panel.append(node('div', 'board-note board-error', job.erreur));
  if (ACTIVE.includes(job.statut)) {
    const b = node('button', 'board-no', sure === job.session ? 'Confirmer l’arrêt' : 'Arrêter'); b.type = 'button';
    b.addEventListener('click', () => { if (sure !== job.session) { sure = job.session; render(); } else { sure = ''; post('/api/board/stop', { session: job.session }); } });
    panel.append(b);
  }
  return panel;
}

// L'interrupteur « je veux un chantier » : coupé, l’assistant fait lui-même ce qu'on lui demande.
function switcher() {
  const b = node('button', `board-switch${enabled ? ' on' : ''}`);
  b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(enabled));
  b.title = enabled ? 'Les chantiers sont autorisés : un gros travail part en chantier. Clique pour les couper.' : 'Chantiers coupés : elle fait tout elle-même. Clique pour les autoriser.';
  b.append(node('span', 'board-track'), node('span', 'board-switch-label', 'Chantier'));
  b.addEventListener('click', () => { enabled = !enabled; render(); post('/api/board/enable', { on: enabled }); });
  return b;
}

// « Finis maintenant » : un message à l'agent qui code, sans couper ce qu'il fait.
function rusher(job) {
  const sent = rushed[job.session] && Date.now() - rushed[job.session] < 20000;
  const b = node('button', 'board-rush', sent ? 'Envoyé ✓' : 'Finis maintenant');
  b.type = 'button'; b.disabled = Boolean(busy) || sent;
  b.title = 'Envoie un message à l’agent qui code : termine tout de suite, résume et arrête d’explorer.';
  b.addEventListener('click', async () => { rushed[job.session] = Date.now(); await post('/api/board/rush', { session: job.session }); setTimeout(render, 20500); });
  return b;
}

function render() {
  const list = visibleJobs();
  const waiting = list.filter(j => j.accord || j.question);
  const running = list.filter(j => ACTIVE.includes(j.statut));
  document.title = `${waiting.length ? `⚠ ${waiting.length} à valider · ` : running.length ? `● ${running.length} en cours · ` : ''}${baseTitle()}`;
  root.hidden = false;
  if (!list.length) { const row = node('div', 'board-row'); row.append(switcher()); root.replaceChildren(row); return; }
  const main = waiting[0] || running[0] || list[0];
  const head = node('button', `board-pill ${waiting.length ? 'wait' : main.statut}`);
  head.type = 'button'; head.setAttribute('aria-expanded', String(open));
  head.append(node('span', 'board-dot'), node('span', 'board-name', `Chantier${folderName(main) ? ` · ${folderName(main)}` : ''}`), node('span', 'board-state', sentence(main)),
    node('span', 'board-speed', speedText(lastSpeed)), node('span', 'board-badge', BADGE[main.statut] || main.statut));
  if (list.length > 1) head.append(node('span', 'board-more', `+${list.length - 1}`));
  head.addEventListener('click', () => { open = !open; render(); });
  const row = node('div', 'board-row'); row.append(switcher(), head);
  if (ACTIVE.includes(main.statut) && !main.accord && !main.question) row.append(rusher(main));
  const out = [row];
  // Une demande d'accord se voit tout de suite, sans ouvrir le détail.
  if (waiting[0]?.accord && !open) out.push(approval(waiting[0]));
  if (open) for (const job of (list.length > 1 ? list : [main])) out.push(detail(job));
  if (open && list.some(j => !ACTIVE.includes(j.statut))) {
    const b = node('button', 'board-no', 'Masquer les terminés'); b.type = 'button';
    b.addEventListener('click', () => { seen = [...new Set([...seen, ...list.filter(j => !ACTIVE.includes(j.statut)).map(j => j.session)])].slice(-50); try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch {} render(); });
    out.push(b);
  }
  if (problem) out.push(node('div', 'board-note board-error', problem));
  root.replaceChildren(...out);
}

// Vitesse en direct : un seul petit appel par seconde, seulement quand l'onglet est visible et qu'un travail
// est actif, et on ne change que le texte de la pastille (pas de nouveau dessin de la bulle).
let speedTimer = null;
const speedText = s => (s && s.busy ? (s.tps > 0 ? `${s.tps.toFixed(s.tps < 10 ? 1 : 0)} tok/s` : '… lecture') : '');
function showSpeed(s) { const el = root?.querySelector('.board-speed'); if (el) el.textContent = speedText(s); lastSpeed = s; }
let lastSpeed = null;
async function pollSpeed() {
  clearTimeout(speedTimer); speedTimer = null;
  if (document.hidden || !visibleJobs().some(j => ACTIVE.includes(j.statut))) { showSpeed(null); return; }
  try { showSpeed(await deps.api('/api/board/speed')); } catch { showSpeed(null); }
  speedTimer = setTimeout(pollSpeed, 1000);
}

async function load() {
  clearTimeout(timer);
  if (!document.hidden) {
    try { const data = await deps.api('/api/board'); if (!data.configured) { jobs = []; root.hidden = true; return; } jobs = data.jobs || []; enabled = data.enabled !== false; }
    catch { /* le service ne répond pas : on garde la dernière image */ }
    render();
  }
  timer = setTimeout(load, visibleJobs().some(j => ACTIVE.includes(j.statut)) ? POLL_BUSY_MS : POLL_IDLE_MS);
  if (!speedTimer) pollSpeed();
}

export function initBoard(d) {
  deps = d; root = document.getElementById('board');
  if (!root) return;
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch { seen = []; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  load();
}
