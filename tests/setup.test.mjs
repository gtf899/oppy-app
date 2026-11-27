import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { Setup, rankModels, PROVIDERS } from '../src/setup.mjs';
import { Connections } from '../src/connections.mjs';
import { DEFAULTS, loadConfig } from '../src/config.mjs';
import { createApp } from '../server.mjs';

const temp = async t => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-setup-')); t.after(() => fs.rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); return d; };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
// A fake network: `routes` maps a URL to a function (request init) -> Response; anything else is refused like a closed port.
const network = routes => async (url, init = {}) => {
  const hit = routes[String(url)];
  if (!hit) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  return hit(init);
};
function make(t, root, { routes = {}, source = 'défauts intégrés', url = 'http://127.0.0.1:8080' } = {}) {
  const config = structuredClone(DEFAULTS); config.source = source; config.model.url = url;
  const connections = new Connections({ router: url });
  return { config, connections, setup: new Setup({ root, config, connections, fetchImpl: network(routes) }) };
}

test('detect: finds the usual local servers that answer and lists their models', async t => {
  const root = await temp(t);
  const { setup } = make(t, root, { routes: {
    'http://127.0.0.1:11434/v1/models': () => reply(200, { data: [{ id: 'qwen3:8b' }, { id: 'llama3.1:8b' }] }),
    'http://127.0.0.1:1234/v1/models': () => reply(500, {}),
  } });
  const found = await setup.detect();
  const ollama = found.find(s => s.id === 'ollama');
  assert.equal(ollama.ok, true); assert.deepEqual(ollama.models.map(m => m.id), ['qwen3:8b', 'llama3.1:8b']);
  assert.equal(found.find(s => s.id === 'lmstudio').ok, false, 'a server in error is not offered');
  assert.equal(found.find(s => s.id === 'jan').ok, false);
});

test('test: an online service needs a key, a refused key says so, non-chat models are left out', async t => {
  const root = await temp(t);
  const { setup } = make(t, root, { routes: {
    'https://api.openai.com/v1/models': init => (init.headers.Authorization === 'Bearer sk-bon'
      ? reply(200, { data: [{ id: 'gpt-x' }, { id: 'text-embedding-3-small' }, { id: 'tts-1' }, { id: 'dall-e-3' }] }) : reply(401, { error: 'no' })),
  } });
  await assert.rejects(setup.test({ provider: 'openai', apiKey: '' }), /demande une clé/);
  const bad = await setup.test({ provider: 'openai', apiKey: 'sk-mauvais' });
  assert.equal(bad.ok, false); assert.match(bad.error, /Clé refusée/);
  const good = await setup.test({ provider: 'openai', apiKey: 'sk-bon' });
  assert.equal(good.ok, true); assert.deepEqual(good.models.map(m => m.id), ['gpt-x']);
  await assert.rejects(setup.test({ provider: 'inconnu' }), /Service inconnu/);
});

test('test: an address typed by hand is local HTTP or online HTTPS, and nothing listening is said plainly', async t => {
  const root = await temp(t);
  const { setup } = make(t, root);
  await assert.rejects(setup.test({ url: 'http://192.168.1.20:8080' }), /sur ce PC/);
  await assert.rejects(setup.test({ url: 'pas une adresse' }), /Adresse invalide/);
  const none = await setup.test({ url: 'http://127.0.0.1:9' });
  assert.equal(none.ok, false); assert.match(none.error, /Rien n’écoute/);
});

test('rankModels: models that can call tools come first, then unknown, then those that cannot', () => {
  const ranked = rankModels([{ id: 'a', tools: false }, { id: 'b', tools: null }, { id: 'c', tools: true }], true);
  assert.deepEqual(ranked.map(m => m.id), ['c', 'b', 'a']);
});

