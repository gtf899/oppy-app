// Barre latérale : l'historique de Discuter (liste classique par date) et celui de Travailler
// (dossiers de projet, avec leurs sessions dessous). Les deux ne se mélangent jamais.
import { text as localizedText } from './i18n.js';

const SVG = 'http://www.w3.org/2000/svg';
const PATHS = {
  folder: 'M3.5 7.2A1.7 1.7 0 015.2 5.5h4l2 2h7.6a1.7 1.7 0 011.7 1.7v8.6a1.7 1.7 0 01-1.7 1.7H5.2a1.7 1.7 0 01-1.7-1.7z',
  chevron: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
  pin: 'M9 4h6l-1 5 3 3H7l3-3zM12 12v8',
  box: 'M4 7h16v4H4zM6 11v8h12v-8M10 15h4',
  branch: 'M7 5v10M7 15a2 2 0 100 4 2 2 0 000-4zM17 5a2 2 0 100 4 2 2 0 000-4zM17 9c0 4-10 2-10 6',
};
const svg = name => {
  const s = document.createElementNS(SVG, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', PATHS[name]); s.append(p); return s;
};
const h = (tag, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const baseName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

let ctx; let folders = []; let showArchived = false; let menu = null;
const git = new Map();
const read = key => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
let collapsed = new Set(read('atelier-collapsed') || []);

export function initSidebar(c) {
  ctx = c;
  showArchived = read('atelier-show-archived') === true;
  document.addEventListener('click', () => closeMenu());
  addEventListener('blur', () => closeMenu());
  ctx.$('#side-add').addEventListener('click', ctx.action(addFolder));
  ctx.$('#session-list').addEventListener('keydown', onListKeys);
}
export async function loadFolders() {
  try { folders = (await ctx.api('/api/folders')).recent || []; } catch { folders = []; }
}

// ---------------------------------------------------------------- briques
const ago = t => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 90 ? 'à l’instant' : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : s < 7 * 86400 ? `${Math.round(s / 86400)} j` : new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
};
// What a row shows next to its title: the hour for today and yesterday, the weekday this week, the date after that.
// The group above says which day it is, so the row never repeats it as « 22 h » or « 2 j ».
function clock(t) {
  const days = Math.round((dayKey(Date.now()) - dayKey(t)) / 86_400_000);
  if (days <= 1) return new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (days < 7) return new Date(t).toLocaleDateString('fr-FR', { weekday: 'short' });
  return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
const dayKey = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
function dateGroup(t) {
  const today = dayKey(Date.now()); const k = dayKey(t); const days = Math.round((today - k) / 86_400_000);
  return days <= 0 ? 'Aujourd’hui' : days === 1 ? 'Hier' : days < 7 ? 'Cette semaine' : days < 30 ? 'Ce mois-ci' : 'Plus ancien';
}
const byRecency = (a, b) => (b.pinned === true) - (a.pinned === true) || b.updated - a.updated;

function statusTag(s) {
  if (s.awaiting) { const tag = h('i', 'tag waiting'); tag.title = 'Attend ton accord'; tag.setAttribute('aria-label', 'Attend ton accord'); return tag; }
  if (s.unread) { const tag = h('i', 'tag unread'); tag.title = 'Nouveau message'; tag.setAttribute('aria-label', 'Nouveau message'); return tag; }
  if (s.status === 'running') { const tag = h('i', 'tag running'); tag.title = 'En cours'; tag.setAttribute('aria-label', 'En cours'); return tag; }
  if (s.status === 'error' || s.status === 'interrupted') return h('i', 'tag failed');
  return null;
}
function sessionRow(session, excerpt) {
  const { state } = ctx;
  const row = h('div', 'session-row');
  const b = h('button', 'side-row session-item'); b.type = 'button';
  if (state.session?.id === session.id && state.view === 'chat') b.setAttribute('aria-current', 'page');
  b.title = `${session.title}
${new Date(session.updated).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}${session.folder ? `
${session.folder}` : ''}`;
  // Every row has the same two lines: the title with its hour, then what was last written (or how many
  // messages, when the preview would only repeat the title). Rows of one height read as a list, not a pile.
  excerpt = excerpt || (session.preview && session.preview !== session.title ? session.preview : '');
  const line = h('span', 'session-line');
  line.append(h('span', 'session-title', session.title));
  if (session.pinned) { const p = svg('pin'); p.classList.add('pin'); line.append(p); }
  const tag = statusTag(session); if (tag) line.append(tag);
  if (session.unread) b.classList.add('unread');
  const when = h('time', 'session-time', clock(session.updated)); when.dateTime = new Date(session.updated).toISOString(); line.append(when);
  const count = session.messageCount;
  let meta = excerpt || (count ? `${count} message${count > 1 ? 's' : ''}` : 'Pas encore de message');
  // What needs you is said in words on the second line, not only by the coloured mark.
  const failed = session.status === 'error' || session.status === 'interrupted';
  if (session.awaiting) { b.classList.add('awaiting'); meta = `Attend ton accord${excerpt ? ' · ' + excerpt : ''}`; }
  else if (failed) { b.classList.add('failed'); meta = `${session.status === 'error' ? 'En échec' : 'Arrêtée'}${excerpt ? ' · ' + excerpt : ''}`; }
  b.append(line, h('small', `session-excerpt${excerpt || count || session.awaiting || failed ? '' : ' empty'}`, meta));
  b.addEventListener('click', ctx.action(() => ctx.loadSession(session.id)));
  b.addEventListener('dblclick', e => { e.preventDefault(); if (session.title) ctx.renameSession(session); });
  b.addEventListener('keydown', e => { if (e.key === 'F2') { e.preventDefault(); ctx.renameSession(session); } });
  const more = h('button', 'icon-btn sm row-more'); more.type = 'button'; more.setAttribute('aria-label', `Actions pour ${session.title}`); more.append(svg('dots'));
  more.addEventListener('click', e => { e.stopPropagation(); openMenu(e.clientX, e.clientY, sessionMenu(session), more); });
  row.addEventListener('contextmenu', e => { e.preventDefault(); openMenu(e.clientX, e.clientY, sessionMenu(session)); });
  row.append(b, more);
  return row;
}

// ---------------------------------------------------------------- menu contextuel
let menuReturn = null;
function closeMenu(restore = false) {
  if (menu) { menu.remove(); menu = null; if (restore && menuReturn?.isConnected) menuReturn.focus(); }
  menuReturn = null;
}
function openMenu(x, y, items, anchor) {
  closeMenu();
  menuReturn = anchor || document.activeElement;
  const m = h('div', 'ctxmenu'); m.setAttribute('role', 'menu');
  m.addEventListener('keydown', e => {
    const all = [...m.querySelectorAll('button')]; const i = all.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); all[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); all.at(-1)?.focus(); }
    else if (e.key === 'Tab') { e.preventDefault(); closeMenu(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
  });
  for (const item of items) {
    if (item === '-') { m.append(h('div', 'ctxmenu-sep')); continue; }
    const b = h('button', `ctxmenu-item${item.danger ? ' danger' : ''}`, item.label); b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.addEventListener('click', e => { e.stopPropagation(); closeMenu(); item.run(); });
    m.append(b);
  }
  document.body.append(m); menu = m;
  const r = m.getBoundingClientRect();
  if (anchor) { const a = anchor.getBoundingClientRect(); x = a.right - r.width; y = a.bottom + 4; }
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  m.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  m.querySelector('button')?.focus();
}
function sessionMenu(s) {
  const { api, toast, action } = ctx;
  const patch = body => action(async () => { await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: JSON.stringify(body) }); await ctx.refreshSessions(); });
  return [
    { label: 'Renommer', run: () => ctx.renameSession(s) },
    { label: s.pinned ? 'Désépingler' : 'Épingler', run: patch({ pinned: !s.pinned }) },
    { label: 'Dupliquer', run: action(async () => { const copy = await api(`/api/sessions/${s.id}/duplicate`, { method: 'POST', body: '{}' }); await ctx.refreshSessions(); await ctx.loadSession(copy.id); toast('Conversation dupliquée.', 'ok'); }) },
    { label: s.archived ? 'Désarchiver' : 'Archiver', run: patch({ archived: !s.archived }) },
    { label: 'Exporter en Markdown', run: () => location.assign(`/api/sessions/${s.id}/export?format=md`) },
    '-',
    { label: 'Supprimer', danger: true, run: () => ctx.deleteSession(s) },
  ];
}
function folderMenu(folder, sessions) {
  const { api, toast, action } = ctx;
  return [
    { label: 'Nouvelle session ici', run: () => ctx.newSessionIn(folder) },
    folder ? { label: 'Ouvrir dans l’Explorateur', run: action(async () => { const r = await api('/api/open', { method: 'POST', body: JSON.stringify({ kind: 'folder', folder }) }).catch(e => ({ ok: false, error: e.message === 'Route inconnue.' ? 'L’ouverture du dossier n’est pas encore disponible.' : e.message })); if (!r.ok) toast(r.error || 'Impossible d’ouvrir le dossier.', 'error'); }) } : null,
    folder ? '-' : null,
    folder ? { label: 'Retirer de la liste', danger: true, run: action(async () => {
      const live = sessions.filter(s => !s.archived);
      if (live.length && !confirm(`Retirer « ${baseName(folder)} » ? Ses ${live.length} conversation${live.length > 1 ? 's' : ''} seront archivées, pas supprimées.`)) return;
      for (const s of live) await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
      await api('/api/folders/forget', { method: 'POST', body: JSON.stringify({ path: folder }) });
      await loadFolders(); await ctx.refreshSessions();
    }) } : null,
  ].filter(Boolean);
}
async function addFolder() {
  const { api, toast } = ctx;
  const picked = await api('/api/folders/pick', { method: 'POST', body: JSON.stringify({ initial: ctx.state.folder || '' }) });
  if (!picked.path) return;
  await loadFolders(); toast(`Dossier ajouté : ${baseName(picked.path)}.`, 'ok');
  await ctx.newSessionIn(picked.path);
}

