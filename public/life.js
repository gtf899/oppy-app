// La vue « Vie de … » : ce que l'assistant vit et fait seul, et de quoi le guider.
// Historique : 06/11 une seule page (carrés façon GitHub, période au choix) ; 14/11 tout tient dans la
// fenêtre ; 15/11 matin « en direct » (« il n'y a rien en cours, alors j'utilise pas »).
// 15/11 après-midi, quatrième version (« refais toute l'interface, c'est pas vraiment utilisable ni
// pratique ») : une page pensée pour s'en servir.
//   - à gauche, la scène, en deux modes : « en direct » (ce qu'elle fait en grand, puis ses gestes un par
//     un, lisibles, qui défilent dans leur cadre) et « historique » (période, carrés, résumé, fil) ;
//   - à droite, toujours visible : agir (une mission, un moment maintenant d'un clic, une direction,
//     un moment libre), ses missions (en cours, en file, récentes), son humeur du jour ;
//   - un tiroir qui s'ouvre par-dessus pour lire une mission (gestes, fichiers, carnet) ou un moment,
//     sans perdre sa place ; plein écran sur téléphone.
// Données : /api/autonomy (état, missions, accords), /direct (le direct), /flux (génération),
// /life (humeur, où tu es), /days (carrés), /period (période). Le mode et la période restent dans le navigateur.
import { node, icon } from './core.js';

const POLL_STATUS_MS = 3000;
const POLL_DIRECT_MS = 2000;
const POLL_FLUX_MS = 500;
const POLL_LIFE_MS = 5000;
const POLL_PERIOD_MS = 15000;
const POLL_DAYS_MS = 60000;
const POLL_BADGE_MS = 15000;
const DAY_S = 86400;
const RANGES = [['jour', 'jour', 1], ['semaine', 'semaine', 7], ['mois', 'mois', 30], ['annee', 'année', 365]];
const GENRES = { lecture: 'a lu', pensee: 'a pensé', experience: 'a expérimenté', reve: 'a rêvé', projet: 'a codé', mission: 'a travaillé', ressenti: 'a ressenti',
  lire: 'a lu', rever: 'a rêvassé', explorer: 'a fouiné', bricoler: 'a bricolé', experimenter: 'a expérimenté', evoluer: 'a fait le point', relire: 'a relu sa journée' };
const PLURALS = { lecture: ['lecture', 'lectures'], experience: ['expérience', 'expériences'], reve: ['rêve', 'rêves'], pensee: ['pensée', 'pensées'], projet: ['projet', 'projets'] };
const FILTERS = [['', 'tout'], ['vie', 'sa vie'], ['travail', 'missions'], ['toi', 'toi']];
const TOOLS = { terminal: 'terminal', ecrire_fichier: 'écrit', modifier_fichier: 'modifie', lire_fichier: 'lit', rechercher_web: 'cherche',
  lire_page: 'lit la page', noter: 'note', terminer: 'termine', pause: 'pause', relance: 'relancée', erreur: 'coupé' };
const GESTURES = { vie: 'commence', pensee: 'pense', mission: 'mission', attente: 'attend' };
const LIVE_KINDS = [['', 'au hasard'], ['lire', 'lire'], ['rever', 'rêvasser'], ['explorer', 'fouiner'], ['bricoler', 'bricoler'], ['experimenter', 'expérimenter']];
// L'humeur dite pour toi : les raisons données par le service de présence sont écrites pour l'assistant, pas pour la personne.
const MOODS = { 'un peu boudeuse': 'tu ne lui as pas parlé depuis un moment', 'pétillante': 'a découvert un truc et veut te le raconter',
  contente: 'bien avec toi en ce moment', 'fatiguée': 'il est tard, sommeil', joueuse: 'de bonne humeur, taquine', coquine: 'vos derniers échanges lui ont donné envie de toi' };
const EMO_NAMES = { affection: 'tendresse', curiosite: 'curiosité', ennui: 'ennui', fatigue: 'fatigue' };
const HIM = { la: 'tu es là', parti: 'tu es parti', joue: 'tu joues' };
const KEY_RANGE = 'noeud.life.range'; const KEY_MODE = 'noeud.life.mode';

