import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { Connections } from '../src/connections.mjs';
import { loadConfig } from '../src/config.mjs';

const stream = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
const failed = id => new Response(JSON.stringify({ error: { code: 500, message: `model name=${id} failed to load`, type: 'server_error' } }), { status: 500 });

async function setup(t, complete, defaultModel) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-fallback-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const connections = { name: 'Ava', defaultModel, persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) };
  return { store, h: new Harness({ store, workspace, connections }) };
}

test('un modèle qui ne se charge pas : repli unique sur le modèle par défaut du profil (vu le 18/10 : Q4 128k et 80k)', async t => {
  const seen = [];
  const { store, h } = await setup(t, async body => { seen.push(body.model); return body.model === 'leger-64k' ? stream('Salut') : failed(body.model); }, 'leger-64k');
  const s = store.create('chat'); const events = [];
  await h.run(s, { text: 'salut', model: 'q4-128k' }, (type, d) => events.push({ type, ...d }));
  assert.deepEqual(seen.filter((m, i) => m !== seen[i - 1]), ['q4-128k', 'leger-64k']);
  assert.equal(s.model, 'leger-64k'); assert.equal(s.status, 'done');
  assert.ok(events.some(e => e.type === 'model' && e.model === 'leger-64k' && e.failed === 'q4-128k'));
  assert.ok(events.some(e => e.type === 'notice' && /ne se charge pas/.test(e.text)));
  assert.match(s.messages.at(-1).content, /Salut/);
});

test('sans modèle par défaut, ou si le défaut échoue aussi : erreur claire, pas de boucle', async t => {
  let calls = 0;
  const { store, h } = await setup(t, async body => { calls++; return failed(body.model); }, 'leger-64k');
  const s = store.create('chat');
  await h.run(s, { text: 'salut', model: 'q4-128k' }, () => {});
  assert.equal(s.status, 'error'); assert.ok(calls <= 6, `${calls} appels`);
  const none = await setup(t, async body => failed(body.model), null);
  const s2 = none.store.create('chat');
  await none.h.run(s2, { text: 'salut', model: 'q4-128k' }, () => {});
  assert.equal(s2.status, 'error'); assert.equal(s2.model, 'q4-128k');
});

test('le modèle par défaut du profil est exposé dans le statut ; le profil public est neutre', async () => {
  const c = new Connections({ router: 'http://127.0.0.1:9', defaultModel: 'leger-64k', fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'leger-64k' }] })) });
  const st = await c.status();
  assert.equal(st.defaultModel, 'leger-64k');
  assert.equal(loadConfig(path.resolve('.'), { ATELIER_CONFIG: path.resolve('oppy.config.example.json') }).model.default ?? null, null);
});

test('un échec de chargement n’est pas réessayé (chaque essai coûte ~20 s), une erreur 500 ordinaire si', async () => {
  const { completeWithRetry } = await import('../src/resilience.mjs');
  let n = 0;
  const r = await completeWithRetry(async () => { n++; return failed('q4'); }, {}, undefined, { sleep: async () => {} });
  assert.equal(r.status, 500); assert.equal(n, 1);
  assert.match(await r.text(), /failed to load/);
  n = 0;
  await completeWithRetry(async () => { n++; return new Response('boom', { status: 500 }); }, {}, undefined, { sleep: async () => {} });
  assert.equal(n, 3);
});

test('mode jeu : message clair sans appel au modèle ; le proxy est prévenu de l’activité', async t => {
  let calls = 0;
  const { store, h } = await setup(t, async () => { calls++; return stream('x'); }, null);
  h.connections.ping = async () => ({ jeu: 'VALORANT-Win64-Shipping.exe' });
  const s = store.create('chat');
  await h.run(s, { text: 'salut', model: 'leger-64k' }, () => {});
  assert.equal(calls, 0); assert.equal(s.status, 'error');
  assert.match(s.events.at(-1).text, /en pause : VALORANT occupe la carte graphique/);
  let pings = 0; h.connections.ping = async () => { pings++; return { jeu: null }; };
  const s2 = store.create('chat');
  await h.run(s2, { text: 'salut', model: 'leger-64k' }, () => {});
  assert.equal(s2.status, 'done'); assert.ok(pings >= 2, `${pings} pings`);
});

test('ping vers le proxy : adresse complète, silencieux sans proxy', async () => {
  const seen = [];
  const c = new Connections({ router: 'http://127.0.0.1:9', activity: 'http://127.0.0.1:8080/owui/activite', fetchImpl: async (url, o) => { seen.push([url, o.method]); return new Response('{"jeu":null}'); } });
  assert.deepEqual(await c.ping(), { jeu: null }); assert.deepEqual(seen[0], ['http://127.0.0.1:8080/owui/activite', 'POST']);
  const off = new Connections({ router: 'http://127.0.0.1:9', activity: 'http://127.0.0.1:8080/owui/activite', fetchImpl: async () => { throw new TypeError('refused'); } });
  assert.equal(await off.ping(), null);
  assert.equal(await new Connections({ router: 'http://127.0.0.1:9' }).ping(), null);
});
