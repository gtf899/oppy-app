// Same scenarios as run.mjs, driven through Claude Code (`claude -p`) on the LOCAL model, for free.
//   node tests/bench/claude-code.mjs [--only id,id] [--repeat N] [--timeout 360] [--model ID] [--router http://127.0.0.1:8085]
//
// Gratuit, sans exception : Claude Code ne parle qu'au routeur local et n'utilise jamais ton compte.
//   - CLAUDE_CONFIG_DIR pointe vers un dossier temporaire : ta connexion Claude (OAuth, abonnement), tes réglages,
//     ta mémoire, tes plugins et tes serveurs MCP ne sont ni lus ni modifiés ;
//   - toutes les clés et jetons hérités sont retirés (freeEnv) et remplacés par une fausse clé, refusée
//     par Anthropic si jamais une requête partait ailleurs (donc aucun coût possible) ;
//   - ANTHROPIC_BASE_URL vise un relais sur 127.0.0.1 (localGate) qui ne parle qu'au routeur local ;
//     le banc s'arrête net si le relais ne voit passer aucune requête (Claude Code aurait ignoré l'adresse).
// Le routeur transmet /v1/messages (API Anthropic) à llama-server, qui la comprend.
// Les consignes : Claude Code lit CLAUDE.md, pas AGENTS.md. Comme le recommande sa documentation, chaque
// AGENTS.md du scénario reçoit à côté de lui un CLAUDE.md qui l'importe (« @AGENTS.md »). Les fichiers du
// scénario restent identiques, la vérification ne change pas.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { SCENARIOS, BENCHMARK_VERSION } from './scenarios.mjs';
import { benchmarkOptions } from './options.mjs';
import { assertLocalUrl, freeEnv, localGate, liveWriter } from './gratuit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
let options;
try { options = benchmarkOptions(process.argv.slice(2), SCENARIOS, { openCode: true }); assertLocalUrl(options.router); }
catch (error) { console.error(error.message); process.exit(1); }
const { repeat, timeoutS, trials, router } = options;
const EXE = process.env.CLAUDE_EXE || path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');

let model = options.wanted;
if (!model) {
  try {
    const models = (await (await fetch(`${router}/v1/models`)).json()).data.map(m => m.id);
    model = models.find(m => /leger-64k$/.test(m)) || models[0];
  } catch (error) { console.error(`Routeur local injoignable (${router}) : ${error.message}`); process.exit(2); }
}
if (!model) { console.error('Aucun modèle sur le routeur.'); process.exit(2); }

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-code-bench-'));
const configDir = path.join(base, 'config'); await fs.mkdir(configDir);
const gate = await localGate(router);
const live = liveWriter('claude-code');
async function cleanup() { await gate.close(); await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {}); }
const env = freeEnv({
  CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_BASE_URL: gate.url, ANTHROPIC_API_KEY: 'banc-local-gratuit',
  ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1', DISABLE_ERROR_REPORTING: '1',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '16384', API_TIMEOUT_MS: String(timeoutS * 1000),
});
delete env.CLAUDECODE; // lancé depuis une session Claude Code : le banc reste un processus indépendant

