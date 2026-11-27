import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGguf, modelShape, cacheBytes, readRemoteGguf, quantOf } from '../src/models-gguf.mjs';
import { quantFiles, pickQuant, discover, download } from '../src/models-hub.mjs';
import { runCode, finalAnswer, frenchShare, codeBlock, haystack, runTrials, overall } from '../src/models-trials.mjs';
import { Campaign, normalizeCriteria, CRITERIA, serverFailure, mergeRuns, benchStatus } from '../src/models-bench.mjs';
import { handler } from './fixtures/fake-llama.mjs';
import { createApp } from '../server.mjs';
import { DEFAULTS } from '../src/config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const GiB = 2 ** 30;
const temp = async t => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-banc-')); t.after(() => fs.rm(d, { recursive: true, force: true })); return d; };

// A GGUF header written by hand: the keys llama.cpp converters write, then a large tokenizer array.
function gguf(kv) {
  const parts = [Buffer.from('GGUF')]; const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = s => { const b = Buffer.from(s); return Buffer.concat([u64(b.length), b]); };
  parts.push(u32(3), u64(0), u64(Object.keys(kv).length));
  for (const [key, value] of Object.entries(kv)) {
    parts.push(str(key));
    if (typeof value === 'string') parts.push(u32(8), str(value));
    else if (Array.isArray(value) && typeof value[0] === 'string') { parts.push(u32(9), u32(8), u64(value.length)); for (const v of value) parts.push(str(v)); }
    else if (Array.isArray(value)) { parts.push(u32(9), u32(4), u64(value.length)); for (const v of value) parts.push(u32(v)); }
    else if (Number.isInteger(value)) parts.push(u32(4), u32(value));
    else { const b = Buffer.alloc(4); b.writeFloatLE(value); parts.push(u32(6), b); }
  }
  return Buffer.concat(parts);
}
// Converters write general.*, then the architecture keys, then the tokenizer: `arch()` keeps that order.
const arch = extra => { const { 'tokenizer.ggml.tokens': tokens, ...rest } = LLAMA; return { ...rest, ...extra, 'tokenizer.ggml.tokens': tokens }; };
const LLAMA = { 'general.architecture': 'llama', 'general.name': 'Essai 8B', 'general.sampling.temp': 0.7, 'llama.block_count': 32, 'llama.context_length': 131072,
  'llama.embedding_length': 4096, 'llama.attention.head_count': 32, 'llama.attention.head_count_kv': 8, 'tokenizer.ggml.tokens': Array.from({ length: 5000 }, (_, i) => `t${i}`) };

test('GGUF header gives the shape and the context cache size', () => {
  const shape = modelShape(parseGguf(gguf(LLAMA)).kv);
  assert.equal(shape.layers, 32); assert.equal(shape.keyLen, 128); assert.equal(shape.kvHeads.length, 32); assert.deepEqual(shape.sampling, { temperature: 0.7 });
  // 32 layers × 8 heads × (128 + 128) × 2 bytes per token = 128 KiB per token in f16.
  assert.equal(cacheBytes(shape, 32768, 'f16'), 32768 * 131072);
  // Hybrid model with one attention layer in four: a quarter of the cache.
  const hybrid = modelShape(parseGguf(gguf(arch({ 'llama.full_attention_interval': 4 }))).kv);
  assert.equal(cacheBytes(hybrid, 1000, 'f16') * 4, cacheBytes(shape, 1000, 'f16'));
  // Per-layer lists (0 = no attention there) are summed.
  const listed = modelShape(parseGguf(gguf(arch({ 'llama.attention.head_count_kv': [8, 0, 8, 0], 'llama.block_count': 4 }))).kv);
  assert.equal(cacheBytes(listed, 1, 'f16'), 2 * 8 * 256 * 2);
});

test('remote GGUF header is read with growing HTTP ranges, without the whole file', async () => {
  const bytes = Buffer.concat([gguf({ ...LLAMA, 'tokenizer.ggml.tokens': Array.from({ length: 400_000 }, (_, i) => `token-${i}`) }), Buffer.alloc(1000)]);
  const asked = [];
  const fetchImpl = async (_url, { headers }) => { const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.Range); asked.push(Number(b)); return new Response(bytes.subarray(Number(a), Number(b) + 1), { status: 206 }); };
  const { kv } = await readRemoteGguf('https://example.test/m.gguf', { fetchImpl });
  assert.equal(kv['llama.block_count'], 32);
  assert.ok(asked.length >= 1 && asked.every(n => n < bytes.length));
});

