// La vue « Images » : générer des images en local avec un serveur d'images de ce PC, sans quitter OPPY.
// Une colonne pour la demande (modèle, description, image de départ, format, détails), une pour les
// images de cette visite. Rien n'est gardé sur le disque ni dans le navigateur : on télécharge ce qu'on
// veut garder, ou on le joint à une conversation. Seuls le modèle, le format et le nombre sont retenus.
// Données : GET /api/images (modèles, où l'image se fera), POST /api/images/generate, GET …/progress,
// POST …/cancel, …/enhance (améliorer la description), …/describe (décrire l'image de départ).
import { node, icon, store, toast } from './core.js';

const KEY = 'oppy.images.choices';
const POLL_MS = 700;
const SOURCE_MAX_SIDE = 2048;
// Modèles qui transforment une image par une consigne (sans force) ; les autres la reprennent avec une force.
const BY_INSTRUCTION = new Set(['flux2-klein', 'qwen-edit']);
const NO_SOURCE = new Set(['qwen-image']);

let deps; let root; let info = null; let loading = null;
let choices = { model: '', format: '1:1', count: 1 };
let source = null;          // { dataUrl, name, width, height }
let results = [];           // { url (objet blob), name, seed, time, model, prompt, request }
let running = null;         // { startedAt, controller }
let poll = null;

try { Object.assign(choices, JSON.parse(store.get(KEY) || '{}')); } catch {}
const saveChoices = () => store.set(KEY, JSON.stringify(choices));
const post = (path, body, options = {}) => deps.api(path, { method: 'POST', body: JSON.stringify(body), ...options });
const $ = selector => root.querySelector(selector);

function el(tag, className, ...children) {
  const e = node(tag, className);
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
function btn(label, className, onClick, iconName) {
  const b = el('button', className); b.type = 'button';
  if (iconName) b.append(icon(iconName));
  if (label) b.append(document.createTextNode(label));
  b.addEventListener('click', onClick); return b;
}
const frame = (legend, ...children) => el('section', 'img-frame', el('h2', 'img-legend', legend), ...children);
const seconds = s => s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')}`;

export function initImages(d) {
  deps = d; root = document.querySelector('#images-root');
}

export async function showImages() {
  if (!root.childElementCount) build();
  await refresh();
}

async function refresh() {
  loading ||= deps.api('/api/images').then(r => { info = r; }).catch(e => { info = { configured: false, error: e.message }; }).finally(() => { loading = null; });
  await loading;
  if (!info.configured) { renderUnavailable(); return; }
  if (!info.models.some(m => m.id === choices.model)) choices.model = info.models.find(m => !m.edit_only)?.id || info.models[0]?.id || '';
  renderStatus(); renderModels(); renderFormats(); renderSource();
  if (info.busy && !running) watch();
}

// ---------------------------------------------------------------- construction
function build() {
  const head = el('header', 'img-head', el('h1', '', 'Images'), el('p', 'img-state', ''));
  head.querySelector('h1').id = 'images-heading';

  const prompt = el('textarea', 'img-prompt'); prompt.id = 'img-prompt'; prompt.rows = 5; prompt.maxLength = 4000;
  prompt.placeholder = 'Un renard en origami dans une forêt brumeuse, lumière dorée, photo 35 mm…';
  prompt.setAttribute('aria-label', 'Description de l’image');
  prompt.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); } });
  const enhance = btn('Améliorer', 'btn-ghost sm', improve, 'pen'); enhance.id = 'img-enhance';
  enhance.title = 'Réécrire la description en un prompt détaillé, en anglais';
  const promptBox = el('div', 'img-field', el('div', 'img-label-row', el('label', 'img-label', 'Description'), enhance), prompt);
  promptBox.querySelector('label').htmlFor = 'img-prompt';

  const file = el('input'); file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp'; file.hidden = true; file.id = 'img-file';
  file.addEventListener('change', () => { if (file.files[0]) useFile(file.files[0]); file.value = ''; });
  const drop = el('div', 'img-drop'); drop.id = 'img-drop';
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) useFile(f); });

  const negative = el('input', 'img-input'); negative.id = 'img-negative'; negative.maxLength = 1000; negative.placeholder = 'flou, déformé, texte parasite…';
  negative.setAttribute('aria-label', 'À éviter');
  const count = el('select', 'img-input'); count.id = 'img-count'; count.setAttribute('aria-label', 'Nombre d’images');
  for (const n of [1, 2, 3, 4]) { const o = el('option', '', String(n)); o.value = String(n); count.append(o); }
  count.value = String(choices.count);
  count.addEventListener('change', () => { choices.count = Number(count.value); saveChoices(); });
  const seed = el('input', 'img-input'); seed.id = 'img-seed'; seed.type = 'number'; seed.min = '0'; seed.max = '4294967295'; seed.placeholder = 'aléatoire';
  seed.inputMode = 'numeric'; seed.setAttribute('aria-label', 'Graine');
  const field = (label, input) => { const l = el('label', 'img-label', label); l.htmlFor = input.id; return el('div', 'img-field', l, input); };
  const details = el('details', 'img-details', el('summary', '', 'Détails'),
    el('div', 'img-details-body', field('À éviter', negative), el('div', 'img-pair', field('Nombre d’images', count), field('Graine', seed))));

  const go = btn('Générer', 'btn-primary img-go', generate, 'image'); go.id = 'img-go'; go.title = 'Générer (Ctrl+Entrée)';
  const stop = btn('Arrêter', 'btn-secondary img-stop', cancel); stop.id = 'img-stop'; stop.hidden = true;
  const bar = el('div', 'img-bar', el('span', 'img-bar-fill')); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Avancement de l’image'); bar.hidden = true;
  const phase = el('p', 'img-phase'); phase.setAttribute('role', 'status');

  const form = el('div', 'img-form',
    frame('# modèle', el('div', 'img-models')),
    frame('# demande', promptBox,
      el('div', 'img-field', el('div', 'img-label-row', el('span', 'img-label', 'Image de départ'), el('span', 'img-label-hint', 'facultative')), drop, file),
      el('div', 'img-field', el('span', 'img-label', 'Format'), el('div', 'img-formats')), details),
    el('div', 'img-run', el('div', 'img-buttons', go, stop), bar, phase));

  const gallery = frame('# images', el('div', 'img-grid'));
  gallery.classList.add('img-gallery');
  const layout = el('div', 'img-layout', form, gallery);
  root.replaceChildren(head, layout);
  renderGallery();
}

