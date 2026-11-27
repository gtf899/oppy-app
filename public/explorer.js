// Explorateur de dossiers (fenêtre « Dossier de travail ») façon Explorateur Windows : précédent / suivant / parent,
// barre d'adresse cliquable (ou à taper), accès rapide, colonnes, nouveau dossier. Le serveur ne propose que le bac
// à sable et les racines du profil, et refuse tout chemin au-dessus (GET /api/folders/browse, POST /api/folders/create).
// À la souris : un clic sélectionne, un double-clic ouvre. Au doigt : un appui ouvre.
import { $, state, node, icon, api, action, size } from './core.js';

const PC_LABEL = 'Ce PC';
let hooks = { choose: async () => {}, error: () => {} };
let view = null;            // dernière réponse du serveur (racines si view.path est absent)
let selected = null;        // chemin du sous-dossier sélectionné
let past = []; let ahead = []; let seq = 0;
const touch = matchMedia('(pointer: coarse)');
const filesShown = () => $('#browse-files').checked;
const sandboxPath = () => view?.roots?.find(r => r.kind === 'sandbox')?.path;
const isSandbox = p => Boolean(p) && p === sandboxPath();
const when = ms => (ms ? new Date(ms).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const typeOf = name => { const m = /\.([^.]{1,8})$/.exec(name); return m ? `Fichier ${m[1].toUpperCase()}` : 'Fichier'; };

function initExplorer(h) { hooks = { ...hooks, ...h }; }

async function load(target, { record = true } = {}) {
  const n = ++seq; const list = $('#browse-list');
  list.setAttribute('aria-busy', 'true');
  const q = new URLSearchParams(); if (target) q.set('path', target); if (filesShown()) q.set('files', '1');
  let r;
  try { r = await api(`/api/folders/browse${String(q) ? `?${q}` : ''}`); }
  catch (e) { if (n === seq) { list.removeAttribute('aria-busy'); hooks.error(e.message); } return false; }
  if (n !== seq) return false;
  list.removeAttribute('aria-busy'); $('#folder-error').hidden = true;
  if (record && view && (view.path || null) !== (r.path || null)) { past.push(view.path || null); ahead = []; }
  view = r; selected = null;
  render();
  return true;
}

function crumbs() {
  const nav = $('#browse-crumbs'); nav.replaceChildren();
  const add = (label, target, current) => {
    const b = node('button', 'ex-crumb', label); b.type = 'button';
    if (current) b.setAttribute('aria-current', 'location');
    b.addEventListener('click', e => { e.stopPropagation(); load(target); });
    if (nav.children.length) nav.append(node('span', 'ex-sep', '›'));
    nav.append(b);
  };
  add(PC_LABEL, null, !view.path);
  if (!view.path) return;
  // Racine puis chaque dossier jusqu'à celui qui est ouvert (le serveur garantit qu'il est sous la racine).
  const rel = view.path.slice(view.root.length).split(/[\\/]+/).filter(Boolean);
  add(view.rootName, view.root, !rel.length);
  let at = view.root;
  rel.forEach((part, i) => { at = at.replace(/[\\/]+$/, '') + (at.includes('/') && !at.includes('\\') ? '/' : '\\') + part; add(part, at, i === rel.length - 1); });
  nav.scrollLeft = nav.scrollWidth;
}

function sideRoots() {
  const box = $('#browse-roots'); box.replaceChildren(); const drives = $('#browse-drives'); drives.replaceChildren();
  $('#browse-drives-title').hidden = !view.roots.some(r => r.kind === 'drive');
  for (const r of view.roots) {
    const b = node('button', 'ex-root'); b.type = 'button';
    if (view.path && view.root === r.path) b.setAttribute('aria-current', 'true');
    b.append(r.kind === 'drive' ? driveIcon() : icon('folder'), node('span', '', r.name));
    b.title = r.kind === 'sandbox' ? `Là où travaille ${state.assistant} par défaut` : r.path;
    b.addEventListener('click', () => load(r.path));
    (r.kind === 'drive' ? drives : box).append(b);
  }
}

const DRIVE = 'M3.5 13.5h17v4a1.5 1.5 0 01-1.5 1.5H5a1.5 1.5 0 01-1.5-1.5zM3.5 13.5l2.3-7.2A1.5 1.5 0 017.2 5.3h9.6a1.5 1.5 0 011.4 1L20.5 13.5M16.5 16.3h.01';
function driveIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', DRIVE); svg.append(p); svg.classList.add('ex-drive'); return svg;
}
const gb = n => `${(n / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: n < 1e10 ? 1 : 0 })} Go`;
function row({ name, path: target, modified, selectable, reason, kind, file, sizeBytes, sub, free, total }) {
  const li = node('div', `ex-row${file ? ' file' : ''}`);
  li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
  if (file) li.setAttribute('aria-disabled', 'true');
  else { li.dataset.path = target; li.id = `ex-${Math.random().toString(36).slice(2, 10)}`; }
  const name_ = node('span', 'ex-name'); name_.append(kind === 'drive' ? driveIcon() : icon(file ? 'doc' : 'folder'), node('span', 'ex-label', name));
  if (sub) name_.append(node('small', 'ex-sub', sub));
  li.append(name_, node('span', 'ex-date', when(modified)), node('span', 'ex-type', file ? typeOf(name) : kind === 'sandbox' ? 'Espace d’essai' : kind === 'drive' ? 'Disque' : 'Dossier'),
    node('span', 'ex-size', file ? size(sizeBytes) : kind === 'drive' && total ? gb(total) : ''));
  if (!file) {
    if (selectable === false) { li.classList.add('locked'); li.title = reason || ''; }
    li.addEventListener('click', () => (touch.matches ? load(target) : select(target)));
    li.addEventListener('dblclick', () => load(target));
  }
  return li;
}