// Vérification avant le premier scénario : le routeur répond-il à l'API Anthropic ? (charge le modèle, comme le banc.)
try {
  const probe = await fetch(`${gate.url}/v1/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Réponds OK.' }] }) });
  if (!probe.ok) throw new Error(`HTTP ${probe.status} ${(await probe.text()).slice(0, 200)}`);
} catch (error) {
  console.error(`Le routeur local ne répond pas sur /v1/messages (API Anthropic) : ${error.message}\nClaude Code ne peut pas utiliser le modèle local ; rien n'a été lancé.`);
  await cleanup(); process.exit(2);
}
console.log(`Modèle : ${model} — Claude Code isolé, relais local ${gate.url}`);
await live('meta', { model, total: trials.length, timeoutS });

async function drive(scenario) {
  const dir = path.join(base, `${scenario.id}-${scenario.run}`); await fs.mkdir(dir, { recursive: true });
  for (const [file, content] of Object.entries(scenario.files)) { await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true }); await fs.writeFile(path.join(dir, file), content); }
  const bridged = [];
  for (const file of Object.keys(scenario.files).filter(f => path.basename(f) === 'AGENTS.md')) {
    const target = path.join(dir, path.dirname(file), 'CLAUDE.md');
    if (!(file.replace(/AGENTS\.md$/, 'CLAUDE.md') in scenario.files)) { await fs.writeFile(target, '@AGENTS.md\n'); bridged.push(path.join(path.dirname(file), 'CLAUDE.md')); }
  }
  const args = ['-p', scenario.prompt, '--output-format', 'stream-json', '--verbose', '--model', model,
    '--permission-mode', 'bypassPermissions', '--setting-sources', 'project', '--strict-mcp-config',
    '--no-session-persistence', '--disable-slash-commands', '--no-chrome'];
  const before = gate.stats.requests;
  return new Promise(resolve => {
    const child = spawn(EXE, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const started = Date.now(); let buffer = ''; let stderr = ''; let timedOut = false; let tools = 0; let toolErrors = 0; let tokens = 0;
    let finalText = ''; let lastText = ''; let result = null; const transcript = []; const errors = [];
    const timer = setTimeout(() => { timedOut = true; try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else child.kill('SIGKILL'); } catch {} }, timeoutS * 1000);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    function readLine(line) {
      line = line.trim(); if (!line) return;
      let e; try { e = JSON.parse(line); } catch { return; }
      if (e.type === 'assistant') {
        let text = '';
        for (const part of e.message?.content || []) {
          if (part.type === 'text') { text += part.text || ''; live('delta', { text: part.text || '' }); }
          else if (part.type === 'thinking') live('reasoning', { text: part.thinking || '' });
          else if (part.type === 'tool_use') { tools++; transcript.push(`→ ${part.name} ${JSON.stringify(part.input || {}).slice(0, 160)}`); live('tool_start', { name: part.name }); }
        }
        if (text) { lastText = text; transcript.push(`« ${text.slice(0, 300)} »`); }
      } else if (e.type === 'user') {
        for (const part of Array.isArray(e.message?.content) ? e.message.content : []) if (part.type === 'tool_result') {
          if (part.is_error) toolErrors++;
          const content = Array.isArray(part.content) ? part.content.map(c => c.text || '').join(' ') : String(part.content ?? '');
          transcript.push(`← ${content.slice(0, 160)}`);
        }
      } else if (e.type === 'result') {
        result = e; finalText = e.result || '';
        const u = e.usage || {}; tokens = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        if (e.is_error || e.subtype !== 'success') errors.push(e.result || (e.errors || []).join(' ') || `Claude Code : ${e.subtype || 'erreur'}.`);
      }
    }
    child.stdout.on('data', chunk => {
      buffer += chunk; let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) { readLine(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1); }
    });
    child.on('close', async (exitCode, signal) => {
      clearTimeout(timer); readLine(buffer);
      const answer = finalText || lastText;
      let verdict; try { verdict = await scenario.check(dir, answer); } catch (e) { verdict = { ok: false, detail: `vérification impossible : ${e.message}` }; }
      const completed = exitCode === 0 && Boolean(result) && !errors.length && Boolean(answer.trim());
      const requests = gate.stats.requests - before;
      const detail = timedOut ? `délai de ${timeoutS} s dépassé (état des fichiers : ${verdict.detail})`
        : exitCode !== 0 ? `Claude Code interrompu : code ${exitCode}, signal ${signal || 'aucun'}. ${(errors[0] || stderr).slice(0, 300)}`
        : errors[0] || (!completed ? 'Claude Code a terminé sans réponse finale.' : verdict.detail);
      resolve({ id: scenario.id, title: scenario.title, run: scenario.run, ok: Boolean(verdict.ok) && !timedOut && completed, detail, exitCode,
        seconds: Math.round((Date.now() - started) / 1000), tools, toolErrors, tokens, turns: result?.num_turns ?? null, requests, bridged, transcript });
    });
    child.on('error', e => { clearTimeout(timer); resolve({ id: scenario.id, title: scenario.title, run: scenario.run, ok: false, detail: e.message, seconds: 0, tools: 0, toolErrors: 0, tokens: 0, requests: 0, bridged, transcript: [] }); });
  });
}