test('save: writes oppy.config.json, keeps the rest of an existing file and switches the live connection', async t => {
  const root = await temp(t);
  await fs.writeFile(path.join(root, 'oppy.config.json'), '﻿' + JSON.stringify({ port: 4999, model: { sampling: { min_p: 0.1 } } }));
  const { setup, connections, config } = make(t, root, { source: path.join(root, 'oppy.config.json') });
  const r = await setup.save({ provider: 'mistral', apiKey: 'cle-mistral', model: 'mistral-large' });
  assert.equal(r.file, 'oppy.config.json');
  const written = JSON.parse(await fs.readFile(path.join(root, 'oppy.config.json'), 'utf8'));
  assert.equal(written.port, 4999, 'other keys are kept');
  assert.deepEqual(written.model, { sampling: { min_p: 0.1 }, url: 'https://api.mistral.ai', apiKey: 'cle-mistral', allowRemote: true, default: 'mistral-large' });
  assert.equal(connections.router, 'https://api.mistral.ai'); assert.equal(connections.key, 'cle-mistral'); assert.equal(connections.defaultModel, 'mistral-large');
  assert.equal(config.model.url, 'https://api.mistral.ai');
  // The file reads back as the same connection at the next start.
  const again = loadConfig(root, {});
  assert.equal(again.model.url, 'https://api.mistral.ai'); assert.equal(again.model.allowRemote, true);
  // Same address, empty key: the key already saved is kept (choosing another model after signing in).
  await setup.save({ provider: 'mistral', model: 'mistral-small' });
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'oppy.config.json'), 'utf8')).model.apiKey, 'cle-mistral');
  const view = setup.view();
  assert.equal(view.current.provider, 'mistral'); assert.equal(view.current.hasKey, true);
  assert.ok(!JSON.stringify(view).includes('cle-mistral'), 'the key never goes back to the page');
});

test('save: with built-in defaults it creates oppy.config.json; a profile of another installation is never rewritten', async t => {
  const root = await temp(t);
  const fresh = make(t, root);
  await fresh.setup.save({ url: 'http://127.0.0.1:11434', model: 'qwen3:8b' });
  const written = JSON.parse(await fs.readFile(path.join(root, 'oppy.config.json'), 'utf8'));
  assert.deepEqual(written.model, { url: 'http://127.0.0.1:11434', apiKey: null, allowRemote: false, default: 'qwen3:8b' });
  const suite = make(t, root, { source: path.join(root, 'config', 'suite-mia.json') });
  assert.equal(suite.setup.view().writable, false);
  await assert.rejects(suite.setup.save({ url: 'http://127.0.0.1:11434' }), /modifie-la là/);
  assert.throws(() => suite.setup.startSignIn({ port: 4318, returnTo: 'http://127.0.0.1:4318' }), /modifie-la là/);
  // An older personal file keeps its name.
  await fs.writeFile(path.join(root, 'noeud.config.json'), '{}');
  assert.equal(make(t, root, { source: path.join(root, 'noeud.config.json') }).setup.target(), path.join(root, 'noeud.config.json'));
});

test('OpenRouter sign-in: PKCE S256 on a localhost callback, code exchanged once for a key that is saved', async t => {
  const root = await temp(t);
  let exchanged = null;
  const { setup, connections } = make(t, root, { routes: {
    'https://openrouter.ai/api/v1/auth/keys': init => { exchanged = JSON.parse(init.body); return reply(200, { key: 'sk-or-v1-abc' }); },
  } });
  const { state, url } = setup.startSignIn({ port: 4318, returnTo: 'http://127.0.0.1:4318' });
  const q = new URL(url).searchParams;
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://openrouter.ai/auth');
  assert.equal(q.get('callback_url'), 'http://localhost:4318/connexion/openrouter');
  assert.equal(q.get('code_challenge_method'), 'S256'); assert.equal(q.get('state'), state);
  assert.equal(setup.flow(state).status, 'waiting');
  assert.equal((await setup.finishSignIn({ state: 'faux', code: 'x' })).ok, false, 'a state this server did not hand out is refused');
  const done = await setup.finishSignIn({ state, code: 'code-1' });
  assert.equal(done.ok, true); assert.equal(setup.flow(state).status, 'done');
  assert.equal(exchanged.code, 'code-1'); assert.equal(exchanged.code_challenge_method, 'S256');
  assert.equal(createHash('sha256').update(exchanged.code_verifier).digest('base64url'), q.get('code_challenge'));
  assert.equal(connections.router, 'https://openrouter.ai/api'); assert.equal(connections.key, 'sk-or-v1-abc');
  assert.equal((await setup.finishSignIn({ state, code: 'code-1' })).ok, false, 'a code is used once');
  const cancelled = setup.startSignIn({ port: 4318, returnTo: 'http://127.0.0.1:4318' });
  assert.equal((await setup.finishSignIn({ state: cancelled.state, error: 'access_denied' })).ok, false);
  assert.match(setup.flow(cancelled.state).error, /annulée/);
});

