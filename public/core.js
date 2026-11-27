// OPPY : ce que tous les modules de l'interface partagent. L'état de la page, les raccourcis DOM,
// l'appel au serveur et les messages d'erreur lisibles. Aucun HTML venant du modèle n'est interprété :
// tout passe par textContent ou par markdown.js (arbre -> noeuds).
import { render as renderMarkdown } from './markdown.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const state = {
  token: '', assistant: 'OPPY', sessions: [], session: null, mode: 'chat', view: 'chat',
  busy: false, status: null, filePath: '.', currentFile: null,
  // Dossier choisi pour le prochain travail, avant que la conversation existe.
  folder: null,
  // Pieces jointes en attente d'envoi : { name, kind: 'text'|'image', text?, dataUrl?, file?, mime?, preview? }
  attachments: [],
  search: '', searchResults: null,
  // Groupes d'outils externes choisis pour la prochaine conversation (null = ceux par defaut).
  mcpPending: null,
  // Préférences du serveur (valeurs sûres tant qu'il n'a pas répondu), mode de permission d'une session pas encore créée,
  // messages en attente pendant un travail.
  prefs: { permission: 'ask', notify: true, sound: false, queue: true, model: '', think: false },
  permission: 'ask',
  queue: [], runs: new Map(), submitting: false,
};

const LABELS = { running: 'En cours', done: 'Terminé', error: 'À reprendre', interrupted: 'Interrompu' };
const PILL = { running: 'warn', done: 'ok', error: 'error', interrupted: 'error' };
const TOOLS = {
  ask_user: { label: 'Question', done: 'Question', icon: 'doc' },
  desktop_companion: { label: 'Pilote son personnage', done: 'A envoyé une intention à son personnage', icon: 'image' },
  update_plan: { label: 'Fait le plan', done: 'A mis le plan à jour', icon: 'list' },
  use_tools: { label: 'Charge des outils', done: 'A chargé des outils', icon: 'plug' },
  list_files: { label: 'Parcourt le dossier', done: 'A parcouru le dossier', icon: 'folder' },
  find_files: { label: 'Cherche des fichiers', done: 'A cherché des fichiers', icon: 'search' },
  read_file: { label: 'Lit', done: 'A lu', icon: 'doc', file: true },
  read_tool_result: { label: 'Relit un résultat conservé', done: 'A relu le résultat conservé', icon: 'doc' },
  search_text: { label: 'Cherche dans le code', done: 'A cherché dans le code', icon: 'search' },
  write_file: { label: 'Écrit', done: 'A écrit', icon: 'pen', file: true },
  edit_file: { label: 'Modifie', done: 'A modifié', icon: 'pen', file: true },
  run_command: { label: 'Lance', done: 'A lancé', icon: 'terminal' },
  web_search: { label: 'Cherche sur le web', done: 'A cherché sur le web', icon: 'globe' },
  web_fetch: { label: 'Lit la page', done: 'A lu la page', icon: 'globe' },
  search_memory: { label: 'Cherche dans la mémoire', done: 'A cherché dans la mémoire', icon: 'memory' },
  load_skill: { label: 'Charge un skill', done: 'A chargé un skill', icon: 'doc' },
  delegate_task: { label: 'Confie à un sous-agent', done: 'A reçu le rapport du sous-agent', icon: 'search' },
  start_background: { label: 'Lance en arrière-plan', done: 'A lancé en arrière-plan', icon: 'terminal' },
  read_background: { label: 'Lit la sortie du processus', done: 'A lu la sortie du processus', icon: 'terminal' },
  stop_background: { label: 'Arrête le processus', done: 'A arrêté le processus', icon: 'terminal' },
};
const ICONS = {
  folder: 'M3.5 7.2A1.7 1.7 0 015.2 5.5h4l2 2h7.6a1.7 1.7 0 011.7 1.7v8.6a1.7 1.7 0 01-1.7 1.7H5.2a1.7 1.7 0 01-1.7-1.7z',
  doc: 'M7 3.5h6.5l4.5 4.5v11a1.5 1.5 0 01-1.5 1.5h-9.5A1.5 1.5 0 015.5 19V5A1.5 1.5 0 017 3.5zM13.5 3.5V8h4.5M8.5 12.5h7M8.5 16h5',
  pen: 'M16.9 4.6l2.5 2.5M4 20l1-4.1L16.2 4.7a1.8 1.8 0 012.5 0l.6.6a1.8 1.8 0 010 2.5L8.1 19 4 20z',
  search: 'M11 4.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM20 20l-4.4-4.4',
  terminal: 'M4.5 5h15a1.5 1.5 0 011.5 1.5v11a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5v-11A1.5 1.5 0 014.5 5zM7 9.5l3 2.5-3 2.5M12.5 15h4.5',
  globe: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM3.5 12h17M12 3.5c2.3 2.3 3.4 5.2 3.4 8.5s-1.1 6.2-3.4 8.5c-2.3-2.3-3.4-5.2-3.4-8.5s1.1-6.2 3.4-8.5z',
  plug: 'M9 3.5v4M15 3.5v4M6.5 7.5h11v3a5.5 5.5 0 01-11 0zM12 16v4.5',
  list: 'M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01',
  check: 'M5 12.5l4.2 4.2L19 7',
  alert: 'M12 8v5M12 16.5v.01M10.3 4.3L3.2 17a2 2 0 001.7 3h14.2a2 2 0 001.7-3L13.7 4.3a2 2 0 00-3.4 0z',
  chevron: 'M9 6l6 6-6 6',
  close: 'M6 6l12 12M18 6L6 18',
  memory: 'M12 6.5c-1.6-1.4-4-2-7.5-2v13c3.5 0 5.9.6 7.5 2 1.6-1.4 4-2 7.5-2v-13c-3.5 0-5.9.6-7.5 2zM12 6.5v13',
  shield: 'M12 3.5l7 2.8v5.2c0 4.3-2.9 7.6-7 9-4.1-1.4-7-4.7-7-9V6.3z',
  copy: 'M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9',
  redo: 'M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5v4h-4',
  speaker: 'M5 10v4h3l4 3V7l-4 3zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11',
  undo: 'M9.5 14.5L4.5 9.5l5-5M4.5 9.5h9a6 6 0 010 12h-2',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  image: 'M4.5 5h15a1.5 1.5 0 011.5 1.5v11a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5v-11A1.5 1.5 0 014.5 5zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
};

