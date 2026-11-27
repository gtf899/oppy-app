// Le terminal autour d’OPPY : la barre façon tmux (ses commandes et l'heure), la barre d'état
// (ce qui t'attend, ce qui se passe, les touches utiles, le modèle), les touches de navigation et
// un court amorçage à l'ouverture. Ce module ne fait que lire l'interface et cliquer sur ses
// propres boutons : app.js reste le seul à parler au serveur.

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inField = (t) => !!t?.closest?.('input, textarea, select, [contenteditable]');

// Une session peut apparaître deux fois (recherche, épinglée) : on la compte une seule fois.
function awaitingRows() {
  const seen = new Set(); const rows = [];
  for (const b of document.querySelectorAll('#session-list .session-item.awaiting')) {
    const key = b.title || b.textContent; if (seen.has(key)) continue; seen.add(key); rows.push(b);
  }
  return rows;
}
const pendingApproval = () => [...document.querySelectorAll('#thread .approval:not(.question)')].pop()?.querySelector('.btn-primary:not(:disabled)') ? [...document.querySelectorAll('#thread .approval:not(.question)')].pop() : null;
const sessionRows = () => { const seen = new Set(); return [...document.querySelectorAll('#session-list .session-item')].filter((b) => !seen.has(b.title) && seen.add(b.title)); };

let queued = false;
function render() {
  queued = false;
  const bar = $('#statusbar'); if (!bar) return;
  const busy = $('#stop') && !$('#stop').hidden;
  const status = ($('#composer-status')?.textContent || '').trim();
  const here = pendingApproval();
  const n = awaitingRows().length;
  const down = ($('#connection-dot')?.className || '').includes('error');
  let badge;
  if (busy) badge = `<span class="sb-badge busy">${esc(status || 'en cours')}</span>`;
  else if (here) badge = `<button type="button" class="sb-badge wait" data-sb="here">! accord en attente — o autoriser · r refuser</button>`;
  else if (n) badge = `<button type="button" class="sb-badge wait" data-sb="todo">! ${n} accord${n > 1 ? 's' : ''} en attente</button>`;
  else if (down) badge = `<span class="sb-badge err">modèle injoignable</span>`;
  else badge = `<span class="sb-badge">prêt</span>`;
  const keys = busy ? '<span class="sb-keys"><kbd>échap</kbd> arrêter</span>' : '';
  const html = `${badge}<span class="sb-sp"></span>${keys}<span class="sb-model">${esc(($('#model-status')?.textContent || '').trim().toLowerCase())}</span><span class="sb-clock">${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
}
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };

// L'heure vit dans la barre d'état (en bas à droite) : on la rafraîchit avec elle.
const clock = () => schedule();

function goto(row) { if (!row) return; row.click(); row.scrollIntoView({ block: 'nearest' }); }
function focusPane(n) {
  if (n === 1) { if (innerWidth <= 720) $('#menu-toggle')?.click(); (sessionRows().find((b) => b.getAttribute('aria-current') === 'page') || sessionRows()[0])?.focus(); }
  if (n === 2) $('#prompt')?.focus();
  if (n === 3) { const p = $('#inspector .inspector-scroll'); if (p) { p.tabIndex = -1; p.focus(); } }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-term], [data-sb]'); if (!t) return;
  const what = t.dataset.term || t.dataset.sb;
  if (what === 'new') $('#new-chat')?.click();
  if (what === 'settings') $('#connections-button')?.click();
  if (what === 'palette') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  if (what === 'help') document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
  if (what === 'todo') goto(awaitingRows()[0]);
  if (what === 'here') { const a = pendingApproval(); a?.scrollIntoView({ block: 'center', behavior: 'smooth' }); a?.querySelector('.btn-primary')?.focus(); }
});

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && ['1', '2', '3'].includes(e.key)) { e.preventDefault(); focusPane(Number(e.key)); return; }
  if (e.altKey || e.ctrlKey || e.metaKey || inField(e.target)) return;
  const key = e.key.toLowerCase();
  if (e.key === '1' || e.key === '2') { e.preventDefault(); $(e.key === '1' ? '#mode-chat' : '#mode-work')?.click(); return; }
  if (key === 'j' || key === 'k') {
    const rows = sessionRows(); if (!rows.length) return;
    const i = rows.findIndex((b) => b.getAttribute('aria-current') === 'page');
    e.preventDefault(); goto(rows[(i + (key === 'j' ? 1 : -1) + rows.length) % rows.length] || rows[0]); return;
  }
  const a = pendingApproval();
  if (a && key === 'o') { e.preventDefault(); a.querySelector('.btn-primary')?.click(); return; }
  if (a && key === 'r') { e.preventDefault(); a.querySelector('.approval-actions .btn-ghost')?.click(); }
});

// Amorçage : une seule fois par onglet, jamais sous un navigateur piloté ni avec le mouvement réduit.
async function boot() {
  const el = $('#boot');
  let first = true;
  try { first = !sessionStorage.getItem('noeud.boot'); sessionStorage.setItem('noeud.boot', '1'); } catch { /* stockage fermé : on amorce quand même */ }
  const root = document.documentElement.dataset;  // Réglages › Apparence : amorçage coupé, ou animations réduites
  if (!el || !first || navigator.webdriver || root.boot === 'off' || root.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  el.hidden = false;
  const line = (label, value, ok = true) => { el.insertAdjacentHTML('beforeend', `<div><span>${esc(label.padEnd(18, ' '))}</span>${esc(value)} ${ok ? '<b>ok</b>' : '<b class="fail">échec</b>'}</div>`); };
  el.insertAdjacentHTML('beforeend', '<div class="boot-head">OPPY · local</div>');
  await wait(120);
  line('interface', 'chargée');
  for (let i = 0; i < 6 && /connexion|vérification/i.test($('#model-status')?.textContent || 'connexion'); i++) await wait(80);
  await wait(60);
  const model = ($('#model-status')?.textContent || '').trim().toLowerCase();
  line('modèle', model || 'en attente', !/injoignable|aucun/.test(model));
  await wait(90);
  line('sessions', String(sessionRows().length));
  await wait(90);
  const perm = $('#perm-chip')?.dataset.perm;
  line('permissions', perm === 'auto' ? 'commandes sans accord' : perm === 'plan' ? 'plan seulement' : 'commandes sur accord');
  await wait(260);
  el.classList.add('off');
  await wait(180);
  el.hidden = true;
}

new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-pressed', 'disabled'] });
clock(); setInterval(clock, 20000);
render();
boot();
