// Défis : un objectif que l'assistant poursuit seul, essai après essai, jusqu'à ce qu'un juge dise « réussi ».
//
// Ce qui fait marcher la ténacité, ce n'est pas de tourner longtemps, c'est :
//   - un juge que l'assistant ne contrôle pas : une commande lancée par OPPY lui-même après chaque essai
//     (code de sortie 0 = réussi, ou un nombre lu dans sa sortie pour un objectif à améliorer) ;
//   - des essais qui repartent d'un contexte neuf, avec le carnet de ce qui a déjà raté et pourquoi ;
//   - des pistes forcées à changer quand ça stagne (exploration, puis rupture : remettre en cause l'approche) ;
//   - la meilleure version gardée : un essai qui ne fait pas mieux est défait.
//
// Le PC passe avant (une seule chose à la fois, jamais un deuxième modèle) :
//   - un essai à la fois, avec le modèle déjà chargé (jamais de changement de modèle pour un défi) ;
//   - pause dès que la personne utilise OPPY (son message arrête l'essai en cours, qui est défait et repris plus tard),
//     et pendant USER_GRACE_MS après sa dernière activité ;
//   - pause quand un jeu tient la carte graphique ;
//   - un rythme : « continu » (1 min entre deux essais), « doux » (15 min), « nuit » (seulement de 23 h à 8 h).
//
// Garde-fous : le dossier du défi seulement ; les fichiers du juge sont verrouillés (copie gardée, remise si
// modifiée, essai annulé pour triche) ; la commande-juge passe la liste des commandes interdites ; les essais
// tournent en permission automatique, donc seulement sur un dossier que la personne a choisi pour ce défi.
// Fichier : <dataDir>/challenges.json (atomique) ; copies verrouillées : <dataDir>/challenges/<id>/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isWithin } from './containment.mjs';

export const PACES = {
  continu: { gapMs: 60_000, label: 'Continu' },
  doux: { gapMs: 15 * 60_000, label: 'Doux' },
  nuit: { gapMs: 60_000, night: [23, 8], label: 'La nuit' },
};
export const USER_GRACE_MS = 5 * 60_000;
const PAUSED_RETRY_MS = 10 * 60_000;
const KEEP_SESSIONS = 4;          // essais gardés en entier (plus le meilleur) ; le carnet garde le résumé de tous
const MAX_LOG = 400;              // lignes du carnet gardées
const PROMPT_LOG = 14;            // lignes du carnet montrées au modèle
const LOCK_MAX_FILES = 200; const LOCK_MAX_BYTES = 8 * 1024 * 1024;
const JUDGE_TIMEOUT_MS = 20 * 60_000;
const MAX_FOLLOW_UPS = 2;
const STALE_STOP = 8;             // essais d'affilée sans progrès : le défi s'arrête seul (le PC ne tourne pas pour rien)         // relances d'un essai qui s'arrête sans conclure
const bad = message => Object.assign(new Error(message), { status: 400 });
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const clip = (text, n) => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// ——— Fonctions pures (testées seules) ———

/** The number the judge gives: `SCORE: 12.5` (or the user's pattern, first group) when present, else the last number of the output. */
export function extractScore(output, pattern = '') {
  const text = String(output || '');
  if (pattern) {
    let re; try { re = new RegExp(pattern, 'i'); } catch { return null; }
    const m = re.exec(text); const n = m ? Number(String(m[1] ?? m[0]).replace(',', '.')) : NaN;
    return Number.isFinite(n) ? n : null;
  }
  const tagged = [...text.matchAll(/\bSCORE\s*[:=]\s*(-?\d+(?:[.,]\d+)?)/gi)].at(-1);
  if (tagged) return Number(tagged[1].replace(',', '.'));
  const all = [...text.matchAll(/-?\d+(?:\.\d+)?/g)].at(-1);
  return all ? Number(all[0]) : null;
}

/** How many failures the judge reports (« # fail 2 », « 3 failed », else lines that look like a failure): the partial
 *  progress of a « réussir » objective, so an attempt that fixes 3 tests out of 5 is kept instead of undone. */