// ---------------------------------------------------------------- utilitaires
// Screen readers: one short announcement per phase instead of the stream being re-read on every repaint (the thread is aria-busy while working).
const srLive = Object.assign(document.createElement('div'), { id: 'sr-live' });
srLive.setAttribute('role', 'status'); srLive.setAttribute('aria-live', 'polite');
srLive.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
document.body.append(srLive);
const announce = text => { srLive.textContent = ''; setTimeout(() => { srLive.textContent = text; }, 50); };
function node(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || ICONS.doc); svg.append(path);
  return svg;
}
function button(label, className, onClick, iconName) {
  const b = node('button', className); b.type = 'button';
  if (iconName) b.append(icon(iconName));
  if (label) b.append(document.createTextNode(label));
  b.addEventListener('click', action(onClick));
  return b;
}
const clock = value => Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—';
const size = bytes => bytes < 1024 ? `${bytes} o` : bytes < 1_048_576 ? `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} Ko` : `${(bytes / 1_048_576).toFixed(1)} Mo`;
const baseName = folder => folder ? folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : 'Espace d’essai';
const setMarkdown = (element, text) => element.replaceChildren(renderMarkdown(text, { onCopy: () => announce('Code copié.') }));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  remove: k => { try { localStorage.removeItem(k); } catch {} } };
function toast(text, kind = 'error', ms) {
  const t = node('div', 'toast');
  t.append(node('span', `status-dot ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : 'warn'}`), node('span', '', text));
  $('#toasts').append(t);
  // Un message qu'on n'a pas eu le temps de lire ne sert a rien : le survol le retient.
  let timer;
  const arm = () => { timer = setTimeout(() => t.remove(), ms || (kind === 'error' ? 8000 : 4000)); };
  t.addEventListener('mouseenter', () => clearTimeout(timer));
  t.addEventListener('mouseleave', arm);
  arm();
  return t;
}
// Engine and model errors reach the screen as raw text (status codes, JSON, undici wording): say what happened and what to do.
function humanize(text) {
  const t = String(text ?? '').trim();
  const http = /\(HTTP (\d{3})\)/.exec(t);
  if (http) {
    const code = Number(http[1]); const detail = /"message"\s*:\s*"([^"]{1,200})/.exec(t)?.[1];
    const base = [502, 503, 504].includes(code) ? 'Le modèle n’est pas prêt : il charge peut-être encore. Réessaie dans un moment.'
      : code === 429 ? 'Le modèle est occupé. Réessaie dans un moment.'
        : [400, 413, 422].includes(code) ? 'Le modèle a refusé la requête (contexte trop long ou réglage invalide). Raccourcis la conversation ou change de modèle.'
          : code >= 500 ? 'Le modèle a rencontré une erreur interne.' : 'Le modèle a refusé la requête.';
    return detail ? `${base} Détail : ${detail}` : base;
  }
  if (/^(terminated|fetch failed|network error|other side closed|socket hang up)/i.test(t) || /ECONNRESET|UND_ERR/.test(t)) return 'La connexion avec le modèle s’est coupée. Reprends le travail quand son serveur répond.';
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN/.test(t)) return 'Le serveur du modèle ne répond pas. Démarre-le, puis reprends le travail.';
  if (/^(AbortError|This operation was aborted|The operation was aborted)/i.test(t)) return 'Arrêté.';
  return t;
}
// Browser network errors are English and say nothing about what to do.
const friendly = e => (e instanceof TypeError || /failed to fetch|network|terminated|load failed/i.test(e?.message || '')
  ? 'OPPY ne répond plus. Vérifie que le serveur tourne, puis réessaie.' : humanize(e?.message) || 'Erreur inattendue.');
