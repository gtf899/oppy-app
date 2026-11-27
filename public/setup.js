// Aide au démarrage, une question à la fois. Au premier démarrage : le modèle (un serveur sur ce PC, un service en
// ligne avec une clé ou un compte OpenRouter), puis accès direct à la discussion. La personnalisation (prénoms,
// accords, usages, images et vie autonome) est facultative ; ses réponses deviennent les consignes. Depuis
// Réglages › Modèles, seulement le modèle. Le serveur fait le travail (src/setup.mjs) ; la clé ne revient jamais ici.
import { node, api, toast, friendly } from './core.js';

const SVG = 'http://www.w3.org/2000/svg';
function crossIcon() {
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', 'M6 6l12 12M18 6L6 18'); svg.append(p); return svg;
}

const DISMISS_KEY = 'oppy.setup.later';
// Les grandes étapes, dans l'ordre de la barre en haut de la fenêtre.
const STEPS = ['Modèle', 'Assistant', 'Toi', 'Usage', 'Images', 'Vie', 'Fin'];
let ctx = null;          // { onConnected(result), onChat(), onWork() }
let dialog = null; let body = null; let title = null; let sub = null; let bar = null;
let info = null;         // GET /api/setup
let servers = null;      // détection locale
let scanTimer = null; let flowTimer = null; let screen = '';
let full = false;        // true : tout le premier démarrage ; false : le modèle seulement
let personalizing = false;
let answers = null;

const fresh = () => ({ model: null, assistant: { name: 'OPPY', gender: null }, user: { name: '', gender: null }, uses: [], images: null, life: false });

const h = (tag, cls = '', text = '') => node(tag, cls, text);
function btn(label, cls, onClick) { const b = h('button', cls, label); b.type = 'button'; b.addEventListener('click', onClick); return b; }
function link(label, href) { const a = h('a', 'setup-link', label); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; }
const section = text => h('h3', 'list-title', text);
function stop() { clearTimeout(scanTimer); scanTimer = null; clearInterval(flowTimer); flowTimer = null; }
function actions(...children) { const a = h('div', 'dialog-actions'); a.append(...children.filter(Boolean)); return a; }

// Une carte de choix : un titre, une phrase, et ce qui se passe au clic.
function choice(label, detail, onClick, { go = '❯', cls = '', selected = false } = {}) {
  const r = btn('', `list-row setup-pick${cls ? ` ${cls}` : ''}${selected ? ' selected' : ''}`, onClick);
  const t = h('div', 'main-text'); t.append(h('strong', '', label)); if (detail) t.append(h('small', '', detail));
  r.append(t, h('span', 'setup-go', go));
  return r;
}

// Accords autour de l'assistant, d'après son genre (« elle », « il », ou son prénom).
const named = () => answers.assistant.name || 'OPPY';
const pron = () => ({ f: 'elle', m: 'il' }[answers.assistant.gender] || named());
const Pron = () => { const p = pron(); return p.charAt(0).toUpperCase() + p.slice(1); };
const acc = (m, f, n = m) => ({ f, m }[answers.assistant.gender] ?? n);

function build() {
  dialog = h('dialog', 'dialog setup-dialog'); dialog.id = 'setup-dialog'; dialog.setAttribute('aria-labelledby', 'setup-title');
  const head = h('header', 'dialog-head'); const stack = h('div', 'stack');
  title = h('h2', '', 'Connecter un modèle'); title.id = 'setup-title'; sub = h('small');
  stack.append(title, sub);
  const close = h('button', 'icon-btn'); close.type = 'button'; close.setAttribute('aria-label', 'Fermer');
  close.append(crossIcon());
  close.addEventListener('click', () => later());
  head.append(stack, close);
  bar = h('ol', 'setup-steps'); bar.setAttribute('aria-label', 'Étapes');
  body = h('div', 'setup-body'); body.setAttribute('aria-live', 'polite');
  dialog.append(head, bar, body);
  dialog.addEventListener('close', stop);
  dialog.addEventListener('cancel', e => { e.preventDefault(); later(); });
  document.body.append(dialog);
}

function drawSteps(step) {
  bar.hidden = !full || step < 0;
  if (bar.hidden) return;
  bar.replaceChildren(...(personalizing ? STEPS : ['Connexion', 'Démarrer']).map((label, i) => {
    const li = h('li', i < step ? 'done' : i === step ? 'current' : '', label);
    if (i === step) li.setAttribute('aria-current', 'step');
    return li;
  }));
}

// step : index dans STEPS (-1 : écran sans barre, comme l'accueil).
function show(name, heading, subtitle, children, step = -1) {
  screen = name; title.textContent = heading; sub.textContent = subtitle || '';
  drawSteps(step);
  body.replaceChildren(...children.filter(Boolean));
  body.scrollTop = 0;
  const first = body.querySelector('input:not([type=hidden]), .setup-pick, .btn-primary');
  if (first && name !== 'local') first.focus();
}

