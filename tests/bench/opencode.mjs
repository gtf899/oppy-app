// Same scenarios as run.mjs, driven through OpenCode (`opencode run`) for a like-for-like comparison.
//   node tests/bench/opencode.mjs [--only id,id] [--repeat N] [--timeout 360]
// Isolation: XDG_* and OPENCODE_CONFIG point to a temp folder, so the user's OpenCode history, config,
// AGENTS.md and MCP servers are neither read nor changed. Same router and model as run.mjs.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { SCENARIOS, BENCHMARK_VERSION } from './scenarios.mjs';
import { benchmarkOptions } from './options.mjs';
import { assertLocalUrl, assertOpenCodeConfigLocal, freeEnv, readJson, liveWriter } from './gratuit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
let options;
try { options = benchmarkOptions(process.argv.slice(2), SCENARIOS, { openCode: true }); }
catch (error) { console.error(error.message); process.exit(1); }
const { repeat, timeoutS, trials } = options;
const EXE = process.env.OPENCODE_EXE || path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'opencode-ai', 'node_modules', 'opencode-windows-x64', 'bin', 'opencode.exe');
const SOURCE_CONFIG = process.env.OPENCODE_BENCH_CONFIG || path.join(HERE, 'opencode.bench.json');
const base = await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-bench-'));
for (const d of ['c', 'd', 's', 'k']) await fs.mkdir(path.join(base, d));
// Banc gratuit : la configuration utilisée est une copie, vérifiée locale (fournisseurs, modèle, partage),
// avec le routeur et le modèle demandés quand --router / --model sont donnés.
let CONFIG; let model;
try {
  const config = readJson(SOURCE_CONFIG);
  const local = config.enabled_providers?.[0];
  if (options.router && process.argv.includes('--router')) config.provider[local].options.baseURL = `${assertLocalUrl(options.router).origin}/v1`;
  if (options.wanted) {
    const models = config.provider[local].models ||= {};
    if (!models[options.wanted]) models[options.wanted] = structuredClone(Object.values(models).find(m => m.tool_call) || { name: options.wanted, tool_call: true, reasoning: true });
    config.model = `${local}/${options.wanted}`;
  }
  config.share = 'disabled'; config.autoupdate = false;
  assertOpenCodeConfigLocal(config);
  model = String(config.model || '').split('/').slice(1).join('/');
  CONFIG = path.join(base, 'opencode.bench.json');
  await fs.writeFile(CONFIG, JSON.stringify(config, null, 2));
} catch (error) { console.error(error.message); await fs.rm(base, { recursive: true, force: true }).catch(() => {}); process.exit(1); }
const live = liveWriter('opencode');
await live('meta', { model, total: trials.length, timeoutS });