test('quantizations are named from file names and split models become one choice', () => {
  assert.equal(quantOf('Qwen3-8B-UD-Q4_K_XL.gguf').label, 'Q4_K_XL');
  assert.equal(quantOf('model.i1-IQ3_XXS.gguf').label, 'IQ3_XXS');
  assert.equal(quantOf('README.md'), null);
  const groups = quantFiles([
    { type: 'file', path: 'M-Q8_0-00001-of-00002.gguf', size: 5 * GiB }, { type: 'file', path: 'M-Q8_0-00002-of-00002.gguf', size: 4 * GiB },
    { type: 'file', path: 'M-Q4_K_M.gguf', size: 5 * GiB }, { type: 'file', path: 'mmproj-F16.gguf', size: GiB }, { type: 'file', path: 'M-Q2_K.gguf', size: 3 * GiB },
  ]);
  assert.deepEqual(groups.map(g => [g.quant, g.files.length, g.bytes / GiB]), [['Q2_K', 1, 3], ['Q4_K_M', 1, 5], ['Q8_0', 2, 9]]);
  const shape = modelShape(parseGguf(gguf(LLAMA)).kv);
  const criteria = normalizeCriteria({ contexte: 8192 });
  assert.equal(pickQuant(groups, shape, criteria, 12 * GiB).quant, 'Q8_0');
  assert.equal(pickQuant(groups, shape, criteria, 7 * GiB).quant, 'Q4_K_M');
  // Q2_K is below the quality floor: nothing rather than a ruined model.
  assert.equal(pickQuant(groups, shape, criteria, 4 * GiB), null);
  // A measured speed (60 Go/s read per second) rules out the 9 Go file for a 10 tokens/s target.
  assert.equal(pickQuant(groups, shape, { ...criteria, vitesseMin: 10, debitGo: 60 }, 12 * GiB).quant, 'Q4_K_M');
});

test('Hugging Face discovery keeps one repository per base model, that fits, and explains nothing else', async () => {
  const header = gguf(LLAMA);
  const repos = [
    { id: 'bartowski/Essai-8B-GGUF', downloads: 9000, likes: 50, createdAt: new Date().toISOString(), cardData: { base_model: 'org/Essai-8B', license: 'apache-2.0' }, gguf: { total: 8e9, architecture: 'llama' }, tags: [] },
    { id: 'someone/Essai-8B-GGUF', downloads: 10, likes: 0, createdAt: new Date().toISOString(), cardData: { base_model: 'org/Essai-8B' }, gguf: { total: 8e9 }, tags: [] },
    { id: 'org/Embedding-GGUF', downloads: 99999, createdAt: new Date().toISOString(), tags: [] },
    { id: 'org/Huge-400B-GGUF', downloads: 99999, createdAt: new Date().toISOString(), gguf: { total: 400e9 }, tags: [] },
    { id: 'org/Old-GGUF', downloads: 99999, createdAt: '2020-01-01T00:00:00Z', tags: [] },
  ];
  const tree = [{ type: 'file', path: 'Essai-8B-Q4_K_M.gguf', size: 5 * GiB, lfs: { oid: 'x' } }, { type: 'file', path: 'Essai-8B-Q8_0.gguf', size: 8.5 * GiB }];
  const fetchImpl = async (url, options = {}) => {
    if (url.includes('/api/models?')) return Response.json(repos);
    if (url.includes('/api/models/org/Asked-GGUF?')) return Response.json({ id: 'org/Asked-GGUF', createdAt: '2019-01-01T00:00:00Z', tags: [] });
    if (url.includes('/tree/main')) return Response.json(tree);
    if (url.includes('/resolve/')) return new Response(header, { status: 206 });
    return new Response('?', { status: 404 });
  };
  const list = await discover(normalizeCriteria({ contexte: 8192 }), { budgetBytes: 9 * GiB, fetchImpl });
  assert.deepEqual(list.map(c => [c.repo, c.quant]), [['bartowski/Essai-8B-GGUF', 'Q4_K_M']]);
  // Asked for by name: read directly, tried first, even when old.
  const asked = await discover(normalizeCriteria({ contexte: 8192, inclure: ['org/Asked-GGUF'] }), { budgetBytes: 9 * GiB, fetchImpl });
  assert.deepEqual(asked.map(c => c.repo), ['org/Asked-GGUF', 'bartowski/Essai-8B-GGUF']);
  // Asked for by name, it wins over a more popular repository of the same base model.
  const named = await discover(normalizeCriteria({ contexte: 8192, inclure: ['someone/Essai-8B-GGUF'] }), { budgetBytes: 9 * GiB, fetchImpl });
  assert.deepEqual(named.map(c => c.repo), ['someone/Essai-8B-GGUF']);
  assert.equal(list[0].architecture, 'llama');
});

