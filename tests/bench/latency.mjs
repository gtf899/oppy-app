// Time-to-first-token benchmark on a real model (uses the GPU: not part of `npm test`).
//   node tests/bench/latency.mjs [--router http://127.0.0.1:8080] [--model id] [--repeat 2]
// For each case: how long between sending a message and the first reasoning / answer / tool call, and how big the
// prompt OPPY sends is. A direct call to the router with a tiny prompt is the floor OPPY cannot beat.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const router = arg('router', 'http://127.0.0.1:8080'); const repeat = Number(arg('repeat', 2));
const models = (await (await fetch(`${router}/v1/models`)).json()).data;
const model = arg('model', models.find(m => m.status?.value === 'loaded')?.id || models[0].id);


// Live page (http://127.0.0.1:4330): everything the terminal prints, as it happens, in the browser.
import http from 'node:http';
const history = []; const watchers = new Set();
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => { const text = String(chunk); history.push(text); for (const w of watchers) w.write(`data: ${JSON.stringify(text)}\n\n`); return realWrite(chunk, ...rest); };
const PAGE = String.raw`<!doctype html><meta charset=utf-8><title>Latency bench</title><style>body{margin:0;background:#0d0f14;color:#e6e8ee;font:14px/1.55 ui-monospace,Consolas,monospace}header{position:sticky;top:0;padding:10px 16px;background:#14171e;border-bottom:1px solid #2a2f3a;font:600 14px system-ui}#o{white-space:pre-wrap;padding:12px 16px 60px}.d{color:#8b93a4}.h{color:#7dbcff;font-weight:700}.r{color:#7ee0a0}</style><header>OPPY · latency bench (live)</header><div id=o></div><script>
const o=document.getElementById('o');const es=new EventSource('/stream');
es.onmessage=e=>{let t=JSON.parse(e.data);const a=document.scrollingElement;const stick=a.scrollHeight-a.scrollTop-innerHeight<80;
 for(const part of t.split(/(\x1b\[2m[\s\S]*?\x1b\[0m)/)){const m=/^\x1b\[2m([\s\S]*)\x1b\[0m$/.exec(part);const s=document.createElement('span');s.textContent=m?m[1]:part;
  if(m)s.className='d';else if(/^\n?===/.test(part))s.className='h';else if(/: first /.test(part))s.className='r';o.append(s)}
 if(stick)a.scrollTo(0,a.scrollHeight)};</script>`;