test('OpenRouter sign-in: a flow older than ten minutes expires', async t => {
  const root = await temp(t);
  let now = 0;
  const config = structuredClone(DEFAULTS); config.source = 'défauts intégrés';
  const setup = new Setup({ root, config, connections: new Connections({}), fetchImpl: network({}), now: () => now });
  const { state } = setup.startSignIn({ port: 4318, returnTo: 'http://127.0.0.1:4318' });
  now = 11 * 60_000;
  const r = await setup.finishSignIn({ state, code: 'x' });
  assert.equal(r.ok, false); assert.match(r.error, /expirée/);
});

test('HTTP: setup routes, local only for changes, and the OpenRouter callback redirects to the return page', async t => {
  const root = await temp(t);
  const config = structuredClone(DEFAULTS); config.source = 'défauts intégrés'; config.model.url = 'http://127.0.0.1:1';
  config.remote = { hosts: ['machine.tailnet.ts.net'], file: null };
  const routes = {
    'http://127.0.0.1:11434/v1/models': () => reply(200, { data: [{ id: 'qwen3:8b' }] }),
    'https://openrouter.ai/api/v1/auth/keys': () => reply(200, { key: 'sk-or-v1-http' }),
  };
  const app = await createApp({ root, config, dataDir: path.join(root, 'data'), workspaceDir: path.join(root, 'ws'), setupFetch: network(routes) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); }); });
  const port = app.server.address().port; const base = `http://127.0.0.1:${port}`;
  const post = (route, payload, headers = {}) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token, ...headers }, body: JSON.stringify(payload ?? {}) });

  const info = await (await fetch(`${base}/api/setup`)).json();
  assert.equal(info.needed, true, 'nothing answers on the configured address'); assert.equal(info.writable, true); assert.equal(info.file, 'oppy.config.json');
  assert.ok(info.providers.some(p => p.id === 'openrouter' && p.signIn)); assert.equal(info.fromHere, true);
  assert.equal(PROVIDERS.every(p => p.url.startsWith('https://')), true);

  const found = await (await post('/api/setup/detect')).json();
  assert.equal(found.servers.find(s => s.id === 'ollama').ok, true);
  // fetch() cannot set Host: a raw request plays the phone relayed by tailscale serve.
  const fromPhone = await new Promise((resolve, reject) => {
    const payload = JSON.stringify({ url: 'http://127.0.0.1:11434' });
    const req = http.request({ host: '127.0.0.1', port, path: '/api/setup/save', method: 'POST', headers: { Host: 'machine.tailnet.ts.net', 'Content-Type': 'application/json', 'X-Atelier-Token': app.token, 'Content-Length': Buffer.byteLength(payload) } },
      res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end(payload);
  });
  assert.equal(fromPhone, 403, 'not from a relayed phone');
  const longPrompt = { systemPrompt: '界'.repeat(100000), chatInstructions: '界'.repeat(30000), workInstructions: '界'.repeat(30000), promptMode: 'replace' };
  const promptResponse = await fetch(`${base}/api/customization/assistant`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token }, body: JSON.stringify(longPrompt) });
  assert.equal(promptResponse.status, 200, 'valid multilingual instructions are not rejected by a byte limit');
  const promptView = await promptResponse.json();
  assert.equal(promptView.basePrompt, longPrompt.systemPrompt);
  assert.equal(promptView.preview.work, `${longPrompt.systemPrompt}\n\n${longPrompt.workInstructions}`);
  const saved = await (await post('/api/setup/save', { url: 'http://127.0.0.1:11434', model: 'qwen3:8b' })).json();
  assert.equal(saved.file, 'oppy.config.json'); assert.equal(saved.prefs.model, 'qwen3:8b', 'the chosen model becomes the one of every conversation');
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'oppy.config.json'), 'utf8')).model.url, 'http://127.0.0.1:11434');

  const flow = await (await post('/api/setup/openrouter', {})).json();
  assert.match(flow.url, /^https:\/\/openrouter\.ai\/auth\?/);
  // The way back is a navigation from openrouter.ai: cross-site, without the page token.
  app.harness.active.set('busy-test', {});
  const busy = await fetch(`${base}/connexion/openrouter?code=abc&state=${flow.state}`, { redirect: 'manual', headers: { 'Sec-Fetch-Site': 'cross-site' } });
  app.harness.active.delete('busy-test');
  assert.match(busy.headers.get('location'), /etat=erreur/, 'an active generation blocks changing provider');
  assert.equal(app.harness.connections.router, 'http://127.0.0.1:11434');
  const back = await fetch(`${base}/connexion/openrouter?code=abc&state=${flow.state}`, { redirect: 'manual', headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(back.status, 303); assert.equal(back.headers.get('location'), '/connexion.html?etat=ok');
  assert.equal((await (await fetch(`${base}/api/setup/openrouter?state=${flow.state}`)).json()).status, 'done');
  const refused = await fetch(`${base}/connexion/openrouter?code=abc&state=${flow.state}`, { redirect: 'manual' });
  assert.match(refused.headers.get('location'), /etat=erreur/, 'the same state cannot be used twice');
});