function render() {
  const atRoots = !view.path;
  crumbs(); sideRoots();
  $('#folder-path').value = view.path || '';
  $('#browse-back').disabled = !past.length; $('#browse-forward').disabled = !ahead.length;
  $('#browse-up').disabled = atRoots;
  $('#browse-up').setAttribute('aria-label', view.parent ? 'Dossier parent (Retour arrière)' : `Retour à « ${PC_LABEL} » (Retour arrière)`);
  $('#browse-new').disabled = atRoots;
  const list = $('#browse-list'); list.replaceChildren(); list.removeAttribute('aria-activedescendant');
  if (atRoots) {
    for (const r of view.roots) list.append(row({ ...r, sub: r.kind === 'sandbox' ? `Là où travaille ${state.assistant} par défaut` : r.kind === 'drive' && r.total ? `${gb(r.free)} libres sur ${gb(r.total)}` : r.path }));
  } else {
    for (const f of view.folders) list.append(row(f));
    if (filesShown()) for (const f of view.files || []) list.append(row({ name: f.name, modified: f.modified, file: true, sizeBytes: f.size }));
    if (!list.children.length) list.append(node('p', 'ex-empty', filesShown() ? 'Ce dossier est vide.' : 'Pas de sous-dossier ici. Tu peux choisir ce dossier ou en créer un.'));
  }
  if (view.truncated) list.append(node('p', 'ex-empty', 'Liste coupée à 300 éléments.'));
  const nf = atRoots ? view.roots.length : view.folders.length; const nfi = atRoots ? 0 : (view.files || []).length;
  $('#browse-count').textContent = `${nf} dossier${nf > 1 ? 's' : ''}${filesShown() && !atRoots ? ` · ${nfi} fichier${nfi > 1 ? 's' : ''}` : ''}`;
  list.scrollTop = 0;
  target();
}

function select(p) {
  selected = p;
  for (const r of $('#browse-list').querySelectorAll('.ex-row[data-path]')) {
    const on = r.dataset.path === p; r.setAttribute('aria-selected', String(on));
    if (on) { $('#browse-list').setAttribute('aria-activedescendant', r.id); r.scrollIntoView({ block: 'nearest' }); }
  }
  target();
}

// Ce que « Choisir ce dossier » prendra : le sous-dossier sélectionné, sinon le dossier ouvert.
function choice() {
  if (!view) return null;
  if (selected) {
    const f = (view.path ? view.folders : view.roots).find(x => x.path === selected);
    if (f) return { path: f.path, name: f.name, selectable: f.selectable || isSandbox(f.path), reason: f.reason };
  }
  if (!view.path) return null;
  return { path: view.path, name: view.name, selectable: view.selectable || isSandbox(view.path), reason: view.reason };
}
function target() {
  const c = choice(); const btn = $('#browse-choose'); const reason = $('#browse-reason');
  $('#browse-target').textContent = c ? (isSandbox(c.path) ? 'Espace d’essai' : c.path) : 'Aucun : ouvre ou sélectionne un dossier';
  btn.disabled = !c || !c.selectable;
  btn.textContent = c && isSandbox(c.path) ? 'Utiliser l’espace d’essai' : 'Choisir ce dossier';
  reason.hidden = !c || c.selectable; reason.textContent = c && !c.selectable ? `${c.name} : ${c.reason || 'ne se choisit pas.'}` : '';
}

