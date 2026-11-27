import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';
import { Connections } from '../src/connections.mjs';
import { ModelLoader } from '../src/model-loader.mjs';

// A llama.cpp router in --models-max 1: one model at a time, /models/load answers at once and the model goes
// « loading » then « loaded » when `finish()` is called.
function fakeRouter(ids = ['q3-64k', 'q3-128k', 'modele-b-96k'], { loaded = 'q3-64k', routes = true, crash = [] } = {}) {
  const state = Object.fromEntries(ids.map(id => [id, id === loaded ? 'loaded' : 'unloaded']));
  const failed = new Set(); const calls = [];
  const res = (code, body) => new Response(JSON.stringify(body), { status: code });
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname;
    if (route === '/v1/models') return res(200, { data: ids.map(id => ({ id, status: { value: state[id], ...(failed.has(id) ? { failed: true, exit_code: 1 } : {}) } })) });
    const body = options.body ? JSON.parse(options.body) : {}; calls.push([route, body.model]);
    if (!routes) return res(404, { error: { message: 'File Not Found', code: 404 } });
    if (route === '/models/load') {
      if (!(body.model in state)) return res(404, { error: { message: 'model is not found' } });
      if (['loaded', 'loading'].includes(state[body.model])) return res(400, { error: { message: 'model is already running' } });
      for (const id of ids) if (state[id] !== 'unloaded') state[id] = 'unloaded';
      state[body.model] = 'loading'; failed.delete(body.model);
      return res(200, { success: true });
    }
    if (route === '/models/unload') {
      if (state[body.model] === 'unloaded') return res(400, { error: { message: 'model is not running' } });
      state[body.model] = 'unloaded'; return res(200, { success: true });
    }
    return res(200, {});
  };
  const finish = id => { if (crash.includes(id)) { state[id] = 'unloaded'; failed.add(id); } else state[id] = 'loaded'; };
  return { fetchImpl, state, calls, finish };
}
const connectionsFor = (r, extra = {}) => Object.assign(new Connections({ router: 'http://127.0.0.1:9', fetchImpl: r.fetchImpl }), extra);

test('le modèle choisi se charge tout de suite, puis passe à « chargé »', async () => {
  const r = fakeRouter(); const c = connectionsFor(r);
  const loader = new ModelLoader({ connections: c });
  assert.equal((await loader.switch('modele-b-96k')).phase, 'loading');
  assert.deepEqual(r.calls, [['/models/load', 'modele-b-96k']]);
  assert.equal(r.state['q3-64k'], 'unloaded', 'the router holds one model: the old one is gone');
  assert.equal(loader.view(await c.models()).phase, 'loading');
  r.finish('modele-b-96k');
  const v = loader.view(await c.models());
  assert.equal(v.phase, 'loaded'); assert.equal(v.model, 'modele-b-96k');
});

test('déjà chargé : rien n’est rechargé ; « Automatique » ne charge rien', async () => {
  const r = fakeRouter(); const loader = new ModelLoader({ connections: connectionsFor(r) });
  assert.equal((await loader.switch('q3-64k')).phase, 'loaded');
  assert.equal(await loader.switch(''), null);
  assert.deepEqual(r.calls, []);
});

test('une réponse en cours n’est jamais coupée : le chargement attend sa fin', async () => {
  const r = fakeRouter(); let busy = true;
  const loader = new ModelLoader({ connections: connectionsFor(r), busy: () => busy, retryMs: 20 });
  const s = await loader.switch('q3-128k');
  assert.equal(s.phase, 'deferred'); assert.match(s.message, /réponse est en cours/);
  await new Promise(res => setTimeout(res, 80)); assert.deepEqual(r.calls, [], 'still writing: nothing happens');
  busy = false; await new Promise(res => setTimeout(res, 80));
  assert.deepEqual(r.calls, [['/models/load', 'q3-128k']]);
  assert.equal(loader.current.phase, 'loading');
  loader.close();
});

