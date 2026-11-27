// Real-model benchmark runner (uses the GPU: not part of `npm test`).
//   node tests/bench/run.mjs [--only id,id] [--router http://127.0.0.1:8085] [--timeout 480] [--permission auto]
// Starts a private OPPY (synthetic data in a temp folder, random port), runs each scenario through the
// same HTTP route as the interface, checks the result on disk, writes output/bench/<date>.json and .md.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';
import { SCENARIOS, BENCHMARK_VERSION } from './scenarios.mjs';
import { benchmarkOptions } from './options.mjs';
import { assertLocalUrl, scrubProcessEnv, liveWriter } from './gratuit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let options;
try { options = benchmarkOptions(process.argv.slice(2), SCENARIOS); }
catch (error) { console.error(error.message); process.exit(1); }
const { router, timeoutS, permission, wanted, repeat, trials, mode } = options;
// Banc gratuit : routeur local uniquement, et aucune clé d'API héritée ne peut atteindre OPPY.
try { assertLocalUrl(router); } catch (error) { console.error(error.message); process.exit(1); }
scrubProcessEnv();

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-bench-'));
const config = structuredClone(DEFAULTS);
config.source = 'banc'; config.model.url = router; config.privateFolders = []; config.mcpServers = {};
const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace') });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${app.server.address().port}`;
const { token } = await (await fetch(`${url}/api/bootstrap`)).json();
const models = (await (await fetch(`${router}/v1/models`)).json()).data.map(m => m.id);
const model = wanted || models.find(m => /leger-64k$/.test(m)) || models[0];
if (!model) { console.error('Aucun modèle sur le routeur.'); process.exit(2); }
console.log(`Modèle : ${model} — mode ${mode}`);
// OPPY_BANC_LIVE (ou NOEUD_BANC_LIVE)=fichier.jsonl : one JSON line per event (scenario, reasoning, answer, tool,
// verdict), for a live view such as the AURORE window. Nothing is written without it.
const live = liveWriter('oppy');
await live('meta', { model, total: trials.length, timeoutS });
const post = (p, body, signal) => fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': token }, body: JSON.stringify(body), signal });
// Chat uses the installation's permission preference; its creation route does
// not accept a per-session permission override. This installation is temporary.
if (mode === 'chat') {
  const response = await fetch(url + '/api/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': token }, body: JSON.stringify({ permission }) });
  if (!response.ok) throw new Error(`Permissions du banc refusées : ${await response.text()}`);
}

async function drive(scenario) {
  const subfolder = `${scenario.id}-${scenario.run}`;
  const dir = path.join(base, ...(mode === 'chat' ? ['workspace'] : []), subfolder); await fs.mkdir(dir, { recursive: true });
  for (const [file, content] of Object.entries(scenario.files)) { await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true }); await fs.writeFile(path.join(dir, file), content); }
  const made = await post('/api/sessions', { mode, ...(mode === 'work' ? { folder: dir, permission } : {}) });
  if (!made.ok) throw new Error(`création refusée : ${(await made.text()).slice(0, 200)}`);
  const session = await made.json();
  const events = []; let answer = ''; const started = Date.now();
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutS * 1000);
  let timedOut = false; let unansweredQuestion = false;
  try {
    const text = mode === 'chat' ? `Pour ce travail, utilise uniquement le sous-dossier « ${subfolder} » de ton bac à sable. Les fichiers de départ y sont déjà présents ; les chemins cités dans la demande sont relatifs à ce sous-dossier. Pour run_command, donne cwd="${subfolder}".\n\n${scenario.prompt}` : scenario.prompt;
    const res = await post(`/api/sessions/${session.id}/run`, { text, model }, controller.signal);
    if (!res.ok) throw new Error(`run refusé : ${(await res.text()).slice(0, 200)}`);
    const reader = res.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut; while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
        const type = /^event: (.+)$/m.exec(block)?.[1]; const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!type || !data) continue;
        let parsed; try { parsed = JSON.parse(data); } catch { continue; }
        events.push({ type, ...parsed }); if (type === 'delta') answer += parsed.text ?? parsed.delta ?? '';
        if (['delta', 'reasoning', 'tool_start', 'tool_end', 'stats'].includes(type)) live(type, { text: parsed.text ?? parsed.delta ?? '', name: parsed.name, ok: parsed.ok, target: parsed.target });
        if (type === 'approval') await post(`/api/sessions/${session.id}/approve`, { callId: parsed.callId, decision: 'deny' }).catch(() => {});
        if (type === 'question' && !unansweredQuestion) {
          unansweredQuestion = true;
          await post(`/api/sessions/${session.id}/cancel`, {}).catch(() => {});
        }
      }
    }
  } catch (e) { if (e.name === 'AbortError') { timedOut = true; await post(`/api/sessions/${session.id}/cancel`, {}).catch(() => {}); } else events.push({ type: 'error', text: e.message }); }
  clearTimeout(timer);
  const stored = (await (await fetch(`${url}/api/sessions/${session.id}`)).json());
  const lastAssistant = [...(stored.messages || [])].reverse().find(m => m.role === 'assistant' && m.content);
  const finalText = lastAssistant?.content || answer;
  const tools = events.filter(e => e.type === 'tool_end'); const errors = events.filter(e => e.type === 'error');
  let verdict; try { verdict = await scenario.check(dir, finalText); } catch (e) { verdict = { ok: false, detail: `vérification impossible : ${e.message}` }; }
  const stats = events.find(e => e.type === 'stats')?.text || '';
  const transcript = (stored.messages || []).flatMap(m => m.role === 'assistant' ? [...(m.tool_calls || []).map(c => `→ ${c.function.name} ${String(c.function.arguments).slice(0, 160)}`), ...(m.content ? [`« ${String(m.content).slice(0, 400)} »`] : [])]
    : m.role === 'tool' ? [`← ${String(m.content).slice(0, 160)}`] : []);
  const completed = stored.status === 'done' && errors.length === 0;
  const detail = unansweredQuestion ? `Question sans réponse dans ce banc non interactif (état des fichiers : ${verdict.detail})`
    : timedOut ? `délai de ${timeoutS} s dépassé (état des fichiers : ${verdict.detail})`
    : !completed ? errors[0]?.text || `Travail non terminé : ${stored.status || 'état inconnu'}.` : verdict.detail;
  return { id: scenario.id, title: scenario.title, ok: Boolean(verdict.ok) && !timedOut && !unansweredQuestion && completed, detail, status: stored.status,
    seconds: Math.round((Date.now() - started) / 1000), tools: tools.length, toolErrors: tools.filter(t => t.ok === false).length, errors: errors.map(e => e.text).slice(0, 2), stats, transcript };
}

