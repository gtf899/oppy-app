import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { Connections } from '../src/connections.mjs';
import { callText, availableLines, normalizeLine, CallLineStore, isLineId, publicLine, PICKUP } from '../src/call.mjs';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'call-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'));
  const workspace = new Workspace(path.join(root, 'workspace')); await workspace.initialize();
  return { root, store, workspace };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 4 } }]);

test('a call is always an ephemeral chat: never saved, never listed', async t => {
  const { root, store } = await fixture(t);
  const s = store.create('chat', null, { call: 'ligne-test' });
  assert.equal(s.call, 'ligne-test'); assert.equal(s.ephemeral, true); assert.equal(s.title, 'Appel');
  s.messages.push({ role: 'user', content: 'allô', at: Date.now() }); store.touch(s);
  assert.equal(store.list().some(x => x.id === s.id), false);
  const saved = await fs.readFile(path.join(root, 'data', 'atelier.json'), 'utf8').catch(() => '');
  assert.doesNotMatch(saved, /allô/);
  assert.throws(() => store.create('work', null, { call: 'voice' }), /éphémère/);
  assert.throws(() => store.create('chat', null, { call: 'Pas valide !' }), /inconnu/);
  assert.equal(isLineId('voice'), true); assert.equal(isLineId('ma-ligne'), true); assert.equal(isLineId('../x'), false);
});