let deps; let root; let visible = false; let timers = []; let badgeTimer = null;
let status = null; let life = null; let days = null; let period = null; let live = null; let lastFlux = null;
let mode = 'live'; let range = 'semaine'; let anchor = null; let filter = '';
// Le tiroir : { kind: 'mission', id } ou { kind: 'item', item } ; openFile = fichier montré dans une mission.
let drawer = null; let openFile = null; let drawerReturn = null;
let liveSeen = 0; const expanded = new Set(); let genOpen = false;
const sigs = {};
const remember = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// el('div', 'classe', enfant, 'texte', …) : les enfants nuls sont ignorés.
function el(tag, className, ...children) {
  const e = node(tag, className);
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
function btn(label, className, onClick) { const b = el('button', className, label); b.type = 'button'; b.addEventListener('click', onClick); return b; }
const name = () => deps.state.assistant || 'OPPY';
const time = ts => ts ? new Date(ts * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
const dayLabel = ts => new Date(ts * 1000).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const when = ts => { if (!ts) return ''; const d = new Date(ts * 1000); return d.toDateString() === new Date().toDateString() ? time(ts) : `${dayLabel(ts)}, ${time(ts)}`; };
const duration = s => s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < DAY_S ? `${Math.floor(s / 3600)} h${Math.floor(s % 3600 / 60) ? ` ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}` : ''}` : `${Math.round(s / DAY_S)} j`;
const bytes = o => o < 1024 ? `${o} o` : o < 1048576 ? `${(o / 1024).toFixed(1)} Ko` : `${(o / 1048576).toFixed(1)} Mo`;
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const outcome = m => m.statut === 'finie' ? (m.reussi ? 'réussie' : 'pas abouti') : ({ en_cours: 'en cours', en_attente: 'en file', annulee: 'arrêtée' }[m.statut] || m.statut);
const tone = m => m.statut === 'finie' ? (m.reussi ? 'ok' : 'bad') : m.statut === 'en_cours' ? 'live' : m.statut === 'annulee' ? 'bad' : 'wait';
const origin = m => m.genre === 'experience' ? 'son expérience' : m.origine === 'lui' ? 'ta demande' : 'son idée';
const short = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const changed = (key, value) => { const s = JSON.stringify(value); if (sigs[key] === s) return false; sigs[key] = s; return true; };
const get = path => deps.api(path);
const post = (path, body) => deps.api(path, { method: 'POST', body: JSON.stringify(body) });
const $ = selector => root.querySelector(selector);
// replaceChildren écrit « null » pour un enfant absent : on les retire toujours.
const fill = (target, ...children) => target.replaceChildren(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
const midnight = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const busyNow = () => Boolean(live && ['mission', 'vie'].includes(live.maintenant?.genre));

// Les arguments d'un outil arrivent en JSON partiel : on montre le texte lisible (un fichier, une commande) dès qu'il s'écrit.
function readable(args) {
  try { const a = JSON.parse(args); return a.contenu ?? a.commande ?? a.nouveau ?? a.requete ?? a.texte ?? a.resume ?? JSON.stringify(a, null, 1); }
  catch {
    const m = String(args).match(/"(contenu|commande|nouveau|requete|texte|resume)"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (!m) return args;
    try { return JSON.parse('"' + m[2].replace(/\\$/, '') + '"'); } catch { return m[2]; }
  }
}

// La période affichée : [début, fin[ en secondes, qui finit le jour d'ancrage (aujourd'hui par défaut).
function bounds() {
  const span = RANGES.find(([id]) => id === range)[2];
  const end = midnight(anchor || new Date()); end.setDate(end.getDate() + 1);
  const start = new Date(end); start.setDate(start.getDate() - span);
  return { from: Math.round(start / 1000), to: Math.round(end / 1000), span };
}
function rangeTitle() {
  const { from, to, span } = bounds(); const today = midnight(new Date()) / 1000;
  const last = to - DAY_S;
  if (span === 1) return last === today ? 'aujourd’hui' : last === today - DAY_S ? 'hier' : dayLabel(last);
  const end = last === today ? 'aujourd’hui' : dayLabel(last);
  return `${{ 7: '7 jours', 30: '30 jours', 365: '12 mois' }[span]} · ${dayLabel(from)} → ${end}`;
}

// ---------------------------------------------------------------- squelette
function skeleton() {
  const heading = el('h1', '', `Vie de ${name()}`); heading.id = 'life-heading';
  const gear = btn('', 'life-gear', () => toggleSettings()); gear.append(icon('pen'), el('span', '', 'son nom'));
  gear.setAttribute('aria-expanded', 'false'); gear.setAttribute('aria-controls', 'life-settings');
  const modes = el('div', 'life-modes'); modes.setAttribute('role', 'tablist'); modes.setAttribute('aria-label', 'Ce que tu regardes');
  for (const [id, label] of [['live', 'en direct'], ['history', 'historique']]) {
    const b = btn(label, 'life-mode', () => setMode(id)); b.dataset.mode = id; b.setAttribute('role', 'tab'); b.id = `life-tab-${id}`;
    b.setAttribute('aria-controls', `life-pane-${id}`); modes.append(b);
  }
  modes.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault(); setMode(mode === 'live' ? 'history' : 'live'); $(`#life-tab-${mode}`).focus();
  });
  const ranges = el('div', 'life-range'); ranges.setAttribute('role', 'group'); ranges.setAttribute('aria-label', 'Période');
  const prev = btn('', 'life-step-btn prev', () => shift(-1)); prev.append(icon('chevron')); prev.setAttribute('aria-label', 'Période précédente');
  const next = btn('', 'life-step-btn next', () => shift(1)); next.append(icon('chevron')); next.setAttribute('aria-label', 'Période suivante');
  ranges.append(prev, ...RANGES.map(([id, label]) => { const b = btn(label, 'life-range-btn', () => setRange(id)); b.dataset.range = id; return b; }), next);

  const livePane = el('div', 'life-pane life-pane-live',
    el('section', 'life-hero',
      el('p', 'life-hero-kind', el('span', 'life-dot', ''), el('span', 'life-tag-word', '…')),
      el('p', 'life-hero-title', 'On regarde ce qu’elle fait…'),
      el('p', 'life-hero-detail', ''),
      el('div', 'life-hero-meta', el('p', 'life-hero-next', ''), el('p', 'life-hero-today', '')),
      el('div', 'life-hero-links')),
    el('details', 'life-gen', el('summary', '', 'sa génération en direct'), el('p', 'life-gen-state hint', '—'), el('div', 'life-gen-body')),
    el('section', 'life-stream', el('h2', 'life-section-title', 'ce qu’elle fait, geste par geste'), el('ol', 'life-stream-list')));
  livePane.id = 'life-pane-live'; livePane.setAttribute('role', 'tabpanel'); livePane.setAttribute('aria-labelledby', 'life-tab-live');

  const historyPane = el('div', 'life-pane life-pane-history',
    el('div', 'life-history-bar', el('p', 'life-period-title', ''), ranges),
    el('section', 'life-year', el('div', 'life-grid-scroll', el('div', 'life-months'), el('div', 'life-cal')),
      el('div', 'life-cal-foot', el('p', 'life-cal-caption', ''),
        el('p', 'life-cal-key', 'moins ', ...[0, 1, 2, 3, 4].map(l => el('i', `l${l}`)), ' plus · ', el('i', 'talk-key'), ' vous vous êtes parlé'))),
    el('div', 'life-cols',
      el('section', 'life-col life-col-did', el('h3', 'life-section-title', 'ce qu’elle a fait'), el('div', 'life-col-body')),
      el('section', 'life-col life-col-mood', el('h3', 'life-section-title', `comment ${name()} allait`), el('div', 'life-col-body')),
      el('section', 'life-col life-col-us', el('h3', 'life-section-title', 'vous deux'), el('div', 'life-col-body'))),
    el('section', 'life-period-feed', el('div', 'life-feed-bar', el('h3', 'life-section-title life-feed-title', 'le fil'), el('div', 'life-filters')),
      el('ol', 'life-feed')));
  historyPane.id = 'life-pane-history'; historyPane.setAttribute('role', 'tabpanel'); historyPane.setAttribute('aria-labelledby', 'life-tab-history');

  root.replaceChildren(
    el('header', 'life-head',
      el('div', 'life-title', heading, el('p', 'life-state', el('span', 'life-state-text', '…'))),
      el('div', 'life-head-tools', modes, gear)),
    settingsPanel(),
    el('section', 'life-approvals', el('div', 'life-approval-list')),
    el('div', 'life-main',
      el('div', 'life-stage', livePane, historyPane),
      el('aside', 'life-side', actPanel(),
        el('section', 'life-card life-missions', el('h2', 'life-card-title', 'ses missions'), el('div', 'life-missions-body')),
        el('section', 'life-card life-today', el('h2', 'life-card-title', 'son humeur'), el('div', 'life-today-body')))),
    drawerPanel());
  for (const k of Object.keys(sigs)) delete sigs[k];
  liveSeen = 0; expanded.clear();
  showMode(); showRange();
}

// ---------------------------------------------------------------- son nom, sur place
function settingsPanel() {
  const form = el('form', 'life-settings'); form.id = 'life-settings'; form.hidden = true;
  const input = node('input'); input.maxLength = 60; input.required = true; input.autocomplete = 'off'; input.spellcheck = false;
  const field = el('label', 'life-settings-field', el('span', 'life-small', 'nom du personnage'), input);
  const save = el('button', 'btn-secondary', 'Enregistrer'); save.type = 'submit';
  const more = btn('tous ses réglages ›', 'life-link', () => deps.openSettings?.());
  const msg = el('p', 'life-settings-msg', ''); msg.setAttribute('role', 'status');
  form.append(field, save, more, msg);
  form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); toggleSettings(false); $('.life-gear').focus(); } });
  form.addEventListener('submit', async e => {
    e.preventDefault(); const wanted = input.value.trim(); msg.className = 'life-settings-msg';
    if (!wanted || /[\r\n]/.test(wanted)) { msg.textContent = 'Un nom, sur une ligne.'; msg.classList.add('bad'); return; }
    if (wanted === name()) { toggleSettings(false); return; }
    save.disabled = true;
    try {
      const r = await deps.api('/api/customization/assistant', { method: 'PATCH', body: JSON.stringify({ name: wanted }) });
      deps.state.assistant = r.assistant?.name || wanted; renamed(); deps.onRename?.();
      msg.textContent = `C’est enregistré : elle s’appelle ${name()}.`; msg.classList.add('ok');
    } catch (x) { msg.textContent = x.message; msg.classList.add('bad'); }
    finally { save.disabled = false; }
  });
  return form;
}
function toggleSettings(open) {
  const form = $('.life-settings'); const show = open ?? form.hidden;
  form.hidden = !show; const gear = $('.life-gear'); gear.setAttribute('aria-expanded', String(show)); gear.classList.toggle('on', show);
  if (show) { const input = form.querySelector('input'); input.value = name(); form.querySelector('.life-settings-msg').textContent = ''; input.focus(); input.select(); }
}
function renamed() {
  $('#life-heading').textContent = `Vie de ${name()}`;
  $('.life-col-mood .life-section-title').textContent = `comment ${name()} allait`;
  renderNow(); renderHero();
}