function renderUnavailable() {
  const text = info?.error ? `Images indisponibles : ${info.error}` : 'Aucun serveur d’images n’est configuré dans le profil (clé « images »).';
  root.replaceChildren(el('header', 'img-head', el('h1', '', 'Images')), el('p', 'list-empty', text));
}

function renderStatus() {
  const s = $('.img-state'); if (!s) return;
  s.textContent = info.server ? `Serveur d’images ouvert${info.gpu ? ` · ${info.gpu}` : ''}`
    : info.runner ? 'Studio fermé : son code fera l’image, puis rendra la carte graphique.'
      : 'Le serveur d’images ne répond pas : ouvre-le pour générer.';
  s.classList.toggle('warn', !info.server && !info.runner);
  $('#img-enhance').disabled = !info.helper;
  $('#img-enhance').title = info.helper ? 'Réécrire la description en un prompt détaillé, en anglais' : 'Ouvre le serveur d’images pour améliorer la description';
}

function renderModels() {
  const box = $('.img-models');
  box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', 'Modèle d’image');
  box.replaceChildren(...info.models.map(m => {
    const b = el('button', 'img-model', el('strong', '', m.label), el('span', 'img-model-best', m.best || ''), el('small', '', [m.tag, m.speed].filter(Boolean).join(' · ')));
    b.type = 'button'; b.dataset.model = m.id; b.setAttribute('role', 'radio');
    const blocked = (m.edit_only && !source) || (NO_SOURCE.has(m.id) && source);
    b.setAttribute('aria-checked', String(m.id === choices.model)); b.disabled = Boolean(blocked);
    b.title = m.edit_only && !source ? 'Retouche une image : importe d’abord une image de départ.' : NO_SOURCE.has(m.id) && source ? 'Ce modèle ne reprend pas d’image de départ.' : '';
    b.addEventListener('click', () => { choices.model = m.id; saveChoices(); renderModels(); renderSource(); });
    return b;
  }));
}