const results = []; let stopped = '';
for (const scenario of trials) {
  await live('scenario', { id: scenario.id, title: scenario.title, prompt: scenario.prompt, index: results.length + 1 });
  process.stdout.write(`• ${scenario.id}${repeat > 1 ? ` #${scenario.run}` : ''} … `);
  const r = await drive(scenario); results.push(r);
  await live('verdict', { ok: r.ok, detail: r.detail, seconds: r.seconds, tools: r.tools });
  console.log(`${r.ok ? 'OK' : 'KO'} (${r.seconds} s, ${r.tools} outils, ${r.tokens} tokens, ${r.requests} requêtes locales) ${r.detail || ''}`);
  // Verrou : un essai sans aucune requête au relais local n'a pas utilisé le modèle local (Claude Code absent,
  // ou adresse ignorée). On n'enchaîne pas les essais suivants.
  if (r.requests === 0) { stopped = `Aucune requête n'est passée par le relais local (${r.detail || 'raison inconnue'}) : banc arrêté par précaution.`; break; }
  if (gate.stats.refused) { stopped = 'Le relais local a refusé une requête vers une autre adresse : banc arrêté par précaution.'; break; }
}
if (stopped) console.error(`\n${stopped}`);

const passed = results.filter(r => r.ok).length;
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
const outDir = path.join(ROOT, 'output', 'bench'); await fs.mkdir(outDir, { recursive: true });
let version = ''; try { version = execFileSync(EXE, ['--version'], { encoding: 'utf8', env, timeout: 20_000, windowsHide: true }).trim(); } catch {}
const meta = { tool: 'claude-code', toolVersion: version, benchmarkVersion: BENCHMARK_VERSION, when: new Date().toISOString(), router, model, timeoutS,
  passed, total: results.length, planned: trials.length, stopped: stopped || null, gate: gate.stats, cost: 'gratuit (modèle local, aucun compte)' };
await fs.writeFile(path.join(outDir, `claude-code-${stamp}.json`), JSON.stringify({ meta, results }, null, 2));
const md = [`# Banc Claude Code (modèle local) du ${meta.when.slice(0, 16).replace('T', ' ')}`, '',
  `Claude Code ${version || '(version inconnue)'}, isolé, routeur ${router}, modèle ${model}, délai ${timeoutS} s. **${passed} / ${results.length} réussis.**`,
  ...(stopped ? ['', `**Arrêt de précaution :** ${stopped}`] : []), '',
  '| Scénario | Résultat | Durée | Outils (erreurs) | Tokens | Détail |', '|---|---|---|---|---|---|',
  ...results.map(r => `| ${r.title}${repeat > 1 ? ` #${r.run}` : ''} | ${r.ok ? 'réussi' : 'raté'} | ${r.seconds} s | ${r.tools} (${r.toolErrors}) | ${r.tokens} | ${String(r.detail || '').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 120)} |`)].join('\n');
await fs.writeFile(path.join(outDir, `claude-code-${stamp}.md`), md + '\n');
console.log(`\n${passed} / ${results.length} réussis — ${path.join(outDir, `claude-code-${stamp}.md`)}`);
console.log(`RAPPORT ${path.join(outDir, `claude-code-${stamp}.json`)}`);
await live('end', { passed, total: results.length, report: path.join(outDir, `claude-code-${stamp}.md`) });
await cleanup();
process.exit(passed === results.length && !stopped ? 0 : 1);
