// Accueil du mode Travailler : une courte session de terminal qui se tape d'elle-même.
//   ❯ oppy activité            → les carrés verts de l'année (tes messages, les actions du modèle, tes commits)
//   ❯ oppy récent               → les dernières sessions de travail (un jour cliqué : celles de ce jour-là)
//   ❯ █                         → l'invite qui attend, un clic mène à la saisie
// Les nombres viennent de GET /api/work/activity (src/work-activity.mjs). L'animation ne joue qu'une fois par
// chargement de page, jamais avec le mouvement réduit ni sous un navigateur piloté.
import { $, state, node, api, baseName } from './core.js';

const FRESH_MS = 60_000;
let data = null; let fetchedAt = 0; let loading = null;
let played = false; let playing = null;  // jeton de l'animation en cours (annulée si l'accueil disparaît)
let selected = null;  // date « AAAA-MM-JJ » choisie dans la grille, sinon null
let openSession = () => {};

const plural = (n, one, many) => `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`;
const dayLabel = date => new Date(`${date}T00:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = date => new Date(`${date}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }).replace('.', '');
const ago = t => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 90 ? 'à l’instant' : s < 3600 ? `il y a ${Math.round(s / 60)} min` : s < 86400 ? `il y a ${Math.round(s / 3600)} h` : s < 7 * 86400 ? `il y a ${Math.round(s / 86400)} j` : new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
};
const still = () => navigator.webdriver || matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce' || document.documentElement.dataset.homeTyping === 'off';
const wait = ms => new Promise(r => setTimeout(r, ms));

export function initCodeHome({ open }) {
  openSession = open;
  const root = $('#code-home'); if (!root) return;
  root.replaceChildren(
    command('activité', 'ch-cmd-graph'),
    graphBlock(),
    command('récent', 'ch-cmd-list'),
    node('ol', 'ch-out ch-list'),
    idleLine(),
  );
  root.addEventListener('keydown', e => { if (e.key === 'Escape' && selected) { e.stopPropagation(); select(null); } });
}

function command(text, cls) {
  const line = node('div', `ch-line ch-cmd ${cls}`);
  const typed = node('span', 'ch-typed'); typed.dataset.text = `oppy ${text}`; typed.textContent = typed.dataset.text;
  line.append(node('span', 'ch-prompt', '❯'), typed); line.setAttribute('aria-hidden', 'true');
  return line;
}
function graphBlock() {
  const out = node('div', 'ch-out ch-graph');
  const scroll = node('div', 'ch-scroll');
  const cal = node('div', 'ch-cal'); cal.setAttribute('role', 'grid'); cal.setAttribute('aria-label', 'Activité de travail des douze derniers mois, un carré par jour');
  cal.addEventListener('keydown', moveInGrid);
  scroll.append(node('div', 'ch-months'), cal);
  const key = node('p', 'ch-key'); key.setAttribute('aria-hidden', 'true');
  key.append('moins', ...[0, 1, 2, 3, 4].map(l => node('i', `ch-day l${l}`)), 'plus');
  const foot = node('div', 'ch-foot'); const caption = node('p', 'ch-caption'); caption.setAttribute('role', 'status');
  foot.append(caption, key);
  out.append(scroll, foot, node('p', 'ch-sum'));
  return out;
}
function idleLine() {
  const line = node('button', 'ch-line ch-idle'); line.type = 'button'; line.setAttribute('aria-label', 'Écrire la demande');
  line.append(node('span', 'ch-prompt', '❯'), node('span', 'ch-cursor'));
  line.addEventListener('click', () => $('#prompt')?.focus());
  return line;
}

async function load(force) {
  if (!force && data && Date.now() - fetchedAt < FRESH_MS) return data;
  loading ||= api('/api/work/activity').then(d => { data = d; fetchedAt = Date.now(); return d; }).finally(() => { loading = null; });
  return loading;
}

/** Appelé par renderWelcome() : montre ou cache l'accueil du mode Travailler. */
export async function renderCodeHome(visible) {
  const root = $('#code-home'); if (!root) return;
  root.hidden = !visible;
  if (!visible) { playing = null; return; }
  renderList();
  const animate = !played && !still();
  if (animate) { played = true; root.classList.add('is-playing'); }
  let d; try { d = await load(); } catch (e) {
    root.classList.remove('is-playing');
    $('.ch-caption', root).textContent = `Activité indisponible : ${e.message}`; return;
  }
  if (root.hidden) return;
  renderGrid(d);
  if (animate) play(root); else if (!playing) root.classList.remove('is-playing');
}