test('a download resumes its .part file and checks the SHA-256', async t => {
  const dir = await temp(t);
  const content = Buffer.from('GGUF'.padEnd(3000, 'x'));
  const { createHash } = await import('node:crypto');
  const candidate = { repo: 'org/m', files: [{ path: 'm-Q4_K_M.gguf', bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') }] };
  await fs.mkdir(path.join(dir, 'org__m'), { recursive: true });
  await fs.writeFile(path.join(dir, 'org__m', 'm-Q4_K_M.gguf.part'), content.subarray(0, 1000));
  let range = null;
  const fetchImpl = async (_url, { headers }) => { range = headers.Range; const from = Number(/bytes=(\d+)-/.exec(range || 'bytes=0-')[1]); return new Response(content.subarray(from), { status: range ? 206 : 200 }); };
  const got = await download(candidate, dir, { fetchImpl });
  assert.equal(range, 'bytes=1000-');
  assert.deepEqual(await fs.readFile(got.file), content);
  candidate.files[0].sha256 = '0'.repeat(64); await fs.rm(got.file);
  await assert.rejects(download(candidate, dir, { fetchImpl }), /SHA-256/);
});

test('model code runs against hidden tests in a sandbox that cannot write files', async () => {
  const ok = await runCode('export function double(x) { return x * 2; }', [[[2], 4], [[5], 10]], 'double');
  assert.deepEqual([ok.pass, ok.total], [2, 2]);
  const half = await runCode('const double = x => x + 2;', [[[2], 4], [[5], 10]], 'double');
  assert.equal(half.pass, 1);
  const sneaky = await runCode(`function double(x) { require('node:fs').writeFileSync('${path.join(os.tmpdir(), 'noeud-evade.txt').replace(/\\/g, '/')}', 'x'); return x * 2; }`, [[[2], 4]], 'double');
  assert.equal(sneaky.pass, 0);
  await assert.rejects(fs.access(path.join(os.tmpdir(), 'noeud-evade.txt')));
  const loop = await runCode('function double() { for (;;) {} }', [[[1], 2]], 'double');
  assert.match(loop.detail, /trop long/);
});

test('answers are read the way people write them', () => {
  assert.equal(finalAnswer('Calcul…\nRéponse : 1 250 centimes.'), '1 250 centimes');
  assert.equal(finalAnswer('blabla\n**Réponse finale : jeudi**'), 'jeudi');
  assert.ok(frenchShare('La plante utilise la lumière pour faire du sucre et de l’oxygène.') > 0.9);
  assert.equal(frenchShare('光合作用是植物的过程'), 0);
  assert.equal(codeBlock('Voici :\n```js\nconst a = 1;\n```\nfin'), 'const a = 1;');
  const hay = haystack(3, 2000); assert.equal(hay.codes.length, 3);
  for (const c of hay.codes) assert.ok(hay.text.includes(`le code ${c.color} est ${c.code}`));
});

test('criteria are checked and merged layer by layer', () => {
  const c = normalizeCriteria({ contexte: 65536, poids: { code: 3 } }, { vitesseMin: '50', recherches: 'qwen, mistral', heures: '1-7' });
  assert.equal(c.contexte, 65536); assert.equal(c.poids.code, 3); assert.equal(c.poids.outils, CRITERIA.poids.outils);
  assert.deepEqual(c.recherches, ['qwen', 'mistral']); assert.deepEqual(c.heures, [1, 7]); assert.equal(c.vitesseMin, 50);
  assert.throws(() => normalizeCriteria({ contexte: 100 }), /contexte/);
  assert.throws(() => normalizeCriteria({ reflexion: 'peut-être' }), /reflexion/);
  assert.throws(() => normalizeCriteria({ vitesseMin: 'vite' }), /vitesseMin/);
});

test('all trials run against an OpenAI-compatible server and give per-category scores', { timeout: 60_000 }, async t => {
  const server = http.createServer(handler('faux'));
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const result = await runTrials({ url, model: 'faux', criteria: normalizeCriteria({ contexte: 8192 }) });
  assert.equal(result.scores.code, 1, JSON.stringify(result.details.filter(d => d.category === 'code')));
  assert.equal(result.scores.contexte, 1);
  assert.equal(result.scores.outils, 1, JSON.stringify(result.details.filter(d => d.category === 'outils')));
  assert.ok(result.scores.consignes >= 0.5);
  assert.equal(result.speed.long, 55); assert.equal(result.speed.lecture, 2000);
  const total = overall(result, normalizeCriteria({ vitesseMin: 50 }));
  assert.ok(total.meetsSpeed); assert.ok(total.total > 0.5 && total.total < 1);
  assert.equal(overall(result, normalizeCriteria({ vitesseMin: 100 })).meetsSpeed, false);
  assert.equal(mergeRuns([result, { ...result, scores: { ...result.scores, code: 0 } }]).scores.code, 0.5);
});

test('a campaign tests local models with llama-server, ranks them, skips an unknown architecture and resumes', { timeout: 120_000 }, async t => {
  const dir = await temp(t); const models = path.join(dir, 'modeles'); await fs.mkdir(models);
  await fs.writeFile(path.join(models, 'Essai-8B-Q4_K_M.gguf'), gguf(LLAMA));
  await fs.writeFile(path.join(models, 'badarch-Q4_K_M.gguf'), gguf(arch({ 'general.name': 'Autre' })));
  await fs.writeFile(path.join(models, 'mmproj-F16.gguf'), gguf(LLAMA));
  const config = { modelBench: { llamaServer: process.execPath, serverArgs: [path.join(root, 'tests', 'fixtures', 'fake-llama.mjs')], hub: false,
    criteria: { locaux: [models], contexte: 8192, vitesseMin: 40, agent: false, finalistes: 1, repetitionsFinale: 1 } } };
  const lines = [];
  const make = () => new Campaign({ config, dataDir: dir, root, gpu: async () => [], log: l => lines.push(l) });
  const state = await make().run('tout');
  const byName = Object.fromEntries(state.candidates.map(c => [path.basename(c.file), c]));
  assert.equal(Object.keys(byName).length, 2, 'mmproj is not a chat model');
  assert.equal(byName['Essai-8B-Q4_K_M.gguf'].status, 'testé', lines.join('\n'));
  const result = byName['Essai-8B-Q4_K_M.gguf'].result;
  assert.equal(result.eligible, true); assert.equal(result.runs, 2, 'first run plus the final run');
  assert.match(byName['Essai-8B-Q4_K_M.gguf'].command, /-m .*Essai-8B-Q4_K_M\.gguf -c 8192/);
  assert.equal(byName['badarch-Q4_K_M.gguf'].status, 'écarté');
  assert.match(byName['badarch-Q4_K_M.gguf'].reason, /architecture inconnue/);
  assert.deepEqual(state.badArchitectures, ['zzz']);
  const status = benchStatus(dir);
  assert.equal(status.running, false);
  assert.match(status.report, /Recommandé : Essai-8B-Q4_K_M\.gguf/);
  // Nothing left to test: a second run neither redoes the work nor loses it.
  const again = await make().run('tout');
  assert.equal(again.candidates.find(c => c.status === 'testé').result.runs, 2);
});

test('llama-server failures are told in plain words', () => {
  assert.match(serverFailure("unknown model architecture: 'qwen9'", 1), /architecture inconnue.*qwen9/);
  assert.match(serverFailure('ggml_backend_cuda_buffer_type_alloc_buffer: allocating 9000 MiB on device 0: cudaMalloc failed: out of memory', 1), /mémoire graphique/);
  assert.match(serverFailure('error: invalid argument: -fa', 1), /option refusée.*-fa/);
});

test('the API shows the campaign and saves criteria', async t => {
  const dir = await temp(t);
  const config = structuredClone(DEFAULTS); config.privateFolders = []; config.mcpServers = {};
  const app = await createApp({ config, dataDir: path.join(dir, 'data'), workspaceDir: path.join(dir, 'ws'), gpu: async () => [] });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); }));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const { token } = await (await fetch(`${url}/api/bootstrap`)).json();
  const empty = await (await fetch(`${url}/api/models-bench`)).json();
  assert.equal(empty.running, false); assert.equal(empty.state, null);
  const put = body => fetch(`${url}/api/models-bench/criteria`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': token }, body: JSON.stringify(body) });
  const saved = await (await put({ contexte: 65536, vitesseMin: 50 })).json();
  assert.equal(saved.contexte, 65536);
  assert.equal((await put({ contexte: 5 })).status, 400);
  assert.equal((await (await fetch(`${url}/api/models-bench`)).json()).criteria.vitesseMin, 50);
});

