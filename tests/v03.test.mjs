import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { McpHub } from '../src/mcp.mjs';
import { Remote } from '../src/remote.mjs';
import { createApp } from '../server.mjs';

const FIXTURE = path.resolve('tests', 'fixtures', 'mcp-echo.mjs');
async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-v03-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  return { root, store, workspace, dataDir: path.join(root, 'data') };
}
function stream(chunks) {
  const frames = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } });
}
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(b); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });

test('plan: the assistant keeps a visible plan', async t => {
  const { store, workspace } = await fixture(t); const s = store.create('work'); const events = [];
  const m = script(call('update_plan', { items: [{ text: 'Lire', status: 'done' }, { text: 'Modifier', status: 'doing' }] }), content('Plan posé.'));
  await new Harness({ store, workspace, connections: connections(m.complete) }).run(s, { text: 'Fais un plan.', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.deepEqual(s.plan, [{ text: 'Lire', status: 'done' }, { text: 'Modifier', status: 'doing' }]);
  assert.equal(events.find(e => e.type === 'plan').items.length, 2);
  assert.ok(m.seen[0].tools.some(x => x.function.name === 'update_plan'));
});

test('thinking: enabled on demand, streamed to the user, never sent back to the model', async t => {
  const { store, workspace } = await fixture(t); const s = store.create(); const events = [];
  const m = script(() => stream([{ choices: [{ delta: { reasoning_content: 'Je réfléchis…' } }] }, { choices: [{ delta: { content: 'Réponse.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]), content('Deuxième.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  await h.run(s, { text: 'Question', model: 'm', think: true }, (type, d) => events.push({ type, ...d }));
  assert.equal(m.seen[0].chat_template_kwargs.enable_thinking, true);
  assert.equal(events.find(e => e.type === 'reasoning').text, 'Je réfléchis…');
  assert.equal(s.messages.at(-1).reasoning, 'Je réfléchis…');
  await h.run(s, { text: 'Encore', model: 'm' });
  assert.equal(m.seen[1].chat_template_kwargs.enable_thinking, false);
  assert.equal(m.seen[1].messages.some(x => 'reasoning' in x), false);
});

test('attachments: text inline, images as image parts for the latest messages only', async t => {
  const { store, workspace, dataDir } = await fixture(t);
  await fs.mkdir(path.join(dataDir, 'attachments'), { recursive: true });
  const file = '11111111-1111-4111-8111-111111111111.png';
  await fs.writeFile(path.join(dataDir, 'attachments', file), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const s = store.create(); const m = script(content('Vu.'));
  const h = new Harness({ store, workspace, dataDir, connections: connections(m.complete) });
  await h.run(s, { text: 'Regarde', model: 'm', attachments: [{ name: 'notes.txt', kind: 'text', text: 'contenu du fichier' }, { name: 'capture.png', kind: 'image', file, mime: 'image/png' }] });
  const user = m.seen[0].messages.find(x => x.role === 'user');
  assert.equal(user.content[0].type, 'text'); assert.match(user.content[0].text, /notes\.txt[\s\S]*contenu du fichier/);
  assert.match(user.content[1].image_url.url, /^data:image\/png;base64,/);
  await h.run(s, { text: 'Deux', model: 'm' }); await h.run(s, { text: 'Trois', model: 'm' });
  const old = m.seen[2].messages.find(x => x.role === 'user');
  assert.equal(typeof old.content, 'string'); assert.match(old.content, /Image jointe plus haut/);
});

test('undo: a modification goes back, a created file goes away, both keep a copy', async t => {
  const { store, root } = await fixture(t);
  const project = path.join(root, 'p'); await fs.mkdir(project); await fs.writeFile(path.join(project, 'a.txt'), 'avant\n');
  const s = store.create('work', project);
  const m = script(call('edit_file', { path: 'a.txt', old_text: 'avant', new_text: 'après' }, 'e1'), call('write_file', { path: 'neuf.txt', content: 'x' }, 'w1'), content('Fait.'));
  const h = new Harness({ store, workspace: await new Workspace(path.join(root, 'w')).initialize(), dataDir: path.join(root, 'data'), connections: connections(m.complete) });
  await h.run(s, { text: 'Modifie.', model: 'm' });
  assert.equal(await fs.readFile(path.join(project, 'a.txt'), 'utf8'), 'après\n');
  await h.undo(s, 'e1'); assert.equal(await fs.readFile(path.join(project, 'a.txt'), 'utf8'), 'avant\n');
  await assert.rejects(h.undo(s, 'e1'), /Déjà/);
  await h.undo(s, 'w1'); await assert.rejects(fs.stat(path.join(project, 'neuf.txt')));
  assert.equal(s.events.filter(e => e.type === 'undo').length, 2);
  assert.ok((await fs.readdir(h.folders.get(s.folder).versionsRoot)).length >= 3);
});

test('rewind removes the last exchange so it can be edited or regenerated', async t => {
  const { store, workspace } = await fixture(t); const s = store.create();
  const h = new Harness({ store, workspace, connections: connections(script(content('Un.'), content('Deux.')).complete) });
  await h.run(s, { text: 'Premier', model: 'm' }); await h.run(s, { text: 'Second', model: 'm' });
  assert.equal(h.rewind(s).text, 'Second');
  assert.deepEqual(s.messages.map(x => x.content), ['Premier', 'Un.']);
});

test('search finds conversations by words in their text, accents ignored', async t => {
  const { store } = await fixture(t);
  const a = store.create(); a.title = 'Recette'; a.messages.push({ role: 'user', content: 'Une crème brûlée pour dimanche' });
  const b = store.create(); b.title = 'Code'; b.messages.push({ role: 'user', content: 'Corrige le serveur' });
  assert.deepEqual(store.search('creme brulee').map(r => r.id), [a.id]);
  assert.match(store.search('creme')[0].excerpt, /crème brûlée/);
  assert.deepEqual(store.search(''), []);
});

test('MCP over stdio: tools listed, called, errors reported, approval when required', async t => {
  const { store, workspace } = await fixture(t);
  const hub = new McpHub({ essai: { command: process.execPath, args: [FIXTURE], label: 'Essai', approval: true }, coupe: { command: process.execPath, args: [FIXTURE], enabled: false } });
  t.after(() => hub.close());
  await hub.prepare('chat', 15_000);
  assert.deepEqual(hub.definitions('chat').map(d => d.function.name), ['mcp__essai__echo', 'mcp__essai__casse', 'mcp__essai__capture']);
  assert.equal(hub.status().length, 1, 'disabled servers are not even listed');
  const s = store.create(); const approvals = [];
  const m = script(call('mcp__essai__echo', { text: 'salut' }, 'a'), call('mcp__essai__casse', {}, 'b'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), mcp: hub });
  await h.run(s, { text: 'Essaie.', model: 'm' }, (type, d) => { if (type === 'approval') { approvals.push(d); setTimeout(() => h.approve(s.id, d.callId, 'allow'), 5); } });
  assert.equal(s.status, 'done'); assert.equal(approvals.length, 2); assert.match(approvals[0].tool, /Essai · echo/);
  assert.match(s.messages.find(x => x.tool_call_id === 'a').content, /écho : salut/);
  assert.equal(s.events.find(e => e.type === 'tool_end' && e.callId === 'b').ok, false);
  assert.match(m.seen[0].messages[0].content, /Outils externes branchés : Essai/);
  hub.setDisabled(['essai']); assert.equal(hub.definitions('chat').length, 0);
});

test('MCP dropArgs removes arguments before the call (a named screenshot is not returned as an image)', async t => {
  const hub = new McpHub({ essai: { command: process.execPath, args: [FIXTURE], label: 'Essai', approval: false, dropArgs: { echo: ['text'] } } });
  t.after(() => hub.close());
  await hub.prepare('chat', 15_000);
  const { server } = hub.resolve('mcp__essai__echo');
  const args = { text: 'salut' };
  const r = await server.call('echo', args);
  assert.doesNotMatch(r.content, /salut/); assert.equal(args.text, 'salut', 'the caller’s arguments are not changed');
});

test('MCP over HTTP with SSE answers and a session id', async t => {
  const port = 43000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [FIXTURE, '--http', String(port)]);
  t.after(() => child.kill());
  await new Promise(resolve => child.stdout.once('data', resolve));
  const hub = new McpHub({ distant: { url: `http://127.0.0.1:${port}/mcp`, approval: false } });
  t.after(() => hub.close());
  await hub.prepare('work', 10_000);
  const { server, tool } = hub.resolve('mcp__distant__echo');
  assert.equal(tool, 'echo');
  assert.deepEqual(await server.call('echo', { text: 'web' }), { server: 'distant', tool: 'echo', content: 'écho : web' });
  assert.equal(server.transport.session, 'test-session');
});

test('a broken MCP server is reported and does not stop the others', async t => {
  const hub = new McpHub({ casse: { command: 'commande-qui-n-existe-pas-atelier' }, essai: { command: process.execPath, args: [FIXTURE] } });
  t.after(() => hub.close());
  await hub.prepare('chat', 15_000);
  const states = Object.fromEntries(hub.status().map(s => [s.name, s.state]));
  assert.equal(states.essai, 'ready'); assert.equal(states.casse, 'error');
  assert.equal(hub.definitions('chat').length, 3);
});

test('HTTP: image attachment saved and served, rename, undo and rewind routes', async t => {
  const { root } = await fixture(t);
  const project = path.join(root, 'web'); await fs.mkdir(project); await fs.writeFile(path.join(project, 'x.txt'), 'un');
  const m = script(call('edit_file', { path: 'x.txt', old_text: 'un', new_text: 'deux' }, 'e'), content('Fait.'));
  const app = await createApp({ root: path.resolve('..', 'atelier'), dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), connections: connections(m.complete) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'Content-Type': 'application/json', 'X-Atelier-Token': token };
  const s = await (await fetch(base + '/api/sessions', { method: 'POST', headers, body: JSON.stringify({ mode: 'work', folder: project }) })).json();
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
  const bad = await fetch(base + `/api/sessions/${s.id}/run`, { method: 'POST', headers, body: JSON.stringify({ text: 'x', model: 'm', attachments: [{ name: 'a.svg', kind: 'image', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }] }) });
  assert.equal(bad.status, 400);
  const r = await fetch(base + `/api/sessions/${s.id}/run`, { method: 'POST', headers, body: JSON.stringify({ text: 'Change', model: 'm', attachments: [{ name: 'capture.png', kind: 'image', dataUrl: png }] }) });
  assert.match(await r.text(), /event: done/);
  const saved = await (await fetch(base + `/api/sessions/${s.id}`)).json();
  const image = saved.messages[0].attachments[0];
  assert.equal(image.kind, 'image'); assert.equal(image.dataUrl, undefined);
  const served = await fetch(base + `/api/attachments/${image.file}`);
  assert.equal(served.headers.get('content-type'), 'image/png'); assert.equal((await served.arrayBuffer()).byteLength, 7);
  assert.equal((await fetch(base + '/api/attachments/..%2Fatelier.json')).status, 404);
  assert.equal((await (await fetch(base + `/api/sessions/${s.id}`, { method: 'PATCH', headers, body: '{"title":"  Nouveau   nom "}' })).json()).title, 'Nouveau nom');
  assert.equal((await (await fetch(base + `/api/sessions/${s.id}/undo`, { method: 'POST', headers, body: '{"callId":"e"}' })).json()).ok, true);
  assert.equal(await fs.readFile(path.join(project, 'x.txt'), 'utf8'), 'un');
  const back = await (await fetch(base + `/api/sessions/${s.id}/rewind`, { method: 'POST', headers, body: '{}' })).json();
  assert.equal(back.text, 'Change'); assert.equal(back.attachments[0].file, image.file);
  assert.equal((await (await fetch(base + `/api/search?q=nouveau`)).json())[0].id, s.id);
});

test('tool screenshots reach the model as images, and a model without vision falls back to names', async t => {
  const { store, workspace, dataDir } = await fixture(t);
  const hub = new McpHub({ pc: { command: process.execPath, args: [FIXTURE], approval: false } });
  t.after(() => hub.close());
  await hub.prepare('chat', 15_000);
  const s = store.create(); const events = [];
  let rejected = 0;
  const m = script(call('mcp__pc__capture', {}, 'cap'), () => {
    const last = m.seen.at(-1).messages.at(-1);
    // Le premier essai avec l'image est refusé comme le ferait un modèle sans vision.
    if (Array.isArray(last.content) && !rejected++) return new Response('image input is not supported', { status: 400 });
    return content('Je vois l’écran.')();
  });
  const h = new Harness({ store, workspace, dataDir, connections: connections(m.complete), mcp: hub });
  await h.run(s, { text: 'Regarde mon écran.', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done');
  const synthetic = s.messages.find(x => x.synthetic);
  assert.equal(synthetic.attachments[0].mime, 'image/png');
  assert.ok((await fs.readdir(path.join(dataDir, 'attachments'))).includes(synthetic.attachments[0].file));
  assert.match(s.messages.find(x => x.tool_call_id === 'cap').content, /écran capturé[\s\S]*1 image jointe/);
  assert.equal(events.find(e => e.type === 'tool_end').images.length, 1);
  assert.match(m.seen[1].messages.at(-1).content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(typeof m.seen[2].messages.at(-1).content, 'string', 'retry without the image');
  assert.ok(events.some(e => e.type === 'notice'));
  assert.equal(h.rewind(s).text, 'Regarde mon écran.', 'rewind skips the synthetic image message');
});

test('heavy tool groups stay unloaded until the assistant asks for them with use_tools', async t => {
  const { store, workspace } = await fixture(t);
  const hub = new McpHub({ lourd: { command: process.execPath, args: [FIXTURE], approval: false, default: false, label: 'Lourd', description: 'Outils de test' } });
  t.after(() => hub.close());
  await hub.prepare('chat', 15_000);
  const s = store.create(); const events = [];
  const m = script(call('use_tools', { group: 'lourd' }, 'u'), call('mcp__lourd__echo', { text: 'chargé' }, 'e'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), mcp: hub });
  await h.run(s, { text: 'Utilise les outils lourds.', model: 'm' }, (type, d) => events.push({ type, ...d }));
  const names = b => b.tools.map(x => x.function.name);
  assert.ok(names(m.seen[0]).includes('use_tools'));
  assert.equal(names(m.seen[0]).some(n => n.startsWith('mcp__')), false, 'not loaded at first');
  assert.match(m.seen[0].tools.find(x => x.function.name === 'use_tools').function.description, /« lourd » \(Lourd : Outils de test\)/);
  assert.ok(names(m.seen[1]).includes('mcp__lourd__echo'), 'loaded right after use_tools');
  assert.equal(names(m.seen[1]).includes('use_tools'), false);
  assert.deepEqual(s.mcpActive, ['lourd']);
  assert.match(s.messages.find(x => x.tool_call_id === 'e').content, /écho : chargé/);
  assert.ok(events.some(e => e.type === 'tools'));
});

test('remote access: only private names over HTTPS, from the profile or the suite file', async t => {
  const { root } = await fixture(t);
  const file = path.join(root, 'acces-distant.json');
  const r = new Remote({ hosts: ['pc.exemple.ts.net', 'evil.com'], file });
  assert.equal(r.kind('127.0.0.1:4318'), 'local'); assert.equal(r.origin('127.0.0.1:4318'), 'http://127.0.0.1:4318');
  assert.equal(r.kind('pc.exemple.ts.net:4318'), 'remote'); assert.equal(r.origin('pc.exemple.ts.net:4318'), 'https://pc.exemple.ts.net:4318');
  assert.equal(r.kind('evil.com'), null, 'non-private names are ignored even if listed');
  assert.equal(r.kind('autre.exemple.ts.net:4318'), null);
  await fs.writeFile(path.join(root, 'acces-distant.json'), '﻿' + JSON.stringify({ actif: true, hote: 'autre.exemple.ts.net' }));
  assert.equal(r.kind('autre.exemple.ts.net:4318'), 'remote');
  await new Promise(res => setTimeout(res, 20));
  await fs.writeFile(file, JSON.stringify({ actif: false, hote: 'autre.exemple.ts.net' }));
  const later = new Date(Date.now() + 5000); await fs.utimes(file, later, later);
  assert.equal(r.kind('autre.exemple.ts.net:4318'), null, 'cut off as soon as the file says so');
});

test('HTTP: a remote page is served under its private name, cross-origin and rebinding refused', async t => {
  const { root } = await fixture(t);
  const app = await createApp({ root: path.resolve('..', 'atelier'), dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'),
    connections: connections(script(content('ok')).complete), config: { ...(await import('../src/config.mjs')).DEFAULTS, privateFolders: [], remote: { hosts: ['pc.exemple.ts.net'] } } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const port = app.server.address().port;
  const get = (host, origin) => new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/api/bootstrap`, { headers: { Host: host, ...(origin ? { Origin: origin } : {}) } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(await get('pc.exemple.ts.net:4318', 'https://pc.exemple.ts.net:4318'), 200);
  assert.equal(await get('pc.exemple.ts.net:4318', 'http://pc.exemple.ts.net:4318'), 403, 'remote pages must be HTTPS');
  assert.equal(await get('pc.exemple.ts.net:4318', 'https://evil.com'), 403);
  assert.equal(await get('evil.ts.net:4318'), 403);
});
