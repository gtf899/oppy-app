// La saisie : pièces jointes (texte et images, collées, jointes ou glissées), menus « / » et « @ »,
// clavier de la zone de texte et menu « + ». L'envoi, les brouillons et le mode de permission vivent dans
// app.js et sont branchés au démarrage par initComposer.
import { $, state, node, icon, button, toast, api, action, filesQuery, size } from './core.js';
import { parseMention, applyMention } from './mentions.js';
import { isSendKey } from './appearance.js';

let hooks = { send: () => {}, saveDraft: () => {}, updateSend: () => {}, setView: () => {}, changePermission: async () => {}, renderQueue: () => {}, history: null };
function initComposer(h) { hooks = { ...hooks, ...h }; }
const send = (...a) => hooks.send(...a);
const saveDraft = (...a) => hooks.saveDraft(...a);
const updateSend = (...a) => hooks.updateSend(...a);
const setView = (...a) => hooks.setView(...a);
const changePermission = (...a) => hooks.changePermission(...a);
const renderQueue = (...a) => hooks.renderQueue(...a);
const promptHistory = { previous: v => hooks.history?.previous(v) ?? null, next: () => hooks.history?.next() ?? null };

function hideMenus() {
  $('#slash-menu').hidden = true; $('#mention-menu').hidden = true;
  $('#prompt').setAttribute('aria-expanded', 'false'); $('#prompt').removeAttribute('aria-activedescendant');
}
// ---------------------------------------------------------------- pieces jointes
const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-sh|x-python|sql|toml|yaml|x-yaml))/;
// Formats binaires connus : refusés sans les lire (les documents passent par l'outil Documents).
const BINARY_NAMES = /\.(zip|7z|rar|gz|tgz|bz2|xz|tar|exe|dll|so|dylib|bin|o|obj|lib|a|class|jar|war|pyc|pyd|wasm|pdf|docx?|xlsx?|pptx?|odt|ods|odp|mp3|mp4|m4a|wav|flac|ogg|mov|avi|mkv|webm|ttf|otf|woff2?|ico|psd|blend|fbx|glb|sqlite|db|iso|apk|msi)$/i;
// N'importe quel fichier de code ou de texte, quelle que soit son extension (.gd, .dart, Dockerfile, .gitignore…) :
// on regarde les 64 premiers Ko. Pas d'octet nul et de l'UTF-8 valide (ou UTF-16 avec sa marque, ou un ancien
// fichier Windows en 1252 presque sans caractère de contrôle) : c'est du texte.
async function readAsText(file) {
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  let encoding = null;
  if (head[0] === 0xff && head[1] === 0xfe) encoding = 'utf-16le';
  else if (head[0] === 0xfe && head[1] === 0xff) encoding = 'utf-16be';
  else if (!head.includes(0)) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true }); encoding = 'utf-8'; }
    catch {
      let control = 0; for (const b of head) if (b < 9 || (b > 13 && b < 32)) control++;
      if (control <= head.length / 100) encoding = 'windows-1252';
    }
  }
  if (!encoding) return null;
  const text = new TextDecoder(encoding).decode(await file.arrayBuffer());
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
// Photos du téléphone (12 Mpx, 3 à 10 Mo, parfois HEIC) : réduites ici avant l'envoi. Le modèle n'en voit pas plus
// (son encodeur découpe l'image en carreaux), l'envoi par Tailscale va plus vite et le serveur garde 8 Mo au plus.
const IMAGE_MAX_SIDE = 1600;
const IMAGE_KEEP_BYTES = 1.5 * 1024 * 1024;
const IMAGE_TYPES = /^image\/(png|jpeg|webp|gif)$/;
const IMAGE_NAMES = /\.(png|jpe?g|webp|gif|heic|heif|avif|bmp)$/i;
const readDataUrl = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error(`${file.name || 'Image'} illisible.`)); r.readAsDataURL(file); });
async function decodeImage(file) {
  // createImageBitmap applique l'orientation EXIF (photo prise en portrait) ; sinon <img>, qui sait aussi lire le HEIC sur iPhone.
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {}
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.decoding = 'async'; img.src = url;
    await img.decode(); return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
}
async function prepareImage(file) {
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const name = file.name && file.name !== 'image.jpg' ? file.name : `photo-${local}.jpg`;
  let picture;
  try { picture = await decodeImage(file); } catch {
    if (IMAGE_TYPES.test(file.type) && file.size <= 8 * 1024 * 1024) { const dataUrl = await readDataUrl(file); return { name, dataUrl, bytes: file.size }; }
    throw new Error(`${name} (format d’image que ce navigateur ne lit pas)`);
  }
  const width = picture.width || picture.naturalWidth; const height = picture.height || picture.naturalHeight;
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(width, height));
  // Petite image déjà dans un format lu par le serveur (capture d'écran, GIF) : envoyée telle quelle.
  if (IMAGE_TYPES.test(file.type) && scale === 1 && (file.size <= IMAGE_KEEP_BYTES || file.type === 'image/gif') && file.size <= 8 * 1024 * 1024) {
    picture.close?.(); const dataUrl = await readDataUrl(file); return { name, dataUrl, bytes: file.size };
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(picture, 0, 0, canvas.width, canvas.height); picture.close?.();
  let quality = 0.85; let dataUrl = canvas.toDataURL('image/jpeg', quality);
  while (dataUrl.length * 0.75 > 4 * 1024 * 1024 && quality > 0.5) { quality -= 0.15; dataUrl = canvas.toDataURL('image/jpeg', quality); }
  return { name: name.replace(/\.(png|jpe?g|webp|heic|heif|avif|bmp)$/i, '') + '.jpg', dataUrl, bytes: Math.round(dataUrl.length * 0.75), resized: scale < 1 ? `${canvas.width}×${canvas.height}` : null };
}
async function addFiles(files) {
  const refused = [];
  for (const file of files) {
    if (state.attachments.length >= 8) { toast('8 pièces jointes au plus.', 'info'); break; }
    const svg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    if (!svg && (IMAGE_TYPES.test(file.type) || /^image\//.test(file.type) || (!file.type && IMAGE_NAMES.test(file.name)))) {
      if (file.size > 60 * 1024 * 1024) { refused.push(`${file.name} (image de plus de 60 Mo)`); continue; }
      try {
        const image = await prepareImage(file);
        state.attachments.push({ name: image.name, kind: 'image', dataUrl: image.dataUrl, preview: image.dataUrl, bytes: image.bytes, resized: image.resized });
      } catch (e) { refused.push(e.message); }
    } else if (!BINARY_NAMES.test(file.name) || TEXT_TYPES.test(file.type)) {
      if (file.size > 400_000) { refused.push(`${file.name} (texte de plus de 400 Ko)`); continue; }
      const text = await readAsText(file);
      if (text == null) { refused.push(`${file.name} (fichier binaire, pas du texte)`); continue; }
      state.attachments.push({ name: file.name, kind: 'text', text, bytes: file.size });
    } else {
      refused.push(`${file.name} (fichier binaire, pas du texte)`);
    }
  }
  if (refused.length) {
    const docs = state.status?.mcp?.some(s => s.name === 'doc' && s.state === 'ready') ? ' Pour un PDF ou un document Office, mets-le dans le dossier de travail : l’outil Documents sait le lire.' : '';
    toast(`Non joint : ${refused.join(', ')}. Seuls les fichiers texte (400 Ko au plus) et les images se joignent directement.${docs}`, 'info', 9000);
  }
  renderAttachments(); saveDraft();
}
function renderAttachments() {
  const tray = $('#attach-tray'); tray.replaceChildren();
  tray.hidden = !state.attachments.length;
  state.attachments.forEach((a, i) => {
    const chip = node('div', `attach ${a.kind}`);
    if (a.kind === 'image') { const img = node('img'); img.src = a.preview || `/api/attachments/${a.file}`; img.alt = ''; chip.append(img); }
    else chip.append(icon('doc'));
    const label = node('span', 'stack'); label.append(node('span', 'attach-name', a.name), node('small', '', a.kind === 'image' ? (a.bytes ? `Image · ${size(a.bytes)}` : 'Image') : `${size(a.bytes ?? a.text.length)} · texte`));
    const remove = node('button', 'icon-btn sm'); remove.type = 'button'; remove.setAttribute('aria-label', `Retirer ${a.name}`); remove.append(icon('close'));
    remove.addEventListener('click', () => { state.attachments.splice(i, 1); renderAttachments(); saveDraft(); updateSend(); });
    chip.append(label, remove); tray.append(chip);
  });
  updateSend();
}
function autosize() {
  const p = $('#prompt'); p.style.height = 'auto';
  const need = Math.ceil(p.scrollHeight) + 1;
  p.style.height = Math.min(need, 220) + 'px'; p.style.overflowY = need > 220 ? 'auto' : 'hidden';
}

// ---------------------------------------------------------------- commandes /
const slash = { items: [], shown: [], index: 0, at: 0, key: '' };
async function loadCommands() {
  const key = state.session ? `session=${state.session.id}` : state.mode === 'work' && state.folder ? `folder=${encodeURIComponent(state.folder)}` : '';
  if (key === slash.key && Date.now() - slash.at < 4000) return;
  slash.key = key; slash.at = Date.now();
  slash.items = await api(`/api/commands${key ? '?' + key : ''}`).catch(() => []);
}
function renderSlash() {
  const menu = $('#slash-menu'); const m = /^\/([\w:.-]*)$/.exec($('#prompt').value);
  if (!m) { menu.hidden = true; slash.shown = []; return; }
  const q = m[1].toLowerCase();
  slash.shown = slash.items.filter(c => c.name.toLowerCase().includes(q)).sort((a, b) => a.name.toLowerCase().startsWith(q) === b.name.toLowerCase().startsWith(q) ? 0 : a.name.toLowerCase().startsWith(q) ? -1 : 1).slice(0, 8);
  slash.index = Math.min(slash.index, Math.max(0, slash.shown.length - 1));
  menu.hidden = !slash.shown.length;
  if (!menu.hidden) { $('#prompt').setAttribute('aria-controls', 'slash-menu'); $('#prompt').setAttribute('aria-expanded', 'true'); $('#prompt').setAttribute('aria-activedescendant', `slash-${slash.index}`); }
  menu.replaceChildren(...slash.shown.map((c, i) => {
    const li = node('li', i === slash.index ? 'active' : ''); li.id = `slash-${i}`; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === slash.index));
    li.append(node('strong', '', '/' + c.name), node('span', '', [c.hint, c.description].filter(Boolean).join(' · ')));
    li.addEventListener('mousedown', e => { e.preventDefault(); pickSlash(i); });
    return li;
  }));
}
function pickSlash(i) {
  const c = slash.shown[i]; if (!c) return;
  $('#prompt').value = '/' + c.name + ' '; saveDraft(); renderSlash(); updateSend(); autosize(); $('#prompt').focus();
}
// Mentions are resolved in the current project; late responses cannot replace a new menu.
const mention = { items: [], index: 0, token: null, request: 0 };
let mentionTimer;
function updateMentions() {
  clearTimeout(mentionTimer); const ticket = ++mention.request;
  const token = state.mode === 'work' ? parseMention($('#prompt').value, $('#prompt').selectionStart) : null;
  mention.token = token; mention.items = []; $('#mention-menu').hidden = true;
  if (!token) return;
  const query = filesQuery();
  mentionTimer = setTimeout(action(async () => {
    const items = await api(`/api/files-index?q=${encodeURIComponent(token.query)}${query ? '&' + query : ''}`);
    if (ticket !== mention.request || query !== filesQuery()) return;
    mention.items = items; mention.index = 0; renderMentions();
  }), 120);
}
function renderMentions() {
  const menu = $('#mention-menu'); menu.hidden = !mention.items.length;
  if (menu.hidden) return;
  $('#slash-menu').hidden = true;
  menu.replaceChildren(...mention.items.map((file, index) => {
    const li = node('li', index === mention.index ? 'active' : ''); li.id = `mention-${index}`;
    li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(index === mention.index));
    li.append(icon('doc'), node('strong', '', file.path));
    li.addEventListener('mousedown', event => { event.preventDefault(); pickMention(index); }); return li;
  }));
  $('#prompt').setAttribute('aria-controls', 'mention-menu'); $('#prompt').setAttribute('aria-expanded', 'true');
  $('#prompt').setAttribute('aria-activedescendant', `mention-${mention.index}`);
}
function pickMention(index) {
  if (!mention.token || !mention.items[index]) return;
  const field = $('#prompt'); const applied = applyMention(field.value, mention.token, mention.items[index].path);
  field.value = applied.text; field.setSelectionRange(applied.caret, applied.caret); mention.request++;
  hideMenus(); saveDraft(); updateSend(); autosize(); field.focus();
}
function inputChanged() {
  saveDraft(); updateSend(); autosize(); renderQueue();
  if ($('#prompt').value.startsWith('/')) loadCommands().then(renderSlash); else renderSlash();
  updateMentions();
}
$('#prompt').addEventListener('input', inputChanged);
$('#prompt').addEventListener('click', updateMentions);
$('#prompt').addEventListener('keydown', e => {
  if (e.isComposing) return;
  if (e.shiftKey && e.key === 'Tab' && state.mode === 'work') { e.preventDefault(); action(changePermission)(); return; }
  if ((e.ctrlKey || e.metaKey) && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault(); const value = e.key === 'ArrowUp' ? promptHistory.previous($('#prompt').value) : promptHistory.next();
    if (value !== null) { $('#prompt').value = value; saveDraft(); autosize(); updateSend(); } return;
  }
  if (!$('#mention-menu').hidden && mention.items.length) {
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); mention.index = (mention.index + (e.key === 'ArrowDown' ? 1 : mention.items.length - 1)) % mention.items.length; renderMentions(); return; }
    if (e.key === 'Tab' || e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); pickMention(mention.index); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenus(); mention.request++; return; }
  }
  if (slash.shown.length && !$('#slash-menu').hidden) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); slash.index = (slash.index + (e.key === 'ArrowDown' ? 1 : slash.shown.length - 1)) % slash.shown.length; renderSlash(); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && $('#prompt').value.trim() !== '/' + slash.shown[slash.index].name)) { e.preventDefault(); pickSlash(slash.index); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenus(); return; }
  }
  if (e.key === 'ArrowUp' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey &&
    !$('#prompt').value.slice(0, $('#prompt').selectionStart).includes('\n') && hooks.hasQueued?.()) {
    e.preventDefault(); action(() => hooks.takeQueued?.())(); return;
  }
  // While a turn runs, Enter reaches the assistant between two steps; Alt+Entrée makes it wait for the end of the turn.
  // Réglages › Apparence : Entrée ou Ctrl+Entrée envoie ; dans le second cas, Entrée passe à la ligne.
  if (isSendKey(e)) { e.preventDefault(); send({ later: e.altKey }); return; }
  // Recall only: the conversation stays untouched until the message is sent (the pen button rewinds it).
  if (e.key === 'ArrowUp' && !$('#prompt').value) {
    const last = state.session?.messages.findLast(m => m.role === 'user' && !m.synthetic);
    if (last) { e.preventDefault(); $('#prompt').value = last.shown ?? last.content; saveDraft(); autosize(); updateSend(); }
  }
});
$('#prompt').addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); action(addFiles)(files); }
});
$('#attach-btn').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', action(async () => { await addFiles([...$('#file-input').files]); $('#file-input').value = ''; }));
// Appareil photo et galerie : sur un écran tactile seulement (sur ordinateur, « Joindre » fait déjà tout).
const touch = matchMedia('(pointer: coarse)');
const showTouch = () => { for (const id of ['#photo-btn', '#gallery-btn']) $(id).hidden = !touch.matches; };
showTouch(); touch.addEventListener?.('change', showTouch);
for (const [btn, input] of [['#photo-btn', '#photo-input'], ['#gallery-btn', '#gallery-input']]) {
  $(btn).addEventListener('click', () => { closeMenu(); $(input).click(); });
  $(input).addEventListener('change', action(async () => {
    const files = [...$(input).files]; $(input).value = '';
    if (!files.length) return;
    const status = $('#composer-status'); const before = status.textContent;
    status.textContent = files.length > 1 ? 'Préparation des photos…' : 'Préparation de la photo…';
    try { await addFiles(files); } finally { if (status.textContent.startsWith('Préparation')) status.textContent = before; }
    $('#prompt').focus();
  }));
}
// Glisser-deposer n'importe ou dans la fenetre.
let dragDepth = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files') && (!state.busy || state.prefs.queue)) { dragDepth++; $('#drop-veil').hidden = false; } });
addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#drop-veil').hidden = true; });
addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
addEventListener('drop', e => {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault(); dragDepth = 0; $('#drop-veil').hidden = true;
  if (!state.busy || state.prefs.queue) { setView('chat'); action(addFiles)([...e.dataTransfer.files]); }
});