http.createServer((req, res) => {
  if (req.url === '/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); for (const h of history) res.write(`data: ${JSON.stringify(h)}\n\n`); watchers.add(res); req.on('close', () => watchers.delete(res)); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE);
}).listen(Number(arg('site', 4330)), '127.0.0.1');
console.log(`Live page: http://127.0.0.1:${arg('site', 4330)}`);

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-lat-'));
const config = structuredClone(DEFAULTS); config.source = 'banc'; config.model.url = router; config.privateFolders = []; config.mcpServers = {};
const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace') });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${app.server.address().port}`;
const { token } = await (await fetch(`${url}/api/bootstrap`)).json();
const call = (p, body, method = 'POST', signal) => fetch(url + p, { method, headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': token }, body: JSON.stringify(body), signal });
const work = path.join(base, 'proj'); await fs.mkdir(work, { recursive: true });
await fs.writeFile(path.join(work, 'sum.js'), 'export const add = (a, b) => a - b;\n');
await fs.writeFile(path.join(work, 'AGENTS.md'), 'Réponds en français. Tests : node --test.\n');

// Direct floor: the router alone, tiny prompt, streaming.
async function direct(think) {
  const t0 = performance.now(); let first = 0, firstContent = 0;
  const res = await fetch(`${router}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true, max_tokens: 64, messages: [{ role: 'user', content: 'Dis bonjour en cinq mots.' }], chat_template_kwargs: { enable_thinking: think } }) });
  const reader = res.body.getReader(); const dec = new TextDecoder();
  for (;;) { const { value, done } = await reader.read(); if (done) break; const t = dec.decode(value);
    if (!first && /"(content|reasoning_content)":"[^"]/.test(t)) first = performance.now() - t0;
    if (!firstContent && /"content":"[^"]/.test(t)) firstContent = performance.now() - t0; }
  return { first, firstContent, prompt: 0 };
}

async function atelier({ mode, think, tools, prompt, again = null }) {
  await call('/api/prefs', { think }, 'PATCH');
  const dir = path.join(base, `proj-${Math.random().toString(36).slice(2, 8)}`); await fs.cp(work, dir, { recursive: true });
  const session = again?.session || await (await call('/api/sessions', mode === 'work' ? { mode, folder: dir, permission: 'auto' } : { mode })).json();
  let t0 = performance.now(); const seen = {}; let promptTokens = 0; let text = '';
  const stamp = k => { if (seen[k] == null) seen[k] = performance.now() - t0; };
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 180_000);
  try {
    let res; for (let i = 0; i < 120; i++) { t0 = performance.now(); res = await call(`/api/sessions/${session.id}/run`, { text: prompt, model, think }, 'POST', ctl.signal); if (res.status !== 409) break; await new Promise(r => setTimeout(r, 500)); }
    if (!res.ok) console.log(`  run refused ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
      let cut; while ((cut = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, cut); buf = buf.slice(cut + 2);
        const type = /^event: (.+)$/m.exec(block)?.[1]; const data = /^data: (.+)$/m.exec(block)?.[1]; if (!type) continue; let d = {}; try { d = JSON.parse(data); } catch {}
        if (type === 'start') stamp('start'); if (type === 'reasoning') { stamp('reasoning'); process.stdout.write(`[2m${d.text || ''}[0m`); } if (type === 'delta') { stamp('answer'); text += d.text || ''; process.stdout.write(d.text || ''); }
        if (type === 'tool_start') process.stdout.write(`
  [tool ${d.name} ${d.target || ''}]
`);
        if (type === 'tool_start') stamp('tool'); if (type === 'usage' && d.prompt_tokens) promptTokens = d.prompt_tokens;
        if (type === 'approval') await call(`/api/sessions/${session.id}/approve`, { callId: d.callId, decision: 'allow' }).catch(() => {});
        if (type === 'done' || type === 'error') { stamp(type); if (type === 'done' || type === 'error') ctl.abort(); } } }
  } catch (e) { if (e.name !== 'AbortError') console.log(`  error: ${e.message}`); } clearTimeout(timer);
  await call(`/api/sessions/${session.id}/cancel`, {}).catch(() => {});
  for (let i = 0; i < 100; i++) { const st = await (await call(`/api/sessions/${session.id}`, undefined, "GET")).json().catch(() => ({})); if (st.status !== 'running') break; await new Promise(r => setTimeout(r, 100)); }
  const visible = Math.min(...['reasoning', 'answer', 'tool'].map(k => seen[k] ?? Infinity));
  return { session, first: Number.isFinite(visible) ? visible : null, start: seen.start ?? null, promptTokens, firstKind: ['reasoning', 'answer', 'tool'].find(k => seen[k] === visible) };
}

const followUp = async (mode, think, p1, p2) => { const a = await atelier({ mode, think, prompt: p1 }); return atelier({ mode, think, prompt: p2, again: a }); };
const cases = [
  { name: 'router direct, no think', run: () => direct(false) },
  { name: 'router direct, think', run: () => direct(true) },
  { name: 'chat, hello, no think', run: () => atelier({ mode: 'chat', think: false, prompt: 'Salut, ça va ?' }) },
  { name: 'chat, hello, think', run: () => atelier({ mode: 'chat', think: true, prompt: 'Salut, ça va ?' }) },
  { name: 'work, hello, no think', run: () => atelier({ mode: 'work', think: false, prompt: 'Salut, ça va ?' }) },
  { name: 'work, fix bug, no think', run: () => atelier({ mode: 'work', think: false, prompt: 'Dans sum.js, add soustrait au lieu d’additionner : corrige.' }) },
  { name: 'chat, 2nd message same conversation', run: () => followUp('chat', false, 'Salut, ça va ?', 'Donne-moi une idée de repas simple.') },
  { name: 'work, 2nd message same conversation', run: () => followUp('work', false, 'Salut, ça va ?', 'Liste les fichiers du dossier.') },
  { name: 'work, fix bug, think', run: () => atelier({ mode: 'work', think: true, prompt: 'Dans sum.js, add soustrait au lieu d’additionner : corrige.' }) },
];
const rows = [];
console.log(`Model: ${model}  router: ${router}`);
const only = arg('only', ''); for (const c of cases.filter(c => c.name.includes(only))) for (let i = 1; i <= repeat; i++) {
  console.log(`
=== ${c.name} #${i} ===`);
  const r = await c.run(); rows.push({ case: c.name, run: i, ...r });
  console.log(`
${c.name} #${i}: first ${r.first == null ? 'none' : Math.round(r.first) + ' ms'} (${r.firstKind || '-'}) prompt ${r.promptTokens || '-'} tok`);
}
const out = path.join(ROOT, 'output', 'bench'); await fs.mkdir(out, { recursive: true });
const file = path.join(out, `latency-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await fs.writeFile(file, JSON.stringify({ model, router, rows }, null, 2)); console.log(file);
await new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); });
await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); console.log('Done. Ctrl-C closes the live page.');
