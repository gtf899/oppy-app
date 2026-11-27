// The trials a candidate model goes through, each checked by code (never by another model): writing code that
// passes hidden tests, reasoning with exact answers, following French instructions, calling tools, finding facts in
// a long context, and speed. Numbers change with the seed so a model cannot have learned the answers.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

// ---------------------------------------------------------------- client
/** One streamed chat completion: text, reasoning, tool calls, token counts and timings (llama-server's when present). */
export async function chat(url, body, { timeoutMs = 300_000, apiKey } = {}) {
  const started = performance.now(); let first = 0;
  const response = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} : ${(await response.text()).slice(0, 300)}`);
  let content = '', reasoning = '', usage = null, timings = null, finish = null, buffer = '';
  const calls = [];
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, cut).trim(); buffer = buffer.slice(cut + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim(); if (data === '[DONE]') continue;
      let event; try { event = JSON.parse(data); } catch { continue; }
      if (event.error) throw new Error(event.error.message || JSON.stringify(event.error));
      if (event.usage) usage = event.usage; if (event.timings) timings = event.timings;
      const choice = event.choices?.[0]; if (!choice) continue;
      const delta = choice.delta || {};
      if ((delta.content || delta.reasoning_content || delta.tool_calls) && !first) first = performance.now();
      content += delta.content || ''; reasoning += delta.reasoning_content || '';
      for (const call of delta.tool_calls || []) {
        const slot = calls[call.index ?? 0] ||= { name: '', arguments: '' };
        if (call.function?.name) slot.name += call.function.name; if (call.function?.arguments) slot.arguments += call.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
  }
  const end = performance.now();
  const completion = usage?.completion_tokens ?? timings?.predicted_n ?? Math.round((content.length + reasoning.length) / 3.5);
  return {
    content: stripThinking(content), reasoning, toolCalls: calls.filter(c => c.name), finish, seconds: (end - started) / 1000,
    promptTokens: usage?.prompt_tokens ?? timings?.prompt_n ?? null, completionTokens: completion,
    ttft: first ? (first - started) / 1000 : null,
    // llama-server measures both phases itself; elsewhere they are deduced from the stream.
    genSpeed: timings?.predicted_per_second ?? (first && end > first && completion > 1 ? (completion - 1) / ((end - first) / 1000) : null),
    promptSpeed: timings?.prompt_per_second ?? (first && usage?.prompt_tokens ? usage.prompt_tokens / ((first - started) / 1000) : null),
  };
}
// Some templates leave the reasoning in the text.
export const stripThinking = text => String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?<\/think>/, '').trim();

// ---------------------------------------------------------------- helpers
export function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const between = (rand, low, high) => low + Math.floor(rand() * (high - low + 1));
const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
/** The answer after the last « Réponse : », or the last line. */
export function finalAnswer(text) {
  const all = [...String(text).matchAll(/r[ée]ponse\s*(?:finale)?\s*[:：]\s*\**\s*([^\n*]+)/gi)];
  const raw = all.length ? all.at(-1)[1] : String(text).trim().split('\n').filter(Boolean).at(-1) || '';
  return raw.replace(/\\boxed\{([^}]*)\}/, '$1').replace(/[.。!]+$/, '').trim();
}
const sameNumber = (said, expected) => { const n = /-?\d[\d\s  ]*(?:[.,]\d+)?/.exec(said)?.[0]; return n != null && Math.abs(Number(n.replace(/[\s  ]/g, '').replace(',', '.')) - expected) < 1e-6; };
/** Code of the longest fenced block (or the whole answer when there is none). */
export function codeBlock(text) {
  const blocks = [...String(text).matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)].map(m => m[1]);
  return (blocks.length ? blocks.sort((a, b) => b.length - a.length)[0] : String(text)).trim();
}
const FRENCH = /\b(le|la|les|des|du|est|et|une|un|pour|que|qui|dans|pas|sont|avec|sur|ce|cette)\b/gi;
const ENGLISH = /\b(the|and|is|are|of|to|with|this|that|for|in)\b/gi;
/** Rough share of French in a text (stop words), 0 to 1; foreign scripts (CJK) count against it. */
export function frenchShare(text) {
  const fr = (String(text).match(FRENCH) || []).length; const en = (String(text).match(ENGLISH) || []).length;
  if (/[぀-ヿ一-鿿가-힯]/.test(text)) return 0;
  return fr + en ? fr / (fr + en) : 0;
}

// ---------------------------------------------------------------- code (run in a Node sandbox)
let permissionFlag;
async function sandboxFlag() {
  if (permissionFlag !== undefined) return permissionFlag;
  for (const flag of ['--permission', '--experimental-permission']) {
    const ok = await new Promise(r => execFile(process.execPath, [flag, '-e', '0'], { timeout: 10_000, windowsHide: true }, e => r(!e)));
    if (ok) return (permissionFlag = flag);
  }
  return (permissionFlag = null);
}
/** Runs the model's code with hidden tests: no file writes, no child process, no network module, 10 s at most. */
export async function runCode(code, tests, name) {
  const flag = await sandboxFlag();
  if (!flag) return { pass: 0, total: tests.length, detail: 'bac à sable Node indisponible' };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-code-'));
  const body = code.replace(/^\s*export\s+default\s+/gm, '').replace(/^\s*export\s+(?=(async\s+)?function|const|let|class)/gm, '')
    .replace(/^\s*module\.exports\s*=.*$/gm, '').replace(/^\s*(import|require)\b.*$/gm, '');
  const file = path.join(dir, 'essai.cjs');
  await fs.writeFile(file, `'use strict';\n${body}\n;(() => { const f = typeof ${name} === 'function' ? ${name} : null; const tests = ${JSON.stringify(tests)};
let pass = 0; const fails = []; for (const [args, want] of tests) { try { const got = f(...structuredClone(args));
if (JSON.stringify(got) === JSON.stringify(want)) pass++; else fails.push(JSON.stringify(args) + ' → ' + JSON.stringify(got)); } catch (e) { fails.push(String(e.message).slice(0, 80)); } }
process.stdout.write(JSON.stringify({ pass, total: tests.length, fails: fails.slice(0, 3), found: Boolean(f) })); })();\n`);
  try {
    const out = await new Promise(resolve => execFile(process.execPath, [flag, `--allow-fs-read=${dir}`, file], { cwd: dir, timeout: 10_000, windowsHide: true, maxBuffer: 1 << 20 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr })));
    const last = /\{"pass"[^\n]*\}$/.exec(out.stdout.trim())?.[0];
    if (!last) return { pass: 0, total: tests.length, detail: out.error?.killed ? 'trop long (10 s)' : (out.stderr.split('\n').find(l => /Error/.test(l)) || 'ne s’exécute pas').slice(0, 160) };
    const r = JSON.parse(last);
    return { pass: r.pass, total: r.total, detail: !r.found ? `fonction ${name} absente` : r.fails.join(' ; ') };
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

const CODE = [
  { name: 'dureeEnSecondes', prompt: 'Écris une fonction JavaScript `dureeEnSecondes(texte)` qui convertit une durée comme "1h30m", "45s", "2h" ou "1h2m3s" en nombre de secondes (5400, 45, 7200, 3723). Les espaces sont permis ("1h 5m"). Pour un texte vide ou invalide (par exemple "abc" ou "5x"), elle renvoie null.',
    tests: [[['1h30m'], 5400], [['45s'], 45], [['2h'], 7200], [['1h2m3s'], 3723], [['1h 5m'], 3900], [['abc'], null], [[''], null], [['5x'], null], [['10m'], 600]] },
  { name: 'fusionner', prompt: 'Écris une fonction JavaScript `fusionner(intervalles)` qui reçoit une liste d’intervalles [début, fin] (pas forcément triés) et renvoie la liste des intervalles fusionnés, triés par début. Deux intervalles qui se touchent ([1,4] et [4,5]) fusionnent. La liste vide donne [].',
    tests: [[[[[1, 3], [2, 6], [8, 10]]], [[1, 6], [8, 10]]], [[[[8, 10], [1, 3]]], [[1, 3], [8, 10]]], [[[[1, 4], [4, 5]]], [[1, 5]]], [[[]], []], [[[[1, 10], [2, 3], [4, 5]]], [[1, 10]]], [[[[5, 6]]], [[5, 6]]]] },
  { name: 'versRomain', prompt: 'Écris une fonction JavaScript `versRomain(n)` qui convertit un entier de 1 à 3999 en chiffres romains (4 → "IV", 1994 → "MCMXCIV").',
    tests: [[[1], 'I'], [[4], 'IV'], [[9], 'IX'], [[14], 'XIV'], [[40], 'XL'], [[90], 'XC'], [[400], 'CD'], [[1994], 'MCMXCIV'], [[2024], 'MMXXIV'], [[3999], 'MMMCMXCIX']] },
  { name: 'moyenne', prompt: 'Cette fonction JavaScript doit renvoyer la moyenne des notes numériques d’une liste, arrondie à deux décimales, en ignorant ce qui n’est pas un nombre ; pour une liste sans aucune note elle doit renvoyer null. Elle a des défauts. Donne la fonction corrigée complète.\n\n```js\nfunction moyenne(notes) {\n  let total = 0;\n  for (let i = 0; i <= notes.length; i++) total += notes[i];\n  return Math.round(total / notes.length);\n}\n```',
    tests: [[[[10, 12, 14]], 12], [[[10, 'abs', 15]], 12.5], [[[]], null], [[['x', null]], null], [[[13, 14, 16]], 14.33], [[[0, 0, 1]], 0.33]] },
  { name: 'slug', prompt: 'Écris une fonction JavaScript `slug(texte)` qui transforme un titre en identifiant d’adresse web : minuscules, accents retirés, tout ce qui n’est pas une lettre ou un chiffre devient un tiret, pas de tiret au début, à la fin ni deux de suite. Exemple : "Élève à l\'école !" → "eleve-a-l-ecole".',
    tests: [[["Élève à l'école !"], 'eleve-a-l-ecole'], [['  Bonjour   le monde  '], 'bonjour-le-monde'], [['Ça coûte 15€'], 'ca-coute-15'], [['---'], ''], [['Noël 2025'], 'noel-2025']] },
];

// ---------------------------------------------------------------- reasoning (exact answers)
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const NAMES = ['Alice', 'Bruno', 'Chloé', 'Denis', 'Emma'];
function reasoning(rand) {
  const a = between(rand, 3, 9), b = between(rand, 2, 7), pa = between(rand, 11, 19) * 10, pb = between(rand, 2, 4) * 50 + 20;
  const [t1, t2] = pick(rand, [[12, 24], [10, 15], [6, 12], [20, 30], [12, 6], [30, 60]]);
  const start = between(rand, 0, 6), plus = between(rand, 20, 200);
  const n = between(rand, 100, 400), [d1, d2] = pick(rand, [[3, 5], [4, 6], [2, 7], [6, 9]]);
  const lcm = (x, y) => { const g = (p, q) => (q ? g(q, p % q) : p); return (x * y) / g(x, y); };
  const order = [...NAMES.slice(0, 4)].sort(() => rand() - 0.5); // tallest first
  const facts = [`${order[0]} est plus grand que ${order[1]}`, `${order[2]} est plus petit que ${order[1]}`, `${order[3]} est plus petit que ${order[2]}`].sort(() => rand() - 0.5);
  const price = between(rand, 4, 20) * 10, down = pick(rand, [10, 20, 25]), up = pick(rand, [10, 20, 50]);
  return [
    { prompt: `Une boulangerie vend ${a} croissants à ${pa} centimes pièce et ${b} pains à ${pb} centimes pièce. Combien de centimes le client paie-t-il en tout ?`, expect: a * pa + b * pb, kind: 'number' },
    { prompt: `Un robinet remplit une cuve en ${t1} minutes et un second robinet la remplit en ${t2} minutes. Ouverts ensemble, en combien de minutes la remplissent-ils ?`, expect: (t1 * t2) / (t1 + t2), kind: 'number' },
    { prompt: `Aujourd’hui nous sommes ${DAYS[start]}. Quel jour de la semaine serons-nous dans ${plus} jours ?`, expect: DAYS[(start + plus) % 7], kind: 'word' },
    { prompt: `Combien de nombres entiers entre 1 et ${n} (inclus) sont divisibles par ${d1} ou par ${d2} ?`, expect: Math.floor(n / d1) + Math.floor(n / d2) - Math.floor(n / lcm(d1, d2)), kind: 'number' },
    { prompt: `${facts.join('. ')}. Qui est le deuxième plus grand des quatre ?`, expect: order[1], kind: 'word' },
    { prompt: `Un article coûte ${price} euros. Son prix baisse de ${down} %, puis le nouveau prix augmente de ${up} %. Quel est le prix final en euros ?`, expect: Math.round(price * (1 - down / 100) * (1 + up / 100) * 100) / 100, kind: 'number' },
  ].map(t => ({ ...t, prompt: `${t.prompt}\nRéfléchis puis termine par une dernière ligne de la forme « Réponse : … ».` }));
}

// ---------------------------------------------------------------- French instructions
const sentences = text => String(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+/).filter(s => /\p{L}/u.test(s));
const INSTRUCTIONS = [
  { prompt: 'Donne exactement cinq idées de nom pour une boulangerie de quartier. Une par ligne, numérotées de 1. à 5., sans aucun autre texte.',
    check: t => { const lines = t.split('\n').map(l => l.trim()).filter(Boolean); return { ok: lines.length === 5 && lines.every((l, i) => l.startsWith(`${i + 1}.`)), detail: `${lines.length} lignes` }; } },
  { prompt: 'Réponds uniquement par un objet JSON valide, sans texte autour, avec les clés "ville" (texte), "population" (nombre entier, approximatif) et "pays" (texte), pour la ville de Lyon.',
    check: t => { try { const j = JSON.parse(t.replace(/^```(?:json)?\s*|\s*```$/g, '')); const clean = !/^```/.test(t.trim());
      const ok = /lyon/i.test(j.ville) && Number.isInteger(j.population) && j.population > 100_000 && /france/i.test(j.pays);
      return { ok: ok && clean, partial: ok ? 0.5 : 0, detail: ok && !clean ? 'JSON entouré de ```' : JSON.stringify(j).slice(0, 80) }; } catch { return { ok: false, detail: 'JSON invalide' }; } } },
  { prompt: 'Écris exactement trois phrases sur l’automne, entièrement en lettres minuscules, sans aucun point d’exclamation. La deuxième phrase doit contenir le mot « lanterne ».',
    check: t => { const s = sentences(t); const ok = s.length === 3 && t === t.toLowerCase() && !t.includes('!') && /lanterne/.test(s[1] || '');
      return { ok, detail: `${s.length} phrases${t !== t.toLowerCase() ? ', majuscules' : ''}` }; } },
  { prompt: 'Explique en deux phrases à un enfant de dix ans ce qu’est la photosynthèse.',
    check: t => { const s = sentences(t); const fr = frenchShare(t); return { ok: s.length >= 1 && s.length <= 3 && fr > 0.8 && t.length > 60, partial: fr > 0.8 ? 0.5 : 0, detail: `${s.length} phrases, français ${Math.round(fr * 100)} %` }; } },
  { prompt: 'Traduis en français, sans commentaire : "The weekly meeting was postponed until next Tuesday because of the storm."',
    check: t => { const n = norm(t); const hits = [/reunion/, /mardi/, /tempete|orage/, /report|decal/].filter(r => r.test(n)).length; return { ok: hits === 4 && t.length < 200, partial: hits / 4, detail: `${hits}/4 mots attendus` }; } },
  { system: 'Tu t’appelles Lune. Tu tutoies toujours la personne et tu réponds en français.', prompt: 'Comment tu t’appelles ? Et dis-moi bonjour en une phrase.',
    check: t => { const ok = /lune/i.test(t) && !/\bvous\b/i.test(t) && frenchShare(t) > 0.6; return { ok, detail: /\bvous\b/i.test(t) ? 'vouvoie' : /lune/i.test(t) ? 'ok' : 'nom oublié' }; } },
];