// ---------------------------------------------------------------- la grille
function levels(days) {
  const counts = days.map(j => j.total).filter(Boolean).sort((a, b) => a - b);
  const q = p => counts[Math.min(counts.length - 1, Math.floor(p * counts.length))] || 1;
  const cuts = [q(0.25), q(0.5), q(0.75)];
  return n => !n ? 0 : n <= cuts[0] ? 1 : n <= cuts[1] ? 2 : n <= cuts[2] ? 3 : 4;
}
let drawn = '';
function renderGrid(d) {
  // Sur téléphone, les carrés (9 px) sont trop petits pour le doigt : la grille n'est qu'une image, la liste reste.
  const tap = matchMedia('(max-width: 720px)').matches;
  const sig = JSON.stringify([d.today, d.totals, tap]);
  if (sig !== drawn) {
    drawn = sig;
    const level = levels(d.days);
    // Colonnes = semaines, lignes = lundi → dimanche ; la première colonne commence au bon jour.
    const first = new Date(`${d.days[0].date}T00:00:00`); const pad = (first.getDay() + 6) % 7;
    const cells = [...Array(pad)].map(() => { const s = node('span', 'ch-day pad'); s.setAttribute('aria-hidden', 'true'); return s; });
    const months = []; let lastMonth = first.getMonth();
    d.days.forEach((j, i) => {
      const date = new Date(`${j.date}T00:00:00`); const col = Math.floor((i + pad) / 7); const row = (i + pad) % 7;
      if (date.getMonth() !== lastMonth) { months.push([col, date.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '')]); lastMonth = date.getMonth(); }
      const look = `ch-day l${level(j.total)}${j.date === d.today ? ' today' : ''}`;
      if (tap) { const s = node('span', look); s.style.setProperty('--d', `${(col + row) * 11}ms`); cells.push(s); return; }
      const b = node('button', look); b.type = 'button';
      b.dataset.date = j.date; b.dataset.i = String(i); b.tabIndex = j.date === d.today ? 0 : -1;
      b.style.setProperty('--d', `${(col + row) * 11}ms`);
      b.setAttribute('role', 'gridcell'); b.setAttribute('aria-label', describe(j));
      b.addEventListener('click', () => select(selected === j.date ? null : j.date));
      const say = () => { $('.ch-caption').textContent = describe(j); };
      b.addEventListener('mouseenter', say); b.addEventListener('focus', say);
      b.addEventListener('mouseleave', () => caption());
      cells.push(b);
    });
    const cal = $('.ch-cal'); cal.replaceChildren(...cells);
    cal.setAttribute('role', tap ? 'img' : 'grid');
    cal.setAttribute('aria-label', tap ? `Activité de travail des douze derniers mois : ${d.totals.activeDays} jours actifs` : 'Activité de travail des douze derniers mois, un carré par jour');
    $('.ch-months').replaceChildren(...months.map(([col, m]) => { const s = node('span', '', m); s.style.gridColumn = `${col + 1} / span 4`; return s; }));
    const t = d.totals;
    $('.ch-sum').textContent = t.total
      ? `= ${plural(t.messages, 'message', 'messages')} · ${plural(t.actions, 'action du modèle', 'actions du modèle')} · ${plural(t.commits, 'commit', 'commits')}${d.repos ? ` dans ${plural(d.repos, 'dépôt', 'dépôts')}` : ''}`
      : 'Rien encore : chaque session de travail et chaque commit ajoutent un carré.';
    const scroller = $('.ch-scroll'); requestAnimationFrame(() => { scroller.scrollLeft = scroller.scrollWidth; });
  }
  for (const b of document.querySelectorAll('.ch-day[data-date]')) b.classList.toggle('picked', b.dataset.date === selected);
  caption();
}
function describe(j) {
  if (!j.total) return `${dayLabel(j.date)} · rien`;
  const parts = [j.messages && plural(j.messages, 'message', 'messages'), j.actions && plural(j.actions, 'action', 'actions'), j.commits && plural(j.commits, 'commit', 'commits')].filter(Boolean);
  return `${dayLabel(j.date)} · ${parts.join(', ')}`;
}
function caption() {
  const el = $('.ch-caption'); if (!el || !data) return;
  const day = selected && data.days.find(j => j.date === selected);
  if (day) { el.textContent = describe(day); return; }
  const t = data.totals;
  el.textContent = `${plural(t.total, 'contribution', 'contributions')} en un an · ${plural(t.activeDays, 'jour actif', 'jours actifs')} · série ${t.current} j (record ${t.longest} j)`;
}
// Flèches : jour précédent / suivant, semaine précédente / suivante ; Début / Fin : premier et dernier jour.
function moveInGrid(e) {
  const cur = e.target.closest('.ch-day[data-i]'); if (!cur) return;
  const all = [...document.querySelectorAll('.ch-day[data-i]')]; const i = Number(cur.dataset.i);
  const to = { ArrowUp: i - 1, ArrowDown: i + 1, ArrowLeft: i - 7, ArrowRight: i + 7, Home: 0, End: all.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const next = all[Math.max(0, Math.min(all.length - 1, to))];
  cur.tabIndex = -1; next.tabIndex = 0; next.focus(); next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------------------------------------------------------------- les sessions
function select(date) {
  selected = date;
  const typed = $('.ch-cmd-list .ch-typed');
  typed.textContent = typed.dataset.text = date ? `oppy journal ${shortDay(date)}` : 'oppy récent';
  if (data) renderGrid(data);
  renderList();
}
function renderList() {
  const list = $('.ch-list'); if (!list) return;
  const work = state.sessions.filter(s => s.mode === 'work' && !s.archived);
  let rows;
  if (selected) {
    const ids = new Set(data?.days.find(j => j.date === selected)?.sessions || []);
    rows = work.filter(s => ids.has(s.id));
  } else rows = work.slice().sort((a, b) => b.updated - a.updated).slice(0, 5);
  if (!rows.length) {
    const day = selected && data?.days.find(j => j.date === selected);
    const li = node('li', 'ch-empty', !selected ? 'aucune session pour l’instant : décris ci-dessous ce qu’il faut faire'
      : !day?.total ? 'rien ce jour-là' : day.messages || day.actions ? 'ses sessions ont été supprimées depuis' : 'seulement des commits ce jour-là');
    list.replaceChildren(li); return;
  }
  list.replaceChildren(...rows.map(s => {
    const li = node('li'); const b = node('button', 'ch-row'); b.type = 'button';
    const mark = s.status === 'running' ? '~' : s.status === 'error' ? '✗' : '·';
    b.append(node('span', `ch-mark${mark === '✗' ? ' bad' : mark === '~' ? ' run' : ''}`, mark), node('span', 'ch-title', s.title || 'Sans titre'),
      node('span', 'ch-folder', s.folder ? `~/${baseName(s.folder)}` : 'espace d’essai'), node('span', 'ch-when', ago(s.updated)));
    b.title = s.preview || s.title || '';
    b.addEventListener('click', () => openSession(s.id));
    li.append(b); return li;
  }));
}

// ---------------------------------------------------------------- l'animation
async function type(el, token) {
  const text = el.dataset.text; el.textContent = '';
  el.closest('.ch-line').classList.add('typing');
  for (let i = 1; i <= text.length; i++) { if (playing !== token) { el.textContent = text; return; } el.textContent = text.slice(0, i); await wait(i === 1 ? 160 : 24 + Math.random() * 30); }
  el.closest('.ch-line').classList.remove('typing');
}
async function play(root) {
  const token = {}; playing = token;
  const steps = [...root.querySelectorAll('.ch-line, .ch-out')];
  steps.forEach(s => s.classList.add('wait'));
  const show = el => el.classList.remove('wait');
  const live = () => playing === token && root.offsetParent !== null;
  try {
    show(steps[0]); await type($('.ch-cmd-graph .ch-typed', root), token); if (!live()) return;
    await wait(120); show(steps[1]); root.querySelector('.ch-cal').classList.add('wave'); await wait(820); if (!live()) return;
    show(steps[2]); await type($('.ch-cmd-list .ch-typed', root), token); if (!live()) return;
    await wait(100); show(steps[3]); root.querySelector('.ch-list').classList.add('stagger'); await wait(380); if (!live()) return;
    show(steps[4]);
  } finally {
    steps.forEach(show); root.classList.remove('is-playing'); root.querySelector('.ch-list').classList.remove('stagger');
    setTimeout(() => root.querySelector('.ch-cal').classList.remove('wave'), 900);
    if (playing === token) playing = null;
  }
}
