// Keyboard shortcuts: the help table, key matching and permission mode cycling.

export const SHORTCUTS = Object.freeze([
  { keys: 'Entrée', label: 'Envoyer le message', group: 'Saisie' },
  { keys: 'Maj+Entrée', label: 'Nouvelle ligne', group: 'Saisie' },
  { keys: 'Maj+Tab', label: 'Changer de mode de permission', group: 'Saisie' },
  { keys: 'Échap', label: 'Annuler ou fermer', group: 'Saisie' },
  { keys: '↑', label: 'Reprendre les messages en attente, sinon rappeler le dernier message', group: 'Saisie' },
  { keys: 'Alt+Entrée', label: 'Attendre la fin du travail avant d’envoyer', group: 'Saisie' },
  { keys: 'Ctrl+↑ / Ctrl+↓', label: 'Message précédent ou suivant', group: 'Saisie' },
  { keys: '@', label: 'Mentionner un fichier', group: 'Saisie' },
  { keys: '!', label: 'Lancer une commande shell', group: 'Saisie' },
  { keys: '#', label: 'Ajouter une note à la mémoire', group: 'Saisie' },
  { keys: '/', label: 'Commandes (/)', group: 'Saisie' },
  { keys: 'N', label: 'Nouvelle conversation', group: 'Navigation' },
  { keys: 'Ctrl+K', label: 'Palette de commandes : actions et conversations', group: 'Navigation' },
  { keys: '/', label: 'Aller à la saisie', group: 'Navigation' },
  { keys: '?', label: 'Afficher cette aide', group: 'Navigation' },
  { keys: 'Ctrl+,', label: 'Ouvrir les réglages', group: 'Navigation' },
  { keys: 'Ctrl+F', label: 'Chercher un réglage, dans les Réglages', group: 'Navigation' },
  { keys: 'J / K', label: 'Session suivante ou précédente', group: 'Navigation' },
  { keys: '1 / 2', label: 'Discuter ou Travailler', group: 'Navigation' },
  { keys: 'Alt+1 / Alt+2 / Alt+3', label: 'Aller aux sessions, à la saisie ou à l’activité', group: 'Navigation' },
  { keys: 'Ctrl+Maj+C', label: 'Copier la dernière réponse', group: 'Conversation' },
  { keys: 'Ctrl+Maj+E', label: 'Exporter la conversation', group: 'Conversation' },
  { keys: 'O', label: 'Autoriser la commande en attente', group: 'Conversation' },
  { keys: 'R', label: 'Refuser la commande en attente', group: 'Conversation' },
]);

const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isField(target) {
  if (!target) return false;
  return FIELD_TAGS.has(String(target.tagName || '').toUpperCase()) || !!target.isContentEditable;
}

// Returns the action name for a keydown event, or null.
export function matchShortcut(event, context = {}) {
  const e = event || {};
  const key = String(e.key || '');
  const lower = key.toLowerCase();
  if (e.altKey) return null;

  if (e.ctrlKey || e.metaKey) {
    if (lower === 'k' && !e.shiftKey) return 'search';
    if (key === ',' && !e.shiftKey) return 'settings';
    if (lower === 'c' && e.shiftKey) return 'copy-last';
    if (lower === 'e' && e.shiftKey) return 'export';
    return null;
  }

  // Plain keys: only outside text fields.
  const inField = !!context.inField || isField(e.target);
  if (inField) return null;
  if (key === 'n' && !e.shiftKey) return 'new';
  if (key === '/') return 'focus';
  if (key === '?') return 'help';
  return null;
}

// Next permission mode, wrapping around. Unknown modes start at 'ask'.
export function cyclePermission(current, modes = ['ask', 'plan', 'auto']) {
  const i = modes.indexOf(current);
  if (i === -1) return 'ask';
  return modes[(i + 1) % modes.length];
}

// Réglages › Apparence › « Envoyer avec » : avec Ctrl+Entrée, Entrée passe à la ligne.
export function withSendKey(list, sendKey) {
  if (sendKey !== 'ctrl') return list;
  return list.map(s => s.label === 'Envoyer le message' ? { ...s, keys: 'Ctrl+Entrée' } : s.label === 'Nouvelle ligne' ? { ...s, keys: 'Entrée / Maj+Entrée' } : s);
}

// Help text in Markdown, grouped by SHORTCUTS group.
export function helpMarkdown(list = SHORTCUTS) {
  const groups = [...new Set(list.map(s => s.group))];
  const sections = groups.map(g => {
    const items = list.filter(s => s.group === g).map(s => `- \`${s.keys.toLowerCase()}\` : ${s.label}`);
    return [`### ${g}`, ...items].join('\n');
  });
  return sections.join('\n\n') + '\n';
}