function renderFormats() {
  const box = $('.img-formats');
  box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', 'Format de l’image');
  box.replaceChildren(...Object.entries(info.formats).map(([name, [w, h]]) => {
    const shape = el('span', 'img-shape'); shape.style.width = `${Math.round(w / 64)}px`; shape.style.height = `${Math.round(h / 64)}px`;
    const b = el('button', 'img-format', shape, el('span', '', name)); b.type = 'button'; b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(name === choices.format)); b.setAttribute('aria-label', `Format ${name}, ${w} × ${h}`);
    b.disabled = Boolean(source); if (source) b.title = 'Avec une image de départ, le format suit cette image.';
    b.addEventListener('click', () => { choices.format = name; saveChoices(); renderFormats(); });
    return b;
  }));
}

function renderSource() {
  const drop = $('#img-drop'); if (!drop) return;
  if (!source) {
    const pick = btn('Importer une image', 'btn-secondary sm', () => $('#img-file').click(), 'image');
    drop.replaceChildren(pick, el('span', 'img-drop-hint', 'ou dépose-la ici. Pour la retoucher ou en partir.'));
    drop.classList.remove('has');
    return;
  }
  drop.classList.add('has');
  const img = el('img', 'img-source'); img.src = source.dataUrl; img.alt = 'Image de départ';
  const tools = el('div', 'img-source-tools',
    el('span', 'img-source-name', `${source.name} · ${source.width} × ${source.height}`),
    el('div', 'img-source-actions',
      btn('Décrire', 'btn-ghost sm', describe),
      btn('Retirer', 'btn-ghost sm danger', () => { source = null; renderSource(); renderModels(); renderFormats(); })));
  const m = choices.model;
  if (BY_INSTRUCTION.has(m)) tools.append(el('p', 'img-hint', 'Écris ce qu’il faut changer : le reste de l’image est gardé.'));
  else if (!NO_SOURCE.has(m)) {
    const range = el('input', 'img-range'); range.type = 'range'; range.min = '0.05'; range.max = '1'; range.step = '0.05';
    range.value = String(source.strength ?? 0.6); range.id = 'img-strength'; range.setAttribute('aria-label', 'Force de transformation');
    const out = el('output', 'img-range-value', `${Math.round(range.value * 100)} %`);
    range.addEventListener('input', () => { source.strength = Number(range.value); out.textContent = `${Math.round(range.value * 100)} %`; });
    const l = el('label', 'img-label', 'Force'); l.htmlFor = range.id;
    tools.append(el('div', 'img-strength', l, range, out), el('p', 'img-hint', 'Faible : proche de l’image de départ. Forte : la description l’emporte.'));
  }
  drop.replaceChildren(img, tools);
}

// ---------------------------------------------------------------- image de départ
async function useFile(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { toast('Image PNG, JPEG ou WebP seulement.', 'info'); return; }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, SOURCE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    let dataUrl;
    if (scale === 1 && file.size <= 8 * 1024 * 1024) dataUrl = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(file); });
    else {
      const c = document.createElement('canvas'); c.width = Math.round(bitmap.width * scale); c.height = Math.round(bitmap.height * scale);
      c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height); dataUrl = c.toDataURL('image/jpeg', 0.92);
    }
    source = { dataUrl, name: file.name.slice(0, 60), width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale), strength: 0.6 };
    bitmap.close?.();
  } catch { toast('Cette image n’a pas pu être lue.'); return; }
  // Un modèle qui ne reprend pas d'image laisse la place à un modèle qui retouche par consigne.
  if (NO_SOURCE.has(choices.model)) choices.model = info.models.find(x => BY_INSTRUCTION.has(x.id))?.id || choices.model;
  renderSource(); renderModels(); renderFormats();
}
async function sourceFromResult(r) {
  await useFile(new File([r.blob], r.name, { type: r.blob.type || 'image/png' }));
  $('#img-prompt').focus();
}

