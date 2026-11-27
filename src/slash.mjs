// Built-in "/" commands for OPPY: catalog, parsing, help text and suggestions.
// Execution is wired elsewhere; this module only describes and parses commands.

// kind: 'client' (handled by the UI), 'server' (handled by the engine),
// 'prompt' (turned into an instruction sent to the model).
export const BUILTINS = [
  { name: 'help', description: 'Afficher les commandes et raccourcis', hint: '', modes: ['chat', 'work'], kind: 'client' },
  { name: 'clear', description: 'Nouvelle conversation', hint: '', modes: ['chat', 'work'], kind: 'client' },
  { name: 'compact', description: "Résumer l'ancienne partie de la conversation", hint: '', modes: ['chat', 'work'], kind: 'server' },
  { name: 'init', description: 'Créer ou compléter AGENTS.md du projet', hint: '', modes: ['work'], kind: 'prompt' },
  { name: 'status', description: 'Modèle, contexte, dossier, modes', hint: '', modes: ['chat', 'work'], kind: 'server' },
  { name: 'diff', description: 'Voir les changements git du projet', hint: '', modes: ['work'], kind: 'server' },
  { name: 'rename', description: 'Renommer la conversation', hint: '<titre>', modes: ['chat', 'work'], kind: 'client' },
  { name: 'export', description: 'Exporter la conversation en Markdown', hint: '', modes: ['chat', 'work'], kind: 'client' },
  { name: 'plan', description: 'Passer en mode plan (lecture seule)', hint: '', modes: ['work'], kind: 'server' },
  { name: 'auto', description: 'Passer en mode auto (sans demander)', hint: '', modes: ['work'], kind: 'server' },
  { name: 'ask', description: 'Revenir au mode qui demande', hint: '', modes: ['work'], kind: 'server' },
  { name: 'undo', description: 'Annuler toutes les modifications de fichiers de cette conversation', hint: '', modes: ['work'], kind: 'server' },
  { name: 'resume', description: 'Reprendre le travail interrompu', hint: '', modes: ['chat', 'work'], kind: 'server' },
  { name: 'copy', description: 'Copier la dernière réponse', hint: '', modes: ['chat', 'work'], kind: 'client' },
  { name: 'memory', description: 'Ouvrir AGENTS.md du projet', hint: '', modes: ['work'], kind: 'client' },
  { name: 'defi', description: 'Poursuivre un objectif seule jusqu’à réussite (sans lien : où en sont les défis)', hint: '<objectif> [juge: commande]', modes: ['chat', 'work'], kind: 'server' },
  { name: 'goal', description: 'Comme /defi : un objectif poursuivi jusqu’à réussite', hint: '<objectif> [juge: commande]', modes: ['chat', 'work'], kind: 'server' },
];

// French prompt sent to the model for /init.
export const INIT_PROMPT = [
  "Explore le projet pour créer ou compléter AGENTS.md à la racine.",
  "Commence par list_files pour voir la structure des dossiers.",
  "Lis le README, puis les manifestes (package.json, pyproject.toml, etc.) pour les commandes.",
  "Ne devine rien : appuie-toi uniquement sur ce que tu as lu.",
  "Ensuite écris le fichier avec write_file. Le contenu doit couvrir :",
  "- les commandes de build, de test et de lancement ;",
  "- la structure du projet ;",
  "- les conventions de code observées ;",
  "- les pièges connus.",
  "Reste concis : moins de 60 lignes.",
  "Si AGENTS.md existe déjà, complète-le sans effacer ce que l'utilisateur a écrit.",
].join("\n");

const SHORTCUTS = [
  'Entrée : envoyer',
  'Maj+Entrée : nouvelle ligne',
  'Maj+Tab : changer de mode de permission',
  'Échap : arrêter',
  '↑ dans un champ vide : reprendre le dernier message',
  'Ctrl+↑ / Ctrl+↓ : historique des messages',
  '@ : mentionner un fichier',
  '! devant une commande : l\'exécuter directement',
  '# devant une phrase : la noter dans AGENTS.md',
  '/ : commandes',
  '? : cette aide (hors saisie)',
];

// Parse a line as a built-in command for the given mode ('chat' or 'work').
// Returns { name, args, command } or null.
export function parseBuiltin(text, mode) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t.startsWith('/') || t.includes('\n')) return null;
  const match = /^\/(\S+)\s*([\s\S]*)$/.exec(t);
  if (!match) return null;
  const key = match[1].toLowerCase();
  const command = BUILTINS.find(
    (c) => c.name === key && c.modes.includes(mode),
  );
  if (!command) return null;
  return { name: command.name, args: match[2].trim(), command };
}

// Markdown help text for the given mode, with optional custom commands.
export function helpText({ mode, custom = [] } = {}) {
  const lines = ['**Commandes**', ''];
  for (const c of BUILTINS.filter((b) => b.modes.includes(mode))) {
    const label = c.hint ? `/${c.name} ${c.hint}` : `/${c.name}`;
    lines.push(`- \`${label}\` : ${c.description}`);
  }
  if (custom.length > 0) {
    lines.push('', '**Tes commandes**', '');
    for (const c of custom) {
      lines.push(`- \`/${c.name}\` : ${c.description}`);
    }
  }
  lines.push('', '**Raccourcis**', '');
  for (const s of SHORTCUTS) lines.push(`- ${s}`);
  return lines.join('\n');
}

// Commands whose name starts with prefix (without the "/"), built-ins first, max 8.
export function suggest(prefix, { mode, custom = [] } = {}) {
  const p = String(prefix ?? '').replace(/^\//, '').toLowerCase();
  const builtins = BUILTINS
    .filter((c) => c.modes.includes(mode) && c.name.startsWith(p))
    .map((c) => ({ name: c.name, description: c.description, hint: c.hint, builtin: true }));
  const personal = custom
    .filter((c) => c.name.toLowerCase().startsWith(p))
    .map((c) => ({ name: c.name, description: c.description, hint: '', builtin: false }));
  return [...builtins, ...personal].slice(0, 8);
}