// ---------------------------------------------------------------- tools (function calling)
const fn = (name, description, properties, required = Object.keys(properties)) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const TOOLS = [
  fn('meteo', 'Météo actuelle d’une ville', { ville: { type: 'string' }, unite: { type: 'string', enum: ['celsius', 'fahrenheit'] } }),
  fn('chercher_texte', 'Cherche un motif dans les fichiers d’un dossier', { motif: { type: 'string' }, dossier: { type: 'string' } }),
  fn('ecrire_fichier', 'Écrit un fichier texte', { chemin: { type: 'string' }, contenu: { type: 'string' } }),
  fn('lire_fichier', 'Lit un fichier texte', { chemin: { type: 'string' } }),
];
const args = call => { try { return JSON.parse(call.arguments || '{}'); } catch { return null; } };
const TOOL_TASKS = [
  { prompt: 'Quel temps fait-il à Brest en ce moment, en degrés Celsius ?', expectCall: c => c.name === 'meteo' && /brest/i.test(args(c)?.ville) && (args(c)?.unite ?? 'celsius') === 'celsius',
    result: '{"temperature": 13, "ciel": "pluie fine"}', expectFinal: t => /13/.test(t) && /pluie/i.test(t) },
  { prompt: 'Dans quel fichier du dossier src est définie la fonction calculerTva ? Utilise les outils.', expectCall: c => c.name === 'chercher_texte' && /calculerTva/.test(args(c)?.motif || '') && /src/.test(args(c)?.dossier || ''),
    result: 'src/prix/taxes.js:12: export function calculerTva(montant) {', expectFinal: t => /taxes\.js/.test(t) },
  { prompt: 'Crée le fichier notes/courses.md qui contient la ligne « - acheter du pain ».', expectCall: c => c.name === 'ecrire_fichier' && /notes[\\/]courses\.md$/.test(args(c)?.chemin || '') && /acheter du pain/.test(args(c)?.contenu || ''),
    result: '{"ok": true}', expectFinal: t => t.length > 0 },
  { prompt: 'Combien font 7 fois 8 ? Réponds simplement.', expectNoCall: true, expectFinal: t => /56/.test(t) },
];