function later() {
  try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* onglet sans stockage : la fenêtre reviendra au prochain chargement */ }
  stop(); dialog.close();
}

// ---------------------------------------------------------------- 0. accueil
function welcomeScreen() {
  stop();
  const guide = h('div', 'setup-guide');
  guide.append(
    h('p', '', 'Pose une question, prépare un texte ou travaille sur tes fichiers. Pour répondre, OPPY doit d’abord être relié à un modèle : c’est le programme qui produit ses réponses.'),
    h('p', 'hint', 'Choisis une connexion, puis commence à discuter. La personnalisation est facultative.'),
  );
  show('welcome', 'Bienvenue dans OPPY', 'Ton assistant, sur ton PC.', [guide, actions(btn('Plus tard', 'btn-ghost', later), btn('Commencer', 'btn-primary', sourceScreen))]);
}

// ---------------------------------------------------------------- 1. d'où vient le modèle
function sourceScreen() {
  stop();
  const list = h('div', 'list');
  if (info.ok && info.current?.url) {
    const where = info.current.provider ? (info.local.find(s => s.id === info.current.provider)?.label || info.providers.find(p => p.id === info.current.provider)?.label) : info.current.url;
    list.append(choice('Garder le modèle actuel', `${info.current.model || 'Modèle par défaut'} · ${where || info.current.url}`, () => {
      answers.model = { label: info.current.model || 'le modèle par défaut', source: where || info.current.url, remote: info.current.remote };
      afterModel();
    }, { cls: 'setup-signin' }));
  }
  const localRow = choice('Sur cet ordinateur', 'Si tu utilises déjà Ollama ou LM Studio. Les réponses sont calculées sur cet ordinateur.', localScreen);
  list.append(localRow,
    choice('En ligne', 'Un service avec un compte ou une clé : OpenRouter, OpenAI, Mistral, Claude… Tes messages partent chez lui.', onlineScreen),
    choice('Je n’ai encore rien', 'Voir les options pour commencer, avec ou sans installation locale.', noneScreen));
  // On cherche déjà en arrière-plan, pour dire tout de suite si un serveur répond.
  const small = localRow.querySelector('small');
  api('/api/setup/detect', { method: 'POST' }).then(r => {
    servers = r.servers;
    const n = servers.filter(s => s.ok).length;
    if (screen === 'source' && n) small.textContent = `${n === 1 ? 'Un serveur trouvé' : `${n} serveurs trouvés`} sur ce PC : ${servers.filter(s => s.ok).map(s => s.label).join(', ')}.`;
  }).catch(() => {});
  show('source', 'Comment veux-tu te connecter ?', 'Utilise un modèle sur cet ordinateur ou un service en ligne.',
    [list, actions(btn(full ? 'Retour' : 'Plus tard', 'btn-ghost', full ? welcomeScreen : later))], 0);
}

// ---------------------------------------------------------------- 1a. sur ce PC
function localScreen() {
  stop();
  const local = h('div', 'list setup-servers');
  const scanLine = h('p', 'hint setup-scan', 'Recherche des serveurs sur ce PC…');
  const renderServers = () => {
    local.replaceChildren();
    const found = (servers || []).filter(s => s.ok);
    for (const s of found) {
      const r = btn('', 'list-row setup-pick', () => modelsScreen({ source: s.label, url: s.url, models: s.models, local: true, back: localScreen }));
      const t = h('div', 'main-text'); t.append(h('strong', '', s.label), h('small', '', `${s.url} · ${s.models.length} modèle${s.models.length > 1 ? 's' : ''}`));
      r.append(h('span', 'status-dot ok'), t, h('span', 'setup-go', 'choisir ❯'));
      local.append(r);
    }
    local.append(choice('Une autre adresse', 'Un serveur compatible OpenAI sur un autre port ou une autre machine.', manualScreen));
    if (servers === null) scanLine.textContent = 'Recherche des serveurs sur ce PC…';
    else if (found.length) scanLine.textContent = `${found.length === 1 ? 'Un serveur trouvé' : `${found.length} serveurs trouvés`} sur ce PC.`;
    else scanLine.textContent = 'Aucun serveur ne répond sur les ports habituels (Ollama, LM Studio, llama.cpp, Jan, vLLM, KoboldCpp). Nouvelle recherche toutes les 5 secondes.';
  };
  const scan = async () => {
    if (screen !== 'local' || !dialog.open) return;
    try { servers = (await api('/api/setup/detect', { method: 'POST' })).servers; } catch { servers = servers || []; }
    if (screen !== 'local') return;
    renderServers();
    // Rien encore : on regarde de nouveau, pour que l'installation d'Ollama apparaisse toute seule.
    if (!servers.some(s => s.ok)) scanTimer = setTimeout(scan, 5000);
  };
  show('local', 'Sur ce PC', 'Choisis le serveur qui fait tourner ton modèle.', [scanLine, local,
    actions(btn('Retour', 'btn-ghost', sourceScreen), btn('Chercher à nouveau', 'btn-secondary', () => { clearTimeout(scanTimer); servers = null; renderServers(); scan(); }))], 0);
  renderServers(); scan();
}

