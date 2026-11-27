import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { contextWindow } from '../src/connections.mjs';
import { parseGpu } from '../src/system.mjs';
import { loadConfig } from '../src/config.mjs';
import { createApp } from '../server.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-v05-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  return root;
}
const sse = frames => new Response(frames.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [{ id: 'm-128k', window: 131072 }] }) });

test('context window is read from the model name', () => {
  assert.equal(contextWindow('modele-a-27b-leger-128k'), 131072);
  assert.equal(contextWindow('modele-a-27b-64k-direct'), 65536);
  assert.equal(contextWindow('modele-a-27b-vision'), null);
});

test('nvidia-smi output becomes cards, anything else becomes nothing', () => {
  const cards = parseGpu('NVIDIA GeForce RTX 4070, 14500, 16303, 43, 12\nNVIDIA GeForce GTX 1660 SUPER, 5300, 8192, 55, 3\n');
  assert.deepEqual(cards.map(c => [c.name, c.usedMb, c.totalMb, c.temperature]), [['RTX 4070', 14500, 16303, 43], ['GTX 1660 SUPER', 5300, 8192, 55]]);
  assert.deepEqual(parseGpu(''), []); assert.deepEqual(parseGpu('No devices were found'), []);
});

test('each answer reports what fills the context window', async t => {
  const root = await fixture(t);
  const store = new Store(path.join(root, 'data')); const workspace = await new Workspace(path.join(root, 'w')).initialize();
  const h = new Harness({ store, workspace, connections: connections(async () => sse([{ choices: [{ delta: { content: 'Salut.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 321, completion_tokens: 2 } }])) });
  const s = store.create('work'); const events = [];
  await h.run(s, { text: 'Bonjour', model: 'm-128k' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.context.tokens, 321);
  assert.ok(s.context.system > 100 && s.context.tools > 100 && s.context.messages > 0 && s.context.summary === 0);
  assert.equal(events.find(e => e.type === 'usage').context.tokens, 321);
});

test('users: first owner, levels, and the last owner cannot be removed', async t => {
  const root = await fixture(t);
  const store = new Store(path.join(root, 'data'));
  const me = store.addUser('alex', 'owner');
  assert.throws(() => store.addUser('Alex', 'chat'), /existe déjà/);
  assert.throws(() => store.addUser('x', 'dieu'), /Niveau/);
  const guest = store.addUser('Sam', 'chat');
  assert.equal(store.updateUser(guest.id, { level: 'read' }).level, 'read');
  assert.throws(() => store.updateUser(me.id, { level: 'chat' }), /au moins un propriétaire/);
  assert.throws(() => store.removeUser(me.id), /au moins un propriétaire/);
  store.removeUser(guest.id);
  assert.deepEqual(new Store(path.join(root, 'data')).state.users.map(u => u.name), ['alex'], 'users survive a restart');
});

test('journal lists recent errors across conversations, newest first', async t => {
  const root = await fixture(t);
  const store = new Store(path.join(root, 'data'));
  const a = store.create('chat'); a.title = 'A'; a.events.push({ type: 'error', text: 'ancienne', at: 1000 }, { type: 'tool_start', at: 1100 });
  const b = store.create('chat'); b.title = 'B'; b.events.push({ type: 'interrupted', text: 'récente', at: 2000 });
  assert.deepEqual(store.journal().map(e => [e.text, e.title]), [['récente', 'B'], ['ancienne', 'A']]);
});

test('HTTP: settings routes, GPU, users, export, and a voice service reached only through OPPY', async t => {
  const root = await fixture(t);
  // A stand-in for the local ears and voice.
  let heard = null;
  const voice = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      if (req.url === '/health') return res.end('{}');
      if (req.url === '/v1/audio/voices') return res.end(JSON.stringify({ voices: [{ id: 'ff_siwis', name: 'ff_siwis' }] }));
      if (req.url === '/v1/audio/transcriptions') { heard = Buffer.concat(chunks).toString('latin1'); return res.end(JSON.stringify({ text: ' Bonjour Ava ' })); }
      if (req.url === '/v1/audio/speech') { heard = JSON.parse(Buffer.concat(chunks).toString()); res.setHeader('Content-Type', 'audio/mpeg'); return res.end(Buffer.from('ID3-fake-audio')); }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(r => voice.listen(0, '127.0.0.1', r)); t.after(() => voice.close());
  const config = { ...loadConfig(root, {}), privateFolders: [], voice: { url: `http://127.0.0.1:${voice.address().port}`, voice: 'ff_siwis', language: 'fr' } };
  const { server, release } = await createApp({ root, config, connections: connections(async () => sse([])), dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'),
    gpu: async () => [{ name: 'RTX 4070', usedMb: 1, totalMb: 2, temperature: 40, utilization: 5 }] });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(async () => { server.close(); await release(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': token };
  assert.equal((await (await fetch(base + '/api/gpu')).json())[0].name, 'RTX 4070');
  const status = await (await fetch(base + '/api/status')).json();
  assert.deepEqual([status.voice.configured, status.voice.ok], [true, true]);
  const owner = await (await fetch(base + '/api/users', { method: 'POST', headers: H, body: JSON.stringify({ name: 'alex', level: 'owner' }) })).json();
  assert.equal((await fetch(base + `/api/users/${owner.id}`, { method: 'DELETE', headers: H })).status, 400);
  assert.equal((await (await fetch(base + '/api/users')).json()).users.length, 1);
  const settings = await (await fetch(base + '/api/settings')).json();
  assert.equal(settings.conversations, 0); assert.equal(settings.version, JSON.parse(await fs.readFile('package.json', 'utf8')).version);
  assert.equal((await (await fetch(base + '/api/export')).json()).users[0].name, 'alex');
  // Dictation: audio in, text out. The token is required, and only audio is accepted.
  const audio = Buffer.alloc(2000, 7);
  assert.equal((await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: audio })).status, 403);
  assert.equal((await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Atelier-Token': token }, body: audio })).status, 415);
  const said = await (await fetch(base + '/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/webm;codecs=opus', 'X-Atelier-Token': token }, body: audio })).json();
  assert.equal(said.text, 'Bonjour Ava'); assert.match(heard, /name="language"\r\n\r\nfr/);
  const spoken = await fetch(base + '/api/voice/speak', { method: 'POST', headers: H, body: JSON.stringify({ text: 'Salut', voice: 'ff_siwis' }) });
  assert.equal(spoken.headers.get('content-type'), 'audio/mpeg'); assert.equal(Buffer.from(await spoken.arrayBuffer()).toString(), 'ID3-fake-audio');
  assert.equal(heard.input, 'Salut'); assert.equal(heard.response_format, 'mp3');
  assert.equal((await fetch(base + '/api/voice/speak', { method: 'POST', headers: H, body: JSON.stringify({ text: '  ' }) })).status, 400);
});

test('voice service must be a local address', async t => {
  const root = await fixture(t);
  const config = { ...loadConfig(root, {}), privateFolders: [], voice: { url: 'http://example.com:4097' } };
  await assert.rejects(createApp({ root, config, connections: connections(async () => sse([])), dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w') }), /locales/);
});
