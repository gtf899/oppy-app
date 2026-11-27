// Tableau comparatif chiffré à partir des rapports JSON des bancs (OPPY, OpenCode, Claude Code).
//   node tests/bench/comparer.mjs rapport1.json rapport2.json …   (rapports donnés)
//   node tests/bench/comparer.mjs --derniers                       (dernier rapport de chaque outil dans output/bench)
// N'appelle aucun modèle. Signale tout écart qui fausserait la comparaison (corpus, modèle, scénarios, répétitions).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'output', 'bench');
const NAMES = { oppy: 'OPPY', opencode: 'OpenCode', 'claude-code': 'Claude Code' };
const toolOf = data => data.meta?.tool || (data.meta?.router ? 'oppy' : 'inconnu');

async function latest() {
  let files = []; try { files = (await fs.readdir(OUT)).filter(f => f.endsWith('.json') && !f.startsWith('comparatif-')); } catch {}
  const best = new Map();
  for (const file of files) {
    let data; try { data = JSON.parse(await fs.readFile(path.join(OUT, file), 'utf8')); } catch { continue; }
    if (!data.meta || !Array.isArray(data.results)) continue;
    const tool = toolOf(data); const when = Date.parse(data.meta.when || 0) || 0;
    if (!best.has(tool) || best.get(tool).when < when) best.set(tool, { file: path.join(OUT, file), when });
  }
  return [...best.values()].map(b => b.file);
}

const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const fmt = (x, unit = '', digits = 1) => x === null || x === undefined || Number.isNaN(x) ? '—' : `${Number(x.toFixed(digits)).toLocaleString('fr-FR')}${unit}`;

export async function compare(files) {
  const reports = [];
  for (const file of files) { const data = JSON.parse(await fs.readFile(file, 'utf8')); reports.push({ file, tool: toolOf(data), meta: data.meta, results: data.results }); }
  if (!reports.length) throw new Error('Aucun rapport à comparer.');
  const warnings = [];
  const versions = new Set(reports.map(r => r.meta.benchmarkVersion)); if (versions.size > 1) warnings.push(`Corpus différents (versions ${[...versions].join(', ')}) : comparaison non valable.`);
  const models = new Set(reports.map(r => r.meta.model).filter(Boolean)); if (models.size > 1) warnings.push(`Modèles différents : ${[...models].join(', ')}.`);
  const keyOf = r => r.results.map(x => `${x.id}#${x.run ?? 1}`).sort().join(',');
  if (new Set(reports.map(keyOf)).size > 1) warnings.push('Les rapports ne couvrent pas exactement les mêmes scénarios et répétitions.');
  for (const r of reports) if (r.meta.stopped) warnings.push(`${NAMES[r.tool] || r.tool} : arrêt de précaution (${r.meta.stopped}).`);
  for (const r of reports) if (r.meta.mode && r.meta.mode !== 'work') warnings.push(`OPPY en mode ${r.meta.mode} (les autres outils travaillent dans un dossier de projet).`);

  const rows = reports.map(r => {
    const xs = r.results; const ok = xs.filter(x => x.ok);
    const tokens = xs.map(x => x.tokens).filter(t => typeof t === 'number' && t > 0);
    return { name: NAMES[r.tool] || r.tool, passed: ok.length, total: xs.length, rate: xs.length ? 100 * ok.length / xs.length : null,
      median: median(xs.map(x => x.seconds)), mean: mean(xs.map(x => x.seconds)), medianOk: median(ok.map(x => x.seconds)),
      tools: mean(xs.map(x => x.tools || 0)), toolErrors: xs.reduce((a, x) => a + (x.toolErrors || 0), 0), tokens: mean(tokens) };
  });
  const ids = [...new Set(reports.flatMap(r => r.results.map(x => x.id)))];
  const cell = (r, id) => { const xs = r.results.filter(x => x.id === id); if (!xs.length) return '—'; const ok = xs.filter(x => x.ok).length; return `${ok}/${xs.length} · ${fmt(median(xs.map(x => x.seconds)), ' s', 0)}`; };
  const title = id => reports.flatMap(r => r.results).find(x => x.id === id)?.title || id;
  const when = new Date().toISOString();
  const md = [
    `# Comparaison chiffrée du ${when.slice(0, 16).replace('T', ' ')}`, '',
    `Modèle : ${[...models].join(', ') || 'inconnu'} · corpus version ${[...versions].join(', ')} · coût : gratuit (modèle local, aucun compte payant).`, '',
    ...(warnings.length ? ['**À lire avant de conclure :**', ...warnings.map(w => `- ${w}`), ''] : []),
    '| Outil | Réussis | Taux | Durée médiane | Durée moyenne | Médiane des réussites | Outils / essai | Erreurs d’outils | Tokens / essai |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map(r => `| ${r.name} | ${r.passed} / ${r.total} | ${fmt(r.rate, ' %', 0)} | ${fmt(r.median, ' s', 0)} | ${fmt(r.mean, ' s')} | ${fmt(r.medianOk, ' s', 0)} | ${fmt(r.tools)} | ${r.toolErrors} | ${fmt(r.tokens, '', 0)} |`),
    '', '## Par scénario (réussis / essais · durée médiane)', '',
    `| Scénario | ${reports.map(r => NAMES[r.tool] || r.tool).join(' | ')} |`, `|---|${reports.map(() => '---').join('|')}|`,
    ...ids.map(id => `| ${title(id)} | ${reports.map(r => cell(r, id)).join(' | ')} |`),
    '', '## Rapports', '', ...reports.map(r => `- ${NAMES[r.tool] || r.tool} : \`${path.relative(ROOT, r.file)}\` (${r.meta.when || 'date inconnue'})`),
    '', 'Tokens : OPPY ne les compte pas encore dans son rapport (« — »). Un succès exige le résultat vérifié sur disque et un tour terminé.',
  ].join('\n');
  await fs.mkdir(OUT, { recursive: true });
  const file = path.join(OUT, `comparatif-${when.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.md`);
  await fs.writeFile(file, md + '\n');
  return { file, md, rows, warnings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const files = args.includes('--derniers') ? await latest() : args;
  if (!files.length) { console.error('Usage : node tests/bench/comparer.mjs rapport.json … | --derniers'); process.exit(1); }
  try { const { file, md } = await compare(files); console.log(md); console.log(`\nComparatif écrit : ${file}`); }
  catch (error) { console.error(error.message); process.exit(1); }
}