// ---------------------------------------------------------------- 1b. en ligne
function onlineScreen() {
  stop();
  const online = h('div', 'list');
  const openrouter = info.providers.find(p => p.signIn);
  if (openrouter) online.append(choice('Se connecter avec OpenRouter', `Avec ton compte, dans le navigateur, sans copier de clé. ${openrouter.hint}`, () => signIn(), { go: 'connexion ❯', cls: 'setup-signin' }));
  for (const p of info.providers) online.append(choice(p.signIn ? `${p.label} avec une clé` : p.label, p.hint, () => keyScreen(p), { go: 'clé ❯' }));
  show('online', 'En ligne', 'Tes messages, et les fichiers que tu montres à OPPY, partent chez le service choisi.', [online, actions(btn('Retour', 'btn-ghost', sourceScreen))], 0);
}

// ---------------------------------------------------------------- 1c. rien encore
function noneScreen() {
  stop();
  const none = h('div', 'setup-guide');
  const wait = h('p', 'setup-wait', 'OPPY guette : dès qu’un serveur répond sur ce PC, il apparaît ici.');
  none.append(
    h('p', '', 'Tu peux utiliser un service en ligne sans installer de modèle. Il reçoit tes messages et peut être payant. Pour calculer les réponses sur ton ordinateur, installe un logiciel de modèle local.'),
    (() => { const p = h('p'); p.append(link('Télécharger Ollama ↗', 'https://ollama.com/download'), h('span', 'setup-or', ' ou '), link('LM Studio ↗', 'https://lmstudio.ai')); return p; })(),
  );
  const advanced = h('details'); advanced.append(h('summary', '', 'Installation avec le terminal (Ollama)'),
    h('pre', 'setup-cmd', 'ollama pull qwen3:8b'), h('p', 'hint', 'Cette commande télécharge un modèle après installation d’Ollama. Le choix du modèle dépend de la mémoire disponible sur ton ordinateur.'));
  none.append(advanced);
  const found = h('div', 'list');
  const scan = async () => {
    if (screen !== 'none' || !dialog.open) return;
    try { servers = (await api('/api/setup/detect', { method: 'POST' })).servers; } catch { servers = servers || []; }
    if (screen !== 'none') return;
    const ok = servers.filter(s => s.ok);
    found.replaceChildren(...ok.map(s => choice(`${s.label} répond`, `${s.models.length} modèle${s.models.length > 1 ? 's' : ''} · ${s.url}`, () => modelsScreen({ source: s.label, url: s.url, models: s.models, local: true, back: noneScreen }), { go: 'choisir ❯' })));
    wait.hidden = ok.length > 0;
    if (!ok.length) scanTimer = setTimeout(scan, 5000);
  };
  show('none', 'Choisir une première connexion', 'Un service en ligne ou un logiciel sur ton ordinateur.', [none, wait, found,
    actions(btn('Retour', 'btn-ghost', sourceScreen), btn('Voir les services en ligne', 'btn-primary', onlineScreen))], 0);
  scan();
}

// ---------------------------------------------------------------- 1d. une clé d'API
function keyScreen(provider) {
  stop();
  const form = h('form', 'setup-form');
  const label = h('label', 'setup-field'); label.append(h('span', '', 'Clé d’API'));
  const input = h('input'); input.type = 'password'; input.autocomplete = 'off'; input.spellcheck = false; input.required = true; input.placeholder = 'Colle ta clé ici';
  label.append(input);
  const error = h('p', 'setup-error'); error.hidden = true;
  const submit = h('button', 'btn-primary', 'Vérifier'); submit.type = 'submit';
  form.append(label, error, actions(btn('Retour', 'btn-ghost', onlineScreen), submit));
  form.addEventListener('submit', async e => {
    e.preventDefault(); error.hidden = true; submit.disabled = true; submit.textContent = 'Vérification…';
    try {
      const r = await api('/api/setup/test', { method: 'POST', body: JSON.stringify({ provider: provider.id, apiKey: input.value }) });
      if (!r.ok) throw new Error(r.error);
      modelsScreen({ source: provider.label, provider: provider.id, apiKey: input.value, models: r.models, local: false, back: () => keyScreen(provider) });
    } catch (err) { error.textContent = friendly(err); error.hidden = false; input.focus(); }
    finally { submit.disabled = false; submit.textContent = 'Vérifier'; }
  });
  const help = h('p', 'hint'); help.append(link(`Créer une clé sur ${provider.label} ↗`, provider.keyPage));
  show('key', provider.label, provider.hint, [
    help,
    h('p', 'setup-note', `La clé reste sur ce PC, dans ${info.file || 'oppy.config.json'} (en clair, comme tout ce fichier). Tes messages partiront chez ${provider.label}.`),
    form,
  ], 0);
}

