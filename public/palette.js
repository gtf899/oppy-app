// Palette de commandes (Ctrl+K) : actions de l'interface et conversations de la liste, filtrées à la frappe.
// Elle lit et clique les boutons existants, sans toucher à l'état de app.js ; elle prend la place de la
// recherche de la barre latérale pour Ctrl+K (la barre « Chercher » reste utilisable à la souris).
(() => {
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const usable = el => el && !el.hidden && !el.disabled && !el.closest('[hidden]');
  const COMMANDS = [
    { label: 'Nouvelle conversation', hint: 'n', run: () => document.querySelector('#new-chat') },
    { label: 'Passer en mode Discuter', hint: '1', run: () => document.querySelector('#mode-chat') },
    { label: 'Passer en mode Travailler', hint: '2', run: () => document.querySelector('#mode-work') },
    { label: 'Ouvrir les réglages', hint: 'ctrl+,', run: () => document.querySelector('#connections-button') },
    { label: 'Aide et premiers pas', hint: '?', run: () => document.querySelector('[data-term="help"]') },
    { label: 'Ouvrir Images', run: () => document.querySelector('.side-row[data-view="images"]') },
    // La mémoire commune vit dans Réglages › Personnalisation : un lien direct vers la page, pas un bouton.
    { label: 'Ouvrir la mémoire commune', run: () => ({ hidden: false, disabled: false, closest: () => null, click: () => { location.hash = '#reglages/memory'; } }) },
    { label: 'Afficher ou masquer l’activité', run: () => document.querySelector('#inspector-toggle') },
    { label: 'Renommer la conversation', run: () => document.querySelector('#rename-session') },
    { label: 'Exporter la conversation', hint: 'ctrl+maj+e', run: () => document.querySelector('#export-session') },
    { label: 'Supprimer la conversation', run: () => document.querySelector('#delete-session'), danger: true },
  ];

  let dialog = null, input, list, items = [], active = 0, returnTo = null;

  function collect() {
    const out = [];
    const work = document.querySelector('#mode-seg')?.dataset.mode === 'work';
    const word = s => work ? s.replace('Nouvelle conversation', 'Nouvelle session').replace('la conversation', 'la session') : s;
    for (const c of COMMANDS) { const el = c.run(); if (usable(el)) out.push({ kind: 'Action', label: word(c.label), hint: c.hint, danger: c.danger, el }); }
    for (const b of document.querySelectorAll('#sidebar .session-item')) {
      const title = (b.querySelector('.session-title') || b.querySelector('.session-label'))?.textContent || '';
      if (title) out.push({ kind: work ? 'Session' : 'Conversation', label: title.trim(), el: b });
    }
    return out;
  }

  function render() {
    const words = norm(input.value).split(/\s+/).filter(Boolean);
    items = collect().filter(i => words.every(w => norm(i.label).includes(w)));
    list.replaceChildren();
    if (!items.length) { list.append(make('li', 'palette-empty', 'Aucun résultat.')); input.removeAttribute('aria-activedescendant'); return; }
    let lastKind = '';
    items.forEach((item, n) => {
      if (item.kind !== lastKind) {
        lastKind = item.kind;
        const g = make('li', 'palette-group', item.kind === 'Action' ? 'Actions' : 'Conversations'); g.setAttribute('role', 'presentation'); list.append(g);
      }
      const li = make('li', 'palette-item' + (item.danger ? ' danger' : ''));
      li.id = `palette-opt-${n}`; li.setAttribute('role', 'option');
      li.append(make('span', 'palette-label', item.label));
      if (item.hint) li.append(make('kbd', 'palette-hint', item.hint));
      li.addEventListener('click', () => choose(n));
      li.addEventListener('pointermove', () => { if (active !== n) mark(n); });
      list.append(li);
    });
    mark(Math.min(active, items.length - 1));
  }

  function mark(n) {
    active = n;
    list.querySelectorAll('.palette-item').forEach((li, i) => {
      const on = i === n; li.classList.toggle('active', on); li.setAttribute('aria-selected', String(on)); if (on) li.scrollIntoView({ block: 'nearest' });
    });
    input.setAttribute('aria-activedescendant', `palette-opt-${n}`);
  }

  function choose(n) {
    const item = items[n]; if (!item) return;
    close(false);
    item.el.click();
  }

  function close(restore = true) {
    if (dialog?.open) dialog.close();
    if (restore && returnTo?.isConnected) returnTo.focus();
  }

  function open() {
    if (!dialog) {
      dialog = make('dialog', 'dialog palette'); dialog.setAttribute('aria-label', 'Palette de commandes');
      input = make('input', 'palette-input'); input.type = 'text'; input.placeholder = document.querySelector('#mode-seg')?.dataset.mode === 'work' ? 'Tape une action ou le titre d’une session…' : 'Tape une action ou le titre d’une conversation…';
      input.autocomplete = 'off'; input.spellcheck = false;
      input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', 'palette-list');
      input.setAttribute('aria-label', 'Rechercher une action ou une conversation');
      list = make('ul', 'palette-list'); list.id = 'palette-list'; list.setAttribute('role', 'listbox');
      dialog.append(input, list); document.body.append(dialog);
      input.addEventListener('input', () => { active = 0; render(); });
      input.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); if (items.length) mark((active + 1) % items.length); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); if (items.length) mark((active - 1 + items.length) % items.length); }
        else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
      });
      dialog.addEventListener('click', e => { if (e.target === dialog) close(); });
    }
    returnTo = document.activeElement; input.value = ''; active = 0;
    dialog.showModal(); render(); input.focus();
  }

  window.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (dialog?.open) close(); else open();
    }
  }, true);
})();