// ---------------------------------------------------------------- aides
async function improve() {
  const area = $('#img-prompt'); const text = area.value.trim();
  if (!text) { toast('Écris d’abord une idée à améliorer.', 'info'); area.focus(); return; }
  const b = $('#img-enhance'); b.disabled = true; setPhase('Réécriture de la description…');
  try {
    const r = await post('/api/images/enhance', { prompt: text, model: choices.model, edit: Boolean(source) && BY_INSTRUCTION.has(choices.model) });
    area.dataset.before = text; area.value = r.prompt; setPhase('', 'ok', true);
  } catch (e) { setPhase(e.message, 'error'); }
  finally { b.disabled = !info.helper; }
}
async function describe() {
  setPhase('Lecture de l’image de départ…');
  try { const r = await post('/api/images/describe', { image: source.dataUrl, model: choices.model }); $('#img-prompt').value = r.prompt; setPhase('Description écrite d’après l’image.', 'ok'); }
  catch (e) { setPhase(e.message, 'error'); }
}
function setPhase(text, tone = '', undo = false) {
  const p = $('.img-phase'); p.className = `img-phase ${tone}`; p.replaceChildren(text);
  if (undo) {
    // Annuler la réécriture : la description d'avant revient.
    const area = $('#img-prompt');
    p.replaceChildren('Description réécrite. ', btn('Annuler', 'btn-ghost sm', () => { area.value = area.dataset.before || area.value; setPhase(''); area.focus(); }));
  }
}

// ---------------------------------------------------------------- génération
function readRequest() {
  const prompt = $('#img-prompt').value.trim();
  const seedText = $('#img-seed').value.trim();
  const req = { prompt, model: choices.model, format: choices.format, count: Number($('#img-count').value) || 1, negative: $('#img-negative').value.trim(),
    seed: seedText === '' ? -1 : Number(seedText) };
  if (source) { req.image = source.dataUrl; req.strength = source.strength ?? 0.6; }
  return req;
}
async function generate(given) {
  if (running) return;
  const req = given?.prompt ? given : readRequest();
  const from = source ? { ...source } : null;
  if (!req.prompt) { toast('Décris l’image voulue.', 'info'); $('#img-prompt').focus(); return; }
  if (!Number.isInteger(req.seed) || req.seed < -1) { toast('La graine est un nombre entier positif.', 'info'); $('#img-seed').focus(); return; }
  const controller = new AbortController();
  running = { startedAt: Date.now(), controller };
  setRunning(true); setPhase('Préparation…');
  watch();
  try {
    const r = await post('/api/images/generate', req, { signal: controller.signal });
    const made = await Promise.all(r.images.map(async i => {
      const bin = atob(i.data); const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      const blob = new Blob([bytes], { type: 'image/png' });
      return { blob, url: URL.createObjectURL(blob), name: i.name, seed: i.seed, time: i.time, model: i.model, request: { ...req, seed: i.seed, count: 1 }, source: from };
    }));
    results = [...made, ...results];
    renderGallery();
    const total = Math.round((Date.now() - running.startedAt) / 1000);
    setPhase(`${made.length} image${made.length > 1 ? 's' : ''} en ${seconds(total)}${r.via === 'runner' ? ' · carte graphique rendue' : ''}.`, 'ok');
    deps.announce?.(`${made.length} image${made.length > 1 ? 's prêtes' : ' prête'}.`);
  } catch (e) {
    setPhase(controller.signal.aborted || /annul/i.test(e.message) ? 'Génération arrêtée.' : e.message, controller.signal.aborted || /annul/i.test(e.message) ? '' : 'error');
  } finally {
    running = null; setRunning(false); stopWatch(); refresh().catch(() => {});
  }
}
async function cancel() {
  $('#img-stop').disabled = true; setPhase('Arrêt en cours…');
  try { await post('/api/images/cancel', {}); } catch (e) { toast(e.message); }
}
function setRunning(on) {
  $('#img-go').hidden = on; $('#img-stop').hidden = !on; $('#img-stop').disabled = false;
  $('.img-bar').hidden = !on; $('#img-prompt').readOnly = on;
  root.classList.toggle('img-busy', on);
}
// Avancement : la phase et les étapes du serveur d'images, ou le générateur de secours.
function watch() {
  stopWatch();
  const tick = async () => {
    let p; try { p = await deps.api('/api/images/progress'); } catch { return; }
    if (!p.busy) { if (!running) { stopWatch(); $('.img-bar').hidden = true; refresh().catch(() => {}); } return; }
    const bar = $('.img-bar'); bar.hidden = false;
    const determinate = p.total > 0;
    bar.classList.toggle('indeterminate', !determinate);
    if (determinate) { bar.setAttribute('aria-valuenow', String(Math.round(100 * p.step / p.total))); bar.firstChild.style.width = `${Math.min(100, 100 * p.step / p.total)}%`; }
    else bar.removeAttribute('aria-valuenow');
    const steps = determinate ? ` · étape ${p.step}/${p.total}` : '';
    const elsewhere = running ? '' : ' (lancée ailleurs)';
    if (!$('#img-stop').disabled || !running) $('.img-phase').textContent = `▸ ${p.phase || 'Génération'}${steps} · ${seconds(p.elapsed)}${elsewhere}`;
    if (!running) { $('#img-stop').hidden = false; $('#img-go').hidden = true; }
  };
  tick(); poll = setInterval(tick, POLL_MS);
}
function stopWatch() { clearInterval(poll); poll = null; }