// ---------------------------------------------------------------- git d'un dossier
function gitBadge(folder) {
  const badge = h('span', 'git-badge'); badge.hidden = true;
  const show = info => {
    if (!info?.branch) { badge.hidden = true; return; }
    badge.hidden = false; badge.replaceChildren(svg('branch'), h('span', '', info.branch.length > 18 ? info.branch.slice(0, 17) + '…' : info.branch));
    if (info.dirty) badge.append(h('i', 'dirty'));
    badge.title = `Branche ${info.branch}${info.dirty ? ` · ${info.dirty} fichier${info.dirty > 1 ? 's' : ''} modifié${info.dirty > 1 ? 's' : ''}` : ' · propre'}`;
  };
  const hit = git.get(folder.toLowerCase());
  if (hit) show(hit.info);
  if (!hit || Date.now() - hit.at > 20_000) {
    ctx.api(`/api/git?folder=${encodeURIComponent(folder)}`).then(info => { git.set(folder.toLowerCase(), { at: Date.now(), info }); show(info); }).catch(() => { git.set(folder.toLowerCase(), { at: Date.now(), info: null }); });
  }
  return badge;
}

// ---------------------------------------------------------------- rendu
// One tab stop for the whole conversation list; arrows move inside it. The row menu stays reachable
// with the menu key (Maj+F10), F2 renames. Without this, the keyboard crosses every conversation to reach the composer.
function roving(list) {
  const items = [...list.querySelectorAll('.session-item')];
  const current = items.find(i => i.getAttribute('aria-current') === 'page') || items[0];
  for (const i of items) i.tabIndex = i === current ? 0 : -1;
  for (const m of list.querySelectorAll('.session-row .row-more')) m.tabIndex = -1;
}
export function renderSidebar() {
  renderSidebarRows(); roving(ctx.$('#session-list'));
}
function onListKeys(e) {
  const items = [...e.currentTarget.querySelectorAll('.session-item')]; const i = items.indexOf(document.activeElement);
  if (i < 0 || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
  items.forEach(x => { x.tabIndex = -1; }); items[next].tabIndex = 0; items[next].focus();
}
function renderSidebarRows() {
  const { $, state } = ctx; const mode = state.mode;
  const list = $('#session-list'); list.replaceChildren();
  const mine = state.sessions.filter(s => s.mode === mode);
  const live = mine.filter(s => !s.archived); const archived = mine.filter(s => s.archived);
  const visible = showArchived ? mine : live;
  $('#side-add').hidden = mode !== 'work'; $('#side-add').title = 'Ajouter un dossier de projet';
  const q = state.search.trim().toLowerCase();

  if (q) {
    const byTitle = visible.filter(s => s.title.toLowerCase().includes(q));
    const byText = (state.searchResults || []).filter(r => r.mode === mode && !byTitle.some(s => s.id === r.id));
    localizedText($('#session-label'), 'Résultats'); $('#session-count').textContent = byTitle.length + byText.length || '';
    for (const s of byTitle) list.append(sessionRow(s));
    for (const r of byText) list.append(sessionRow({ ...r, status: 'done', updated: r.updated }, r.excerpt));
    // Hits that live in the other mode are one click away instead of silently hidden.
    const other = mode === 'work' ? 'chat' : 'work';
    const elsewhere = new Set([...state.sessions.filter(s => s.mode === other && !s.archived && s.title.toLowerCase().includes(q)).map(s => s.id),
      ...(state.searchResults || []).filter(r => r.mode === other).map(r => r.id)]).size;
    if (!byTitle.length && !byText.length && !elsewhere) list.append(h('p', 'empty-sessions', state.searchResults ? 'Rien trouvé.' : 'Recherche…'));
    if (elsewhere) {
      const go = h('button', 'archived-toggle', `${elsewhere} résultat${elsewhere > 1 ? 's' : ''} dans ${other === 'work' ? 'Travailler' : 'Discuter'}`); go.type = 'button';
      go.addEventListener('click', ctx.action(() => ctx.switchMode(other)));
      list.append(go);
    }
    return;
  }
  localizedText($('#session-label'), mode === 'work' ? 'Projets' : 'Discussions');
  $('#session-count').textContent = live.length || '';

  if (mode === 'chat') {
    if (!visible.length) list.append(h('p', 'empty-sessions', 'Tes discussions viendront ici.'));
    const groups = new Map();
    for (const s of [...visible].sort(byRecency)) { const g = s.pinned ? 'Épinglées' : dateGroup(s.updated); (groups.get(g) || groups.set(g, []).get(g)).push(s); }
    let tone = 0;
    for (const [name, items] of groups) {
      const g = h('div', 'group-label'); g.dataset.tone = String(tone++ % 4); if (name === 'Épinglées') g.append(svg('pin'));
      g.append(h('span', '', name), h('em', 'group-count', String(items.length))); list.append(g);
      for (const s of items) list.append(sessionRow(s));
    }
  } else {
    const keys = []; const add = f => { if (!keys.some(k => same(k, f))) keys.push(f); };
    for (const f of folders) add(f);
    for (const s of visible) if (s.folder) add(s.folder);
    const hasSandbox = visible.some(s => !s.folder);
    if (!keys.length && !hasSandbox) list.append(h('p', 'empty-sessions', 'Ajoute un dossier de projet avec le bouton +, puis lance une session dedans.'));
    const section = (folder, sessions) => {
      const key = folder || '__sandbox__'; const open = !collapsed.has(key);
      const head = h('div', 'folder-row');
      const toggle = h('button', 'folder-toggle'); toggle.type = 'button'; toggle.setAttribute('aria-expanded', String(open));
      toggle.append(svg('chevron'), svg(folder ? 'folder' : 'box'), h('span', 'folder-name', baseName(folder)));
      toggle.title = folder || 'Dossier de travail interne d’OPPY';
      toggle.addEventListener('click', () => { open ? collapsed.add(key) : collapsed.delete(key); write('atelier-collapsed', [...collapsed]); renderSidebar(); });
      head.append(toggle);
      if (folder) head.append(gitBadge(folder));
      const add = h('button', 'icon-btn sm row-add'); add.type = 'button'; add.setAttribute('aria-label', `Nouvelle session dans ${folder ? baseName(folder) : 'l’espace d’essai'}`); add.title = 'Nouvelle session ici'; add.append(svg('plus'));
      add.addEventListener('click', ctx.action(() => ctx.newSessionIn(folder)));
      const more = h('button', 'icon-btn sm row-more'); more.type = 'button'; more.setAttribute('aria-label', `Actions pour ${folder ? baseName(folder) : 'l’espace d’essai'}`); more.setAttribute('aria-haspopup', 'menu'); more.append(svg('dots'));
      more.addEventListener('click', e => { e.stopPropagation(); openMenu(e.clientX, e.clientY, folderMenu(folder, sessions), more); });
      head.append(add, more);
      head.addEventListener('contextmenu', e => { e.preventDefault(); openMenu(e.clientX, e.clientY, folderMenu(folder, sessions)); });
      const wrap = h('section', `folder${open ? ' open' : ''}`); wrap.append(head);
      if (open) { const body = h('div', 'folder-body'); for (const s of sessions.sort(byRecency)) body.append(sessionRow(s)); if (!sessions.length) body.append(h('p', 'empty-folder', 'Aucune session. + pour en lancer une.')); wrap.append(body); }
      list.append(wrap);
    };
    for (const f of keys) section(f, visible.filter(s => same(s.folder, f)));
    if (hasSandbox) section(null, visible.filter(s => !s.folder));
  }
  if (archived.length) {
    const t = h('button', 'archived-toggle', `${showArchived ? 'Masquer' : 'Afficher'} les archivées (${archived.length})`); t.type = 'button';
    t.addEventListener('click', () => { showArchived = !showArchived; write('atelier-show-archived', showArchived); renderSidebar(); });
    list.append(t);
  }
}