async function drive(scenario) {
  const dir = path.join(base, `${scenario.id}-${scenario.run}`); await fs.mkdir(dir, { recursive: true });
  for (const [file, content] of Object.entries(scenario.files)) { await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true }); await fs.writeFile(path.join(dir, file), content); }
  // freeEnv : aucune clé d'API ni jeton hérité (Anthropic, OpenAI, OpenRouter…) n'atteint OpenCode.
  const env = freeEnv({ XDG_CONFIG_HOME: path.join(base, 'c'), XDG_DATA_HOME: path.join(base, 'd'), XDG_STATE_HOME: path.join(base, 's'), XDG_CACHE_HOME: path.join(base, 'k'), OPENCODE_CONFIG: CONFIG, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_SHARE: '1' });
  return new Promise(resolve => {
    const child = spawn(EXE, ['run', scenario.prompt, '--format', 'json', '--dir', dir], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const started = Date.now(); let buffer = ''; let stderr = ''; let timedOut = false; let tools = 0; let toolErrors = 0; let tokens = 0; let lastText = ''; let stepText = ''; const transcript = []; const errors = [];
    const timer = setTimeout(() => { timedOut = true; try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }, timeoutS * 1000);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    function readLine(line) {
        line = line.trim(); if (!line) return;
        let e; try { e = JSON.parse(line); } catch { return; }
        if (e.type === 'tool_use') { tools++; if (e.part?.state?.status === 'error') toolErrors++; transcript.push(`→ ${e.part?.tool} ${JSON.stringify(e.part?.state?.input || {}).slice(0, 160)}`); live('tool_start', { name: e.part?.tool }); }
        else if (e.type === 'text') { stepText += e.part?.text || ''; live('delta', { text: e.part?.text || '' }); }
        else if (e.type === 'reasoning') live('reasoning', { text: e.part?.text || '' });
        else if (e.type === 'step_start') stepText = '';
        else if (e.type === 'step_finish') { tokens += e.part?.tokens?.total || 0; if (stepText) { lastText = stepText; transcript.push(`« ${stepText.slice(0, 300)} »`); } }
        else if (e.type === 'error') errors.push(typeof e.error === 'string' ? e.error : e.error?.message || e.error?.data?.message || 'Erreur OpenCode.');
    }
    child.stdout.on('data', chunk => {
      buffer += chunk; let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        readLine(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1);
      }
    });
    child.on('close', async (exitCode, signal) => {
      clearTimeout(timer);
      readLine(buffer);
      let verdict; try { verdict = await scenario.check(dir, lastText); } catch (e) { verdict = { ok: false, detail: `vérification impossible : ${e.message}` }; }
      const completed = exitCode === 0 && !errors.length && Boolean(lastText.trim());
      const detail = timedOut ? `délai de ${timeoutS} s dépassé` : exitCode !== 0 ? `OpenCode interrompu : code ${exitCode}, signal ${signal || 'aucun'}. ${stderr.slice(0, 300)}`
        : errors[0] || (!completed ? 'OpenCode a terminé sans réponse finale.' : verdict.detail);
      resolve({ id: scenario.id, title: scenario.title, run: scenario.run, ok: Boolean(verdict.ok) && !timedOut && completed, detail, exitCode,
        seconds: Math.round((Date.now() - started) / 1000), tools, toolErrors, tokens, transcript });
    });
    child.on('error', e => { clearTimeout(timer); resolve({ id: scenario.id, title: scenario.title, run: scenario.run, ok: false, detail: e.message, seconds: 0, tools: 0, toolErrors: 0, tokens: 0, transcript: [] }); });
  });
}

const results = [];
for (const scenario of trials) {
  await live('scenario', { id: scenario.id, title: scenario.title, prompt: scenario.prompt, index: results.length + 1 });
  process.stdout.write(`• ${scenario.id}${repeat > 1 ? ` #${scenario.run}` : ''} … `);
  const r = await drive(scenario); results.push(r);
  await live('verdict', { ok: r.ok, detail: r.detail, seconds: r.seconds, tools: r.tools });
  console.log(`${r.ok ? 'OK' : 'KO'} (${r.seconds} s, ${r.tools} outils, ${r.tokens} tokens) ${r.detail || ''}`);
}
const passed = results.filter(r => r.ok).length;
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
const outDir = path.join(ROOT, 'output', 'bench'); await fs.mkdir(outDir, { recursive: true });
await fs.writeFile(path.join(outDir, `opencode-${stamp}.json`), JSON.stringify({ meta: { benchmarkVersion: BENCHMARK_VERSION, when: new Date().toISOString(), tool: 'opencode', model, timeoutS, passed, total: results.length }, results }, null, 2));
const md = [`# Banc OpenCode du ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, '', `**${passed} / ${results.length} réussis.**`, '', '| Scénario | Résultat | Durée | Outils (erreurs) | Tokens | Détail |', '|---|---|---|---|---|---|',
  ...results.map(r => `| ${r.title}${repeat > 1 ? ` #${r.run}` : ''} | ${r.ok ? 'réussi' : 'raté'} | ${r.seconds} s | ${r.tools} (${r.toolErrors}) | ${r.tokens} | ${String(r.detail || '').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 120)} |`)].join('\n');
await fs.writeFile(path.join(outDir, `opencode-${stamp}.md`), md + '\n');
console.log(`\n${passed} / ${results.length} réussis — ${path.join(outDir, `opencode-${stamp}.md`)}`);
console.log(`RAPPORT ${path.join(outDir, `opencode-${stamp}.json`)}`);
await live('end', { passed, total: results.length, report: path.join(outDir, `opencode-${stamp}.md`) });
await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
process.exit(passed === results.length ? 0 : 1);