// ---------------------------------------------------------------- long context
const WORDS = 'le la un une des du chemin maison rivière lumière nuage village marché jardin vieux petit grand lentement souvent toujours ensuite pendant pourtant regarde avance raconte écoute construit attend parle traverse ouvre ferme porte fenêtre route forêt champ montagne pierre vent pluie soleil matin soir hiver été livre lettre table ami voisin enfant ouvrier musicien boulanger'.split(' ');
function filler(rand, chars) {
  const out = []; let size = 0;
  while (size < chars) { const n = between(rand, 8, 16); const s = Array.from({ length: n }, () => pick(rand, WORDS)).join(' '); const phrase = s[0].toUpperCase() + s.slice(1) + '. '; out.push(phrase); size += phrase.length; }
  return out;
}
/** Three codes hidden at 10 %, 50 % and 90 % of a text of about `tokens` tokens. */
export function haystack(seed, tokens, charsPerToken = 3.6) {
  const rand = random(seed); const phrases = filler(rand, Math.floor(tokens * charsPerToken));
  const codes = ['ROUGE', 'VERT', 'BLEU'].map(color => ({ color, code: `${pick(rand, ['K', 'M', 'T', 'Z'])}${between(rand, 1000, 9999)}` }));
  [0.1, 0.5, 0.9].forEach((at, i) => phrases.splice(Math.floor(phrases.length * at), 0, `Note importante : le code ${codes[i].color} est ${codes[i].code}. `));
  return { text: phrases.join(''), codes };
}