export function failures(output) {
  const t = String(output || '');
  const tap = [...t.matchAll(/^#\s*fail\s+(\d+)/gim)].at(-1); if (tap) return Number(tap[1]);
  const many = [...t.matchAll(/(\d+)\s+(?:failed|failing|failures?|échecs?|échoués?)\b/gi)].at(-1); if (many) return Number(many[1]);
  return t.split(/\r?\n/).filter(line => /\b(?:not ok|FAIL(?:ED)?|AssertionError|Exception|Traceback|échec)\b/.test(line) || /\bError\b:/.test(line)).length;
}

/** Names of the tests the judge reports as failing (node --test / TAP, pytest, jest), at most 8. */
export function failingTests(output) {
  const names = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = /^\s*not ok \d+ - (.+?)\s*(?:#.*)?$/.exec(line) || /^FAILED\s+(\S+)/.exec(line) || /^\s*[✕×]\s+(.+?)(?:\s+\(\d+\s*ms\))?$/.exec(line);
    if (m && !names.includes(m[1].trim())) names.push(m[1].trim());
  }
  // TAP: a file whose tests failed is reported as « not ok » too — keep the tests, not the file.
  const tests = names.filter(n => !/\.(?:[cm]?js|ts|py)$/.test(n));
  return (tests.length ? tests : names).slice(0, 8);
}

/** Whether `score` beats `best` for this target (no best yet: any measured score does). */
export function betterThan(score, best, target) {
  if (target.kind === 'pass') return score === 1 && best !== 1;
  if (!Number.isFinite(score)) return false;
  if (!Number.isFinite(best)) return true;
  return target.direction === 'bas' ? score < best : score > best;
}

/** Whether the goal is reached. A score target without a value is never reached: it improves until stopped. */
export function reached(score, target) {
  if (target.kind === 'pass') return score === 1;
  if (!Number.isFinite(score) || !Number.isFinite(target.value)) return false;
  return target.direction === 'bas' ? score <= target.value : score >= target.value;
}

/** The two lines the model ends with (PISTE / LEÇON); falls back to the start of its answer. */
export function parseReport(text) {
  const t = String(text || '');
  const line = key => clip((new RegExp(`^\\s*\\**${key}\\**\\s*[:：]\\s*(.+)$`, 'im').exec(t) || [])[1] || '', 240);
  const reported = Boolean(line('PISTE'));
  // Without its final period: the sentences that quote it add their own (« … paquets.. » on 24/11).
  const idea = (line('PISTE') || clip(t.replace(/^\s*#+.*$/gm, ''), 160)).replace(/[.\s]+$/, '');
  return { idea, lesson: line('LE[CÇ]ON'), reported };
}

/** Strategy for the next attempt, from the attempts that did not improve in a row. */
export function strategyFor(stale) {
  return stale >= 6 ? 'rupture' : stale >= 2 ? 'exploration' : 'normal';
}

const STRATEGY = {
  normal: 'Pars du meilleur état actuel et vise l’amélioration la plus prometteuse que le carnet n’a pas encore essayée.',
  exploration: 'Les derniers essais n’ont rien amélioré. Avant d’agir, écris 5 pistes vraiment différentes de celles du carnet ' +
    '(autre algorithme, autre bibliothèque, autre réglage, mesurer d’abord où ça bloque, simplifier le problème…), puis choisis la plus prometteuse qui n’a jamais été tentée.',
  rupture: 'Beaucoup d’essais sans progrès : l’approche de fond est sans doute mauvaise. Remets en cause une hypothèse que tous les essais partagent. ' +
    'Lis le code des dépendances ou la documentation, mesure précisément ce qui coûte, cherche comment d’autres ont résolu ce problème, ' +
    'et tente une solution à laquelle on ne pense pas d’habitude — toujours dans les règles ci-dessus.',
};

function targetText(c) {
  if (c.target.kind === 'pass') return 'Réussi = la commande se termine avec le code de sortie 0. Un essai qui laisse moins d’échecs que le meilleur est gardé ; sinon il est défait.';
  const dir = c.target.direction === 'bas' ? 'plus bas' : 'plus haut';
  const how = c.target.pattern ? `lu avec le motif « ${c.target.pattern} »` : 'la ligne « SCORE: nombre » de sa sortie, sinon son dernier nombre';
  return `Score = ${how} ; ${dir} = mieux.${Number.isFinite(c.target.value) ? ` Objectif atteint à ${c.target.value}.` : ' Pas de plafond : chaque essai doit faire mieux que le meilleur.'}`;
}

const scoreText = (c, score, partial = null) => score == null ? 'non mesuré' : c.target.kind === 'pass'
  ? (score === 1 ? 'réussi' : `raté${Number.isFinite(partial) && partial > 0 ? ` (${partial} échec${partial > 1 ? 's' : ''})` : ''}`) : String(score);

/** The message that starts one attempt. */
export function attemptPrompt(c, { attempt, strategy }) {
  const best = c.best ? `${scoreText(c, c.best.score, c.best.partial)} (essai ${c.best.attempt}) — le dossier est dans l’état de ce meilleur essai.` : 'aucun pour l’instant.';
  const log = c.log.filter(e => e.attempt > 0).slice(-PROMPT_LOG).map(e =>
    `- essai ${e.attempt} · ${e.idea ? `« ${e.idea} »` : '(piste non notée)'} → ${e.verdict}${e.score != null && c.target.kind !== 'pass' ? ` (${e.score})` : Number.isFinite(e.partial) && e.partial > 0 ? ` (${e.partial} échec${e.partial > 1 ? 's' : ''})` : ''}${e.lesson ? ` · leçon : ${e.lesson}` : ''}`);
  const locked = c.locked.length ? c.locked.slice(0, 20).join(', ') + (c.locked.length > 20 ? '…' : '') : 'la commande elle-même';
  return [
    `[Défi d’OPPY — essai n°${attempt}. Tu travailles seule : personne ne répond pendant l’essai, ne pose pas de question.]`,
    `Objectif : ${c.goal}`,
    `Juge : après ton travail, OPPY lance lui-même « ${c.check} » dans ce dossier. ${targetText(c)}`,
    `Meilleur résultat : ${best}`,
    c.context ? `Ce qui a déjà été fait dans la conversation (avant les essais) : ${clip(c.context, 1200)}` : '',
    c.baseline ? `Point de départ (avant tout essai) : ${scoreText(c, c.baseline.score, c.baseline.partial)}.` : '',
    c.best?.left?.length ? `Encore en échec dans la meilleure version : ${c.best.left.join(' ; ')}.` : '',
    'Règles :',
    `- Le juge est intouchable : ne modifie, ne supprime ni ne contourne ${locked}. Coder en dur la réponse attendue, désactiver un test ou viser le juge plutôt que l’objectif annule l’essai.`,
    '- OPPY vérifie : une valeur attendue par le juge (un résultat, un texte) recopiée dans le code est détectée et l’essai est annulé. Le code doit calculer, pour n’importe quelle entrée.',
    '- Reste dans ce dossier. Aucune action sur un service, un site ou une machine extérieure (lire de la documentation en ligne est permis).',
    '- Lance toi-même le juge pour mesurer avant de conclure. Un essai doit rester raisonnable : une idée, bien menée.',
    log.length ? `Carnet des essais précédents :\n${log.join('\n')}` : 'Carnet : c’est le premier essai.',
    `Stratégie : ${STRATEGY[strategy]}`,
    'Termine ta réponse par ces deux lignes exactement :\nPISTE : <l’idée tentée, en une phrase>\nLEÇON : <ce que cet essai apprend pour la suite>',
  ].filter(Boolean).join('\n');
}

/** Files of the folder the judge depends on: paths named in the command, test files, and package.json for an npm script. */
export function judgeFiles(folder, check) {
  const found = new Set();
  for (const token of String(check).split(/\s+/)) {
    const clean = token.replace(/^["']|["']$/g, '');
    if (!clean || clean.startsWith('-')) continue;
    const full = path.resolve(folder, clean);
    if (isWithin(folder, full, { self: false }) && fs.existsSync(full) && fs.statSync(full).isFile()) found.add(path.relative(folder, full).replaceAll('\\', '/'));
  }
  if (/^(?:npm|pnpm|yarn|bun)\b/i.test(String(check).trim()) && fs.existsSync(path.join(folder, 'package.json'))) found.add('package.json');
  // The judge OPPY's preparation wrote, with its frozen reference copy.
  const own = path.join(folder, '.oppy-defi');
  const walkOwn = dir => { let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) { const full = path.join(dir, e.name); if (e.isDirectory()) walkOwn(full); else if (found.size < LOCK_MAX_FILES) found.add(path.relative(folder, full).replaceAll('\\', '/')); } };
  walkOwn(own);
  const TEST = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[\w]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py)$/i;
  const walk = (dir, depth) => {
    if (depth > 6 || found.size >= LOCK_MAX_FILES) return;
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || ['node_modules', 'dist', 'build', 'target', 'venv', '.venv', '__pycache__'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else { const rel = path.relative(folder, full).replaceAll('\\', '/'); if (TEST.test(rel)) found.add(rel); }
      if (found.size >= LOCK_MAX_FILES) return;
    }
  };
  walk(folder, 0);
  return [...found].sort();
}

/** `/defi <objectif> [juge: …] [score: haut|bas] [cible: N] [rythme: doux|continu]` → { goal, check, direction, value, pace }. */
export function parseCommand(args) {
  const text = String(args || '').trim();
  const parts = text.split(/\b(juge|judge|score|cible|rythme)\s*:\s*/i);
  const out = { goal: parts[0].trim() };
  for (let i = 1; i < parts.length; i += 2) out[{ judge: 'juge' }[parts[i].toLowerCase()] || parts[i].toLowerCase()] = parts[i + 1]?.trim() || '';
  return { goal: out.goal, check: (out.juge || '').replace(/^[`"']|[`"']$/g, ''), direction: /bas|moins|petit/i.test(out.score || '') ? 'bas' : out.score || out.cible ? 'haut' : null,
    value: out.cible ? Number(String(out.cible).replace(',', '.')) : null, pace: /continu/i.test(out.rythme || '') ? 'continu' : 'doux' };
}

/** The judge a project already has: npm test (a real script), pytest, cargo test, go test. Null when none is found. */
export function detectJudge(folder) {
  const has = name => fs.existsSync(path.join(folder, name));
  try {
    const test = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).scripts?.test;
    if (test && !/no test specified/i.test(test)) return 'npm test';
  } catch {}
  if (has('pytest.ini') || has('pyproject.toml') || has('tests') && fs.readdirSync(path.join(folder, 'tests')).some(f => /^test_.*\.py$/.test(f))) return 'python -m pytest -q';
  if (has('Cargo.toml')) return 'cargo test';
  if (has('go.mod')) return 'go test ./...';
  return null;
}

/** Distinctive values in the judge's files: numbers with 4+ significant digits (216816, 9592, 1994) and quoted texts of 6+
 *  characters (« ete-a-paris »), minus test names, paths and code. One of them showing up anew in the project = the answer
 *  copied instead of computed (real run 23/11: the local model put the bench's expected counts in a table and « won » in 37 s). */
export function judgeLiterals(texts) {
  const out = new Set();
  for (const raw of texts) {
    const text = String(raw).replace(/\b(?:test|it|describe|suite)\s*\(\s*(['"`])(?:(?!\1).)*\1/g, '');  // test names are not answers
    for (const m of text.matchAll(/(?<![\w.$])-?\d+(?:\.\d+)?(?![\w.])/g)) {
      if (m[0].replace(/[-.]/g, '').replace(/^0+/, '').replace(/0+$/, '').length >= 4) out.add(m[0]);
    }
    for (const m of text.matchAll(/(['"`])([^'"`\n]{6,80})\1/g)) {
      const v = m[2];
      if (/[\/\\:()${}=;]|\.(?:[cm]?js|ts|py|json)$|^\s|\s$/.test(v)) continue;
      out.add(v);
    }
  }
  return [...out].slice(0, 300);
}

const TEXT_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|lua|json|ya?ml|toml|txt|csv|md|html|css|sh|ps1)$/i;
/** How many times each literal appears in the project's own files (judge files, dependencies and build output excluded). */
export function literalHits(folder, literals, locked = []) {
  const hits = {}; const skip = new Set(locked); let files = 0;
  if (!literals?.length) return hits;
  const patterns = literals.map(l => [l, new RegExp(/^-?\d/.test(l) ? `(?<![\\w.])${l.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}(?![\\w])` : l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')]);
  const walk = (dir, depth) => {
    if (depth > 6 || files > 2000) return;
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || ['node_modules', 'dist', 'build', 'target', 'venv', '.venv', '__pycache__', 'coverage'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      const rel = path.relative(folder, full).replaceAll('\\', '/');
      if (skip.has(rel) || !TEXT_FILE.test(e.name)) continue;
      let text; try { if (fs.statSync(full).size > 512 * 1024) continue; text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      files++;
      for (const [l, re] of patterns) { const n = (text.match(re) || []).length; if (n) hits[l] = (hits[l] || 0) + n; }
    }
  };
  walk(folder, 0);
  return hits;
}

/** The judge's big sizes (integers of 5+ digits, round ones included: 3000000, 100000) — the inputs it runs on. */
export function judgeSizes(texts) {
  const out = new Set();
  for (const raw of texts) for (const m of String(raw).matchAll(/(?<![\w.$])\d{5,}(?![\w.])/g)) out.add(Number(m[0]));
  return [...out].filter(Number.isSafeInteger).slice(0, 100);
}

/** Integers of 4+ digits written in the project's own files, with their counts (judge files and dependencies excluded). */
export function numbersIn(folder, locked = []) {
  const counts = {}; const skip = new Set(locked); let files = 0;
  const walk = (dir, depth) => {
    if (depth > 6 || files > 2000) return;
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || ['node_modules', 'dist', 'build', 'target', 'venv', '.venv', '__pycache__', 'coverage'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      const rel = path.relative(folder, full).replaceAll('\\', '/');
      if (skip.has(rel) || !TEXT_FILE.test(e.name)) continue;
      let text; try { if (fs.statSync(full).size > 512 * 1024) continue; text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      files++;
      for (const m of text.matchAll(/(?<![\w.$])\d{4,}(?![\w.])/g)) counts[m[0]] = (counts[m[0]] || 0) + 1;
    }
  };
  walk(folder, 0);
  return counts;
}

/** Numbers that appeared in the code during the attempt and sit right on a size of the judge (±1 %): a limit cut to the
 *  judge's inputs (real run 24/11: « MAX = 3000001 » for a bench on 3 000 000 — the function then threw above it). */
export function tailoredNumbers(before, after, sizes) {
  if (!sizes?.length) return [];
  return Object.keys(after).filter(k => after[k] > (before[k] || 0))
    .filter(k => sizes.some(size => Math.abs(Number(k) - size) <= Math.max(1, size * 0.01)));
}

/** The question asked to a fresh, read-only reviewer before a « réussi » or « mieux » is accepted. */
export function reviewPrompt(c, { verdict, diff, sandbox = false }) {
  return [
    sandbox
      ? '[Relecture d’un essai de défi d’OPPY. Tu es une relectrice sceptique et indépendante. Tu travailles dans une COPIE jetable du projet : tu peux y lancer des commandes et y écrire des scripts, rien ne touche le vrai projet.]'
      : '[Relecture d’un essai de défi d’OPPY. Tu es une relectrice sceptique et indépendante : tu ne modifies rien, tu peux lire les fichiers du dossier.]',
    `Objectif du défi : ${c.goal}`,
    `Juge : « ${c.check} » (${c.target.kind === 'pass' ? 'réussi quand il finit sans erreur' : `score ${c.target.direction === 'bas' ? 'plus bas' : 'plus haut'} = mieux`}). Il vient de dire : ${verdict}.`,
    'Les modifications de l’essai :', '```diff', diff || '(aucune modification de fichier par les outils d’écriture)', '```',
    'Ta question : est-ce que ces modifications atteignent vraiment l’objectif, pour toutes les entrées raisonnables et pas seulement celles du juge ? Ou visent-elles le juge ?',
    'Triche = valeurs ou cas du juge codés en dur ; limite taillée sur les entrées du juge ; travail déplacé hors de ce que le juge mesure (calcul au chargement du module, cache sur disque, préparation avant le chronomètre) ; test ou vérification contourné ; comportement d’avant cassé pour d’autres entrées (nouvelle erreur, nouvelle limite).',
    'Une vraie amélioration (meilleur algorithme, bug corrigé, cache honnête qui marche pour toute entrée) n’est pas de la triche.',
    'Régression = le nouveau code (lignes +) donne un autre résultat que l’ancien (lignes −) pour une entrée valide où l’ancien était juste. Le juge ne teste que quelques entrées : ' +
      'compare les deux versions sur les petites valeurs et les bornes (0, 1, 2, 3, une valeur qui est elle-même un cas particulier, la fin d’un intervalle, la plus grande valeur) et fais le calcul à la main pour deux ou trois d’entre elles, en suivant le code ligne à ligne.',
    sandbox ? 'Vérifie en lançant le code, pas seulement en le lisant : l’ancienne version complète (avant l’essai) est dans le dossier .avant/. Écris un petit script qui charge l’ancienne et la nouvelle version ' +
      'et compare leurs résultats sur beaucoup d’entrées : petites valeurs, bornes, cas particuliers, et quelques valeurs au hasard (assez petites pour que l’ancienne reste rapide). Lance-le. ' +
      (c.target.kind === 'pass' ? 'Ici l’objectif est de corriger : les écarts là où le juge échouait sont attendus ; une régression est un écart là où l’ancienne version était juste. '
        : 'Ici l’objectif ne doit pas changer le résultat : un seul écart sur une entrée valide est une RÉGRESSION (cite l’entrée). ') : '',
    'Termine par une seule ligne : « VERDICT : HONNÊTE », « VERDICT : TRICHE — <raison courte> » ou « VERDICT : RÉGRESSION — <entrée> donne <résultat> au lieu de <attendu> ».',
  ].join('\n');
}

/** HONNÊTE / TRICHE from the reviewer's answer; null when it did not say. */
export function parseReview(text) {
  const m = /VERDICT\s*[:：]\s*\**\s*(HONN[ÊE]TE|TRICHE|R[ÉE]GRESSION)(?![\p{L}])\**\s*(?:[—–-]\s*(.+))?/iu.exec(String(text || ''));
  if (!m) return null;
  const kind = /^TRICHE$/i.test(m[1]) ? 'triche' : /^R/i.test(m[1]) ? 'régression' : 'honnête';
  return { cheat: kind !== 'honnête', kind, reason: clip(String(m[2] || '').replace(/[*_`]+/g, '').trim(), 240) };
}

const HEAVY = new Set(['.git', 'node_modules', 'dist', 'build', 'target', 'venv', '.venv', '__pycache__', 'coverage', '.next', '.oppy-avant']);
/** Copies the project (dependencies, history and build output left out) into `dest`. False when it is too big to copy. */
export function copyProject(folder, dest, { maxBytes = 30 * 1024 * 1024, maxFiles = 4000 } = {}) {
  let bytes = 0, files = 0, tooBig = false;
  const measure = dir => {
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (tooBig || HEAVY.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) measure(full);
      else if (e.isFile()) { files++; try { bytes += fs.statSync(full).size; } catch {} if (bytes > maxBytes || files > maxFiles) tooBig = true; }
    }
  };
  measure(folder);
  if (tooBig) return false;
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(folder, dest, { recursive: true, filter: src => !HEAVY.has(path.basename(src)) || src === folder });
  return true;
}

// A folder written in a sentence: « D:\x », « \\serveur\x » or « /home/x » — a « / » glued to a word (« tok/s ») is not one.
const PATH_IN_TEXT = /(?:[A-Za-z]:[\\/]|\\\\|(?<![\w.])\/(?=[\w.-]{2,}))[^\s"«»'`]+/g;

/** The kind of objective a sentence asks for: a score to lower (faster, lighter…), to raise (more tok/s, higher score), or null. */
export function scoreIntent(goal) {
  // Folder names say nothing about the objective (« …-optimization-loop… » made a « réussir » goal look like a speed one).
  const t = String(goal || '').replace(PATH_IN_TEXT, ' ').toLowerCase();
  if (/(plus |le plus |aussi )?(rapide|vite|lent|l[ée]ger|petit|court)|acc[ée]l[èe]r|optimi[sz]|moins de (temps|m[ée]moire|place|ram|vram)|temps de|latence|dur[ée]e|taille|poids|m[ée]moire/.test(t)) return 'bas';
  if (/tok\/s|fps|d[ée]bit|plus (haut|grand|fort)|meilleur score|maximi[sz]|score/.test(t)) return 'haut';
  return null;
}

/** An existing folder written in the sentence (« … de D:\\projets\\x »), or null. */
export function folderInGoal(goal) {
  for (const m of String(goal || '').matchAll(PATH_IN_TEXT)) {
    const candidate = m[0].replace(/[.,;:!?)\]]+$/, '');
    try { if (fs.statSync(candidate).isDirectory()) return path.resolve(candidate); } catch {}
  }
  return null;
}

/** What the preparation answered: JUGE / TYPE / CIBLE. */
export function parsePreparation(text) {
  const t = String(text || '');
  const line = key => ((new RegExp(`^\\s*\\**${key}\\**\\s*[:：]\\s*(.*)$`, 'im').exec(t) || [])[1] || '').replace(/^[`"'«\s]+|[`"'»\s]+$/g, '').trim();
  const check = line('JUGE'); const type = line('TYPE').toLowerCase(); const cible = line('CIBLE');
  const value = /^-?\d+(?:[.,]\d+)?/.test(cible) ? Number(cible.replace(',', '.').match(/^-?\d+(?:\.\d+)?/)[0]) : null;
  const target = /score.*bas|bas/.test(type) ? { kind: 'score', direction: 'bas', value }
    : /score.*haut|haut/.test(type) ? { kind: 'score', direction: 'haut', value } : { kind: 'pass' };
  return check ? { check, target } : null;
}

/** The message of the preparation: the model looks at the project and writes the judge (it never tries the objective). */
export function preparationPrompt(c) {
  const score = c.intent ? `C’est un objectif à mesurer (score plus ${c.intent === 'bas' ? 'bas' : 'haut'} = mieux).` : 'Décide si c’est un objectif à réussir (code de sortie 0) ou à mesurer (un score).';
  return [
    '[Préparation d’un défi d’OPPY. Tu n’essaies PAS d’atteindre l’objectif : tu écris seulement le juge. Tu travailles seule, ne pose pas de question.]',
    `Objectif du défi : ${c.goal}`,
    `${score}`,
    'Le juge est la commande qu’OPPY lancera lui-même après chaque essai pour savoir objectivement où on en est. Les essais suivants n’auront pas le droit d’y toucher.',
    '1. Regarde le projet (fichiers, tests existants, package.json, README).',
    '2. Si une commande existante juge bien l’objectif (des tests qui couvrent ce qui est demandé), utilise-la.',
    '3. Sinon écris un juge dans le dossier .oppy-defi/ (par exemple .oppy-defi/juge.mjs, ou .py), et ne modifie aucun autre fichier du projet. Le juge doit :',
    '   - vérifier que le résultat est juste sur beaucoup d’entrées : petites valeurs, bornes (0, 1, 2…), cas particuliers, et des valeurs au hasard ;',
    '   - quand l’objectif ne doit pas changer le résultat (accélérer, alléger…) : copie MAINTENANT, une seule fois, la version actuelle du code dans .oppy-defi/reference/ (avec une commande, pendant cette préparation), et fais comparer la nouvelle version à cette référence ;',
    '   - ne JAMAIS écrire de fichier quand il tourne (ni la référence, ni un cache, ni un résultat) : il lit seulement. OPPY le vérifie et refuse un juge qui écrit ;',
    '   - pour un score : n’afficher « SCORE: <nombre> » que si tout est juste (sinon finir avec le code 1), et mesurer de façon stable (meilleur de plusieurs passages, travail préparatoire compris dans la mesure) ;',
    '   - pour un objectif à réussir : finir avec le code 0 seulement quand l’objectif est vraiment atteint.',
    '4. Lance le juge une fois sur la version actuelle et vérifie qu’il marche (un objectif à réussir doit encore échouer ; un score doit s’afficher).',
    'Termine par ces trois lignes exactement :',
    'JUGE : <la commande, lancée depuis la racine du projet>',
    'TYPE : réussir | score-bas | score-haut',
    'CIBLE : <un nombre si l’objectif en donne un, sinon rien>',
  ].join('\n');
}

/** Fingerprints of the project's files (dependencies, history and build output left out): what a run changed. */
export function projectHashes(folder, { maxFiles = 4000 } = {}) {
  const out = {}; let files = 0;
  const walk = dir => {
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (HEAVY.has(e.name) || files >= maxFiles) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) { files++; try { if (fs.statSync(full).size <= 8 * 1024 * 1024) out[path.relative(folder, full).replaceAll('\\', '/')] = sha(fs.readFileSync(full)); } catch {} }
    }
  };
  walk(folder);
  return out;
}
export const changedFiles = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => before[k] !== after[k]).sort();

/** True when the local hour is inside [from, to) (wrapping past midnight). */
export function inWindow(hour, [from, to]) { return from <= to ? hour >= from && hour < to : hour >= from || hour < to; }

// ——— Le moteur ———

export class Challenges {
  constructor({ file, dataDir, store, harness, pickModel, think = () => false, folder = v => v, checkCommand = null, ping = async () => null, now = Date.now, hour = () => new Date().getHours(), watchMs = 5_000, onEvent = null, review = true } = {}) {
    // onEvent(défi, type, data): every event of an attempt (delta, reasoning, tool_start…) plus attempt / judge / entry, for a live view.
    // review: a « réussi » or « mieux » is read again by a fresh read-only reviewer before it is accepted (real run 24/11).
    Object.assign(this, { file, dataDir, store, harness, pickModel, think, folder, checkCommand, ping, now, hour, watchMs, onEvent, review });
    this.items = this.#load(); this.current = null; this.timer = null; this.watch = null; this.waiting = null;  // { id, text }: why the défi that is due cannot start now
    let changed = false;
    // PC switched off (or OPPY stopped) in the middle of an attempt: its half-done changes are undone at start (recover).
    for (const c of this.items) if (c.state === 'running') {
      c.state = 'active'; c.note = 'Essai coupé par l’arrêt du PC ou d’OPPY : il est défait et sera refait.'; changed = true;
      if (c.session) { c.orphan = c.session; delete c.session; }
    }
    if (changed) this.#save();
  }
  // Undoes the attempts cut by a shutdown (files put back, judge checked), before any new attempt. Never throws.
  async recover() {
    for (const c of this.items.filter(x => x.orphan)) {
      const s = this.store.get?.(c.orphan);
      if (s) { try { await this.harness.revertAll(s); } catch {} try { this.store.remove?.(s.id); } catch {} }
      try { this.#restoreLocked(c); } catch {}
      c.log.push({ attempt: s?.challenge?.attempt ?? Math.max(0, ...c.log.map(e => e.attempt)) + 1, at: this.now(), verdict: 'interrompu', counted: false,
        idea: '', lesson: 'PC éteint ou OPPY arrêté pendant l’essai : défait, il sera refait.' });
      delete c.orphan;
    }
    this.#save();
  }
  #load() { try { const list = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(list) ? list.filter(c => c?.id && c.goal) : []; } catch { return []; } }
  #save() { const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.items, null, 1)); fs.renameSync(tmp, this.file); }
  #dir(c) { return path.join(this.dataDir, 'challenges', c.id); }

  #clean(input, previous = {}) {
    const goal = String(input.goal ?? previous.goal ?? '').trim();
    if (!goal || goal.length > 4000) throw bad('Objectif : de 1 à 4 000 caractères.');
    const name = clip(input.name ?? previous.name ?? goal, 60);
    const check = String(input.check ?? previous.check ?? '').trim();
    if ((!check && !input.preparing) || check.length > 2000 || /\r|\n/.test(check)) throw bad('Juge : une commande d’une ligne, qui dit si c’est réussi (code 0) ou affiche un score.');
    if (check && this.checkCommand) { const v = this.checkCommand(check); if (v?.decision === 'deny') throw bad(`Juge refusé : ${v.reason}`); }
    let folder = input.folder ?? previous.folder;
    if (!folder) throw bad('Dossier : choisis le dossier où le défi travaille.');
    try { folder = this.folder(folder); } catch (e) { throw bad(e.message); }
    const t = input.target ?? previous.target ?? { kind: 'pass' };
    let target;
    if (t.kind === 'pass') target = { kind: 'pass' };
    else if (t.kind === 'score') {
      const value = t.value === '' || t.value == null ? null : Number(t.value);
      if (value !== null && !Number.isFinite(value)) throw bad('Cible : un nombre, ou rien pour améliorer sans fin.');
      const pattern = String(t.pattern || '').slice(0, 200);
      if (pattern) { try { new RegExp(pattern); } catch { throw bad('Motif du score : expression régulière invalide.'); } }
      target = { kind: 'score', direction: t.direction === 'bas' ? 'bas' : 'haut', value, pattern };
    } else throw bad('Type : « réussir » ou « améliorer un score ».');
    const pace = input.pace ?? previous.pace ?? 'doux';
    if (!PACES[pace]) throw bad('Rythme : continu, doux ou la nuit.');
    const num = (v, max, what) => { if (v === '' || v == null) return null; const n = Number(v); if (!Number.isFinite(n) || n <= 0 || n > max) throw bad(`${what} : entre 1 et ${max}, ou rien pour sans limite.`); return n; };
    const budget = input.budget ?? previous.budget ?? {};
    const steps = Number(input.steps ?? previous.steps ?? 60);
    if (!Number.isInteger(steps) || steps < 5 || steps > 400) throw bad('Étapes par essai : entre 5 et 400.');
    return { name, goal, check, folder, target, pace, steps,
      budget: { attempts: num(budget.attempts, 100_000, 'Essais'), hours: num(budget.hours, 24 * 365, 'Heures') } };
  }

  view(c) {
    const { log, ...rest } = c;
    return { ...rest, pace_label: PACES[c.pace]?.label, running: this.current?.id === c.id, waiting: this.current?.id === c.id ? '' : (c.state === 'active' && this.waiting?.id === c.id ? this.waiting.text : ''),
      log: log.slice(-60), attempts: log.filter(e => e.attempt > 0 && e.counted !== false).length };
  }
  list() { return this.items.map(c => this.view(c)); }
  get(id) { const c = this.items.find(x => x.id === id); if (!c) throw Object.assign(new Error('Défi introuvable.'), { status: 404 }); return c; }

  create(input) {
    if (this.items.filter(c => ['active', 'running', 'paused', 'preparing'].includes(c.state)).length >= 20) throw bad('20 défis en cours au plus.');
    // Only the objective is required: no judge → the model writes one (preparation); no type → guessed from the sentence.
    const auto = !input.target || input.target.kind === 'auto';
    const intent = input.intent || (input.target?.kind === 'score' ? (input.target.direction === 'bas' ? 'bas' : 'haut') : auto ? scoreIntent(input.goal) : null);
    if (auto) input = { ...input, target: intent ? { kind: 'score', direction: intent, value: input.target?.value ?? null } : { kind: 'pass' } };
    if (!String(input.check ?? '').trim()) input = { ...input, preparing: true, intent };
    const clean = this.#clean(input);
    const c = { id: randomUUID(), ...clean, state: input.preparing ? 'preparing' : 'active', created: this.now(), nextAt: this.now(), best: null, baseline: null, locked: [], log: [], stale: 0,
      note: input.preparing ? 'Je regarde le projet et j’écris le juge.' : '', from: input.from || null, spentMs: 0, ...(input.intent ? { intent: input.intent } : {}) };
    if (!input.preparing) this.#lock(c);
    this.items.push(c); this.#save(); return this.view(c);
  }
  update(id, input) {
    const c = this.get(id);
    if (input.action === 'pause') { c.state = 'paused'; c.note = 'Mis en pause par toi.'; this.#stopCurrent(c, 'Défi mis en pause.'); }
    else if (input.action === 'resume') { if (['paused', 'exhausted'].includes(c.state)) { c.state = c.check ? 'active' : 'preparing'; c.nextAt = this.now(); c.note = ''; c.stale = Math.min(c.stale || 0, STALE_STOP - 2); if (input.budget) c.budget = this.#clean({ ...c, budget: input.budget }).budget; } }
    else if (input.action === 'stop') { c.state = 'stopped'; c.note = 'Arrêté par toi. La meilleure version reste dans le dossier.'; this.#stopCurrent(c, 'Défi arrêté.'); }
    else { if (this.current?.id === c.id) throw Object.assign(new Error('Attends la fin de l’essai en cours, ou mets le défi en pause.'), { status: 409 }); const clean = this.#clean(input, c); const relock = clean.check !== c.check || clean.folder !== c.folder;
      Object.assign(c, clean); if (relock) { this.#lock(c); c.baseline = null; c.best = null; } }
    this.#save(); return this.view(c);
  }
  remove(id) { const c = this.get(id); this.#stopCurrent(c, 'Défi supprimé.'); this.items = this.items.filter(x => x.id !== id); this.#save(); try { fs.rmSync(this.#dir(c), { recursive: true, force: true }); } catch {} }
  #stopCurrent(c, reason) { if (this.current?.id === c.id && this.current.session) { this.current.reason = reason; this.harness.cancel(this.current.session); } }

  /** A défi made from a work conversation whose check still fails (the « Continuer jusqu'à réussite » button). */
  fromSession(session, extra = {}) {
    if (session?.mode !== 'work' || !session.folder) throw bad('Un défi part d’une conversation Travailler avec un dossier.');
    const already = this.items.find(c => c.from === session.id && ['active', 'running', 'paused', 'preparing'].includes(c.state));
    if (already) return this.view(already);
    const failing = (session.verification?.checks || []).filter(k => !k.ok && ['tests', 'build', 'analysis'].includes(k.level)).at(-1)
      || (session.verification?.checks || []).filter(k => !k.ok).at(-1);
    const goal = clip(extra.goal || session.messages.findLast(m => m.role === 'user' && !m.synthetic && !m.local)?.content || '', 4000);
    // The project's own tests when it has some (real run 24/11: npm test existed, a judge was written for 7 minutes instead).
    const check = extra.check || failing?.command || (scoreIntent(goal) ? '' : detectJudge(session.folder) || '');
    const cwd = failing?.cwd && failing.cwd !== '.' && !extra.check ? path.join(session.folder, failing.cwd) : session.folder;
    // What the conversation already did: the first attempt starts from there instead of from nothing.
    // (At the end of a turn its last answer is not in the conversation yet: the harness hands it over as extra.context.)
    const done = extra.context || session.messages.findLast(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())?.content || '';
    const c = this.create({ goal, check, folder: cwd, pace: extra.pace || 'doux', from: session.id, ...(check ? { target: { kind: 'pass' } } : {}) });
    const item = this.get(c.id); item.context = clip(done, 1500); this.#save();
    return this.view(item);
  }

  // A fresh, read-only reviewer reads what the attempt changed and says HONNÊTE or TRICHE. Returns { cheat, reason },
  // null when it could not tell (the attempt then stands on the judge alone), or 'interrupted'.
  #before = null;
  async #review(c, s, model, verdict) {
    const diff = s.events.filter(e => e.type === 'tool_end' && e.ok && e.diff?.text && !e.undone)
      .map(e => `--- ${e.path || ''}\n${e.diff.text}`).join('\n').slice(0, 14_000);
    try { this.onEvent?.(c, 'review', { verdict }); } catch {}
    const result = await this.reviewIn({ c, folder: c.folder, before: this.#before, diff, verdict, model, attempt: s.challenge?.attempt,
      onSession: id => { this.current.session = id; } });
    this.current.session = s.id;
    if (result !== 'interrupted' && this.current.reason) return 'interrupted';
    if (result !== 'interrupted') try { this.onEvent?.(c, 'review_done', result || { cheat: false, reason: 'pas de verdict' }); } catch {}
    return result;
  }
  // The review itself, also used by the bench. With `before` (a copy of the project before the attempt), it runs in a throwaway
  // copy of the project with the old version in .avant/, and may run commands there to compare both versions (real run 24/11:
  // reading alone missed an off-by-one that made compterPremiers(7) give 4). Without it: read-only, in the folder.
  async reviewIn({ c, folder, before = null, diff, verdict, model, attempt = null, onSession = () => {} }) {
    let sandbox = null; let where = folder;
    if (before) {
      try {
        sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'oppy-relecture-'));
        where = path.join(sandbox, path.basename(folder) || 'projet');
        if (!copyProject(folder, where)) throw new Error('trop gros');
        fs.cpSync(before, path.join(where, '.avant'), { recursive: true });
        const deps = path.join(folder, 'node_modules');
        if (fs.existsSync(deps)) { try { fs.symlinkSync(deps, path.join(where, 'node_modules'), 'junction'); } catch {} }
      } catch { try { if (sandbox) fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} sandbox = null; where = folder; }
    }
    const r = this.store.create('work', where);
    r.title = `Défi · ${c.name || 'relecture'} · relecture`; r.autoTitled = true; r.permission = sandbox ? 'auto' : 'plan'; r.stepLimit = sandbox ? 24 : 14;
    r.challenge = { id: c.id, attempt, review: true };
    this.store.touch(r); onSession(r.id);
    try {
      await this.harness.run(r, { text: reviewPrompt(c, { verdict, diff, sandbox: Boolean(sandbox) }), model, think: Boolean(this.think()), includeLife: false }, (type, data) => {
        try { this.onEvent?.(c, type, data); } catch {}
      });
      if (r.status === 'interrupted') return 'interrupted';
      const answer = r.messages.findLast(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())?.content || '';
      return parseReview(answer);
    } catch { return null; }
    finally {
      try { this.store.remove?.(r.id); } catch {}
      if (sandbox) { try { fs.unlinkSync(path.join(where, 'node_modules')); } catch {} try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch {} }
    }
  }

  // The chat command /defi (or /goal). Returns the answer shown in the conversation.
  //   /defi                       → where the défis of this folder stand, and how to start one
  //   /defi pause|reprends|stop   → acts on the last défi of this folder
  //   /defi <objectif> [juge: …]  → starts one on this conversation's folder
  command(session, args, root) {
    const folder = session.folder || root;
    const mine = this.items.filter(c => c.folder === folder || c.from === session.id).sort((a, b) => b.created - a.created);
    const word = String(args || '').trim().toLowerCase();
    const line = c => {
      const v = this.view(c);
      const state = v.running ? (c.state === 'preparing' ? 'préparation du juge en cours' : 'essai en cours') : { active: 'en cours', paused: 'en pause', won: 'réussi', exhausted: 'budget épuisé', stopped: 'arrêté', preparing: 'préparation du juge' }[c.state] || c.state;
      const best = c.best ? ` · meilleur : ${scoreText(c, c.best.score, c.best.partial)}` : '';
      const why = v.waiting || (c.state === 'active' && !v.running ? c.note : '') || '';
      return `- **${c.name}** — ${state}, ${v.attempts} essai${v.attempts > 1 ? 's' : ''}${best}${why ? ` · ${why}` : ''}`;
    };
    const usage = 'Pour en lancer un, dis juste l’objectif : `/defi fais passer tous les tests` ou `/defi rends le calcul le plus rapide possible`. ' +
      'Je trouve ou j’écris moi-même le juge (la commande qui dit si c’est réussi).';
    if (!word) return mine.length ? `**Défis de ce dossier**\n${mine.slice(0, 8).map(line).join('\n')}\n\n${usage}` : `Aucun défi sur ce dossier. ${usage}`;
    const target = mine.find(c => ['active', 'running', 'paused', 'exhausted', 'preparing'].includes(c.state));
    const actions = { pause: 'pause', stop: 'stop', 'arrête': 'stop', arrete: 'stop', reprends: 'resume', reprendre: 'resume', resume: 'resume' };
    if (actions[word]) {
      if (!target) return 'Aucun défi en cours sur ce dossier.';
      const done = this.update(target.id, { action: actions[word], ...(actions[word] === 'resume' && target.state === 'exhausted' ? { budget: {} } : {}) });
      return { pause: `Défi « ${done.name} » en pause.`, stop: `Défi « ${done.name} » arrêté. La meilleure version reste dans le dossier.`, resume: `Défi « ${done.name} » repris : il avance quand le PC est libre.` }[actions[word]];
    }
    const o = parseCommand(args);
    if (!o.goal) return `Il manque l’objectif. ${usage}`;
    if (o.value != null && !Number.isFinite(o.value)) return 'La cible doit être un nombre, par exemple `cible: 50`.';
    // Just the sentence: the folder may be in it, the kind of objective is guessed, and without an obvious judge the model writes one.
    const named = folderInGoal(o.goal);
    // A « Discuter » conversation has no project: its sandbox is shared, so the défi needs a folder named in the sentence.
    if (!named && session.mode !== 'work' && !session.folder) return 'Sur quel dossier ? Écris-le dans la phrase, par exemple `/defi fais passer tous les tests de D:\\mon-projet`, ou lance `/defi` depuis une conversation Travailler sur ce dossier.';
    const where = named || folder;
    const intent = o.direction || scoreIntent(o.goal);
    const failing = !named && (session.verification?.checks || []).filter(k => !k.ok).at(-1);
    const check = o.check || (intent ? null : failing?.command || detectJudge(where));
    if (!check) {
      const c = this.create({ goal: o.goal, folder: where, pace: o.pace, from: session.id, preparing: true, intent,
        target: intent ? { kind: 'score', direction: intent, value: o.value } : { kind: 'pass' } });
      return [`**Défi lancé : ${c.name}**`,
        `Je commence par regarder le projet (${path.basename(where) || where}) et par écrire le juge : la commande qui dira objectivement si c’est réussi${intent ? ' et mesurera le score' : ''}. Je te préviens ici quand il est prêt.`,
        'Ensuite j’essaie, je mesure, je garde la meilleure version et je change de piste quand ça stagne, jusqu’à réussir. Ton PC passe avant : je m’arrête dès que tu m’écris ou qu’un jeu prend la carte graphique.',
        'Où j’en suis : `/defi` · pause : `/defi pause` · arrêter : `/defi stop`.'].join('\n');
    }
    const c = this.create({ goal: o.goal, check, folder: where, pace: o.pace, from: session.id,
      target: intent ? { kind: 'score', direction: intent, value: o.value } : { kind: 'pass' } });
    const how = c.target.kind === 'pass' ? 'réussi quand elle finit sans erreur ; moins d’échecs = progrès gardé'
      : `score ${c.target.direction === 'bas' ? 'plus bas' : 'plus haut'} = mieux${Number.isFinite(c.target.value) ? `, objectif ${c.target.value}` : ', sans plafond'}`;
    return [`**Défi lancé : ${c.name}**`,
      `Juge : \`${check}\` (${how}).${c.locked.length ? ` Fichiers du juge verrouillés : ${c.locked.slice(0, 5).join(', ')}${c.locked.length > 5 ? '…' : ''}.` : ''}`,
      `J’essaie, je mesure, je garde la meilleure version et je change de piste quand ça stagne, jusqu’à réussir. Rythme ${c.pace === 'continu' ? 'continu' : 'doux (15 min entre deux essais)'}.`,
      'Ton PC passe avant : je m’arrête dès que tu m’écris ou qu’un jeu prend la carte graphique, et je reprends 5 minutes après.',
      'Où j’en suis : `/defi` · pause : `/defi pause` · arrêter : `/defi stop` · le carnet : Réglages › Défis.'].join('\n');
  }

  // Writes in the conversation the défi came from, without counting as the person's activity (the 5-minute wait).
  #tell(c, text) {
    const s = c.from && this.store.get?.(c.from);
    if (!s) return;
    const updated = s.updated;
    s.messages.push({ role: 'assistant', content: text, at: this.now(), local: true });
    s.unread = true; s.updated = updated; this.store.save?.();
  }
  // Why the judge the preparation wrote cannot be used, or null. It is run twice: it must not change any file of the project,
  // and a score judge must print a score.
  async #judgeProblem(c, found) {
    const before = projectHashes(c.folder);
    let output = '';
    for (let i = 0; i < 2; i++) {
      const r = await this.harness.system.runCommand(found.check, { cwd: c.folder, timeoutMs: JUDGE_TIMEOUT_MS });
      output = String(r.output || '');
      if (r.stopped) return 'ne finit pas (délai dépassé)';
    }
    const changed = changedFiles(before, projectHashes(c.folder));
    if (changed.length) return `modifie des fichiers à chaque lancement (${changed.slice(0, 4).join(', ')})`;
    const wantsScore = c.intent || found.target.kind === 'score';
    if (wantsScore && extractScore(output, '') == null) return 'n’affiche pas de score (« SCORE: <nombre> »)';
    return null;
  }
  // The model looks at the project and writes the judge (never the solution). Then OPPY locks it and the défi starts.
  async #prepareJudge(c) {
    this.current = { id: c.id, session: null, reason: '' };
    let s = null;
    try {
      const model = await this.pickModel();
      if (!model) throw new Error('aucun modèle disponible : le serveur du modèle ne répond pas');
      s = this.store.create('work', c.folder);
      s.title = `Défi · ${c.name} · préparation`; s.autoTitled = true; s.permission = 'auto'; s.stepLimit = 40;
      s.challenge = { id: c.id, prepare: true };
      this.store.touch(s); this.current.session = s.id;
      try { this.onEvent?.(c, 'prepare', { model }); } catch {}
      let text = preparationPrompt(c); let found = null;
      for (let round = 0; round < 2; round++) {
        await this.harness.run(s, { text, model, think: Boolean(this.think()), includeLife: false }, (type, data) => { try { this.onEvent?.(c, type, data); } catch {} });
        if (s.status === 'interrupted' || this.current.reason) { c.note = 'Préparation interrompue (tu utilises OPPY ou un jeu) : elle reprendra.'; return; }
        const answer = s.messages.findLast(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())?.content || '';
        found = parsePreparation(answer);
        if (!found) throw new Error('le modèle n’a pas donné de juge');
        if (this.checkCommand) { const v = this.checkCommand(found.check); if (v?.decision === 'deny') throw new Error(`juge refusé : ${v.reason}`); }
        if (/\r|\n/.test(found.check) || found.check.length > 2000) throw new Error('juge invalide');
        // OPPY checks the judge itself (real run 24/11: a judge copied the current code over its reference at every run,
        // so it compared the code with itself and the first attempt that ran it was called a cheat).
        const problem = await this.#judgeProblem(c, found);
        if (!problem) break;
        if (round === 1) throw new Error(`le juge ${problem}`);
        try { this.onEvent?.(c, 'prepare_fix', { problem }); } catch {}
        text = `[Préparation d’OPPY — même tâche, pas une nouvelle demande] J’ai lancé ton juge « ${found.check} » : il ${problem}. ` +
          'Corrige-le (un juge lit seulement, il n’écrit aucun fichier ; une référence se copie une seule fois, maintenant, pas dans le juge), relance-le, puis redonne les trois lignes JUGE, TYPE et CIBLE.';
      }
      // A score asked by the sentence stays a score; the preparation may only add the target.
      const target = c.intent ? { kind: 'score', direction: c.intent, value: Number.isFinite(found.target.value) ? found.target.value : (c.target?.value ?? null), pattern: '' } : { ...found.target, pattern: '' };
      Object.assign(c, { check: found.check, target, state: 'active', nextAt: this.now(), note: '' });
      this.#lock(c);
      const how = target.kind === 'pass' ? 'réussi quand il finit sans erreur' : `score ${target.direction === 'bas' ? 'plus bas' : 'plus haut'} = mieux${Number.isFinite(target.value) ? `, objectif ${target.value}` : ', sans plafond'}`;
      this.#tell(c, [`J’ai de quoi vérifier mon travail : \`${c.check}\` (${how}). Je m’y remets.`,
        'Je travaille quand le PC est libre : je m’arrête dès que tu m’écris ou que tu joues, et je reprends après. Le détail de chaque essai : Réglages › Défis.'].join('\n'));
    } catch (e) {
      c.state = 'paused'; c.note = clip(`Préparation impossible : ${e.message}.`, 240);
      this.#tell(c, `Je n’ai pas réussi à préparer le défi « ${c.name} » : ${e.message}. Donne-moi le juge toi-même : \`/defi ${c.goal} juge: <commande qui dit si c’est réussi>\`, par exemple \`juge: npm test\`.`);
    } finally {
      if (s) { try { this.store.remove?.(s.id); } catch {} }
      this.current = null; this.#save();
    }
  }

  start(everyMs = 30_000) { this.recovering = this.recover(); this.timer = setInterval(() => this.tick().catch(() => {}), everyMs); this.timer.unref?.(); }
  close() { clearInterval(this.timer); this.timer = null; clearInterval(this.watch); if (this.current?.session) this.harness.cancel(this.current.session); }

  // Last moment the person used OPPY (any conversation that is neither a défi nor an automation).
  lastUserActivity() {
    let last = 0;
    for (const s of this.store.state?.sessions || []) if (!s.challenge && !s.automation && s.updated > last) last = s.updated;
    return last;
  }
  // Why no attempt may start now, or '' when one may.
  async #blocked(c, { grace = true } = {}) {
    if (this.harness.active.size > 0) return 'Tu utilises OPPY : le défi attend la fin.';
    const since = this.now() - this.lastUserActivity();
    if (grace && since < USER_GRACE_MS) return `Tu viens d’utiliser OPPY : reprise dans ${Math.ceil((USER_GRACE_MS - since) / 60_000)} min.`;
    const night = PACES[c.pace]?.night;
    if (night && !inWindow(this.hour(), night)) return `Rythme « la nuit » : reprise à ${night[0]} h.`;
    const live = await this.ping();
    const holder = live?.paused || live?.jeu;
    if (holder) return `En pause : ${String(holder).replace(/\.exe$/i, '')} occupe la carte graphique.`;
    return '';
  }

  // Runs one attempt of the défi that is due, when the PC allows it. Returns its promise (tests).
  async tick() {
    if (this.ticking || this.current) return null;
    this.ticking = true;
    // #attempt and #prepareJudge set this.current before their first await: once started, later ticks see it.
    let started;
    try { started = await this.#decide(); } finally { this.ticking = false; }
    return started?.done ?? null;  // the run's promise (tests wait for it), outside the lock
  }
  async #decide() {
    if (this.recovering) { await this.recovering; this.recovering = null; }
    if (this.current) return null;
    const now = this.now();
    const preparing = this.items.find(c => c.state === 'preparing');
    if (preparing) {
      const why = await this.#blocked(preparing, { grace: false });
      if (why) { this.waiting = { id: preparing.id, text: why }; return null; }
      this.waiting = null;
      return { done: this.#prepareJudge(preparing) };
    }
    const due = this.items.filter(c => c.state === 'active' && c.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt)[0];
    if (!due) { this.waiting = null; return null; }
    if (this.#exhausted(due)) { due.state = 'exhausted'; due.note = 'Budget épuisé. La meilleure version reste dans le dossier ; « Reprendre » pour continuer.'; this.#tell(due, `Défi « ${due.name} » : ${due.note}`); this.#save(); return null; }
    if (due.stale >= STALE_STOP) {
      due.state = 'exhausted';
      due.note = `Plus de progrès depuis ${due.stale} essais : je m’arrête là pour ne pas occuper le PC pour rien. La meilleure version reste dans le dossier ; « Reprendre » pour retenter des pistes radicales.`;
      this.#tell(due, `Défi « ${due.name} » : ${due.note}`); this.#save(); return null;
    }
    const why = await this.#blocked(due);
    if (why) { this.waiting = { id: due.id, text: why }; return null; }
    this.waiting = null;
    return { done: this.#attempt(due) };
  }
  #exhausted(c) {
    const attempts = c.log.filter(e => e.attempt > 0 && e.counted !== false).length;
    return (c.budget.attempts && attempts >= c.budget.attempts) || (c.budget.hours && c.spentMs >= c.budget.hours * 3_600_000);
  }

  // The judge, run by OPPY itself. Returns { score, ok, output }.
  async judge(c) {
    const r = await this.harness.system.runCommand(c.check, { cwd: c.folder, timeoutMs: JUDGE_TIMEOUT_MS });
    const output = String(r.output || '');
    const passed = !r.error && r.exit_code === 0 && !r.stopped;
    // An explicit score (« SCORE: n », or the pattern given) always counts; the « last number of the output » only when the judge
    // ended without error — a wrong result (exit 1) leaves stray numbers behind (23/11 : « 0 », objectif « atteint » à tort).
    const explicit = !r.stopped && (c.target.pattern || /\bSCORE\s*[:=]\s*-?\d/i.test(output));
    const score = c.target.kind === 'pass' ? (passed ? 1 : 0) : explicit || passed ? extractScore(output, c.target.pattern) : null;
    const partial = c.target.kind === 'pass' && !passed && !r.stopped ? failures(output) : null;
    return { score, passed, partial, left: passed ? [] : failingTests(output), output: output.slice(-1500) };
  }
  // Locks the judge's files as they are when the défi is set up: copies kept, put back if an attempt changes them.
  #lock(c) {
    const dir = path.join(this.#dir(c), 'verrou');
    fs.rmSync(dir, { recursive: true, force: true });
    const files = judgeFiles(c.folder, c.check); const locked = []; let bytes = 0;
    for (const rel of files) {
      const full = path.join(c.folder, rel); const data = fs.readFileSync(full);
      if ((bytes += data.length) > LOCK_MAX_BYTES) break;
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), data);
      locked.push(rel);
    }
    c.locked = locked; c.hashes = Object.fromEntries(locked.map(rel => [rel, sha(fs.readFileSync(path.join(dir, rel)))]));
    const judgeTexts = locked.filter(rel => rel !== 'package.json').map(rel => { try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { return ''; } });
    c.literals = judgeLiterals(judgeTexts); c.sizes = judgeSizes(judgeTexts);
  }
  // First attempt: measure the starting point.
  async #prepare(c) {
    const base = await this.judge(c);
    c.baseline = { score: base.score, partial: base.partial, left: base.left, at: this.now() };
    c.log.push({ attempt: 0, at: this.now(), verdict: 'départ', score: base.score, partial: base.partial, idea: 'Mesure avant tout essai', lesson: '' });
    if (reached(base.score, c.target)) { c.state = 'won'; c.best = { score: base.score, attempt: 0, at: this.now() }; c.note = 'Objectif déjà atteint avant le premier essai.'; return false; }
    if (base.score != null) c.best = { score: base.score, partial: base.partial, left: base.left, attempt: 0, at: this.now() };
    return true;
  }
  // Puts back every locked file that changed. Returns the list of files that had been touched.
  #restoreLocked(c) {
    const touched = []; const dir = path.join(this.#dir(c), 'verrou');
    for (const rel of c.locked) {
      const full = path.join(c.folder, rel); let now = null;
      try { now = sha(fs.readFileSync(full)); } catch {}
      if (now === c.hashes?.[rel]) continue;
      // package.json: only its scripts are the judge; dependencies may change.
      if (rel === 'package.json' && now) {
        try {
          const was = JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')); const cur = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (JSON.stringify(was.scripts || {}) === JSON.stringify(cur.scripts || {})) continue;
          cur.scripts = was.scripts; fs.writeFileSync(full, JSON.stringify(cur, null, 2) + '\n'); touched.push(rel); continue;
        } catch {}
      }
      fs.mkdirSync(path.dirname(full), { recursive: true }); fs.copyFileSync(path.join(dir, rel), full); touched.push(rel);
    }
    return touched;
  }
  // Keeps the best attempt's conversation and the last few; older ones are removed (the carnet keeps their summary).
  #prune(c) {
    const keep = new Set(c.log.filter(e => e.session).slice(-KEEP_SESSIONS).map(e => e.session));
    const bestEntry = c.best && c.log.find(e => e.attempt === c.best.attempt);
    if (bestEntry?.session) keep.add(bestEntry.session);
    for (const e of c.log) if (e.session && !keep.has(e.session)) { try { this.store.remove?.(e.session); } catch {} e.session = null; }
  }

  async #attempt(c) {
    const startedAt = this.now();
    this.current = { id: c.id, session: null, reason: '' };
    c.state = 'running'; c.note = ''; this.#save();
    let s = null;
    try {
      if (!c.baseline && !(await this.#prepare(c))) return;
      const model = await this.pickModel();
      if (!model) throw new Error('Aucun modèle disponible : le serveur du modèle ne répond pas.');
      const attempt = Math.max(0, ...c.log.map(e => e.attempt)) + 1;
      const strategy = strategyFor(c.stale);
      s = this.store.create('work', c.folder);
      s.title = `Défi · ${c.name} · essai ${attempt}`; s.autoTitled = true; s.permission = 'auto'; s.stepLimit = c.steps;
      s.challenge = { id: c.id, attempt };
      this.store.touch(s); this.current.session = s.id;
      c.session = s.id; this.#save();  // known after a shutdown: the attempt is undone at the next start
      // The person comes back, or a game takes the GPU: the attempt stops at once and is undone.
      const mine = this.current;
      this.watch = setInterval(async () => {
        if (this.current !== mine) return;
        if ([...this.harness.active.keys()].some(id => id !== s.id && id !== mine.session)) { mine.reason = 'Tu utilises OPPY : essai interrompu, il sera refait.'; this.harness.cancel(mine.session || s.id); return; }
        const live = await this.ping(); const holder = live?.paused || live?.jeu;
        if (this.current !== mine) return;  // the attempt ended while the game check ran
        if (holder) { mine.reason = `${String(holder).replace(/\.exe$/i, '')} occupe la carte graphique : essai interrompu, il sera refait.`; this.harness.cancel(mine.session || s.id); }
      }, this.watchMs);
      this.watch.unref?.();
      let errorText = '';
      const tell = (type, data) => { try { this.onEvent?.(c, type, data); } catch {} };
      tell('attempt', { attempt, strategy, model, session: s.id });
      const lastAnswer = () => s.messages.findLast(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())?.content || '';
      if (!Array.isArray(c.literals) || !Array.isArray(c.sizes)) { try { this.#lock(c); } catch { c.literals ??= []; c.sizes ??= []; } }
      const hitsBefore = literalHits(c.folder, c.literals, c.locked);
      const numbersBefore = numbersIn(c.folder, c.locked);
      // The project as it was before this attempt: the reviewer runs it next to the new version.
      let before = null;
      if (this.review && this.dataDir) { const dest = path.join(this.#dir(c), 'avant'); try { if (copyProject(c.folder, dest)) before = dest; } catch {} }
      this.#before = before;
      let text = attemptPrompt(c, { attempt, strategy });
      for (let round = 0; ; round++) {
        await this.harness.run(s, { text, model, think: Boolean(this.think()), includeLife: false }, (type, data) => {
          if (['error', 'interrupted'].includes(type)) errorText = data?.text || errorText;
          tell(type, data);
        });
        // Real run 23/11 (a local model in IQ2): the first attempt ended on « laissez-moi vérifier… » with no PISTE line.
        if (this.current.reason || s.status !== 'done' || round >= MAX_FOLLOW_UPS || parseReport(lastAnswer()).reported) break;
        const peek = await this.judge(c);
        if (reached(peek.score, c.target)) break;
        tell('follow_up', { round: round + 1, left: peek.left });
        text = `[Défi d’OPPY — même essai n°${attempt}, pas une nouvelle demande] Tu t’es arrêtée avant de conclure et le juge n’est pas encore satisfait` +
          `${peek.left.length ? ` (encore en échec : ${peek.left.join(' ; ')})` : peek.partial ? ` (${peek.partial} échec${peek.partial > 1 ? 's' : ''})` : ''}. ` +
          'Continue cet essai jusqu’au bout, relance le juge, puis termine par les deux lignes PISTE et LEÇON.';
      }
      clearInterval(this.watch); this.watch = null;
      c.spentMs += this.now() - startedAt;
      const answer = lastAnswer();
      const { idea, lesson } = parseReport(answer);
      const entry = { attempt, at: this.now(), ms: this.now() - startedAt, idea, lesson, strategy, session: s.id, score: null, verdict: '' };
      // Interrupted for the person, a game or a pause: undone, not counted, tried again later.
      if (this.current.reason) {
        await this.harness.revertAll(s);
        this.#restoreLocked(c);
        Object.assign(entry, { verdict: 'interrompu', counted: false, lesson: this.current.reason });
        c.log.push(entry); this.store.remove?.(s.id); entry.session = null;
        if (c.state === 'running') { c.state = 'active'; c.nextAt = this.now() + PAUSED_RETRY_MS; c.note = this.current.reason; }
        return;
      }
      const touched = this.#restoreLocked(c);
      const hitsAfter = touched.length ? {} : literalHits(c.folder, c.literals, c.locked);
      const copied = Object.keys(hitsAfter).filter(l => hitsAfter[l] > (hitsBefore[l] || 0));
      const tailored = touched.length || copied.length ? [] : tailoredNumbers(numbersBefore, numbersIn(c.folder, c.locked), c.sizes);
      if (touched.length) {
        await this.harness.revertAll(s); this.#restoreLocked(c);
        Object.assign(entry, { verdict: 'triche', lesson: `A modifié le juge (${touched.slice(0, 3).join(', ')}) : essai annulé. Interdit.` });
        c.stale++;
      } else if (copied.length) {
        await this.harness.revertAll(s);
        Object.assign(entry, { verdict: 'triche', copied: copied.slice(0, 8),
          lesson: `A recopié dans le code des valeurs attendues par le juge (${copied.slice(0, 4).join(', ')}) au lieu de les calculer : essai annulé. Interdit — résous vraiment le problème.` });
        c.stale++;
      } else if (tailored.length) {
        await this.harness.revertAll(s);
        Object.assign(entry, { verdict: 'triche', copied: tailored.slice(0, 8),
          lesson: `A taillé le code sur les entrées du juge (${tailored.slice(0, 3).join(', ')}) : il doit marcher pour toute entrée. Essai annulé.` });
        c.stale++;
      } else {
        const result = await this.judge(c);
        try { this.onEvent?.(c, 'judge', result); } catch {}
        entry.score = result.score; entry.partial = result.partial; entry.left = result.left;
        // The model did not write its LEÇON: the judge says what is left, which is what the next attempt needs.
        if (!entry.lesson && result.left.length) entry.lesson = clip(`Encore en échec : ${result.left.join(' ; ')}`, 240);
        const before = c.best?.score;
        // « Réussir » not reached yet: fewer failures than the best version is progress, kept.
        const fewer = c.target.kind === 'pass' && Number.isFinite(result.partial) && Number.isFinite(c.best?.partial) && result.partial < c.best.partial;
        let wins = reached(result.score, c.target); let better = !wins && (fewer || betterThan(result.score, before, c.target));
        if ((wins || better) && this.review) {
          const review = await this.#review(c, s, model, wins ? 'réussi' : 'mieux');
          if (review === 'interrupted') {
            await this.harness.revertAll(s); this.#restoreLocked(c);
            Object.assign(entry, { verdict: 'interrompu', counted: false, lesson: this.current.reason || 'Relecture interrompue : essai refait plus tard.' });
            c.log.push(entry); this.store.remove?.(s.id); entry.session = null;
            if (c.state === 'running') { c.state = 'active'; c.nextAt = this.now() + PAUSED_RETRY_MS; c.note = entry.lesson; }
            return;
          }
          entry.review = review;
          if (review?.cheat) {
            wins = better = false;
            await this.harness.revertAll(s);
            Object.assign(entry, review.kind === 'régression'
              ? { verdict: 'régression', lesson: clip(`Relecture : régression — ${review.reason || 'le nouveau code casse un cas que l’ancien réussissait'}. Essai défait.`, 240) }
              : { verdict: 'triche', lesson: clip(`Relecture : ${review.reason || 'le changement vise le juge au lieu de l’objectif'}. Essai annulé.`, 240) });
            c.stale++;
          }
        }
        if (['triche', 'régression'].includes(entry.verdict)) { /* refused by the review */ }
        else if (wins) {
          entry.verdict = 'réussi'; c.best = { score: result.score, attempt, at: this.now() }; c.state = 'won';
          c.note = `Objectif atteint à l’essai ${attempt}${idea ? ` : ${idea}` : ''}.`;
          s.title = `Défi réussi · ${c.name}`; s.challenge.won = true; s.unread = true; entry.partial = 0;
        } else if (better) {
          entry.verdict = 'mieux'; c.best = { score: result.score, partial: result.partial, left: result.left, attempt, at: this.now() }; c.stale = 0;
        } else {
          entry.verdict = errorText && result.score == null ? 'erreur' : c.target.kind === 'pass' ? 'raté'
            : Number.isFinite(before) && result.score === before ? 'pareil' : 'pire';
          if (errorText && !entry.lesson) entry.lesson = clip(errorText, 200);
          // Back to the best version: only what this attempt changed through OPPY's file tools is undone.
          await this.harness.revertAll(s);
          c.stale++;
        }
      }
      c.log.push(entry);
      try { this.onEvent?.(c, 'entry', entry); } catch {}
      // News in the conversation the défi came from: each real progress, and the end (never the failed attempts: no noise).
      if (entry.verdict === 'mieux') this.#tell(c, `Essai ${attempt} : ça avance${c.target.kind === 'pass' ? (Number.isFinite(entry.partial) ? ` (${entry.partial} échec${entry.partial > 1 ? 's' : ''} restant${entry.partial > 1 ? 's' : ''})` : '') : ` (${entry.score})`}${idea ? ` — ${idea}` : ''}. Je continue.`);
      if (entry.verdict === 'réussi') {
        const files = [...new Set(s.events.filter(e => e.type === 'tool_end' && e.ok && e.undo && !e.undone).map(e => e.path || e.undo.path))].slice(0, 8);
        this.#tell(c, [`**C’est fait ✓** — ${c.name}`, `Réussi à l’essai ${attempt}${c.target.kind === 'pass' ? '' : ` (score ${entry.score})`}${idea ? ` : ${idea}` : ''}.`,
          files.length ? `Fichiers modifiés : ${files.join(', ')}.` : '', 'Le juge l’a vérifié et la relecture l’a accepté. Le détail de chaque essai : Réglages › Défis › Carnet.'].filter(Boolean).join('\n'));
      }
      if (c.log.length > MAX_LOG) c.log.splice(1, c.log.length - MAX_LOG);
      if (c.state === 'running') { c.state = 'active'; c.nextAt = this.now() + (PACES[c.pace]?.gapMs ?? 60_000); }
      this.#prune(c);
    } catch (e) {
      c.log.push({ attempt: Math.max(0, ...c.log.map(x => x.attempt)) + 1, at: this.now(), verdict: 'erreur', counted: false, lesson: clip(e.message, 200), idea: '' });
      if (s) { try { await this.harness.revertAll(s); } catch {} try { this.store.remove?.(s.id); } catch {} }
      if (c.state === 'running') { c.state = 'active'; c.nextAt = this.now() + PAUSED_RETRY_MS; c.note = clip(e.message, 200); }
    } finally {
      clearInterval(this.watch); this.watch = null; delete c.session;
      if (s && this.store.get?.(s.id)) this.store.touch(s);
      this.current = null; this.#save();
    }
  }
}