let openMenu = null;
function closeMenu(focusButton = false) {
  if (!openMenu) return;
  const { menu, button: btn } = openMenu; menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); openMenu = null;
  if (focusButton) btn.focus();
}
function toggleMenu(btn, menu, fill) {
  if (openMenu?.menu === menu) return closeMenu(true);
  closeMenu(); fill?.();
  menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); openMenu = { menu, button: btn };
  (menu.querySelector('.menu-item:not([hidden]):not(:disabled) input, .menu-item:not([hidden]):not(:disabled)'))?.focus();
}
$('#plus-btn').addEventListener('click', () => toggleMenu($('#plus-btn'), $('#plus-menu')));
for (const id of ['#attach-btn', '#tools-chip']) $(id).addEventListener('click', () => closeMenu());
document.addEventListener('pointerdown', e => { if (openMenu && !e.target.closest('.menu-wrap')) closeMenu(); });
document.addEventListener('keydown', e => {
  if (!openMenu) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); return; }
  if (e.key === 'Tab') { closeMenu(true); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = [...openMenu.menu.querySelectorAll('.menu-item:not([hidden]):not(:disabled)')].map(i => i.querySelector('input:not(:disabled)') || i).filter(i => !i.disabled);
  const i = items.indexOf(document.activeElement); e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
}, true);

export { hideMenus, renderAttachments, autosize, slash, loadCommands, initComposer };