// ---- first start, one question at a time (public/setup.js)
test('first start: offered once where it can write, then the answers become the identity and the system prompt', async t => {
  const root = await temp(t);
  const { setup } = make(t, root);
  assert.equal(setup.view().firstRun, true);
  assert.ok(setup.view().uses.some(u => u.id === 'code'), 'the page receives the list of uses');
  const done = setup.finish({ assistant: { name: '  Lina\n', gender: 'f' }, user: { name: 'Sam', gender: 'm' }, uses: ['discuter', 'inconnu', 'code'], life: true });
  assert.equal(done.assistant.name, 'Lina'); assert.equal(done.assistant.promptMode, 'replace');
  assert.match(done.assistant.systemPrompt, /^Tu es Lina, une partenaire .*curieuse.* Tu parles de toi au féminin\./);
  assert.match(done.assistant.systemPrompt, /s’appelle Sam\. Accorde au masculin quand tu t’adresses à lui\./);
  assert.ok(done.assistant.systemPrompt.indexOf('- discuter') < done.assistant.systemPrompt.indexOf('- coder'), 'uses keep the order of the list');
  assert.match(done.assistant.chatInstructions, /paraître humaine/);
  assert.deepEqual(done.marker.uses, ['discuter', 'code']); assert.equal(done.marker.life, true);
  assert.equal(setup.view().firstRun, false, 'finished once: the guide does not come back by itself');
  // Without answers: a neutral, valid identity; an unknown gender is ignored.
  const blank = make(t, await temp(t)).setup.finish({ assistant: { gender: 'x' } });
  assert.equal(blank.assistant.name, 'OPPY'); assert.doesNotMatch(blank.assistant.systemPrompt, /s’appelle/);
  // Another installation's profile: nothing offered, nothing written.
  const suite = make(t, root, { source: path.join(root, 'config', 'suite-mia.json') }).setup;
  assert.equal(suite.view().firstRun, false);
  assert.throws(() => suite.finish({ assistant: { name: 'X' } }), /ne la modifie pas/);
});

test('first start: neutral accords for an assistant without gender and for a person who prefers it', async t => {
  const { setup } = make(t, await temp(t));
  const { assistant } = setup.finish({ assistant: { name: 'Nox', gender: 'n' }, user: { gender: 'n' } });
  assert.match(assistant.systemPrompt, /^Tu es Nox, une intelligence .* Tu ne te donnes pas de genre/);
  assert.match(assistant.systemPrompt, /Ne présume pas de son genre/);
  assert.match(assistant.chatInstructions, /pour faire naturel/); assert.match(assistant.chatInstructions, /Garde de la clarté/);
});

