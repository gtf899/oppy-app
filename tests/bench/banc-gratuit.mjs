// Banc gratuit complet : les mêmes scénarios, le même modèle local, trois outils, puis un tableau comparatif.
//   node tests/bench/banc-gratuit.mjs [--outils oppy,opencode,claude-code] [--only id,id] [--repeat N]
//                                     [--timeout S] [--model ID] [--router http://127.0.0.1:8085]
// Rien de payant : routeur local exigé, clés retirées, comptes OpenCode et Claude Code jamais utilisés
// (voir gratuit.mjs). Les outils passent l'un après l'autre : un seul créneau modèle, mesures comparables.
// Vue en direct : OPPY_BANC_LIVE=fichier.jsonl reçoit les événements des trois bancs (pont AURORE de la suite).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS } from './scenarios.mjs';
import { benchmarkOptions } from './options.mjs';
import { assertLocalUrl, scrubProcessEnv, liveWriter } from './gratuit.mjs';
import { compare } from './comparer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNERS = { oppy: 'run.mjs', opencode: 'opencode.mjs', 'claude-code': 'claude-code.mjs' };

const argv = process.argv.slice(2);
let tools = Object.keys(RUNNERS); const passOn = [];
for (let i = 0; i < argv.length; i += 2) {
  if (argv[i] === '--outils') tools = String(argv[i + 1] || '').split(',').map(s => s.trim()).filter(Boolean);
  else passOn.push(argv[i], argv[i + 1]);
}
let options;
try {
  options = benchmarkOptions(passOn, SCENARIOS, { openCode: true });
  assertLocalUrl(options.router);
  const unknown = tools.filter(t => !RUNNERS[t]); if (unknown.length || !tools.length) throw new Error(`Outil inconnu : ${unknown.join(', ') || '(aucun)'}. Choix : ${Object.keys(RUNNERS).join(', ')}.`);
} catch (error) { console.error(error.message); process.exit(1); }
scrubProcessEnv();

// Un seul modèle pour tous : celui demandé, sinon celui que le banc OPPY choisirait.
let model = options.wanted;
if (!model) {
  try {
    const models = (await (await fetch(`${options.router}/v1/models`)).json()).data.map(m => m.id);
    model = models.find(m => /leger-64k$/.test(m)) || models[0];
  } catch (error) { console.error(`Routeur local injoignable (${options.router}) : ${error.message}`); process.exit(2); }
}
if (!model) { console.error('Aucun modèle sur le routeur.'); process.exit(2); }
// Options déjà validées, transmises telles quelles à chaque banc, avec le modèle fixé pour tous.
const args = [];
for (let i = 0; i < passOn.length; i += 2) if (passOn[i] !== '--model') args.push(passOn[i], passOn[i + 1]);
args.push('--model', model);
// Même délai pour tous (sinon OPPY aurait 480 s et les autres 360 s par défaut).
if (!passOn.includes('--timeout')) args.push('--timeout', '480');
console.log(`Banc gratuit — modèle ${model}, routeur ${options.router}, outils : ${tools.join(', ')}.`);

function runOne(tool) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(HERE, RUNNERS[tool]), ...args], { cwd: path.resolve(HERE, '..', '..'), env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; process.stdout.write(chunk); });
    child.on('close', code => resolve({ tool, code, report: /^RAPPORT (.+\.json)\s*$/m.exec(out)?.[1]?.trim() || null }));
    child.on('error', error => { console.error(`${tool} : ${error.message}`); resolve({ tool, code: -1, report: null }); });
  });
}

const done = [];
for (const tool of tools) {
  console.log(`\n=== ${tool} ===`);
  const r = await runOne(tool); done.push(r);
  if (!r.report) console.error(`${tool} : aucun rapport (code ${r.code}). Les autres outils continuent.`);
}
const reports = done.map(r => r.report).filter(Boolean);
if (!reports.length) { console.error('\nAucun rapport : rien à comparer.'); process.exit(1); }
const { file, md, rows } = await compare(reports);
console.log(`\n${md}\n\nComparatif écrit : ${file}`);
const live = liveWriter('banc');
for (const r of rows) await live('resultat', { text: `${r.name} : ${r.passed}/${r.total}, médiane ${r.median ?? '—'} s` });
await live('fin', { report: file });
process.exit(done.every(r => r.code === 0) ? 0 : 1);