// ---------------------------------------------------------------- 1e. une adresse à la main
function manualScreen() {
  stop();
  const form = h('form', 'setup-form');
  const urlField = h('label', 'setup-field'); urlField.append(h('span', '', 'Adresse du serveur'));
  const url = h('input'); url.type = 'url'; url.required = true; url.spellcheck = false; url.placeholder = 'http://127.0.0.1:8080';
  if (/^http:/.test(info.current.url)) url.value = info.current.url;
  urlField.append(url);
  const keyField = h('label', 'setup-field'); keyField.append(h('span', '', 'Clé (si le serveur en demande une)'));
  const key = h('input'); key.type = 'password'; key.autocomplete = 'off'; key.spellcheck = false;
  keyField.append(key);
  const error = h('p', 'setup-error'); error.hidden = true;
  const submit = h('button', 'btn-primary', 'Vérifier'); submit.type = 'submit';
  form.append(urlField, keyField, error, actions(btn('Retour', 'btn-ghost', localScreen), submit));
  form.addEventListener('submit', async e => {
    e.preventDefault(); error.hidden = true; submit.disabled = true; submit.textContent = 'Vérification…';
    try {
      const r = await api('/api/setup/test', { method: 'POST', body: JSON.stringify({ url: url.value, apiKey: key.value }) });
      if (!r.ok) throw new Error(r.error);
      modelsScreen({ source: r.url, url: r.url, apiKey: key.value, models: r.models, local: /^http:/.test(r.url), back: manualScreen });
    } catch (err) { error.textContent = friendly(err); error.hidden = false; url.focus(); }
    finally { submit.disabled = false; submit.textContent = 'Vérifier'; }
  });
  show('manual', 'Une autre adresse', 'Sans /v1 à la fin. En http://, seulement sur ce PC ; un serveur distant doit être en https://.', [form], 0);
}

// ---------------------------------------------------------------- 1f. compte OpenRouter
async function signIn() {
  stop();
  // La fenêtre s'ouvre tout de suite (sinon le navigateur la bloque), puis reçoit l'adresse de connexion.
  const popup = window.open('', 'oppy-openrouter', 'width=520,height=720');
  let flow;
  try { flow = await api('/api/setup/openrouter', { method: 'POST', body: '{}' }); }
  catch (e) { popup?.close(); toast(friendly(e)); return; }
  if (popup) popup.location.href = flow.url; else { window.location.href = flow.url; return; }
  const status = h('p', 'setup-wait', 'En attente de la connexion dans la fenêtre OpenRouter…');
  show('waiting', 'Connexion à OpenRouter', 'Connecte-toi ou crée un compte, puis autorise OPPY. La clé créée reste sur ce PC.', [status,
    actions(btn('Annuler', 'btn-ghost', () => { popup.close(); onlineScreen(); }), btn('Rouvrir la fenêtre', 'btn-secondary', () => window.open(flow.url, 'oppy-openrouter', 'width=520,height=720')))], 0);
  const started = Date.now();
  flowTimer = setInterval(async () => {
    if (screen !== 'waiting') return stop();
    let r; try { r = await api(`/api/setup/openrouter?state=${encodeURIComponent(flow.state)}`); } catch { return; }
    if (r.status === 'done') { stop(); await afterSignIn(); }
    else if (r.status !== 'waiting' || Date.now() - started > 10 * 60_000) { stop(); status.textContent = r.error || 'Connexion expirée. Recommence.'; status.className = 'setup-error'; }
  }, 1500);
}
async function afterSignIn() {
  const r = await api('/api/setup/test', { method: 'POST', body: JSON.stringify({ provider: 'openrouter' }) }).catch(e => ({ ok: false, error: friendly(e) }));
  if (!r.ok) { toast(r.error); return onlineScreen(); }
  modelsScreen({ source: 'OpenRouter', provider: 'openrouter', models: r.models, local: false, back: onlineScreen });
}