test('on the phone: spoken rules, call reminder, no tools, no thinking; a line adds its own instructions', async t => {
  const { store, workspace } = await fixture(t); const seen = [];
  const conn = {
    persona: () => 'Tu es Ava.', memory: () => [], status: async () => ({ router: { ok: true }, models: [{ id: 'm' }] }),
    complete: async body => { seen.push(structuredClone(body)); return content('Allô, c’est moi.'); },
    reminder: () => 'RAPPEL TEXTO', liveContext: async () => ({ text: '', reminder: '[jeu de rôle]' }),
  };
  const lines = [{ id: 'voice' }, normalizeLine({ name: 'Détente', instructions: 'TEXTE DE LA LIGNE', reminder: 'RAPPEL DE LA LIGNE' })];
  const h = new Harness({ store, workspace, connections: conn, calls: { find: id => lines.find(l => l.id === id) || null } });
  const call = store.create('chat', null, { call: 'voice' });
  await h.run(call, { text: 'allô', model: 'm', think: true });
  const body = seen[0]; const system = body.messages[0].content; const user = body.messages.at(-1).content;
  assert.match(system, /^Tu es Ava\./); assert.match(system, /\[Appel vocal\]/); assert.doesNotMatch(system, /TEXTE DE LA LIGNE/);
  assert.match(user, /\[Appel en cours/); assert.doesNotMatch(user, /RAPPEL TEXTO|jeu de rôle/);
  assert.ok(!body.tools?.length, 'no tools on the phone');
  assert.equal(body.chat_template_kwargs?.enable_thinking, false, 'asked with think: true, answered without thinking');
  assert.equal(call.messages.at(-1).content, 'Allô, c’est moi.');

  seen.length = 0;
  const own = store.create('chat', null, { call: 'detente' });
  await h.run(own, { text: 'c’est moi', model: 'm' });
  assert.match(seen[0].messages[0].content, /\[Appel vocal\][\s\S]*TEXTE DE LA LIGNE/);
  assert.match(seen[0].messages.at(-1).content, /\[Appel en cours[^\n]*\]\nRAPPEL DE LA LIGNE/);

  // An ordinary chat is untouched.
  seen.length = 0;
  await h.run(store.create('chat'), { text: 'salut', model: 'm' });
  assert.doesNotMatch(seen[0].messages[0].content, /Appel vocal/);
  assert.match(seen[0].messages.at(-1).content, /\[jeu de rôle\]/);
});

test('call lines: the ordinary call, a profile’s lines (texts in files), the person’s own (Réglages), only with a voice service', async t => {
  const { root } = await fixture(t);
  const file = path.join(root, 'ligne.txt'); const reminder = path.join(root, 'ligne-rappel.txt');
  await fs.writeFile(file, 'Consignes du profil.'); await fs.writeFile(reminder, 'Rappel du profil.');
  const profile = [normalizeLine({ id: 'du-profil', name: 'du profil', instructionsFile: file, reminderFile: reminder, color: 'rose' }, { source: 'profil' }),
    normalizeLine({ name: 'fichier absent', instructionsFile: path.join(root, 'absent.txt') }, { source: 'profil' })];
  const store = new CallLineStore(path.join(root, 'data-lignes'));
  await fs.mkdir(path.join(root, 'data-lignes'), { recursive: true });
  const mine = store.save({ name: 'Le Point du soir', description: '{nom} fait le point', instructions: 'Pose une question à la fois.', ephemeral: false, color: 'nimporte' });
  assert.equal(mine.id, 'le-point-du-soir'); assert.equal(mine.color, 'accent'); assert.equal(mine.ephemeral, false);
  assert.equal(store.save({ name: 'Le point du soir' }).id, 'le-point-du-soir-2', 'same name, new id');
  assert.deepEqual(new CallLineStore(path.join(root, 'data-lignes')).list().map(l => l.id), ['le-point-du-soir', 'le-point-du-soir-2'], 'kept after a restart');
  assert.equal(store.remove('le-point-du-soir-2'), true); assert.equal(store.remove('le-point-du-soir-2'), false);
  assert.throws(() => store.save({ name: '  ' }), /nom/);
  assert.equal(normalizeLine({ name: 'x', id: 'voice' }), null, 'the ordinary call keeps its id');
  assert.equal(normalizeLine({ name: 'Réglages', instructionsFile: file }).instructionsFile, undefined, 'only a profile points at files');

  assert.deepEqual(availableLines({ voiceConfigured: false, profile, user: store.list() }), []);
  const lines = availableLines({ voiceConfigured: true, profile, user: store.list() });
  assert.deepEqual(lines.map(l => l.id), ['voice', 'du-profil', 'le-point-du-soir'], 'a profile line without its file is left out');
  assert.deepEqual(Object.keys(publicLine(lines[1])).sort(), ['color', 'description', 'ephemeral', 'id', 'name', 'source'], 'no instructions nor paths for the page');
  const text = callText(lines[1], 'Ava');
  assert.match(text.prompt, /Tu es Ava/); assert.match(text.prompt, /Consignes du profil\./); assert.match(text.reminder, /Rappel du profil\./);
  assert.match(callText(lines[2], 'Ava').prompt, /Pose une question à la fois\./);
  assert.doesNotMatch(callText(lines[0], 'Ava').prompt, /Consignes/);
  assert.doesNotMatch(callText({ id: 'inconnue' }, 'Ava').prompt, /Consignes/, 'an unknown line is only an ordinary call');
});

test('a call inside an ordinary chat: hidden pick-up, spoken rules for that message only, tools back afterwards', async t => {
  const { store, workspace } = await fixture(t); const seen = [];
  const conn = {
    persona: () => 'Tu es Ava.', memory: () => [], status: async () => ({ router: { ok: true }, models: [{ id: 'm' }] }),
    complete: async body => { seen.push(structuredClone(body)); return content('Allô ?'); }, reminder: () => 'RAPPEL TEXTO',
  };
  const h = new Harness({ store, workspace, connections: conn });
  const s = store.create('chat');
  await h.run(s, { text: '…', model: 'm', call: 'voice', pickup: true });
  assert.equal(s.messages[0].content, PICKUP); assert.equal(s.messages[0].quiet, true, 'the pick-up never shows in the thread');
  assert.match(seen[0].messages[0].content, /\[Appel vocal\]/); assert.ok(!seen[0].tools?.length);
  assert.equal(s.callTurn, undefined, 'the call mode lasts one message');
  await h.run(s, { text: 'salut', model: 'm', call: 'voice' });
  assert.equal(s.messages.at(-2).quiet, undefined); assert.match(seen[1].messages.at(-1).content, /\[Appel en cours/);
  await h.run(s, { text: 'et maintenant par écrit', model: 'm' });
  assert.doesNotMatch(seen[2].messages[0].content, /Appel vocal/); assert.match(seen[2].messages.at(-1).content, /RAPPEL TEXTO/);
  assert.ok(h.toolNames(s).length > 0, 'tools are offered again after the call');
});

test('routes: lines of the Réglages are created, changed and removed; an ephemeral line only in an ephemeral chat', async t => {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'call-route-'));
  const conn = { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [],
    complete: async () => new Response('data: [DONE]\n\n'), status: async () => ({ router: { ok: true }, models: [] }) };
  const app = await createApp({ root, connections: conn, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'),
    config: { ...loadConfig(root, {}), privateFolders: [], voice: { url: 'http://127.0.0.1:9', voice: 'ff_siwis', language: 'fr' } } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  const api = async (p, method = 'GET', body) => { const r = await fetch(url + p, { method, headers: H, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, data: await r.json() }; };
  const made = await api('/api/call/lines', 'POST', { name: 'Confidences', description: '{nom} écoute', instructions: 'Écoute surtout.', ephemeral: true, color: 'rose' });
  assert.equal(made.status, 201); assert.equal(made.data.id, 'confidences');
  const status = (await api('/api/status')).data;
  assert.deepEqual(status.call.lines.map(l => l.id), ['voice', 'confidences']);
  assert.equal(status.call.lines[1].instructions, undefined, 'the status never carries the instructions');
  assert.equal((await api('/api/call/lines/confidences', 'PATCH', { name: 'Confidences', ephemeral: false })).data.ephemeral, false);
  assert.equal((await api('/api/call/lines/confidences', 'PATCH', { name: 'Confidences', ephemeral: true })).data.ephemeral, true);
  assert.equal((await api('/api/call/lines/absente', 'PATCH', { name: 'x' })).status, 400);

  const make = async body => (await api('/api/sessions', 'POST', body)).data;
  const seen = []; app.harness.run = async (session, options, emit) => { seen.push(options); emit('done', { text: 'ok' }); };
  const post = (s, body) => fetch(`${url}/api/sessions/${s.id}/run`, { method: 'POST', headers: H, body: JSON.stringify({ model: 'm', text: '…', ...body }) });
  const chat = await make({ mode: 'chat' }); const ghost = await make({ mode: 'chat', ephemeral: true });
  const ok = await post(chat, { call: 'voice', pickup: true }); assert.equal(ok.status, 200); await ok.text();
  assert.equal(seen[0].call, 'voice'); assert.equal(seen[0].pickup, true);
  assert.equal((await post(chat, { call: 'confidences' })).status, 400, 'never an ephemeral line in a saved conversation');
  assert.equal((await post(chat, { call: 'autre' })).status, 400);
  const own = await post(ghost, { call: 'confidences' }); assert.equal(own.status, 200); await own.text();
  assert.equal(seen[1].call, 'confidences'); assert.equal(seen[1].pickup, false);
  assert.equal((await api('/api/call/lines/confidences', 'DELETE')).status, 200);
  assert.deepEqual((await api('/api/status')).data.call.lines.map(l => l.id), ['voice']);
});

test('the hidden pick-up of a call is never the preview of the conversation', async t => {
  const { store } = await fixture(t);
  const s = store.create('chat');
  s.messages.push({ role: 'user', content: PICKUP, quiet: true, at: Date.now() }, { role: 'assistant', content: 'Allô ?', at: Date.now() });
  store.touch(s);
  assert.equal(store.list().find(x => x.id === s.id).preview, '');
  s.messages.push({ role: 'user', content: 'bonjour', at: Date.now() }); store.touch(s);
  assert.equal(store.list().find(x => x.id === s.id).preview, 'bonjour');
});
