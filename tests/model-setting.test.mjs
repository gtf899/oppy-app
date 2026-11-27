import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';
import { Connections, pickModel } from '../src/connections.mjs';
import { Prefs } from '../src/prefs.mjs';

const MODELS = [{ id: 'q3-64k', status: { value: 'unloaded' } }, { id: 'q4-128k', status: { value: 'loaded' } }, { id: 'q4-32k' }];
const stream = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
const failed = id => new Response(JSON.stringify({ error: { code: 500, message: `model name=${id} failed to load`, type: 'server_error' } }), { status: 500 });

// A router that lists MODELS and answers chats; `seen` keeps what the chats asked for.
function router({ unloadable = [], models = MODELS } = {}) {
  const seen = [];
  const fetchImpl = async (url, options = {}) => {
    if (String(url).endsWith('/v1/models')) return new Response(JSON.stringify({ data: models }));
    const body = JSON.parse(options.body); seen.push(body);
    return unloadable.includes(body.model) ? failed(body.model) : stream('Bonjour');
  };
  return { seen, fetchImpl };
}

async function boot(t, { defaultModel = 'q3-64k', ...routerOptions } = {}) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-model-'));
  const project = path.join(root, 'projet'); await fs.mkdir(project, { recursive: true });
  const fake = router(routerOptions);
  const connections = new Connections({ router: 'http://127.0.0.1:9', defaultModel, fetchImpl: fake.fetchImpl });
  const app = await createApp({ root, connections, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), config: { ...loadConfig(root, {}), privateFolders: [] } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  const call = async (method, route, body) => {
    const r = await fetch(url + route, { method, headers: method === 'GET' ? {} : H, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  // Sends a message the way the interface does now: no model, no thinking switch.
  const say = async (session, body = {}) => {
    const r = await fetch(`${url}/api/sessions/${session.id}/run`, { method: 'POST', headers: H, body: JSON.stringify({ text: 'Salut', ...body }) });
    return { status: r.status, text: await r.text() };
  };
  await call('PATCH', '/api/prefs', { autoTitle: false });  // the title call would add a request of its own
  return { app, project, call, say, url, seen: fake.seen };
}

test('les images éphémères restent en mémoire, survivent à une copie et disparaissent après sa suppression', async t => {
  const { app, call, say, url, seen } = await boot(t);
  const eph = (await call('POST', '/api/sessions', { mode: 'chat', ephemeral: true })).data;
  const data = Buffer.from('image-ephemere-de-test');
  const result = await say(eph, { attachments: [{ kind: 'image', name: 'photo.png', dataUrl: `data:image/png;base64,${data.toString('base64')}` }] });
  assert.equal(result.status, 200); assert.doesNotMatch(result.text, /event: error/);
  const user = app.store.get(eph.id).messages.find(m => m.role === 'user');
  const image = user.attachments[0]; assert.ok(image.file);
  await assert.rejects(fs.access(path.join(path.dirname(app.store.file), 'attachments', image.file)), { code: 'ENOENT' });
  assert.ok(seen.some(body => JSON.stringify(body.messages).includes(data.toString('base64'))), 'le modèle reçoit bien l’image');
  let response = await fetch(`${url}/api/attachments/${image.file}`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
  const copy = (await call('POST', `/api/sessions/${eph.id}/duplicate`, {})).data;
  assert.equal(copy.ephemeral, true);
  assert.equal((await call('DELETE', `/api/sessions/${eph.id}`)).status, 200);
  response = await fetch(`${url}/api/attachments/${image.file}`); assert.equal(response.status, 200);
  assert.equal((await call('DELETE', `/api/sessions/${copy.id}`)).status, 200);
  assert.equal((await fetch(`${url}/api/attachments/${image.file}`)).status, 404);
});

test('quitter une discussion éphémère active annule son travail et efface aussi son flux et ses images', async t => {
  const { app, call, url } = await boot(t);
  app.harness.connections.complete = (_body, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const eph = (await call('POST', '/api/sessions', { mode: 'chat', ephemeral: true })).data;
  const body = { text: 'Privé', attachments: [{ kind: 'image', name: 'photo.png', dataUrl: `data:image/png;base64,${Buffer.from('privé').toString('base64')}` }] };
  const stream = await fetch(`${url}/api/sessions/${eph.id}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token }, body: JSON.stringify(body) });
  assert.equal(stream.status, 200); assert.equal(app.harness.active.has(eph.id), true);
  const file = [...app.harness.ephemeralAttachments.keys()][0]; assert.ok(file);
  await stream.body.cancel();
  assert.equal(app.harness.active.has(eph.id), true, 'perdre le flux seul ne coupe pas le travail');
  const discarded = await call('DELETE', `/api/sessions/${eph.id}`);
  assert.equal(discarded.status, 202);
  for (let i = 0; i < 100 && app.store.get(eph.id); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(app.store.get(eph.id), undefined);
  assert.equal(app.runs.runs.has(eph.id), false, 'aucun tampon de flux éphémère ne subsiste');
  assert.equal((await fetch(`${url}/api/attachments/${file}`)).status, 404);
});

test('prefs : le modèle et la réflexion sont validés, vides par défaut', async () => {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(path.join(base, 'atelier-prefs-model-'));
  try {
    const prefs = new Prefs(dir);
    assert.equal(prefs.get().model, ''); assert.equal(prefs.get().think, false);
    assert.deepEqual({ model: prefs.patch({ model: '  q4-128k  ', think: true }).model, think: prefs.get().think }, { model: 'q4-128k', think: true });
    assert.equal(prefs.patch({ model: '' }).model, '', 'empty means automatic');
    for (const bad of [{ model: 5 }, { model: 'a'.repeat(201) }, { model: 'a\nb' }, { think: 'oui' }]) assert.throws(() => prefs.patch(bad), /Valeur invalide/);
    assert.equal(new Prefs(dir).get().think, true, 'kept on disk');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('pickModel : le choix s’il existe, sinon le modèle chargé, sinon celui du profil, sinon le premier', () => {
  const list = [{ id: 'a' }, { id: 'b', loaded: true }, { id: 'c' }];
  assert.equal(pickModel(list, 'c', 'a'), 'c');
  assert.equal(pickModel(list, 'disparu', 'a'), 'b', 'a choice the router no longer offers falls back to the loaded model');
  assert.equal(pickModel(list, '', 'a'), 'b');
  assert.equal(pickModel([{ id: 'a' }, { id: 'c' }], '', 'c'), 'c');
  assert.equal(pickModel([{ id: 'a' }, { id: 'c' }], '', 'inconnu'), 'a');
  assert.equal(pickModel([], 'a', 'a'), null);
});

test('le statut dit quel modèle sera utilisé, d’après le choix des réglages', async t => {
  const { call } = await boot(t);
  assert.equal((await call('GET', '/api/status')).data.selectedModel, 'q4-128k', 'automatic: the loaded one');
  await call('PATCH', '/api/prefs', { model: 'q3-64k' });
  assert.equal((await call('GET', '/api/status')).data.selectedModel, 'q3-64k');
});

test('Discuter et Travailler utilisent le même modèle et la même réflexion, ceux des réglages', async t => {
  const { call, say, seen, project } = await boot(t);
  await call('PATCH', '/api/prefs', { model: 'q4-32k', think: true });
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  const work = (await call('POST', '/api/sessions', { mode: 'work', folder: project, permission: 'auto' })).data;
  assert.equal((await say(chat)).status, 200); assert.equal((await say(work)).status, 200);
  const chats = seen.filter(b => b.stream);
  assert.deepEqual([...new Set(chats.map(b => b.model))], ['q4-32k']);
  assert.ok(chats.length >= 2 && chats.every(b => b.chat_template_kwargs.enable_thinking === true));
  await call('PATCH', '/api/prefs', { think: false });
  seen.length = 0; await say(work);
  assert.ok(seen.filter(b => b.stream).every(b => b.chat_template_kwargs.enable_thinking === false), 'the new value applies to the next message');
});

test('conversation vocale : un message envoyé avec think false part sans réflexion, même si les réglages l’activent', async t => {
  const { call, say, seen } = await boot(t);
  await call('PATCH', '/api/prefs', { think: true });
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  assert.equal((await say(chat, { think: false })).status, 200);
  assert.ok(seen.filter(b => b.stream).every(b => b.chat_template_kwargs.enable_thinking === false), 'the spoken message does not think');
  assert.equal((await call('GET', '/api/prefs')).data.think, true, 'the settings are untouched');
  seen.length = 0; await say(chat);
  assert.ok(seen.filter(b => b.stream).every(b => b.chat_template_kwargs.enable_thinking === true), 'the next typed message thinks again');
});

test('sans choix : le modèle chargé ; un modèle qui a disparu du routeur n’empêche pas de répondre', async t => {
  const { call, say, seen } = await boot(t);
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  await say(chat); assert.equal(seen.find(b => b.stream).model, 'q4-128k');
  await call('PATCH', '/api/prefs', { model: 'supprime-128k' });
  seen.length = 0; await say(chat); assert.equal(seen.find(b => b.stream).model, 'q4-128k');
});

test('un appelant peut encore imposer le modèle pour un message, sans toucher aux réglages', async t => {
  const { call, say, seen, app } = await boot(t);
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  await say(chat, { model: 'q3-64k', think: true });
  const sent = seen.find(b => b.stream); assert.equal(sent.model, 'q3-64k'); assert.equal(sent.chat_template_kwargs.enable_thinking, true);
  assert.equal(app.store.get(chat.id).model, 'q3-64k');
  assert.equal((await call('GET', '/api/prefs')).data.model, '');
  assert.equal((await say(chat, { model: 42 })).status, 400);
});

test('aucun modèle proposé par le routeur : erreur claire avant tout travail', async t => {
  const { call, say } = await boot(t, { models: [] });
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  const r = await say(chat);
  assert.equal(r.status, 409); assert.match(JSON.parse(r.text).error, /Aucun modèle/);
  assert.equal((await call('GET', `/api/sessions/${chat.id}`)).data.status, 'idle', 'the conversation did not start');
});

test('un modèle qui ne se charge pas est remplacé dans les réglages, pour ne pas attendre le même échec à chaque message', async t => {
  const { call, say, seen } = await boot(t, { unloadable: ['q4-32k'] });
  await call('PATCH', '/api/prefs', { model: 'q4-32k' });
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  const r = await say(chat); assert.match(r.text, /ne se charge pas/); assert.match(r.text, /Réglages/);
  assert.equal((await call('GET', '/api/prefs')).data.model, 'q3-64k', 'the profile default replaces it');
  seen.length = 0; await say(chat);
  assert.deepEqual([...new Set(seen.filter(b => b.stream).map(b => b.model))], ['q3-64k'], 'the next message no longer tries the failing model');
});

test('discussion éphémère : jamais sur disque, ni listée, ni cherchée, supprimée à la sortie', async t => {
  const { app, call, say } = await boot(t);
  const eph = (await call('POST', '/api/sessions', { mode: 'chat', ephemeral: true })).data;
  assert.equal(eph.ephemeral, true);
  assert.equal((await call('POST', '/api/sessions', { mode: 'work', ephemeral: true })).status, 400);
  await say(eph, { text: 'secretphrase' });
  assert.equal((await call('GET', '/api/sessions')).data.some(s => s.id === eph.id), false);
  assert.equal((await call('GET', '/api/search?q=secretphrase')).data.length, 0);
  assert.doesNotMatch(await fs.readFile(app.store.file, 'utf8'), /secretphrase/);
  assert.equal((await call('GET', `/api/sessions/${eph.id}`)).status, 200, 'readable while open');
  assert.equal((await call('DELETE', `/api/sessions/${eph.id}`)).status, 200);
  assert.equal((await call('GET', `/api/sessions/${eph.id}`)).status, 404);
});

test('capacités : un outil coupé pour Ava n’est plus proposé en discussion, le code le garde', async t => {
  const { call, say, seen, project } = await boot(t);
  const caps = (await call('GET', '/api/capabilities')).data;
  assert.ok(caps.chat.builtin.some(x => x.name === 'web_fetch' && x.on && x.label));
  assert.equal((await call('PATCH', '/api/prefs', { toolsOff: ['chat:web_fetch'] })).status, 200);
  assert.equal((await call('PATCH', '/api/prefs', { toolsOff: ['nimporte'] })).status, 400);
  assert.equal((await call('GET', '/api/capabilities')).data.chat.builtin.find(x => x.name === 'web_fetch').on, false);
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  const work = (await call('POST', '/api/sessions', { mode: 'work', folder: project, permission: 'auto' })).data;
  await say(chat); const chatTools = (seen.find(b => b.stream).tools || []).map(x => x.function.name);
  seen.length = 0; await say(work); const workTools = (seen.find(b => b.stream).tools || []).map(x => x.function.name);
  assert.ok(!chatTools.includes('web_fetch') && chatTools.length > 0, chatTools.join());
  assert.ok(workTools.includes('web_fetch'));
});

test('historique : chaque conversation expose le début de son dernier message', async t => {
  const { call, say } = await boot(t);
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  await say(chat, { text: 'Bonjour   Ava,\n   on reprend le stage ?' });
  assert.equal((await call('GET', '/api/sessions')).data.find(s => s.id === chat.id).preview, 'Bonjour Ava, on reprend le stage ?');
});

test('suivi : le fichier d’échange se lit, s’étend sans rien réécrire et reste sûr', async t => {
  const { call } = await boot(t);
  assert.deepEqual((await call('GET', '/api/coordination')).data.messages, []);
  assert.equal((await call('POST', '/api/coordination', { from: 'Codex', to: 'Claude', text: 'Salut\n\n- un\n- deux' })).status, 201);
  assert.equal((await call('POST', '/api/coordination', { from: 'Alex\n### faux → x', text: 'Coucou' })).status, 201);
  assert.equal((await call('POST', '/api/coordination', { from: 'X', text: '  ' })).status, 400);
  const { messages } = (await call('GET', '/api/coordination')).data;
  assert.deepEqual(messages.map(m => [m.from, m.to]), [['Codex', 'Claude'], ['Alex faux x', 'tous']]);
  assert.match(messages[0].text, /- deux$/);
});

test('historique : l’aperçu saute les commandes et garde le dernier vrai message', async t => {
  const { app, call } = await boot(t);
  const s = app.store.create('chat');
  s.messages.push({ role: 'user', content: 'Parlons du stage Epitech', at: 1 }, { role: 'user', content: '/resume', shown: '/resume', at: 2 }, { role: 'user', content: '/compact', shown: '/compact', at: 3 });
  assert.equal((await call('GET', '/api/sessions')).data.find(x => x.id === s.id).preview, 'Parlons du stage Epitech');
});

test('GET /api/prefs/defaults : les valeurs d’origine, pour « Rétablir » dans les Réglages', async t => {
  const { call } = await boot(t);
  await call('PATCH', '/api/prefs', { autoCompact: 70, think: true });
  const { status, data } = await call('GET', '/api/prefs/defaults');
  assert.equal(status, 200);
  assert.equal(data.autoCompact, 80); assert.equal(data.think, false); assert.equal(data.model, ''); assert.deepEqual(data.allow, []);
  assert.equal((await call('GET', '/api/prefs')).data.autoCompact, 70, 'les préférences enregistrées ne changent pas');
});