// Retour de la connexion par la page entière (fenêtre surgissante bloquée) : /#connexion=openrouter.
async function resumeFromHash() {
  if (!/(^|[#&])connexion=openrouter\b/.test(location.hash)) return false;
  history.replaceState(null, '', location.pathname + location.search);
  await afterSignIn(); return true;
}

// ---------------------------------------------------------------- 1g. le modèle
function modelsScreen(source) {
  stop();
  const models = source.models || [];
  let picked = models.find(m => m.tools === true)?.id || models[0]?.id || '';
  const list = h('div', 'list setup-models'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Modèles');
  const filter = h('input'); filter.type = 'search'; filter.placeholder = 'Filtrer les modèles'; filter.setAttribute('aria-label', 'Filtrer les modèles'); filter.autocomplete = 'off';
  const search = h('div', 'search'); search.append(filter); search.hidden = models.length <= 8;
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = models.filter(m => !q || m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q)).slice(0, 60);
    list.replaceChildren(...shown.map(m => {
      const r = btn('', `list-row setup-model${m.id === picked ? ' selected' : ''}`, () => { picked = m.id; draw(); use.disabled = false; });
      r.setAttribute('role', 'option'); r.setAttribute('aria-selected', String(m.id === picked));
      const t = h('div', 'main-text'); t.append(h('strong', '', m.name || m.id));
      if (m.name) t.append(h('small', '', m.id));
      const tags = h('span', 'setup-tags');
      if (m.tools === true) tags.append(h('span', 'tag-chip accent', 'outils'));
      if (m.free === true) tags.append(h('span', 'tag-chip', 'gratuit'));
      if (m.context) tags.append(h('span', 'tag-chip', `${Math.round(m.context / 1024)}k`));
      r.append(h('span', 'setup-mark', m.id === picked ? '[x]' : '[ ]'), t, tags);
      return r;
    }));
    if (!shown.length) list.append(h('p', 'list-empty', 'Aucun modèle ne correspond.'));
  };
  filter.addEventListener('input', draw);
  const error = h('p', 'setup-error'); error.hidden = true;
  const use = btn('Utiliser ce modèle', 'btn-primary', async () => {
    error.hidden = true; use.disabled = true; use.textContent = 'Enregistrement…';
    try {
      const saved = await api('/api/setup/save', { method: 'POST', body: JSON.stringify({ provider: source.provider || null, url: source.url || null, apiKey: source.apiKey || '', model: picked }) });
      try { sessionStorage.removeItem(DISMISS_KEY); } catch { /* sans stockage : rien à oublier */ }
      answers.model = { label: picked, source: source.source, remote: !source.local, file: saved.file };
      ctx.onConnected?.(saved);
      info = await api('/api/setup').catch(() => info);
      afterModel();
    } catch (e) { error.textContent = friendly(e); error.hidden = false; use.disabled = false; use.textContent = 'Utiliser ce modèle'; }
  });
  use.disabled = !picked;
  const toolsKnown = models.some(m => m.tools !== null);
  draw();
  show('models', 'Choisir le modèle', `${source.source} · ${models.length} modèle${models.length > 1 ? 's' : ''}.`, [
    h('p', 'hint', toolsKnown ? 'Pour travailler sur des fichiers, prends un modèle marqué « outils » : il peut lire, modifier et lancer des commandes.'
      : 'Pour travailler sur des fichiers, le modèle doit savoir appeler des outils (Qwen 3, Llama 3.1+, Mistral récents…).'),
    search, list, error, actions(btn('Retour', 'btn-ghost', source.back || sourceScreen), use),
  ], 0);
}

function afterModel() { if (full) { personalizing = false; readyScreen(); } else modelDoneScreen(); }

async function finishSetup(then, error) {
  error.hidden = true;
  const controls = [...body.querySelectorAll('button')]; controls.forEach(b => { b.disabled = true; });
  try {
    const r = await api('/api/setup/finish', { method: 'POST', body: JSON.stringify(personalizing ? { assistant: answers.assistant, user: answers.user, uses: answers.uses, life: answers.life } : { personalize: false }) });
    ctx.onRenamed?.(r.assistant?.name || named()); ctx.onConnected?.({});
    dialog.close(); then?.();
  } catch (e) { error.textContent = friendly(e); error.hidden = false; controls.forEach(b => { b.disabled = false; }); }
}

function readyScreen() {
  stop();
  const guide = h('div', 'setup-guide');
  guide.append(h('p', '', 'Écris ce que tu veux obtenir avec tes propres mots. Tu pourras joindre un document avec le bouton +.'),
    h('p', 'hint', 'Aucun prénom ni réglage avancé n’est nécessaire. Les images et les fonctions en arrière-plan restent facultatives.'));
  const error = h('p', 'setup-error'); error.hidden = true;
  show('ready', 'Tu peux commencer', `Connexion prête : ${answers.model.label}.`, [guide, error,
    actions(btn('Retour', 'btn-ghost', sourceScreen), btn('Personnaliser d’abord', 'btn-secondary', () => { personalizing = true; assistantNameScreen(); }),
      btn('Commencer à discuter', 'btn-primary', () => finishSetup(() => ctx.onChat?.(), error)))], 1);
}

// Depuis Réglages › Modèles : le modèle seulement, puis on referme.
function modelDoneScreen() {
  stop();
  const tips = h('div', 'setup-guide');
  tips.append(
    h('p', '', '❯ Discuter : une conversation, comme avec n’importe quel assistant.'),
    h('p', '', '❯ Travailler : choisis un dossier ; OPPY peut y lire, modifier et tester. Les commandes attendent ton accord.'),
  );
  show('done', 'C’est prêt', `Connexion à ${answers.model.label}.`, [tips,
    actions(btn('Travailler sur un dossier', 'btn-secondary', () => { dialog.close(); ctx.onWork?.(); }), btn('Commencer à discuter', 'btn-primary', () => { dialog.close(); ctx.onChat?.(); }))]);
}

// ---------------------------------------------------------------- 2. l'assistant
function textScreen({ name, heading, subtitle, label, value, placeholder, max = 80, optional = false, back, next, step, hint }) {
  stop();
  const form = h('form', 'setup-form');
  const field = h('label', 'setup-field'); field.append(h('span', '', label));
  const input = h('input'); input.type = 'text'; input.maxLength = max; input.autocomplete = 'off'; input.spellcheck = false; input.value = value || ''; input.placeholder = placeholder || '';
  field.append(input);
  const submit = h('button', 'btn-primary', 'Continuer'); submit.type = 'submit';
  const sync = () => { submit.disabled = !optional && !input.value.trim(); };
  input.addEventListener('input', sync); sync();
  form.append(...[field, hint ? h('p', 'hint', hint) : null].filter(Boolean), actions(btn('Retour', 'btn-ghost', back), optional ? btn('Passer', 'btn-secondary', () => next('')) : null, submit));
  form.addEventListener('submit', e => { e.preventDefault(); if (!submit.disabled) next(input.value.replace(/\s+/g, ' ').trim()); });
  show(name, heading, subtitle, [form], step);
  input.select();
}

function assistantNameScreen() {
  textScreen({ name: 'assistant-name', heading: 'Comment veux-tu l’appeler ?', subtitle: 'Le prénom de ton assistant. Il se présentera ainsi.', label: 'Prénom',
    value: answers.assistant.name, placeholder: 'OPPY', step: 1, back: sourceScreen,
    next: v => { answers.assistant.name = v || 'OPPY'; assistantGenderScreen(); } });
}

function assistantGenderScreen() {
  stop();
  const pick = g => () => { answers.assistant.gender = g; userNameScreen(); };
  const g = answers.assistant.gender;
  const list = h('div', 'list');
  list.append(
    choice('Au féminin', `« ${named()} est prête. » ${named()} parle d’elle au féminin.`, pick('f'), { selected: g === 'f' }),
    choice('Au masculin', `« ${named()} est prêt. » ${named()} parle de lui au masculin.`, pick('m'), { selected: g === 'm' }),
    choice('Ni l’un ni l’autre', `${named()} évite de se genrer et préfère les tournures neutres.`, pick('n'), { selected: g === 'n' }),
  );
  show('assistant-gender', `${named()}, c’est plutôt…`, 'Pour que ses phrases s’accordent bien.', [list, actions(btn('Retour', 'btn-ghost', assistantNameScreen))], 1);
}

// ---------------------------------------------------------------- 3. la personne
function userNameScreen() {
  textScreen({ name: 'user-name', heading: 'Et toi, comment tu t’appelles ?', subtitle: `${named()} t’appellera ainsi.`, label: 'Ton prénom (ou un surnom)',
    value: answers.user.name, placeholder: 'Facultatif', optional: true, step: 2, back: assistantGenderScreen,
    next: v => { answers.user.name = v; userGenderScreen(); } });
}

function userGenderScreen() {
  stop();
  const pick = g => () => { answers.user.gender = g; usesScreen(); };
  const g = answers.user.gender;
  const who = answers.user.name || 'toi';
  const list = h('div', 'list');
  list.append(
    choice('Au féminin', `« Tu es prête ? »`, pick('f'), { selected: g === 'f' }),
    choice('Au masculin', `« Tu es prêt ? »`, pick('m'), { selected: g === 'm' }),
    choice('Peu importe', 'Des tournures neutres, sans présumer.', pick('n'), { selected: g === 'n' }),
  );
  show('user-gender', `Quand ${named()} parle à ${who}, ${pron()} accorde…`, 'Ça se change à tout moment dans les Réglages.', [list, actions(btn('Retour', 'btn-ghost', userNameScreen))], 2);
}

// ---------------------------------------------------------------- 4. à quoi il va servir
function usesScreen() {
  stop();
  const chosen = new Set(answers.uses);
  const list = h('div', 'setup-chips'); list.setAttribute('role', 'group'); list.setAttribute('aria-label', 'Usages');
  for (const u of info.uses || []) {
    const b = btn(u.label, 'setup-chip', () => {
      if (chosen.has(u.id)) chosen.delete(u.id); else chosen.add(u.id);
      b.classList.toggle('selected', chosen.has(u.id)); b.setAttribute('aria-pressed', String(chosen.has(u.id)));
      next.textContent = chosen.size ? 'Continuer' : 'Passer';
    });
    b.classList.toggle('selected', chosen.has(u.id)); b.setAttribute('aria-pressed', String(chosen.has(u.id)));
    list.append(b);
  }
  const next = btn(chosen.size ? 'Continuer' : 'Passer', 'btn-primary', () => { answers.uses = [...chosen]; imagesScreen(); });
  show('uses', `Tu comptes surtout utiliser ${named()} pour…`, 'Plusieurs choix possibles. Ses consignes s’adaptent à tes réponses.', [list, actions(btn('Retour', 'btn-ghost', userGenderScreen), next)], 3);
}

// ---------------------------------------------------------------- 5. les images
async function imagesScreen() {
  stop();
  const line = h('p', 'setup-wait', 'Je regarde si un générateur d’images tourne sur ce PC…');
  const back = btn('Retour', 'btn-ghost', usesScreen);
  show('images', 'Créer des images', `${named()} peut générer des images avec les modèles déjà présents sur ta machine.`, [line, actions(back)], 4);
  let r; try { r = await api('/api/setup/images/detect', { method: 'POST' }); } catch (e) { r = { configured: false, servers: [], error: friendly(e) }; }
  if (screen !== 'images') return;
  const next = () => lifeScreen();
  const children = [];
  const studio = r.servers.find(s => s.compatible);
  const others = r.servers.filter(s => !s.compatible);
  if (r.configured) {
    answers.images = { on: true, label: 'déjà branchées' };
    children.push(h('div', 'setup-guide', ''), actions(back, btn('Continuer', 'btn-primary', next)));
    children[0].append(h('p', '', `Les images sont déjà branchées${r.url ? ` (${r.url})` : ''}. Tu les trouveras dans la page « Images ».`));
  } else if (studio) {
    const box = h('div', 'setup-guide');
    box.append(h('p', '', `${studio.label} répond sur ${studio.url}, avec ${studio.models.length} modèle${studio.models.length > 1 ? 's' : ''} déjà là.`));
    if (studio.models.length) box.append(h('p', 'hint', studio.models.slice(0, 6).join(' · ') + (studio.models.length > 6 ? ' …' : '')));
    box.append(h('p', 'hint', 'Une image occupe la carte graphique pendant sa création : OPPY attend la fin d’une réponse avant d’en lancer une.'));
    const error = h('p', 'setup-error'); error.hidden = true;
    const on = btn('Activer les images', 'btn-primary', async () => {
      on.disabled = true; error.hidden = true;
      try { await api('/api/setup/images', { method: 'POST', body: JSON.stringify({ url: studio.url }) }); answers.images = { on: true, label: studio.label }; ctx.onConnected?.({}); next(); }
      catch (e) { error.textContent = friendly(e); error.hidden = false; on.disabled = false; }
    });
    children.push(box, error, actions(back, btn('Pas maintenant', 'btn-secondary', () => { answers.images = { on: false }; next(); }), on));
  } else {
    const box = h('div', 'setup-guide');
    if (others.length) box.append(h('p', '', `Trouvé sur ce PC : ${others.map(s => s.label).join(', ')}. OPPY ne sait pas encore lui envoyer de demandes : il parle au format du serveur d’images décrit dans la documentation.`));
    else box.append(h('p', '', 'Aucun générateur d’images ne tourne sur ce PC pour l’instant.'));
    box.append(h('p', 'hint', 'Tu pourras en brancher un plus tard : adresse dans oppy.config.json, clé images.url. La page « Images » apparaîtra alors.'));
    answers.images = { on: false };
    children.push(box, actions(back, btn('Continuer', 'btn-primary', next)));
  }
  line.remove();
  show('images', 'Créer des images', `${named()} peut générer des images avec les modèles déjà présents sur ta machine.`, children, 4);
}

// ---------------------------------------------------------------- 6. la vie autonome
async function lifeScreen() {
  stop();
  const present = h('div', 'setup-guide');
  present.append(
    h('p', '', `Entre deux conversations, ${named()} peut avoir sa propre vie : lire, tenir un journal, avoir des humeurs qui évoluent, s’occuper de ses projets, et t’écrire ${acc('le premier', 'la première', 'en premier')} quand ${pron()} a quelque chose à te raconter.`),
  );
  const cost = h('div', 'setup-guide setup-cost');
  cost.append(h('p', '', answers.model?.remote
    ? `Cette vie tourne avec ton modèle en ligne : chaque pensée de ${named()} est une requête envoyée au service, donc facturée ou décomptée de ton offre gratuite.`
    : `Cette vie tourne sur ce PC, avec ton modèle : il reste chargé dans la mémoire de la carte graphique (VRAM) et travaille même quand tu ne lui parles pas. Les jeux et les autres logiciels lourds auront moins de place.`));
  const gpuLine = h('p', 'hint', answers.model?.remote ? '' : 'Lecture de la carte graphique…');
  cost.append(gpuLine);
  const availability = h('p', 'hint', info.autonomy
    ? 'Un service de vie autonome est branché sur cette installation.'
    : 'Le service de vie autonome n’est pas encore inclus dans cette version d’OPPY : ton choix est noté, et la page « Vie » apparaîtra quand un service sera branché (clé autonomy.url).');
  const pick = on => () => { answers.life = on; recapScreen(); };
  show('life', `La vie de ${named()}`, 'Facultatif, et réversible.', [present, cost, availability,
    actions(btn('Retour', 'btn-ghost', imagesScreen), btn('Pas maintenant', 'btn-secondary', pick(false)), btn(`Oui, je veux ${{ f: 'qu’elle', m: 'qu’il' }[answers.assistant.gender] || `que ${named()}`} vive`, 'btn-primary', pick(true)))], 5);
  if (answers.model?.remote) { gpuLine.remove(); return; }
  try {
    const gpu = await api('/api/gpu');
    const cards = Array.isArray(gpu) ? gpu : gpu?.gpus || [];
    if (screen !== 'life') return;
    gpuLine.textContent = cards.length
      ? cards.map(c => `${c.name} : ${(c.usedMb / 1024).toFixed(1).replace('.', ',')} Go utilisés sur ${(c.totalMb / 1024).toFixed(0)} Go en ce moment.`).join(' ')
      : 'Carte graphique non détectée (pas de carte NVIDIA, ou nvidia-smi absent) : la vie tournerait alors sur le processeur, plus lentement.';
  } catch { gpuLine.remove(); }
}

// ---------------------------------------------------------------- 7. récapitulatif
function recapScreen() {
  stop();
  const label = { f: 'au féminin', m: 'au masculin', n: 'sans genre' };
  const userLabel = { f: 'accords au féminin', m: 'accords au masculin', n: 'tournures neutres' };
  const usesLabel = (info.uses || []).filter(u => answers.uses.includes(u.id)).map(u => u.label.toLowerCase()).join(' · ');
  const rows = [
    ['Modèle', answers.model ? `${answers.model.label} · ${answers.model.source}` : 'inchangé', sourceScreen],
    ['Assistant', `${named()}${answers.assistant.gender ? `, ${label[answers.assistant.gender]}` : ''}`, assistantNameScreen],
    ['Toi', [answers.user.name || 'prénom non donné', answers.user.gender ? userLabel[answers.user.gender] : null].filter(Boolean).join(', '), userNameScreen],
    ['Usage', usesLabel || 'tout un peu', usesScreen],
    ['Images', answers.images?.on ? `activées (${answers.images.label})` : 'pas maintenant', imagesScreen],
    ['Vie', answers.life ? 'voulue' : 'pas maintenant', lifeScreen],
  ];
  const list = h('div', 'list setup-recap');
  for (const [k, v, go] of rows) list.append(choice(k, v, go, { go: 'modifier' }));
  const error = h('p', 'setup-error'); error.hidden = true;
  show('recap', 'C’est presque prêt', `Ces choix vont définir les consignes de ${named()}.`, [list, error,
    actions(btn('Retour', 'btn-ghost', lifeScreen), btn('Travailler sur un dossier', 'btn-secondary', () => finishSetup(() => ctx.onWork?.(), error)), btn('Commencer à discuter', 'btn-primary', () => finishSetup(() => ctx.onChat?.(), error)))], 6);
}

// ---------------------------------------------------------------- entrée
export function initSetup(c) { ctx = c; }

export async function openSetup({ force = false } = {}) {
  if (!dialog) build();
  const resuming = /(^|[#&])connexion=openrouter/.test(location.hash);
  if (resuming) force = true;
  try { info = await api('/api/setup'); } catch (e) { if (force) toast(friendly(e)); return false; }
  if (!force) {
    let later = false; try { later = sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { /* rien */ }
    // Ouverture automatique : seulement là où elle peut agir. Une installation réglée par un profil privé
    // ou un téléphone relayé ne reçoit rien à chaque chargement quand le modèle est arrêté.
    if (!(info.needed || info.firstRun) || later || !info.fromHere || !info.writable) return false;
  }
  if (!info.fromHere) { toast('La connexion au modèle se règle depuis le PC où OPPY tourne.', 'warn'); return false; }
  if (!info.writable) { toast(`La configuration vient de ${info.source} : modifie-la là.`, 'warn'); return false; }
  // Premier démarrage : toutes les questions. Rouverte depuis les Réglages : le modèle seulement.
  full = Boolean(info.firstRun);
  personalizing = false;
  if (!answers || !dialog.open) answers = fresh();
  servers = null;
  if (!dialog.open) dialog.showModal();
  if (await resumeFromHash()) return true;
  if (full) welcomeScreen(); else sourceScreen();
  return true;
}