async function newFolder() {
  if (!view?.path || $('#browse-list .ex-row.new')) return;
  const li = node('div', 'ex-row new'); const name = node('span', 'ex-name');
  const input = node('input', 'ex-rename'); input.type = 'text'; input.value = 'Nouveau dossier'; input.maxLength = 120;
  input.setAttribute('aria-label', 'Nom du nouveau dossier'); input.spellcheck = false;
  name.append(icon('folder'), input); li.append(name);
  const list = $('#browse-list'); list.querySelector('.ex-empty')?.remove(); list.prepend(li);
  input.focus(); input.select();
  let done = false;
  const finish = async ok => {
    if (done) return; done = true;
    const value = input.value.trim();
    if (!ok || !value) { li.remove(); render(); return; }
    try {
      const made = await api('/api/folders/create', { method: 'POST', body: JSON.stringify({ parent: view.path, name: value }) });
      await load(view.path, { record: false }); select(made.path);
    } catch (e) { li.remove(); hooks.error(e.message); }
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

async function openExplorer(current) {
  past = []; ahead = []; view = null; selected = null;
  $('#folder-error').hidden = true; $('#browse-address').classList.remove('editing');
  // Le dossier en cours s'il est dans les racines, sinon les dossiers proposés.
  if (!(current && await load(current, { record: false }))) { $('#folder-error').hidden = true; await load(null, { record: false }); }
  $('#browse-list').focus({ preventScroll: true });
}

// Barre d'adresse : un clic à côté du fil d'Ariane passe en saisie, Entrée y va (ou choisit ce chemin hors des racines).
function editAddress() { const a = $('#browse-address'); a.classList.add('editing'); const i = $('#folder-path'); i.focus(); i.select(); }
$('#browse-address').addEventListener('click', e => { if (!e.target.closest('.ex-crumb')) editAddress(); });
$('#folder-path').addEventListener('blur', () => $('#browse-address').classList.remove('editing'));
$('#folder-path').addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('#folder-path').value = view?.path || ''; $('#folder-path').blur(); }
});
// L'envoi est bloqué tout de suite (action() lance plus tard) : sinon le navigateur recharge la page.
const goAddress = action(async () => {
  const v = $('#folder-path').value.trim().replace(/^"|"$/g, '');
  if (!v) return load(null);
  let inside = null;
  try { inside = await api(`/api/folders/browse?path=${encodeURIComponent(v)}`); } catch {}
  if (inside) { $('#folder-path').blur(); await load(inside.path); }
  else await hooks.choose(v);   // Hors des racines : le chemin tapé est vérifié comme avant.
});
$('#folder-form').addEventListener('submit', e => { e.preventDefault(); goAddress(); });
$('#browse-back').addEventListener('click', () => { if (!past.length) return; ahead.push(view.path || null); load(past.pop(), { record: false }); });
$('#browse-forward').addEventListener('click', () => { if (!ahead.length) return; past.push(view.path || null); load(ahead.pop(), { record: false }); });
$('#browse-up').addEventListener('click', () => { if (view?.path) load(view.parent || null); });
$('#browse-refresh').addEventListener('click', () => load(view?.path || null, { record: false }));
$('#browse-files').addEventListener('change', () => load(view?.path || null, { record: false }));
$('#browse-new').addEventListener('click', newFolder);
$('#browse-choose').addEventListener('click', action(async () => {
  const c = choice(); if (!c || !c.selectable) return;
  await hooks.choose(isSandbox(c.path) ? null : c.path);
}));
// Clavier comme dans l'Explorateur : flèches, Entrée, Retour arrière, Alt+flèches, F5, Ctrl+Maj+N.
$('#folder-dialog').addEventListener('keydown', e => {
  if (!view || e.target.matches('input[type="text"]')) return;
  const rows = [...$('#browse-list').querySelectorAll('.ex-row[data-path]')];
  const i = rows.findIndex(r => r.dataset.path === selected);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!rows.length) return; e.preventDefault();
    const next = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    select(rows[next].dataset.path);
  } else if (e.key === 'Home' && rows.length) { e.preventDefault(); select(rows[0].dataset.path); }
  else if (e.key === 'End' && rows.length) { e.preventDefault(); select(rows.at(-1).dataset.path); }
  else if (e.key === 'Enter' && selected && e.target.closest('#browse-list')) { e.preventDefault(); load(selected); }
  else if (e.key === 'Backspace' && !e.target.closest('button')) { e.preventDefault(); if (view.path) load(view.parent || null); }
  else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); $('#browse-back').click(); }
  else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); $('#browse-forward').click(); }
  else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); $('#browse-up').click(); }
  else if (e.key === 'F5') { e.preventDefault(); $('#browse-refresh').click(); }
  else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newFolder(); }
});

export { initExplorer, openExplorer };