// ---------------------------------------------------------------- galerie
function renderGallery() {
  const grid = $('.img-grid'); if (!grid) return;
  const legend = root.querySelector('.img-gallery .img-legend');
  legend.textContent = results.length ? `# images · ${results.length}` : '# images';
  if (!results.length) {
    grid.replaceChildren(el('p', 'img-empty', 'Rien pour l’instant. Les images restent dans cette page : rien n’est gardé sur le disque. Télécharge celles que tu veux garder.'));
    return;
  }
  grid.replaceChildren(...results.map((r, i) => {
    const img = el('img'); img.src = r.url; img.alt = r.request.prompt.slice(0, 200); img.loading = 'lazy'; img.decoding = 'async';
    const view = el('button', 'img-thumb', img); view.type = 'button'; view.setAttribute('aria-label', `Agrandir l’image ${i + 1}`);
    view.addEventListener('click', () => enlarge(r));
    const download = el('a', 'btn-ghost sm'); download.href = r.url; download.download = r.name; download.append(icon('download'), 'Télécharger');
    const actions = el('div', 'img-card-actions', download,
      btn('Refaire', 'btn-ghost sm', () => reuse(r), 'redo'),
      btn('Modifier', 'btn-ghost sm', () => sourceFromResult(r), 'pen'),
      deps.attach ? btn(`Envoyer à ${deps.state.assistant}`, 'btn-ghost sm', () => send(r), 'chevron') : null,
      btn('', 'btn-ghost sm danger img-forget', () => forget(r), 'close'));
    actions.lastChild.setAttribute('aria-label', 'Retirer de la page'); actions.lastChild.title = 'Retirer de la page';
    return el('figure', 'img-card', view, el('figcaption', 'img-meta', `${r.model} · graine ${r.seed} · ${r.time} s`), actions);
  }));
}
function reuse(r) {
  const q = r.request;
  $('#img-prompt').value = q.prompt; $('#img-negative').value = q.negative || ''; $('#img-seed').value = String(q.seed);
  if (q.negative) $('.img-details').open = true; else $('.img-details').open = Boolean(q.seed >= 0);
  choices.model = q.model; choices.format = q.format; saveChoices();
  source = r.source ? { ...r.source } : null;  // l'image de départ de cette image-là, ou aucune
  renderSource(); renderModels(); renderFormats(); $('#img-prompt').focus();
  setPhase('Réglages repris, graine comprise : « Générer » refait la même image.');
}
async function send(r) {
  const dataUrl = await new Promise((ok, ko) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = ko; f.readAsDataURL(r.blob); });
  deps.attach({ name: r.name, dataUrl, bytes: r.blob.size });
}
function forget(r) {
  URL.revokeObjectURL(r.url); results = results.filter(x => x !== r); renderGallery();
}
function enlarge(r) {
  let dialog = document.querySelector('#img-lightbox');
  if (!dialog) {
    dialog = el('dialog', 'img-lightbox'); dialog.id = 'img-lightbox'; dialog.setAttribute('aria-label', 'Image agrandie');
    dialog.addEventListener('click', e => { if (e.target === dialog || e.target.tagName === 'IMG') dialog.close(); });
    document.body.append(dialog);
  }
  const img = el('img'); img.src = r.url; img.alt = r.request.prompt.slice(0, 200);
  const close = btn('Fermer', 'btn-secondary sm', () => dialog.close(), 'close');
  dialog.replaceChildren(img, el('div', 'img-lightbox-bar', el('p', '', r.request.prompt), close));
  dialog.showModal(); close.focus();
}