async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), 'X-Atelier-Token': state.token, ...options.headers } })
    .catch(e => { throw new Error(friendly(e)); });
  if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || `Erreur HTTP ${response.status}.`); }
  return response.json();
}
const action = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(e => toast(friendly(e)));
// Outils externes : « mcp__serveur__outil » s'affiche « Serveur · outil ».
function toolMeta(name) {
  if (TOOLS[name]) return TOOLS[name];
  const m = /^mcp__(.+?)__(.+)$/.exec(name || '');
  if (!m) return { label: name, done: name, icon: 'doc' };
  const server = state.status?.mcp?.find(s => s.name.replace(/[^a-zA-Z0-9_-]/g, '_') === m[1]);
  const label = `${server?.label || m[1]} · ${m[2].replace(/_/g, ' ')}`;
  return { label, done: label, icon: 'plug' };
}

// Le dossier de la conversation ouverte, ou celui choisi pour la prochaine.
const workFolder = () => (state.session ? (state.session.mode === 'work' ? state.session.folder || null : null) : (state.mode === 'work' ? state.folder : null));
function filesQuery() {
  if (state.session) return `session=${state.session.id}`;
  if (state.mode === 'work' && state.folder) return `folder=${encodeURIComponent(state.folder)}`;
  return '';
}

export { $, $$, state, LABELS, PILL, TOOLS, ICONS, announce, node, icon, button, clock, size, baseName, setMarkdown, store, toast, humanize, friendly, api, action, toolMeta, workFolder, filesQuery };