test('un nouveau choix remplace celui qui attendait', async () => {
  const r = fakeRouter(); let busy = true;
  const loader = new ModelLoader({ connections: connectionsFor(r), busy: () => busy, retryMs: 20 });
  await loader.switch('q3-128k'); await loader.switch('modele-b-96k');
  busy = false; await new Promise(res => setTimeout(res, 100));
  assert.deepEqual(r.calls, [['/models/load', 'modele-b-96k']]);
  loader.close();
});

test('un jeu tient la carte : on ne la lui prend pas', async () => {
  const r = fakeRouter();
  const loader = new ModelLoader({ connections: connectionsFor(r, { ping: async () => ({ jeu: 'VALORANT-Win64-Shipping.exe' }) }) });
  const s = await loader.switch('q3-128k');
  assert.equal(s.phase, 'paused'); assert.match(s.message, /^VALORANT occupe la carte graphique/);
  assert.deepEqual(r.calls, []);
});

test('« Recharger » décharge puis recharge le même modèle', async () => {
  const r = fakeRouter(); const loader = new ModelLoader({ connections: connectionsFor(r) });
  assert.equal((await loader.switch('q3-64k', { reload: true })).phase, 'loading');
  assert.deepEqual(r.calls, [['/models/unload', 'q3-64k'], ['/models/load', 'q3-64k']]);
});

test('un chargement qui plante est dit clairement', async () => {
  const r = fakeRouter(undefined, { crash: ['q3-128k'] }); const c = connectionsFor(r);
  const loader = new ModelLoader({ connections: c });
  await loader.switch('q3-128k'); r.finish('q3-128k');
  const v = loader.view(await c.models());
  assert.equal(v.phase, 'failed'); assert.match(v.message, /contexte plus petit/);
});

test('modèle inconnu, routeur absent, serveur sans ces routes', async () => {
  const r = fakeRouter();
  assert.equal((await new ModelLoader({ connections: connectionsFor(r) }).switch('nexiste-pas')).phase, 'failed');
  const down = new Connections({ router: 'http://127.0.0.1:9', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.match((await new ModelLoader({ connections: down }).switch('q3-64k')).message, /ne répond pas/);
  const plain = fakeRouter(undefined, { routes: false });
  assert.equal((await new ModelLoader({ connections: connectionsFor(plain) }).switch('q3-128k')).phase, 'unsupported');
});

test('serveur : changer de modèle dans les Réglages le charge, « Recharger » aussi, et /api/status suit', async t => {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-loader-'));
  const r = fakeRouter();
  const connections = new Connections({ router: 'http://127.0.0.1:9', fetchImpl: r.fetchImpl });
  const app = await createApp({ root, connections, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), config: { ...loadConfig(root, {}), privateFolders: [] } });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  const call = async (method, route, body) => (await fetch(url + route, { method, headers: method === 'GET' ? {} : H, body: body === undefined ? undefined : JSON.stringify(body) })).json();
  const settle = () => new Promise(res => setTimeout(res, 50));

  await call('PATCH', '/api/prefs', { think: true }); await settle();
  assert.deepEqual(r.calls, [], 'a setting that does not need a reload loads nothing');
  await call('PATCH', '/api/prefs', { model: 'q3-128k' }); await settle();
  assert.deepEqual(r.calls, [['/models/load', 'q3-128k']]);
  assert.equal((await call('GET', '/api/status')).load.phase, 'loading');
  r.finish('q3-128k');
  const s = await call('GET', '/api/status');
  assert.deepEqual([s.load.phase, s.selectedModel], ['loaded', 'q3-128k']);
  await call('PATCH', '/api/prefs', { model: 'q3-128k' }); await settle();
  assert.equal(r.calls.length, 1, 'the same choice again loads nothing');

  const reload = await call('POST', '/api/model/load', { reload: true });
  assert.equal(reload.phase, 'loading');
  assert.deepEqual(r.calls.slice(1), [['/models/unload', 'q3-128k'], ['/models/load', 'q3-128k']]);
});