test('with a server already running, only its models are tried: no local file, no llama-server next to it', { timeout: 60_000 }, async t => {
  const dir = await temp(t); const models = path.join(dir, 'modeles'); await fs.mkdir(models);
  await fs.writeFile(path.join(models, 'Essai-8B-Q4_K_M.gguf'), gguf(LLAMA));
  const server = http.createServer(handler('routeur-modele'));
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const config = { modelBench: { server: `http://127.0.0.1:${server.address().port}`, llamaServer: path.join(dir, 'absent.exe'),
    criteria: { locaux: [models], contexte: 8192, agent: false, finalistes: 0 } } };
  const state = await new Campaign({ config, dataDir: dir, root, gpu: async () => [], log: () => {},
    spawnImpl: () => { throw new Error('llama-server must not start'); } }).run('tout');
  assert.deepEqual(state.candidates.map(c => [c.id, c.status]), [['serveur:routeur-modele', 'testé']]);
  assert.equal(state.candidates[0].result.vramGo, null);
});

test('a model that takes more graphics memory than allowed is stopped at once and set aside', { timeout: 60_000 }, async t => {
  const dir = await temp(t); const models = path.join(dir, 'modeles'); await fs.mkdir(models);
  await fs.writeFile(path.join(models, 'Gros-8B-Q4_K_M.gguf'), gguf(LLAMA));
  // Idle card until llama-server starts, then 14 Go more once the model is loaded.
  let loaded = false; const { spawn } = await import('node:child_process');
  const gpu = async () => [{ name: 'Carte', usedMb: loaded ? 15_000 : 1000, totalMb: 16_384, temperature: 50, utilization: 0 }];
  const spawnImpl = (...a) => { const child = spawn(...a); setTimeout(() => { loaded = true; }, 300); return child; };
  const config = { modelBench: { llamaServer: process.execPath, serverArgs: [path.join(root, 'tests', 'fixtures', 'fake-llama.mjs')], hub: false,
    criteria: { locaux: [models], contexte: 8192, vramGo: 10, agent: false, finalistes: 0 } } };
  const state = await new Campaign({ config, dataDir: dir, root, gpu, spawnImpl, idleMs: 1, log: () => {} }).run('tout');
  const c = state.candidates[0];
  assert.equal(c.status, 'écarté');
  assert.match(c.reason, /13\.7 Go de mémoire graphique mesurés, au-delà de 10\.0 Go/);
});

test('a busy card is never taken: the campaign waits, then leaves the model for later without starting anything', { timeout: 30_000 }, async t => {
  const dir = await temp(t); const models = path.join(dir, 'modeles'); await fs.mkdir(models);
  await fs.writeFile(path.join(models, 'Essai-8B-Q4_K_M.gguf'), gguf(LLAMA));
  const gpu = async () => [{ name: 'Carte', usedMb: 9000, totalMb: 16_384, temperature: 70, utilization: 97 }];
  const config = { modelBench: { llamaServer: process.execPath, hub: false, unloadUrl: 'http://127.0.0.1:1',
    criteria: { locaux: [models], contexte: 8192, vramGo: 10, agent: false, finalistes: 0, attenteMaxMin: 0 } } };
  const state = await new Campaign({ config, dataDir: dir, root, gpu, idleMs: 1, log: () => {}, spawnImpl: () => { throw new Error('must not start'); } }).run('tout');
  assert.equal(state.candidates[0].status, 'à tester');
  assert.match(state.candidates[0].reason, /occupée/);
});