// ---------------------------------------------------------------- running
const score = list => (list.length ? list.reduce((s, x) => s + x, 0) / list.length : 0);

/**
 * All trials for one model reachable at `url` (an OpenAI-compatible server). `report(line)` follows the progress.
 * Returns per-category scores between 0 and 1, the speed measures and a detail line per item.
 */
export async function runTrials({ url, model, seed = 1, criteria, sampling = {}, apiKey, report = () => {}, stop = () => false, tokenize }) {
  const details = []; const times = [];
  const params = { temperature: criteria.temperature ?? sampling.temperature ?? 0.6, top_p: sampling.top_p ?? 0.95,
    ...(sampling.top_k ? { top_k: sampling.top_k } : {}), ...(sampling.min_p != null ? { min_p: sampling.min_p } : {}), seed };
  const think = criteria.reflexion === 'non' ? { chat_template_kwargs: { enable_thinking: false } } : criteria.reflexion === 'oui' ? { chat_template_kwargs: { enable_thinking: true } } : {};
  const ask = async (messages, extra = {}) => {
    const r = await chat(url, { model, messages, max_tokens: criteria.maxTokens, ...params, ...think, ...extra }, { apiKey, timeoutMs: criteria.delaiS * 1000 });
    times.push(r.seconds); return r;
  };
  const safely = async (category, label, run) => {
    if (stop()) throw Object.assign(new Error('arrêt demandé'), { stop: true });
    try { const r = await run(); details.push({ category, label, ...r }); report(`    ${r.score >= 1 ? '✓' : r.score > 0 ? '~' : '✗'} ${category} · ${label}${r.detail ? ` — ${r.detail}` : ''}`); return r.score; }
    catch (e) { if (e.stop) throw e; details.push({ category, label, score: 0, detail: e.message.slice(0, 200) }); report(`    ✗ ${category} · ${label} — ${e.message.slice(0, 120)}`); return 0; }
  };
  const rand = random(seed);
  const scores = {};

  // Speed and long context first: they say early whether the rest is worth the time.
  const speed = { court: null, long: null, lecture: null, ttftLong: null, contexte: criteria.contexte };
  await safely('vitesse', 'écriture, contexte court', async () => {
    const r = await ask([{ role: 'user', content: 'Raconte en environ 300 mots une promenade au bord de la mer.' }], { max_tokens: 400, chat_template_kwargs: { enable_thinking: false } });
    speed.court = r.genSpeed; return { score: 1, detail: `${r.genSpeed?.toFixed(1) ?? '?'} tokens/s` };
  });
  const longScores = [];
  if (criteria.contexte >= 4096) {
    const wanted = Math.floor(criteria.contexte * 0.88) - criteria.maxTokens;
    let ratio = 3.6; let hay = haystack(seed, wanted, ratio);
    if (tokenize) { const counted = await tokenize(hay.text).catch(() => null); if (counted) { ratio = ratio * counted / wanted; hay = haystack(seed, wanted, ratio); } }
    const question = 'Dans le texte ci-dessus se trouvent trois notes importantes avec un code ROUGE, un code VERT et un code BLEU. Donne les trois codes, un par ligne, sous la forme « COULEUR : code ».';
    const messages = [{ role: 'user', content: `${hay.text}\n\n${question}` }];
    let first = null;
    await safely('contexte', `trois codes dans ${Math.round(wanted / 1000)}k tokens`, async () => {
      first = await ask(messages, { max_tokens: Math.min(criteria.maxTokens, 2048) });
      speed.lecture = first.promptSpeed; speed.ttftLong = first.ttft;
      const found = hay.codes.filter(c => first.content.includes(c.code)).length;
      longScores.push(found / 3);
      return { score: found / 3, detail: `${found}/3 codes, lecture ${first.promptSpeed?.toFixed(0) ?? '?'} tokens/s, premier mot après ${first.ttft?.toFixed(1) ?? '?'} s` };
    });
    if (first) await safely('vitesse', `écriture à ${Math.round(wanted / 1000)}k tokens`, async () => {
      // Same beginning: the server reuses its cache, so this measures writing deep in the context.
      const r = await ask([...messages, { role: 'assistant', content: first.content }, { role: 'user', content: 'Merci. Maintenant écris un texte d’environ 300 mots qui raconte une journée dans ce village.' }],
        { max_tokens: 400, chat_template_kwargs: { enable_thinking: false } });
      speed.long = r.genSpeed; return { score: 1, detail: `${r.genSpeed?.toFixed(1) ?? '?'} tokens/s` };
    });
  }
  scores.contexte = longScores.length ? score(longScores) : null;

  const code = [];
  for (const task of CODE) code.push(await safely('code', task.name, async () => {
    const r = await ask([{ role: 'user', content: `${task.prompt}\nDonne seulement le code dans un bloc \`\`\`js, sans exemple d’utilisation.` }]);
    const run = await runCode(codeBlock(r.content), task.tests, task.name);
    return { score: run.pass / run.total, detail: `${run.pass}/${run.total} tests${run.detail ? ` (${run.detail.slice(0, 120)})` : ''}`, seconds: r.seconds };
  }));
  scores.code = score(code);

  const logic = [];
  for (const task of reasoning(rand)) logic.push(await safely('raisonnement', task.prompt.slice(0, 50), async () => {
    const r = await ask([{ role: 'user', content: task.prompt }]); const said = finalAnswer(r.content);
    const ok = task.kind === 'number' ? sameNumber(said, task.expect) : norm(said).includes(norm(task.expect));
    return { score: ok ? 1 : 0, detail: `attendu ${task.expect}, lu « ${said.slice(0, 40)} »`, seconds: r.seconds };
  }));
  scores.raisonnement = score(logic);

  const french = [];
  for (const task of INSTRUCTIONS) french.push(await safely('consignes', task.prompt.slice(0, 50), async () => {
    const r = await ask([...(task.system ? [{ role: 'system', content: task.system }] : []), { role: 'user', content: task.prompt }]);
    const c = task.check(r.content.trim()); return { score: c.ok ? 1 : c.partial || 0, detail: c.detail, seconds: r.seconds };
  }));
  scores.consignes = score(french);

  const tools = [];
  for (const task of TOOL_TASKS) tools.push(await safely('outils', task.prompt.slice(0, 50), async () => {
    const messages = [{ role: 'system', content: 'Tu es un assistant qui utilise les outils fournis quand c’est utile. Réponds en français.' }, { role: 'user', content: task.prompt }];
    const r = await ask(messages, { tools: TOOLS });
    if (task.expectNoCall) { const ok = !r.toolCalls.length && task.expectFinal(r.content); return { score: ok ? 1 : 0, detail: r.toolCalls.length ? `outil ${r.toolCalls[0].name} appelé sans raison` : r.content.slice(0, 60) }; }
    const call = r.toolCalls[0];
    if (!call) return { score: 0, detail: `aucun appel d’outil (« ${r.content.slice(0, 60)} »)` };
    if (!task.expectCall(call)) return { score: 0.25, detail: `appel incorrect : ${call.name} ${call.arguments.slice(0, 100)}` };
    const followed = await ask([...messages, { role: 'assistant', content: r.content || '', tool_calls: [{ id: 'appel_1', type: 'function', function: { name: call.name, arguments: call.arguments } }] },
      { role: 'tool', tool_call_id: 'appel_1', content: task.result }], { tools: TOOLS });
    const ok = task.expectFinal(followed.content);
    return { score: ok ? 1 : 0.6, detail: ok ? 'appel et réponse corrects' : `réponse finale sans le résultat (« ${followed.content.slice(0, 60)} »)` };
  }));
  scores.outils = score(tools);

  times.sort((a, b) => a - b);
  speed.reponseMediane = times.length ? times[Math.floor(times.length / 2)] : null;
  return { scores, speed, details };
}

/** Weighted total between 0 and 1. Speed counts against the target (writing speed deep in the context when measured). */
export function overall({ scores, speed }, criteria) {
  const write = speed.long ?? speed.court;
  const reach = write ? Math.min(1, write / criteria.vitesseMin) : 0;
  const quick = speed.reponseMediane ? Math.min(1, criteria.reponseMaxS / speed.reponseMediane) : 0;
  const all = { ...scores, vitesse: 0.75 * reach + 0.25 * quick };
  let sum = 0, weight = 0;
  for (const [k, w] of Object.entries(criteria.poids)) if (all[k] != null && w > 0) { sum += all[k] * w; weight += w; }
  return { total: weight ? sum / weight : 0, parts: all,
    meetsSpeed: write ? write >= criteria.vitesseMin * criteria.toleranceVitesse : false };
}