const results = [];
for (const scenario of trials) {
  await live('scenario', { id: scenario.id, title: scenario.title, prompt: scenario.prompt, index: results.length + 1 });
  process.stdout.write(`• ${scenario.id}${repeat > 1 ? ` #${scenario.run}` : ''} … `);
  try { const r = await drive(scenario); r.run = scenario.run; results.push(r); await live('verdict', { ok: r.ok, detail: r.detail, seconds: r.seconds, tools: r.tools, stats: r.stats }); console.log(`${r.ok ? 'OK' : 'KO'} (${r.seconds} s, ${r.tools} outils) ${r.detail || ''}`); }
  catch (e) { results.push({ id: scenario.id, title: scenario.title, ok: false, detail: e.message, seconds: 0, tools: 0, toolErrors: 0, errors: [e.message], stats: '' }); await live('verdict', { ok: false, detail: e.message }); console.log(`KO ${e.message}`); }
}

const passed = results.filter(r => r.ok).length;
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
const outDir = path.join(ROOT, 'output', 'bench'); await fs.mkdir(outDir, { recursive: true });
const meta = { tool: 'oppy', benchmarkVersion: BENCHMARK_VERSION, when: new Date().toISOString(), router, model, mode, permission, timeoutS, passed, total: results.length };
await fs.writeFile(path.join(outDir, `${stamp}.json`), JSON.stringify({ meta, results }, null, 2));
const md = [`# Banc réel du ${meta.when.slice(0, 16).replace('T', ' ')}`, '', `Routeur ${router}, modèle ${model}, mode ${mode}, permission ${permission}, délai ${timeoutS} s. **${passed} / ${results.length} réussis.**`, '',
  '| Scénario | Résultat | Durée | Outils (erreurs) | Détail |', '|---|---|---|---|---|',
  ...results.map(r => `| ${r.title}${repeat > 1 ? ` #${r.run}` : ''} | ${r.ok ? 'réussi' : 'raté'} | ${r.seconds} s | ${r.tools} (${r.toolErrors}) | ${String(r.detail || r.errors[0] || '').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 140)} |`)].join('\n');
await fs.writeFile(path.join(outDir, `${stamp}.md`), md + '\n');
console.log(`\n${passed} / ${results.length} réussis — ${path.join(outDir, `${stamp}.md`)}`);
console.log(`RAPPORT ${path.join(outDir, `${stamp}.json`)}`);
await live('end', { passed, total: results.length, report: path.join(outDir, `${stamp}.md`) });
await new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); });
await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
process.exit(passed === results.length ? 0 : 1);