test('images: the local image server is found with its models and saved; other generators are named as not usable yet', async t => {
  const root = await temp(t);
  const studio = make(t, root, { routes: { 'http://127.0.0.1:7860/models': () => reply(200, { models: { 'sdxl-base': {}, flux: {} } }), 'http://127.0.0.1:7860/sdapi/v1/sd-models': () => reply(404, {}) } }).setup;
  assert.deepEqual(await studio.detectImages(), [{ id: 'studio', label: 'Serveur d’images local (port 7860)', url: 'http://127.0.0.1:7860', compatible: true, models: ['sdxl-base', 'flux'] }]);
  const others = make(t, root, { routes: { 'http://127.0.0.1:7860/models': () => reply(404, {}), 'http://127.0.0.1:7860/sdapi/v1/sd-models': () => reply(200, [{ model_name: 'dreamshaper' }]), 'http://127.0.0.1:8188/system_stats': () => reply(200, { system: {} }) } }).setup;
  const found = await others.detectImages();
  assert.deepEqual(found.map(s => [s.id, s.compatible]), [['a1111', false], ['comfyui', false]]);
  assert.deepEqual(found[0].models, ['dreamshaper']);
  await fs.writeFile(path.join(root, 'oppy.config.json'), JSON.stringify({ port: 4400, images: { gpu: 'http://127.0.0.1:9000/gpu' } }));
  const { setup, config } = make(t, root, { source: path.join(root, 'oppy.config.json') });
  assert.equal(setup.saveImages('http://127.0.0.1:7860/').url, 'http://127.0.0.1:7860');
  const written = JSON.parse(await fs.readFile(path.join(root, 'oppy.config.json'), 'utf8'));
  assert.deepEqual(written, { port: 4400, images: { gpu: 'http://127.0.0.1:9000/gpu', url: 'http://127.0.0.1:7860' } }, 'the rest of the file is kept');
  assert.equal(config.images.url, 'http://127.0.0.1:7860');
  assert.throws(() => setup.saveImages('http://192.168.1.5:7860'), /locales/);
});

test('HTTP: finishing the first start names the assistant at once; images switch on without a restart', async t => {
  const root = await temp(t);
  const config = { ...loadConfig(root, {}), source: path.join(root, 'oppy.config.json') }; config.model = { ...config.model, url: 'http://127.0.0.1:1' };
  const app = await createApp({ root, config, dataDir: path.join(root, 'data'), workspaceDir: path.join(root, 'w'),
    setupFetch: network({ 'http://127.0.0.1:7860/models': () => reply(200, { models: { flux: {} } }) }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (route, b) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token }, body: JSON.stringify(b) }).then(async r => ({ status: r.status, data: await r.json() }));
  const before = await (await fetch(base + '/api/setup')).json();
  assert.equal(before.firstRun, true); assert.equal(before.autonomy, false); assert.equal(before.images, false);
  const detected = await post('/api/setup/images/detect', {});
  assert.equal(detected.data.servers[0].id, 'studio');
  assert.equal((await post('/api/setup/images', { url: 'http://127.0.0.1:7860' })).status, 200);
  assert.equal(app.images.configured, false, 'the object handed out at start stays as it was');
  assert.equal((await (await fetch(base + '/api/setup')).json()).images, true, 'the server answers with the new one');
  const done = await post('/api/setup/finish', { assistant: { name: 'Lina', gender: 'f' }, user: { name: 'Sam', gender: 'f' }, uses: ['ecrire'] });
  assert.equal(done.status, 200); assert.equal(done.data.assistant.name, 'Lina');
  assert.match(app.customization.assistant().systemPrompt, /Accorde au féminin quand tu t’adresses à elle/);
  assert.equal((await (await fetch(base + '/api/bootstrap')).json()).assistant, 'Lina');
  assert.equal((await (await fetch(base + '/api/setup')).json()).firstRun, false);
  const existingAssistant = app.customization.assistant();
  const quick = await post('/api/setup/finish', { personalize: false });
  assert.equal(quick.status, 200);
  assert.equal(quick.data.marker.assistant.name, 'Lina');
  assert.deepEqual(app.customization.assistant(), existingAssistant, 'commencer sans personnaliser préserve le nom et toutes les consignes existantes');
});
