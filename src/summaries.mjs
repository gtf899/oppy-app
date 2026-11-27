// Pure helpers: conversation titles, turn timing, token counts, /status text.
// User-facing strings are in French.

const TITLE_SYSTEM = "Donne un titre de 3 à 7 mots à cette conversation, dans la langue de l'utilisateur, sans guillemets, sans point final, sans préfixe. Réponds uniquement par le titre.";

const MODES = { discussion: 'Discussion', chat: 'Discussion', travail: 'Travail', work: 'Travail' };
const PERMISSIONS = { ask: "Demande l'accord", plan: 'Plan (lecture seule)', auto: 'Auto (sans demander)' };

const known = (n) => Number.isFinite(n) && n > 0;
const truncate = (s, n) => (s.length > n ? s.slice(0, n) : s);
const textOf = (m) => (typeof m?.content === 'string' ? m.content.trim() : '');
const pad2 = (n) => String(n).padStart(2, '0');

// Messages asking the model for a short title, or null without a user message.
export function titleMessages(session) {
  const list = (session?.messages || []).filter((m) => m && m.role !== 'tool' && !m.synthetic);
  const userIndex = list.findIndex((m) => m.role === 'user' && textOf(m));
  if (userIndex < 0) return null;

  let content = `Message : ${truncate(textOf(list[userIndex]), 600)}`;
  const reply = list.slice(userIndex + 1).find((m) => m.role === 'assistant' && textOf(m));
  if (reply) content += `\nRéponse : ${truncate(textOf(reply), 400)}`;

  return [
    { role: 'system', content: TITLE_SYSTEM },
    { role: 'user', content },
  ];
}

// Cleans a model answer into a short one-line title.
export function cleanTitle(text, fallback = '') {
  const visible = String(text ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '');
  let t = visible.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';

  // Bullets, headings, and "Titre :" / "Title:" prefixes.
  for (let i = 0; i < 3; i++) {
    t = t.replace(/^(?:[#>*•-]+\s*|(?:titre|title)(?:\s*:\s*|\s+(?=[«"“])))/i, '');
  }

  // Quotes, emphasis marks and final punctuation.
  const edge = /^[\s"'«»“”‘’`*_]+|[\s"'«»“”‘’`*_]+$/g;
  for (let i = 0; i < 2; i++) {
    t = t.replace(edge, '').replace(/[.:!]+$/, '');
  }
  t = t.replace(/\s+/g, ' ').trim();

  if (t.length > 60) {
    let cut = t.slice(0, 60);
    const space = cut.lastIndexOf(' ');
    if (space >= 30) cut = cut.slice(0, space);
    t = cut.replace(/[\s,;:.!?\-–—]+$/, '');
  }

  return t.length < 3 ? fallback : t;
}

// "850 ms", "12 s", "1 min 05 s", "1 h 02 min".
export function formatDuration(ms) {
  const total = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const rounded = Math.round(total);
  if (rounded < 1000) return `${rounded} ms`;

  const s = Math.round(total / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${pad2(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${pad2(Math.floor((s % 3600) / 60))} min`;
}

// 953 -> "953", 12400 -> "12,4k", 128000 -> "128k".
export function formatTokens(n) {
  const v = Number.isFinite(n) && n > 0 ? n : 0;
  const r = Math.round(v);
  if (r < 1000) return String(r);
  if (v < 100000) {
    const k = (Math.round(v / 100) / 10).toFixed(1).replace(/\.0$/, '');
    return `${k.replace('.', ',')}k`;
  }
  return `${Math.round(v / 1000)}k`;
}

// Short line for a finished turn, e.g. "Terminé en 19 s · 540 tokens · 28 t/s · 3 étapes".
export function turnSummary({ ms, completionTokens, promptTokens, steps } = {}) {
  const hasMs = known(ms);
  const tokens = known(promptTokens) ? promptTokens : completionTokens;
  const tps = known(completionTokens) && hasMs ? Math.round(completionTokens / (ms / 1000)) : 0;

  const parts = [];
  if (known(tokens)) parts.push(`${formatTokens(tokens)} tokens`);
  if (tps > 0) parts.push(`${tps} t/s`);
  if (known(steps)) parts.push(steps === 1 ? '1 étape' : `${Math.round(steps)} étapes`);

  if (!hasMs && parts.length === 0) return 'Terminé.';
  const head = hasMs ? `Terminé en ${formatDuration(ms)}` : 'Terminé';
  return [head, ...parts].join(' · ');
}

// Markdown lines for the /status command; unknown fields are omitted.
export function statusText(info = {}) {
  const {
    assistant, model, windowTokens, usedTokens, folder, mode,
    permission, branch, dirty, jobs, queued,
  } = info;
  const lines = [];

  if (typeof assistant === 'string' && assistant) lines.push(`- **Assistant** : ${assistant}`);
  if (model) lines.push(`- **Modèle** : ${model}`);
  if (known(windowTokens) && Number.isFinite(usedTokens) && usedTokens >= 0) {
    const pct = Math.round((usedTokens / windowTokens) * 100);
    lines.push(`- **Contexte** : ${formatTokens(usedTokens)} / ${formatTokens(windowTokens)} (${pct} %)`);
  }
  const modeLabel = MODES[String(mode ?? '').toLowerCase()];
  if (modeLabel) lines.push(`- **Mode** : ${modeLabel}`);
  const permLabel = PERMISSIONS[String(permission ?? '').toLowerCase()];
  if (permLabel) lines.push(`- **Permission** : ${permLabel}`);
  if (folder) lines.push(`- **Dossier** : ${folder}`);
  if (branch) {
    const changed = known(dirty)
      ? ` (${dirty} ${dirty === 1 ? 'fichier modifié' : 'fichiers modifiés'})`
      : '';
    lines.push(`- **Branche** : ${branch}${changed}`);
  }
  if (known(jobs)) lines.push(`- **Processus** : ${jobs} processus en arrière-plan`);
  if (known(queued)) lines.push(`- **File** : ${queued} ${queued === 1 ? 'message en file' : 'messages en file'}`);

  return lines.length ? lines.join('\n') : 'Aucune information disponible.';
}