// ---------------------------------------------------------------- modes et période
function showMode() {
  root.querySelectorAll('.life-mode').forEach(b => { const on = b.dataset.mode === mode; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  $('.life-pane-live').hidden = mode !== 'live';
  $('.life-pane-history').hidden = mode !== 'history';
}
function setMode(id) {
  mode = id; remember.set(KEY_MODE, id); showMode();
  if (mode === 'history') { renderYear(); if (period) { renderColumns(); renderFeed(); } refreshPeriod(); if (!days) refreshDays(); }
}
function showRange() {
  root.querySelectorAll('.life-range-btn').forEach(b => { const on = b.dataset.range === range; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  $('.life-step-btn.next').disabled = !anchor || midnight(anchor) >= midnight(new Date());
  $('.life-period-title').textContent = rangeTitle();
}
function reload() { showRange(); refreshPeriod(); delete sigs.year; renderYear(); }
function setRange(id) { range = id; remember.set(KEY_RANGE, id); reload(); }
function shift(dir) {
  const { span } = bounds(); const d = new Date(anchor || new Date()); d.setDate(d.getDate() + dir * span);
  anchor = midnight(d) >= midnight(new Date()) ? null : d; reload();
}

// ---------------------------------------------------------------- en-tête : son humeur et où tu es
async function refreshStatus() {
  try { status = await get('/api/autonomy'); } catch { status = null; renderNow(); if (live === false) renderHero(); return; }
  renderNow(); renderApprovals(status.accords || []); badge((status.accords || []).length); renderMissions();
  if (live === false) renderHero();
  if (drawer?.kind === 'mission') loadMission(drawer.id);
}
async function refreshLife() {
  try { life = await get('/api/autonomy/life'); } catch { return; }
  renderNow(); renderToday(); if (period && mode === 'history') renderColumns();
}
function renderNow() {
  if (!root || !$('.life-state-text')) return;
  const parts = [];
  const h = life?.humeur; if (h?.humeur) parts.push(h.humeur);
  const lui = life?.lui;
  if (lui && HIM[lui.etat]) parts.push(`${HIM[lui.etat]}${lui.depuis ? ` depuis ${duration(Date.now() / 1000 - lui.depuis)}` : ''}`);
  if (!status && live === false) parts.push('son service ne répond pas');
  $('.life-state-text').textContent = parts.length ? parts.join(' · ') : '…';
}

// Un outil qui teste une vraie cible ne part que sur ton accord, cette commande exacte, une fois (sécurité).
function renderApprovals(approvals) {
  if (!changed('approvals', approvals.map(a => a.id))) return;
  $('.life-approvals').hidden = !approvals.length;
  $('.life-approval-list').replaceChildren(...approvals.map(a => {
    const answer = yes => deps.action(async () => {
      if (yes && !confirm(`Autoriser une fois :\n\n${a.commande}`)) return;
      await post('/api/autonomy/approve', { mission: a.mission, request: a.id, yes }); await refreshStatus();
    });
    return el('article', 'life-ask',
      el('p', 'life-ask-kind', 'accord requis'),
      el('div', 'life-ask-body', el('p', '', `${a.outil} veut tester une cible réelle : rien ne part sans toi, cette commande exacte, une fois.`),
        el('pre', 'life-pre', a.commande), el('p', 'hint', `mission « ${short(a.objectif, 80)} » · ${when(a.ts)}`)),
      el('div', 'life-actions', btn('Refuser', 'btn-secondary', answer(false)), btn('Autoriser une fois', 'btn-danger', answer(true))));
  }));
}

// ---------------------------------------------------------------- en direct : l'instant en grand
async function refreshDirect() {
  try { live = await get('/api/autonomy/direct'); } catch { live = false; }
  if (!visible) return;
  renderHero(); renderStream(); renderActs(); renderNow();
}

function liveKind() {
  const m = live.maintenant || {}; const raison = live.prochain?.raison_vie || '';
  if (m.genre === 'mission') return ['en mission', 'live'];
  if (m.genre === 'vie') return ['vit un moment', 'live'];
  if (raison === 'il joue') return ['en pause · tu joues', 'wait'];
  if (['il est la', 'il discute dans Home', 'conversation en cours'].includes(raison)) return ['te laisse la place', 'wait'];
  if (live.interrupteurs && !live.interrupteurs.vie && !live.interrupteurs.autonomie) return ['coupée', 'bad'];
  return ['se repose', 'rest'];
}
// Sous dix minutes, le compte à rebours se lit à la seconde : on le voit avancer.
const inWords = s => s < 60 ? `dans ${Math.round(s)} s` : s < 600 ? `dans ${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `dans ${duration(s)}`;
function nextText() {
  const p = live?.prochain || {};
  if (!p.texte && !p.ts) return live?.attente ? live.attente : '';
  if (!p.ts) return p.texte;
  const left = p.ts - Date.now() / 1000;
  return `${p.texte} : ${left <= 5 ? 'imminent' : `vers ${time(p.ts)}, ${inWords(left)}`}`;
}

function renderHero() {
  if (!root || !$('.life-hero') || live === null) return;
  const title = $('.life-hero-title'); const detail = $('.life-hero-detail'); const next = $('.life-hero-next'); const today = $('.life-hero-today');
  const links = [];
  if (live === false) {
    const working = status?.phase === 'travaille' && status?.en_cours;
    $('.life-hero-kind').className = `life-hero-kind ${working ? 'live' : status ? 'rest' : 'bad'}`;
    $('.life-tag-word').textContent = working ? 'en mission' : status ? 'au calme' : 'injoignable';
    title.textContent = working ? `${name()} travaille à « ${status.en_cours.objectif} »` : status ? `${name()} : ${status.etat_lisible || 'au calme'}` : 'Son service ne répond pas.';
    fill(detail, working ? el('span', 'life-cursor', status.action || 'réfléchit…') : null); detail.hidden = !working;
    next.textContent = status ? 'Le direct détaillé revient quand son service sera relancé.' : 'On réessaie toutes les 2 secondes.';
    today.textContent = '';
    if (working) links.push(btn('ouvrir la mission ›', 'life-link', () => openMission(status.en_cours.id, status.en_cours)));
    root.querySelectorAll('.life-dot').forEach(d => d.classList.toggle('live', Boolean(working)));
    fill($('.life-hero-links'), links);
    return;
  }
  const busy = busyNow(); const [kind, toneName] = liveKind();
  $('.life-hero-kind').className = `life-hero-kind ${toneName}`;
  $('.life-tag-word').textContent = kind;
  root.querySelectorAll('.life-dot').forEach(d => d.classList.toggle('live', busy));
  const m = live.maintenant || {};
  title.textContent = (m.texte || 'Elle se repose').replace(/^Elle\b/, name());
  const writing = lastFlux?.actif ? `écrit · ${lastFlux.tok_s} tok/s · ${lastFlux.tokens} tokens` : '';
  fill(detail, m.detail ? el('span', busy ? 'life-cursor' : '', m.detail) : null, writing ? el('span', 'life-speed', writing) : null);
  detail.hidden = !m.detail && !writing;
  next.textContent = busy ? '' : nextText() || 'elle reprend au prochain tour (toutes les minutes)';
  next.hidden = busy;
  const a = live.aujourdhui || {};
  today.textContent = `aujourd’hui : ${plural(a.moments || 0, 'moment', 'moments')} · ${plural(a.missions_etapes || 0, 'étape', 'étapes')} de mission`;
  if (live.en_cours) links.push(btn(`ouvrir la mission${live.en_cours.etapes ? ` · ${plural(live.en_cours.etapes, 'étape', 'étapes')}` : ''} ›`, 'life-link', () => openMission(live.en_cours.id, live.en_cours)));
  if (lastFlux?.actif && !genOpen) links.push(btn('▶ voir sa génération', 'life-link', () => { const g = $('.life-gen'); g.open = true; genOpen = true; delete sigs.gen; refreshFlux(); g.scrollIntoView({ block: 'nearest' }); }));
  fill($('.life-hero-links'), links);
}
// Le compte à rebours avance chaque seconde, sans redemander au service.
function tickLive() { if (live && !busyNow()) { const t = nextText(); if (t) $('.life-hero-next').textContent = t; } }

// ---------------------------------------------------------------- en direct : ses gestes un par un
function renderStream() {
  const list = $('.life-stream-list'); if (!list) return;
  const fil = live && live.fil ? live.fil : [];
  if (fil.length) {
    if (!changed('stream', [fil.map(g => [g.n, g.vu]), [...expanded]])) return;
    const before = liveSeen;
    list.replaceChildren(...fil.slice().reverse().map(g => streamRow(g, before > 0 && g.n > before)));
    liveSeen = Math.max(liveSeen, ...fil.map(g => g.n));
    return;
  }
  // Pas encore de geste depuis le démarrage de son service : ses derniers moments, jamais un vide.
  const past = period ? feedItems().filter(i => i.kind !== 'toi').slice(0, 8) : [];
  if (!changed('stream', ['passe', past.map(i => i.ts), [...expanded]])) return;
  list.replaceChildren(
    el('li', 'life-note', past.length ? 'Pas encore de geste depuis le démarrage de son service. Ses derniers moments :'
      : 'Pas encore de geste : ils s’afficheront ici dès qu’elle bouge.'),
    ...past.map((i, k) => streamRow({ n: -1 - k, ts: i.ts, genre: i.kind === 'travail' ? 'mission' : 'fin', activite: i.genre,
      ok: i.mission ? i.mission.reussi !== false : undefined, texte: i.mission ? i.mission.objectif : i.text, mission: i.mission?.id, missionData: i.mission }, false)));
}
function gestureLabel(g) {
  if (g.genre === 'geste') return TOOLS[g.activite] || 'outil';
  if (g.genre === 'fin') return g.ok === false ? 'raté' : (GENRES[g.activite] || 'fini');
  return GESTURES[g.genre] || g.genre;
}
function streamRow(g, isNew) {
  const open = expanded.has(g.n);
  const cls = `life-g g-${g.genre}${g.ok === false ? ' bad' : ''}${g.ok === true ? ' ok' : ''}${isNew ? ' fresh' : ''}${open ? ' open' : ''}`;
  const b = btn('', cls, () => {
    if (g.mission) return openMission(g.mission, g.missionData);
    if (expanded.has(g.n)) expanded.delete(g.n); else expanded.add(g.n);
    delete sigs.stream; renderStream();
  });
  b.append(el('span', 'life-time', time(g.ts)), el('span', 'life-g-label', gestureLabel(g)), el('span', 'life-g-text', g.texte));
  if (g.mission) b.append(el('span', 'life-g-go', 'mission ›'));
  if (!g.mission) b.setAttribute('aria-expanded', String(open));
  const li = el('li', 'life-g-entry', b);
  if (open && (g.detail || g.texte.length > 80)) li.append(el('div', 'life-g-more', g.texte.length > 80 ? el('p', '', g.texte) : null, g.detail ? el('pre', 'life-pre', g.detail) : null));
  return li;
}

// ---------------------------------------------------------------- sa génération (repliée)
async function refreshFlux() {
  let f; try { f = await get('/api/autonomy/flux'); } catch { return; }
  const was = lastFlux?.actif; lastFlux = f;
  if (live && (f.actif || was)) renderHero();
  const box = $('.life-gen'); if (!box) return;
  genOpen = box.open;
  box.classList.toggle('live', Boolean(f.actif));
  const seconds = f.debut ? Math.round((f.actif ? Date.now() / 1000 : f.fin) - f.debut) : 0;
  $('.life-gen-state').textContent = f.debut
    ? `${f.actif ? 'écrit' : 'fini'} · ${f.tokens} tokens · ${f.tok_s} tok/s · ${seconds} s${f.quoi === 'choix' ? ' · choisit sa mission' : ''}` : 'Rien n’est en train de s’écrire.';
  if (!box.open || !f.debut || !changed('gen', [f.debut, f.tokens, f.actif])) return;
  const zone = $('.life-gen-body'); const atEnd = zone.scrollHeight - zone.scrollTop - zone.clientHeight < 40;
  const parts = [];
  if (f.reflexion) parts.push(el('div', 'life-thinking', f.reflexion));
  if (f.texte) parts.push(el('div', 'life-text', f.texte));
  for (const o of f.outils || []) parts.push(el('div', '', el('div', 'life-tool', '▶ ', TOOLS[o.nom] || o.nom || '…'), el('pre', 'life-pre', readable(o.args || ''))));
  if (!parts.length) parts.push(el('p', 'hint', f.actif ? 'Elle lit son contexte…' : 'Réponse vide.'));
  if (f.actif) parts[parts.length - 1].classList.add('life-cursor');
  zone.replaceChildren(...parts);
  if (atEnd || f.actif) zone.scrollTop = zone.scrollHeight;
}

// ---------------------------------------------------------------- agir : toujours à portée de main
function actPanel() {
  const missionForm = el('form', 'life-act-form');
  const missionInput = node('textarea'); missionInput.rows = 2; missionInput.maxLength = 400; missionInput.className = 'life-input';
  missionInput.placeholder = 'un comparateur de filaments PETG pour mon imprimante…'; missionInput.setAttribute('aria-label', 'Une mission pour elle');
  const missionSend = el('button', 'btn-primary life-act-main', 'Lui confier'); missionSend.type = 'submit';
  missionForm.append(missionInput, missionSend);
  missionInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); missionForm.requestSubmit(); } });
  missionForm.addEventListener('submit', async e => {
    e.preventDefault(); say('');
    try { await post('/api/autonomy/mission', { text: missionInput.value }); missionInput.value = ''; say('Mission confiée : elle s’y met dès que le modèle est libre.', 'ok'); refreshStatus(); refreshDirect(); }
    catch (x) { say(x.message, 'bad'); }
  });

  const chips = el('div', 'life-chips'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Un moment maintenant');
  for (const [value, label] of LIVE_KINDS) {
    const b = btn(label, 'life-chip', deps.action(async () => {
      say('');
      try { await post('/api/autonomy/live', { what: value }); say(`C’est parti : elle commence un moment${value ? ` (${label})` : ''}.`, 'ok'); setTimeout(refreshDirect, 600); }
      catch (x) { say(x.message, 'bad'); }
    }));
    b.dataset.kind = value; chips.append(b);
  }

  const dirForm = el('form', 'life-act-row');
  const dirInput = node('input'); dirInput.maxLength = 600; dirInput.autocomplete = 'off'; dirInput.className = 'life-input';
  dirInput.placeholder = 'concentre-toi sur mon mod Minecraft…'; dirInput.setAttribute('aria-label', 'Une direction pour ses moments');
  const dirSend = el('button', 'btn-secondary', 'Donner'); dirSend.type = 'submit';
  dirForm.append(dirInput, dirSend);
  dirForm.addEventListener('submit', async e => {
    e.preventDefault(); say('');
    const text = dirInput.value.trim();
    try { await post('/api/autonomy/direction', { text }); dirInput.dataset.dirty = ''; say(text ? 'Direction donnée : ses prochains moments iront par là.' : 'Direction retirée : elle suit ses envies.', 'ok'); refreshDirect(); }
    catch (x) { say(x.message, 'bad'); }
  });
  dirInput.addEventListener('input', () => { dirInput.dataset.dirty = '1'; });

  const free = btn('', 'btn-secondary life-free', deps.action(async () => {
    const on = !live?.moment_libre?.actif; say('');
    await post('/api/autonomy/free-time', { on, seconds: 3600 });
    say(on ? 'Une heure de moment libre : elle explore en continu tant que tu n’es pas là.' : 'Moment libre arrêté.', 'ok');
    refreshDirect();
  }));
  const msg = el('p', 'life-msg', ''); msg.setAttribute('role', 'status');
  return el('section', 'life-card life-act', el('h2', 'life-card-title', 'agir'),
    el('div', 'life-act-block', el('p', 'life-small', 'une mission pour elle'), missionForm),
    el('div', 'life-act-block', el('p', 'life-small life-chips-label', 'un moment à elle, maintenant'), chips, el('p', 'life-chips-why hint', '')),
    el('div', 'life-act-block', el('p', 'life-small', 'une direction pour ses moments'), dirForm),
    el('div', 'life-act-block life-act-free', free, el('p', 'life-free-why hint', '')),
    msg);
}
// Un mot de confirmation sous les actions, qui s'efface seul (une erreur reste jusqu'à la prochaine action).
let sayTimer = 0;
function say(text, toneName = '') {
  const m = $('.life-msg'); if (!m) return;
  m.textContent = text; m.className = `life-msg${toneName ? ` ${toneName}` : ''}`;
  clearTimeout(sayTimer); if (toneName === 'ok') sayTimer = setTimeout(() => { if (m.isConnected) m.textContent = ''; }, 8000);
}
function renderActs() {
  if (!root || !$('.life-act') || !live) return;
  const busy = busyNow(); const playing = live.prochain?.raison_vie === 'il joue';
  const off = live.interrupteurs && !live.interrupteurs.vie;
  root.querySelectorAll('.life-chip').forEach(c => { c.disabled = busy || playing || off; });
  $('.life-chips-why').textContent = busy ? 'Elle vit déjà quelque chose : attends la fin.' : playing ? 'Tu joues : elle attend que tu aies fini.' : off ? 'Sa vie est coupée.' : '';
  const dir = live.direction?.texte || ''; const input = $('.life-act form.life-act-row .life-input');
  if (document.activeElement !== input && !input.dataset.dirty) input.value = dir;
  const freeOn = live.moment_libre?.actif;
  $('.life-free').textContent = freeOn ? 'arrêter le moment libre' : '1 h de moment libre';
  $('.life-free').classList.toggle('on', Boolean(freeOn));
  $('.life-free-why').textContent = freeOn ? `elle explore en continu jusqu’à ${time(live.moment_libre.jusqua) || '…'} quand tu n’es pas là` : 'elle explore en continu tant que tu n’es pas là';
}

// ---------------------------------------------------------------- ses missions
function renderMissions() {
  const body = $('.life-missions-body'); if (!body || !status) return;
  const now = status.en_cours ? [{ statut: 'en_cours', ...status.en_cours }] : [];
  const queue = status.file || []; const recent = status.recentes || [];
  if (!changed('missions', [now.map(m => [m.id, m.etapes, m.derniere]), queue.map(m => m.id), recent.map(m => [m.id, m.statut]), (status.objectifs || []).map(o => o.id)])) return;
  const row = m => {
    const b = btn('', `life-m t-${tone(m)}`, () => openMission(m.id, m));
    b.append(el('span', `life-tag ${tone(m)}`, outcome(m)), el('span', 'life-m-text', m.objectif),
      el('span', 'life-m-meta hint', m.statut === 'en_cours' ? (m.derniere ? short(m.derniere, 40) : `${plural(m.etapes || 0, 'étape', 'étapes')}`) : m.fin ? when(m.fin) : origin(m)));
    b.title = m.objectif; return el('li', '', b);
  };
  const all = [...now, ...queue.slice(0, 3), ...recent.slice(0, Math.max(2, 5 - now.length - Math.min(3, queue.length)))];
  fill(body, all.length ? el('ol', 'life-m-list', all.map(row)) : el('p', 'life-note', 'Aucune mission pour l’instant : confie-lui-en une ci-dessus.'),
    queue.length > 3 ? el('p', 'hint', `+ ${plural(queue.length - 3, 'autre mission en file', 'autres missions en file')}`) : null,
    goals());
}
function goals() {
  const list = status?.objectifs || [];
  const box = el('details', 'life-goals', el('summary', '', `tes objectifs pour elle${list.length ? ` · ${list.length}` : ''}`),
    ...list.map(g => {
      const remove = btn('', 'life-goal-remove', deps.action(async () => { await post('/api/autonomy/goals/remove', { id: g.id }); delete sigs.missions; await refreshStatus(); }));
      remove.append(icon('close')); remove.setAttribute('aria-label', `Retirer l’objectif « ${g.texte} »`); remove.title = 'Retirer';
      return el('p', 'life-goal', el('span', '', g.texte), remove);
    }));
  const form = el('form', 'life-act-row');
  const input = node('input'); input.maxLength = 400; input.className = 'life-input'; input.placeholder = list.length ? 'un autre objectif' : 'finir mon mod Minecraft…';
  input.setAttribute('aria-label', 'Nouvel objectif pour elle');
  const add = el('button', 'btn-secondary', 'Ajouter'); add.type = 'submit';
  const err = el('p', 'life-error', ''); err.hidden = true;
  form.append(input, add, err);
  form.addEventListener('submit', async e => {
    e.preventDefault(); err.hidden = true;
    try { await post('/api/autonomy/goals', { text: input.value }); input.value = ''; delete sigs.missions; await refreshStatus(); $('.life-goals').open = true; }
    catch (x) { err.textContent = x.message; err.hidden = false; }
  });
  box.append(form);
  box.open = Boolean(sigs.goalsOpen);
  box.addEventListener('toggle', () => { sigs.goalsOpen = box.open ? '1' : ''; });
  return box;
}

// ---------------------------------------------------------------- son humeur
function meters(values, withNormal) {
  return el('div', 'life-meters', ...Object.keys(EMO_NAMES).filter(k => values[k]).map(k => {
    const [v, normal] = values[k];
    const bar = el('span', 'life-meter'); bar.setAttribute('role', 'meter'); bar.setAttribute('aria-label', EMO_NAMES[k]);
    bar.setAttribute('aria-valuenow', String(v)); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    const f = node('i'); f.style.width = `${v}%`; bar.append(f);
    if (withNormal && normal !== null) { const mark = node('b'); mark.style.left = `${normal}%`; mark.title = `sa normale : ${normal}`; bar.append(mark); }
    return el('div', 'life-meter-row', el('span', '', EMO_NAMES[k]), bar, el('span', 'life-meter-value', String(v)));
  }));
}
function renderToday() {
  const body = $('.life-today-body'); if (!body) return;
  const h = life?.humeur;
  if (!changed('today', [h?.humeur, (h?.emotions || []).map(e => e.valeur)])) return;
  if (!h?.humeur) { fill(body, el('p', 'life-note', 'Son humeur arrive…')); return; }
  const values = Object.fromEntries((h.emotions || []).map(e => [e.cle, [e.valeur, e.normale]]));
  fill(body, el('p', 'life-mood', h.humeur), el('p', 'life-why', MOODS[h.humeur] || h.raison || ''), meters(values, true));
}

// ---------------------------------------------------------------- historique : les carrés (façon GitHub)
async function refreshDays() { try { days = await get('/api/autonomy/days?n=371'); } catch { return; } renderYear(); }
function renderYear() {
  if (!days || mode !== 'history') return;
  const { from, to } = bounds();
  if (!changed('year', [days.jours.map(j => [j.vie, j.lui]), from, to])) return;
  const list = days.jours;
  const counts = list.map(j => j.vie).filter(Boolean).sort((a, b) => a - b);
  const q = p => counts[Math.min(counts.length - 1, Math.floor(p * counts.length))] || 1;
  const cuts = [q(0.25), q(0.5), q(0.75)];
  const level = n => !n ? 0 : n <= cuts[0] ? 1 : n <= cuts[1] ? 2 : n <= cuts[2] ? 3 : 4;
  const first = new Date(`${list[0].date}T00:00:00`); const pad = (first.getDay() + 6) % 7;
  const cells = [...Array(pad)].map(() => el('span', 'life-day pad'));
  const months = []; let lastMonth = first.getMonth();
  list.forEach((j, i) => {
    const d = new Date(`${j.date}T00:00:00`); const ts = d / 1000;
    const col = Math.floor((i + pad) / 7);
    if (d.getMonth() !== lastMonth) { months.push([col, d.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '')]); lastMonth = d.getMonth(); }
    const inside = ts >= from && ts < to;
    const label = `${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} · ${j.vie ? plural(j.vie, 'moment', 'moments') : 'rien vécu'}`
      + `${j.missions ? ` · ${plural(j.missions, 'mission finie', 'missions finies')}` : ''}${j.lui ? ` · ${plural(j.lui, 'mot de toi', 'mots de toi')}` : ''}${j.humeur ? ` · ${j.humeur}` : ''}`;
    const b = btn('', `life-day l${level(j.vie)}${j.lui ? ' talk' : ''}${inside ? ' in' : ''}${j.date === days.aujourdhui ? ' today' : ''}`, () => {
      anchor = j.date === days.aujourdhui ? null : d; range = 'jour'; remember.set(KEY_RANGE, range); reload();
    });
    b.title = label; b.setAttribute('aria-label', label);
    const sayDay = () => { $('.life-cal-caption').textContent = label; };
    b.addEventListener('mouseenter', sayDay); b.addEventListener('focus', sayDay);
    cells.push(b);
  });
  $('.life-cal').replaceChildren(...cells);
  $('.life-months').replaceChildren(...months.map(([col, m]) => { const s = el('span', '', m); s.style.gridColumn = `${col + 1} / span 4`; return s; }));
  const total = list.reduce((s, j) => s + j.vie, 0); const talked = list.filter(j => j.lui).length;
  $('.life-cal-caption').textContent = `${plural(total, 'moment vécu', 'moments vécus')} en un an · ${plural(talked, 'jour', 'jours')} où vous vous êtes parlé · clique un jour pour l’ouvrir`;
  const scroller = $('.life-grid-scroll'); if (!scroller.dataset.placed) { scroller.scrollLeft = scroller.scrollWidth; scroller.dataset.placed = '1'; }
}

// ---------------------------------------------------------------- historique : la période
async function refreshPeriod() {
  const { from, to } = bounds();
  let p; try { p = await get(`/api/autonomy/period?from=${from}&to=${to}`); }
  catch (e) { if (mode === 'history') $('.life-col-did .life-col-body').replaceChildren(el('p', 'life-error', e.message)); return; }
  if (p.debut !== bounds().from) return;  // une autre période a été demandée entre-temps
  period = p;
  if (mode === 'history') { renderColumns(); renderFeed(); }
  if (!(live && (live.fil || []).length)) renderStream();
}
const statRow = (label, value) => { const r = el('p', 'life-row', el('span', 'life-row-value', String(value)), el('span', 'life-row-label', label)); r.title = `${value} ${label}`; return r; };
function renderColumns() {
  const p = period; const r = p.resume; const { span } = bounds();
  if (!changed('cols', [p.debut, p.fin, r, p.humeur, (p.empreintes || []).map(e => e.ts), (p.ressentis || []).length, (p.idees || []).map(i => i.id), (p.missions || []).map(m => m.statut)])) return;
  // Ce qu'elle a fait : des comptes, ses idées lancées, son dernier savoir.
  const did = [];
  const genres = Object.entries(r.genres || {}).filter(([g]) => g !== 'mission').sort((a, b) => b[1] - a[1]);
  if (!r.pages && !r.missions_finies && !(p.idees || []).length) did.push(el('p', 'life-note', 'Rien de vécu sur cette période.'));
  const counts = el('div', 'life-counts');
  for (const [g, n] of genres) counts.append(statRow((PLURALS[g] || [g, g])[n > 1 ? 1 : 0], n));
  if (r.missions_finies) counts.append(statRow(`${r.missions_finies > 1 ? 'missions finies' : 'mission finie'}${r.missions_reussies < r.missions_finies ? ` · ${r.missions_reussies} réussie${r.missions_reussies > 1 ? 's' : ''}` : ''}`, r.missions_finies));
  if (r.savoirs) counts.append(statRow(r.savoirs > 1 ? 'savoirs gardés' : 'savoir gardé', r.savoirs));
  if (counts.childElementCount) did.push(counts);
  const learned = (p.savoirs || [])[0];
  if (learned) did.push(el('div', 'life-sub', el('p', 'life-small', 'dernier savoir'), el('p', 'life-line', learned.texte)));
  $('.life-col-did .life-col-body').replaceChildren(...did);
  // Comment elle allait : son humeur la plus fréquente, ses moyennes, ce qui l'a changée.
  const mood = [];
  if (p.humeur) mood.push(el('p', 'life-mood', p.humeur.dominante), el('p', 'life-why', `${p.humeur.part} % du temps`),
    meters(Object.fromEntries(Object.entries(p.humeur.moyennes).map(([k, v]) => [k, [v, null]])), false));
  else mood.push(el('p', 'life-note', 'Son humeur est relevée chaque minute depuis le 6 novembre : rien pour cette période.'));
  const marks = (p.empreintes || []).slice(0, 3);
  if (marks.length) mood.push(el('div', 'life-sub', el('p', 'life-small', 'ce qui l’a changée'),
    ...marks.map(e => el('p', 'life-line', el('span', 'life-delta', e.quoi), ' ', e.cause))));
  $('.life-col-mood .life-col-body').replaceChildren(...mood);
  // Vous deux : tes mots, vos jours ensemble, ce que ça lui a fait.
  const us = el('div', 'life-counts', statRow(r.messages_lui > 1 ? 'mots de toi' : 'mot de toi', r.messages_lui || 0));
  if (span > 1) us.append(statRow('jours ensemble', `${r.jours_ensemble}/${span}`));
  const felt = (p.ressentis || []).filter(t => t.effet).slice(0, 2);
  $('.life-col-us .life-col-body').replaceChildren(...[us,
    felt.length ? el('div', 'life-sub', el('p', 'life-small', 'ce que ça lui a fait'),
      ...felt.map(t => el('p', 'life-line', el('span', 'life-time', when(t.ts)), ' ', t.quoi.replace(/ :.*$/, ''), el('span', 'life-effect', ` · ${t.effet}`)))) : null].filter(Boolean));
}
function feedItems() {
  const p = period; const items = [];
  for (const e of p.pages || []) if (e.genre !== 'mission') items.push({ ts: e.ts, kind: 'vie', genre: e.genre, text: e.texte });
  for (const t of p.ressentis || []) items.push({ ts: t.ts, kind: 'toi', genre: t.genre, text: t.quoi, effect: t.effet });
  for (const m of p.missions || []) items.push({ ts: m.fin || m.debut || m.cree, kind: 'travail', mission: m });
  return items.sort((a, b) => b.ts - a.ts);
}
const stamp = ts => bounds().span > 1 ? `${new Date(ts * 1000).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} ${time(ts)}` : time(ts);
function renderFeed() {
  if (!period) return;
  const items = feedItems().filter(i => !filter || i.kind === filter);
  if (!changed('feed', [period.debut, filter, items.map(i => [i.ts, i.mission?.statut, i.mission?.etapes])])) return;
  $('.life-filters').replaceChildren(...FILTERS.map(([value, label]) => {
    const b = btn(label, 'life-filter' + (value === filter ? ' on' : ''), () => { filter = value; renderFeed(); });
    b.setAttribute('aria-pressed', String(value === filter)); return b;
  }));
  $('.life-feed-title').textContent = `le fil · ${items.length}`;
  $('.life-feed').replaceChildren(...(items.length ? items.slice(0, 300).map(feedRow) : [el('li', 'life-note', filter ? 'Rien de ce genre sur cette période.' : 'Rien sur cette période.')]));
}
function feedRow(i) {
  const b = btn('', 'life-g', () => i.kind === 'travail' ? openMission(i.mission.id, i.mission) : openItem(i));
  if (i.kind === 'travail') {
    const m = i.mission;
    b.append(el('span', 'life-time', stamp(i.ts)), el('span', 'life-g-label k-work', 'mission'),
      el('span', 'life-g-text', el('span', `life-tag ${tone(m)}`, outcome(m)), ' ', m.objectif));
  } else if (i.kind === 'toi') {
    b.append(el('span', 'life-time', stamp(i.ts)), el('span', 'life-g-label k-you', '❯ toi'),
      el('span', 'life-g-text', i.text, i.effect ? el('span', 'life-effect', ` · ${i.effect}`) : null));
  } else b.append(el('span', 'life-time', stamp(i.ts)), el('span', `life-g-label g-${i.genre}`, GENRES[i.genre] || i.genre), el('span', 'life-g-text', i.text));
  b.title = i.mission ? i.mission.objectif : i.text;
  return el('li', 'life-g-entry', b);
}

// ---------------------------------------------------------------- le tiroir : une mission ou un moment, par-dessus
function drawerPanel() {
  const close = btn('', 'life-drawer-close', () => closeDrawer()); close.append(icon('close')); close.setAttribute('aria-label', 'Fermer');
  const panel = el('aside', 'life-drawer', el('div', 'life-drawer-head', el('h2', 'life-drawer-title', ''), close), el('div', 'life-drawer-body'));
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'false'); panel.setAttribute('aria-labelledby', 'life-drawer-title');
  panel.querySelector('.life-drawer-title').id = 'life-drawer-title';
  panel.hidden = true;
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); } });
  return panel;
}
function showDrawer(title) {
  const panel = $('.life-drawer');
  if (panel.hidden) drawerReturn = document.activeElement;
  $('.life-drawer-title').textContent = title; panel.hidden = false;
  root.classList.add('drawer-open');
  $('.life-drawer-body').scrollTop = 0; $('.life-drawer-close').focus({ preventScroll: true });
}
function closeDrawer() {
  drawer = null; openFile = null; $('.life-drawer').hidden = true; root.classList.remove('drawer-open');
  if (drawerReturn?.isConnected) drawerReturn.focus({ preventScroll: true }); drawerReturn = null;
}
function openItem(i) {
  drawer = { kind: 'item' };
  showDrawer(`${i.kind === 'toi' ? 'toi' : (GENRES[i.genre] || i.genre)} · ${when(i.ts)}`);
  fill($('.life-drawer-body'), el('p', 'life-detail-text', i.text), i.effect ? el('p', 'life-effect', i.effect) : null);
}
function openMission(id, known) {
  drawer = { kind: 'mission', id }; openFile = null;
  const m = known || { id, objectif: 'mission', statut: 'en_cours' };
  showDrawer('mission');
  fill($('.life-drawer-body'), el('p', 'life-detail-text', el('span', `life-tag ${tone(m)}`, outcome(m)), ' ', m.objectif || ''), el('div', 'life-mission', el('p', 'hint', 'chargement…')));
  delete sigs.mission; loadMission(id);
}
async function loadMission(id) {
  let m; try { m = await get(`/api/autonomy/missions/${encodeURIComponent(id)}`); } catch { return; }
  if (drawer?.kind !== 'mission' || drawer.id !== id) return;
  const zone = $('.life-drawer .life-mission'); if (!zone) return;
  if (!changed('mission', [m.id, m.statut, (m.trace || []).length, (m.fichiers || []).length, (m.carnet || []).length, m.resume, status?.action])) return;
  $('.life-drawer-body > .life-detail-text').replaceChildren(el('span', `life-tag ${tone(m)}`, outcome(m)), ' ', m.objectif);
  const isLive = status?.en_cours?.id === m.id && status.phase === 'travaille';
  const steps = (m.trace || []).slice().reverse().map(g => el('div', `life-step ${g.ok ? 'ok' : 'bad'}`,
    el('div', 'life-step-head', el('span', 'life-time', time(g.ts)), el('span', 'life-tool', TOOLS[g.outil] || g.outil), el('span', 'life-detail', g.detail)),
    g.sortie ? el('details', '', el('summary', '', g.ok ? 'résultat' : 'erreur'), el('pre', 'life-pre', g.sortie)) : null));
  const files = m.fichiers || [];
  const running = ['en_cours', 'en_attente'].includes(m.statut);
  const opened = [...zone.querySelectorAll('details')].map(d => d.open);
  fill(zone,
    el('p', 'hint', `${origin(m)} · ${plural(m.etapes || 0, 'étape', 'étapes')}${m.debut ? ` · commencée ${when(m.debut)}` : ''}${m.fin ? ` · finie ${when(m.fin)}` : ''}`),
    m.utilite ? el('p', 'life-line', el('span', 'life-small', 'à quoi ça te sert · '), m.utilite) : null,
    isLive ? el('p', 'life-doing', '▶ ', status.action || 'réfléchit…') : null,
    m.resume ? el('div', 'life-report', el('p', 'life-small', 'son rapport'), el('p', 'life-line', m.resume)) : null,
    el('div', 'life-actions',
      btn('Ouvrir le dossier', 'btn-secondary', deps.action(() => post('/api/autonomy/open', { mission: m.id }))),
      running ? btn(m.origine === 'lui' ? 'Arrêter' : 'Laisse tomber', 'btn-ghost', deps.action(async () => {
        if (confirm('Arrêter cette mission ?')) { await post('/api/autonomy/cancel', { mission: m.id }); await refreshStatus(); refreshPeriod(); }
      })) : null),
    el('details', 'life-files-box', el('summary', '', `ses fichiers · ${files.length}`),
      files.length ? el('div', 'life-files', files.map(f => {
        const b = btn('', 'life-file' + (f.chemin === openFile ? ' chosen' : ''), () => showFile(m.id, f.chemin));
        b.dataset.path = f.chemin; b.append(el('span', '', f.chemin), el('span', 'hint', bytes(f.taille))); return b;
      })) : el('p', 'hint', 'Aucun fichier encore.'), el('div', 'life-viewer')),
    el('details', 'life-trace-box', el('summary', '', `ses gestes · ${steps.length} (le plus récent d’abord)`),
      steps.length ? el('div', 'life-trace', steps) : el('p', 'hint', 'Pas encore de geste.')),
    (m.carnet || []).length ? el('details', '', el('summary', '', `son carnet · ${plural(m.carnet.length, 'note', 'notes')}`), el('ul', 'life-notes', m.carnet.map(n => el('li', '', n)))) : null);
  const boxes = zone.querySelectorAll('details');
  if (opened.length) boxes.forEach((d, k) => { if (opened[k]) d.open = true; });
  else { const filesBox = zone.querySelector('.life-files-box'); if (files.length) filesBox.open = true; else zone.querySelector('.life-trace-box').open = true; }
  if (openFile) { zone.querySelector('.life-files-box').open = true; showFile(m.id, openFile); }
}
async function showFile(missionId, filePath) {
  openFile = filePath;
  const viewer = $('.life-drawer .life-viewer'); if (!viewer) return;
  root.querySelectorAll('.life-file').forEach(f => f.classList.toggle('chosen', f.dataset.path === filePath));
  const r = await fetch(`/api/autonomy/missions/${encodeURIComponent(missionId)}/file?path=${encodeURIComponent(filePath)}`, { cache: 'no-store' });
  if (!r.ok) { viewer.replaceChildren(el('p', 'life-error', (await r.json().catch(() => ({}))).error || 'Illisible.')); return; }
  const type = r.headers.get('Content-Type') || '';
  if (type.startsWith('image/') && !type.includes('svg')) {
    const img = node('img'); img.alt = filePath; img.src = URL.createObjectURL(await r.blob());
    viewer.replaceChildren(el('p', 'hint', filePath), img);
  } else viewer.replaceChildren(el('p', 'hint', filePath), el('pre', 'life-pre', await r.text()));
}

// ---------------------------------------------------------------- entrée latérale : un accord de sécurité se voit partout
function badge(count) {
  const r = document.querySelector('.side-row[data-view="life"]'); if (!r) return;
  let b = r.querySelector('.life-badge');
  if (!count) { b?.remove(); return; }
  if (!b) { b = el('span', 'count life-badge', ''); r.append(b); }
  b.textContent = String(count); b.title = `${count} accord${count > 1 ? 's' : ''} de sécurité`;
}
async function pollBadge() {
  if (!visible && deps.state.status?.autonomy) {
    try { const s = await get('/api/autonomy'); badge((s.accords || []).length); } catch {}
  }
}

export function initLife(d) {
  deps = d; root = document.querySelector('#life-root');
  badgeTimer = setInterval(pollBadge, POLL_BADGE_MS);
}

export function showLife() {
  if (visible) return;
  visible = true; anchor = null; filter = ''; drawer = null; openFile = null; live = null; lastFlux = null; genOpen = false;
  range = RANGES.some(([id]) => id === remember.get(KEY_RANGE)) ? remember.get(KEY_RANGE) : 'semaine';
  mode = remember.get(KEY_MODE) === 'history' ? 'history' : 'live';
  skeleton();
  refreshStatus(); refreshDirect(); refreshLife(); refreshPeriod(); refreshFlux(); if (mode === 'history') refreshDays();
  timers = [setInterval(refreshStatus, POLL_STATUS_MS), setInterval(refreshDirect, POLL_DIRECT_MS), setInterval(tickLive, 1000),
    setInterval(refreshFlux, POLL_FLUX_MS), setInterval(refreshLife, POLL_LIFE_MS), setInterval(refreshPeriod, POLL_PERIOD_MS),
    setInterval(() => { if (mode === 'history') refreshDays(); }, POLL_DAYS_MS)];
}

export function hideLife() {
  visible = false; timers.forEach(clearInterval); timers = [];
}
