import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness, parseSSE, timeNote } from '../src/harness.mjs';
import { Connections, localEndpoint } from '../src/connections.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.mjs';
import http from 'node:http';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'));
  const workspace = new Workspace(path.join(root, 'workspace')); await workspace.initialize();
  return { root, store, workspace };
}
function stream(chunks) {
  const frames = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } });
}
const content = text => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 4 } }]);
const call = (name, args) => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
function connections(complete) { return { persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [{ id: 'test' }] }) }; }

test('approval and question do not wait when cancellation already happened', { timeout: 1000 }, async t => {
  const { store, workspace } = await fixture(t);
  const harness = new Harness({ store, workspace, connections: connections(() => content('unused')) });
  const session = store.create('work'); session.autoApprove = true;
  const signal = AbortSignal.abort(new Error('Arrêt demandé.'));
  const emitted = [];
  assert.equal(await harness.askApproval(session, { id: 'approval' }, {}, (...args) => emitted.push(args), signal), 'deny');
  assert.equal(await harness.askQuestion(session, { id: 'question' }, {}, (...args) => emitted.push(args), signal), null);
  assert.deepEqual(emitted, []);
  assert.equal(harness.approvals.size, 0); assert.equal(harness.questions.size, 0);
});

test('a project note refuses an AGENTS.md symlink outside the project', async t => {
  const { root, store, workspace } = await fixture(t);
  const external = path.join(root, 'external.txt'); await fs.writeFile(external, 'intact');
  try { await fs.symlink(external, path.join(workspace.root, 'AGENTS.md'), 'file'); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('Liens de fichiers indisponibles sur ce système.'); throw error; }
  const harness = new Harness({ store, workspace, connections: connections(() => content('unused')) });
  const session = store.create('work', workspace.root); const events = [];
  await harness.run(session, { text: '# note sensible', model: 'test' }, (type, payload) => events.push({ type, ...payload }));
  assert.equal(await fs.readFile(external, 'utf8'), 'intact');
  assert.match(session.messages.at(-1).content, /Note non ajoutée/);
  assert.equal(events.some(e => e.type === 'error'), false, 'le refus est présenté dans la conversation');
});

test('a project note checks the workspace boundary before attempting an append', async t => {
  const { store, workspace } = await fixture(t);
  const resolve = workspace.resolve.bind(workspace); let checked = false;
  workspace.resolve = async (name, create) => {
    if (name === 'AGENTS.md') { checked = true; assert.equal(create, true); throw new Error('Les liens ne sont pas autorisés.'); }
    return resolve(name, create);
  };
  const harness = new Harness({ store, workspace, connections: connections(() => content('unused')) });
  harness.workspaceFor = async () => workspace;
  const session = store.create('work', workspace.root);
  await harness.run(session, { text: '# note sensible', model: 'test' });
  assert.equal(checked, true);
  assert.match(session.messages.at(-1).content, /Note non ajoutée.*liens/);
  await assert.rejects(fs.stat(path.join(workspace.root, 'AGENTS.md')), { code: 'ENOENT' });
});

test('ephemeral tool results and images stay in memory, survive copies, and disappear after their last owner', async t => {
  const { root, store, workspace } = await fixture(t);
  const harness = new Harness({ store, workspace, dataDir: path.join(root, 'data'), connections: connections(() => content('unused')) });
  const session = store.create('chat', null, { ephemeral: true });
  const result = JSON.parse(await harness.resultContent(session, { content: 'secret'.repeat(4000) }));
  assert.equal(result.retained, true);
  assert.match((await harness.readResult(session, { id: result.result_id })).content, /secret/);
  const [image] = await harness.saveImages([{ mime: 'image/png', data: Buffer.from('image privée').toString('base64') }], session);
  const message = await harness.modelMessage({ role: 'user', content: 'Image', attachments: [image] }, true);
  assert.equal(message.content[1].image_url.url, `data:image/png;base64,${Buffer.from('image privée').toString('base64')}`);
  await assert.rejects(fs.stat(path.join(root, 'data', 'tool-results')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(root, 'data', 'attachments')), { code: 'ENOENT' });
  const other = store.create('chat', null, { ephemeral: true });
  await assert.rejects(harness.readResult(other, { id: result.result_id }), /introuvable/);
  const copy = store.duplicate(session.id); harness.retainEphemeralImages(session.id, copy.id);
  harness.releaseEphemeral(session.id);
  await assert.rejects(harness.readResult(session, { id: result.result_id }), /introuvable/);
  assert.match((await harness.readResult(copy, { id: result.result_id })).content, /secret/);
  assert.ok(harness.ephemeralAttachments.get(image.file).owners.has(copy.id));
  harness.releaseEphemeral(copy.id);
  assert.equal(harness.ephemeralAttachments.has(image.file), false);
  await assert.rejects(harness.readResult(copy, { id: result.result_id }), /introuvable/);
});

test('ephemeral images have a per-conversation memory budget', async t => {
  const { store, workspace } = await fixture(t);
  const harness = new Harness({ store, workspace, connections: connections(() => content('unused')) });
  const session = store.create('chat', null, { ephemeral: true }); const bytes = Buffer.alloc(8 * 1024 * 1024);
  for (let i = 0; i < 4; i++) harness.storeEphemeralAttachment(session.id, `image-${i}`, 'image/png', bytes);
  assert.throws(() => harness.storeEphemeralAttachment(session.id, 'one-too-many', 'image/png', Buffer.from('x')), /32 Mo/);
  harness.releaseEphemeral(session.id);
  assert.equal(harness.ephemeralAttachments.size, 0);
});

test('sandbox: read/write and previous version stay under its own root', async t => {
  const { workspace, root } = await fixture(t);
  await workspace.write('notes/bonjour.md', 'première version');
  assert.equal((await workspace.read('notes/bonjour.md')).content, 'première version');
  await workspace.write('notes/bonjour.md', 'seconde version');
  assert.equal((await workspace.read('notes/bonjour.md')).content, 'seconde version');
  const versions = await fs.readdir(path.join(root, 'workspace/.atelier-versions'));
  assert.equal(versions.length, 1);
  assert.equal(await fs.readFile(path.join(root, 'workspace/.atelier-versions', versions[0]), 'utf8'), 'première version');
  assert.equal((await workspace.list()).some(f => f.name.startsWith('.atelier-')), false);
});

test('sandbox: reject traversal, absolute paths, ADS and reserved Windows names', async t => {
  const { workspace } = await fixture(t);
  for (const target of ['../outside.txt', 'notes/../../outside.txt', '..\\outside.txt', '/tmp/escape', 'C:\\escape.txt', 'file.txt:secret', 'CON', 'foo/NUL.txt', 'name.'])
    await assert.rejects(workspace.write(target, 'escape'));
});

test('sandbox: junctions cannot expose or overwrite files outside', async t => {
  const { workspace, root } = await fixture(t);
  const external = path.join(root, 'external'); await fs.mkdir(external); await fs.writeFile(path.join(external, 'keep.txt'), 'intact');
  await fs.symlink(external, path.join(workspace.root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(workspace.read('link/keep.txt'));
  await assert.rejects(workspace.write('link/keep.txt', 'changed'));
  assert.equal(await fs.readFile(path.join(external, 'keep.txt'), 'utf8'), 'intact');
});

test('store: interrupted tool transcript is repaired on server restart', async t => {
  const { root, store } = await fixture(t); const s = store.create('work');
  s.status = 'running'; s.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 'pending', type: 'function', function: { name: 'write_file', arguments: '{}' } }] }); store.save();
  const recovered = new Store(path.join(root, 'data')).get(s.id);
  assert.equal(recovered.status, 'interrupted'); assert.equal(recovered.messages.at(-1).tool_call_id, 'pending');
});

test('SSE: UTF-8 and CRLF frames split at every byte boundary', async () => {
  const text = 'data: {"text":"été 🌿"}\r\n\r\ndata: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(text);
  const readable = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
  const chunks = []; for await (const c of parseSSE(readable)) chunks.push(c);
  assert.deepEqual(chunks, [{ text: 'été 🌿' }]);
});

test('own harness performs tool -> file -> model response without OpenCode', async t => {
  const { store, workspace } = await fixture(t); let step = 0;
  const conn = connections(async body => {
    assert.equal(body.model, 'local');
    if (!step++) return call('write_file', { path: 'bonjour.md', content: '# Bonjour\nCréé par le harness.' });
    assert.equal(body.messages.at(-1).role, 'tool'); assert.match(body.messages.at(-1).content, /saved/);
    return content('Le fichier bonjour.md est prêt.');
  });
  const h = new Harness({ store, workspace, connections: conn, finishGate: false }); const session = store.create('work'); const events = [];
  await h.run(session, { text: 'Crée un fichier.', model: 'local' }, (type, data) => events.push({ type, ...data }));
  assert.equal(session.status, 'done'); assert.match((await workspace.read('bonjour.md')).content, /Créé/);
  assert.equal(events.find(e => e.type === 'tool_end').ok, true); assert.equal(h.active.size, 0);
});

test('interruption during an action does not claim that its effects never happened', async t => {
  const { store, workspace } = await fixture(t);
  const h = new Harness({ store, workspace, connections: connections(async () => call('write_file', { path: 'effet.txt', content: 'écrit' })) });
  const session = store.create('work');
  h.execute = async (_session, _call, _args, { signal }) => {
    await workspace.write('effet.txt', 'écrit');
    h.cancel(session.id);
    signal.throwIfAborted();
  };
  await h.run(session, { text: 'Écris le fichier.', model: 'local' });
  assert.equal(session.status, 'interrupted');
  assert.equal((await workspace.read('effet.txt')).content, 'écrit');
  const result = JSON.parse(session.messages.find(m => m.role === 'tool').content);
  assert.match(result.error, /résultat inconnu.*vérifie leur état/);
});

test('a work turn that wrote files and concludes untested is sent back to check, twice at most', async t => {
  const { store, workspace } = await fixture(t); let step = 0; const seen = [];
  const conn = connections(async body => {
    seen.push(body.messages.at(-1));
    if (!step++) return call('write_file', { path: 'jeu.html', content: '<canvas></canvas>' });
    return content('Terminé.');
  });
  const h = new Harness({ store, workspace, connections: conn }); const session = store.create('work'); const events = [];
  await h.run(session, { text: 'Fais un jeu.', model: 'local' }, (type, data) => events.push({ type, ...data }));
  assert.equal(session.status, 'done');
  assert.equal(step, 4); // write, then two refusals to conclude untested, then the third conclusion is accepted
  assert.match(seen[2].content, /Rappel d’OPPY/);
  assert.equal(events.filter(e => e.type === 'notice' && /sans avoir testé/.test(e.text)).length, 2);
});

test('finish gate tracks tool order within a step and rejects failed checks', async t => {
  for (const [calls, expectedNotices] of [
    [[['run_command', { command: 'test' }], ['write_file', { path: 'a.js', content: 'x' }]], 2],
    [[['write_file', { path: 'a.js', content: 'x' }], ['run_command', { command: 'test' }]], 0],
    [[['write_file', { path: 'a.js', content: 'x' }], ['run_command', { command: 'fail' }]], 2],
  ]) {
    const { store, workspace } = await fixture(t); let step = 0; const events = [];
    const conn = connections(async () => {
      if (step++) return content('Terminé.');
      const tool_calls = calls.map(([name, args], index) => ({ index, id: `c${index}`, function: { name, arguments: JSON.stringify(args) } }));
      return stream([{ choices: [{ delta: { tool_calls } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
    });
    const h = new Harness({ store, workspace, connections: conn });
    h.execute = async (_session, c, args) => c.function.name === 'write_file'
      ? { path: args.path, saved: true } : { exit_code: args.command === 'fail' ? 1 : 0, output: '' };
    const session = store.create('work');
    await h.run(session, { text: 'Modifie et vérifie.', model: 'local' }, (type, data) => events.push({ type, ...data }));
    assert.equal(session.status, 'done');
    assert.equal(events.filter(e => e.type === 'notice' && /sans avoir testé/.test(e.text)).length, expectedNotices);
  }
});

test('ask_user waits for the answer, hands it to the model, and an abort frees it', async t => {
  const { store, workspace } = await fixture(t); let step = 0; let tools;
  const conn = connections(async body => {
    tools = body.tools.map(x => x.function.name);
    if (!step++) return call('ask_user', { question: 'Un jeu ou une notification ?', options: ['Jeu', 'Notification'] });
    assert.match(body.messages.at(-1).content, /Jeu/);
    return content('Je fais le jeu.');
  });
  const h = new Harness({ store, workspace, connections: conn, finishGate: false }); const session = store.create('work'); const events = [];
  const run = h.run(session, { text: 'Fais un snack.', model: 'local' }, (type, data) => { events.push({ type, ...data }); if (type === 'question') setTimeout(() => assert.equal(h.answer(session.id, data.callId, 'Jeu'), true), 5); });
  await run;
  assert.equal(session.status, 'done');
  const q = events.find(e => e.type === 'question'); assert.deepEqual(q.options, ['Jeu', 'Notification']);
  assert.ok(tools.includes('ask_user')); assert.equal(h.answer(session.id, q.callId, 'encore'), false);
  // a stop frees a pending question (no answer)
  step = 0; const second = store.create('work'); let asked = null;
  const run2 = h.run(second, { text: 'Encore.', model: 'local' }, (type, data) => { if (type === 'question') asked = data; });
  await new Promise(r => setTimeout(r, 50)); assert.ok(asked); h.cancel(second.id); await run2.catch(() => {});
  assert.equal(h.answer(second.id, asked.callId, 'trop tard'), false);
});

test('the same tool six times in a row sends the model back to the code; a summary claiming a write that never happened is flagged', async t => {
  const { store, workspace } = await fixture(t); let step = 0; const seenLast = [];
  const conn = connections(async body => {
    seenLast.push(body.messages.at(-1));
    if (step++ < 6) return call('list_files', { path: '.' });
    return content('J’ai réécrit le fichier jeu.html avec tout ce que tu voulais.');
  });
  const h = new Harness({ store, workspace, connections: conn }); const session = store.create('work'); const events = [];
  await h.run(session, { text: 'Corrige le jeu.', model: 'local' }, (type, data) => events.push({ type, ...data }));
  assert.equal(session.status, 'done');
  assert.match(seenLast[6].content, /même appel à list_files/);
  assert.equal(events.filter(e => e.type === 'notice' && /répétait le même essai/.test(e.text)).length, 1);
  assert.equal(events.filter(e => e.type === 'notice' && /aucun fichier n’a été créé ni modifié/.test(e.text)).length, 1);
});

test('reading different files in succession does not trigger a loop warning', async t => {
  const { store, workspace } = await fixture(t); let step = 0; const events = [];
  const conn = connections(async () => step < 6 ? call('read_file', { path: `file${step++}.js` }) : content('Analyse terminée.'));
  const h = new Harness({ store, workspace, connections: conn });
  h.execute = async () => ({ content: 'code' });
  const session = store.create('work');
  await h.run(session, { text: 'Analyse les fichiers sans les modifier.', model: 'local' }, (type, data) => events.push({ type, ...data }));
  assert.equal(session.status, 'done');
  assert.equal(events.filter(e => e.type === 'notice' && /répétait le même essai/.test(e.text)).length, 0);
});

test('a tool call written as text on the last step never reaches the user raw', async t => {
  const { store, workspace } = await fixture(t); let step = 0;
  const conn = connections(async () => step++ ? content('<tool_call>\n<function=update_plan>\n<parameter=items>\n[{"text": "x"}]') : call('list_files', { path: '.' }));
  const h = new Harness({ store, workspace, connections: conn, maxSteps: 2 }); const session = store.create('work');
  await h.run(session, { text: 'Fais-le.', model: 'local' });
  const last = session.messages.at(-1);
  assert.equal(last.role, 'assistant'); assert.doesNotMatch(last.content, /tool_call|function=/); assert.match(last.content, /continue/);
});

test('with no step limit (the default), a chat turn goes past the old 8 steps and ends by itself', async t => {
  const { store, workspace } = await fixture(t); let n = 0;
  const conn = connections(async () => (n++ < 15 ? call('web_fetch', { url: `https://exemple.test/${n}` }) : content('Voilà.')));
  const h = new Harness({ store, workspace, connections: conn, prefs: () => ({ workSteps: 0 }) });
  h.connections.searxng = null; const s = store.create('chat');
  await h.run(s, { text: 'Cherche.', model: 'local' });
  assert.equal(s.status, 'done'); assert.equal(s.messages.at(-1).content, 'Voilà.');
  assert.equal(s.messages.filter(m => m.role === 'tool').length, 15, '15 actions in one chat message (the old limit was 8 steps)');
});

test('the step limit comes from the settings (none by default), and is checked like the other settings', async t => {
  const { store, workspace } = await fixture(t); let n = 0;
  // Distinct reads exercise the step setting independently of the cycle guard.
  const conn = connections(async () => (n++ < 20 ? call('read_file', { path: `file-${n}.txt` }) : content('Fini.')));
  const h = new Harness({ store, workspace, connections: conn, prefs: () => ({ workSteps: 12 }) }); const events = [];
  await h.run(store.create('work'), { text: 'Va.', model: 'local' }, (type, data) => events.push({ type, ...data }));
  assert.ok(events.some(e => e.type === 'notice' && /\(12 par message\)/.test(e.text)));
  assert.equal(n, 12);
  const { DEFAULTS, SCHEMA } = await import('../src/prefs.mjs');
  assert.equal(DEFAULTS.workSteps, 0); assert.equal(SCHEMA.workSteps.normalize(0), 0);
  assert.equal(SCHEMA.workSteps.normalize(250), 250); assert.equal(SCHEMA.workSteps.normalize(5), undefined); assert.equal(SCHEMA.workSteps.normalize(1.5), undefined);
});

test('edit_file that misses shows the closest passage, numbered, with the first line that differs', async t => {
  const { workspace } = await fixture(t);
  await workspace.write('jeu.js', 'const vitesse = 8;\nfunction startOrRestart() {\n  if (state === "ready" || state === "dead") { reset(); state = "play"; }\n}\nfunction die() { state = "dead"; }\n');
  const miss = await workspace.edit('jeu.js', 'function startOrRestart() {\n  if (state === "menu" || state === "dead") { reset(); state = "play"; }\n}', 'x').catch(e => e.message);
  assert.match(miss, /Texte introuvable/); assert.match(miss, /lignes 2-4/); assert.match(miss, /^3\tif|\n3\t  if/m);
  assert.match(miss, /Première différence, ligne 3 : le fichier a « if \(state === "ready"/);
  const unrelated = await workspace.edit('jeu.js', 'class Totalement { autre() { return 42; } }', 'x').catch(e => e.message);
  assert.match(unrelated, /Texte introuvable/); assert.doesNotMatch(unrelated, /ressemblance/);
});

test('chat: the live context goes on the last message once per turn, time notes come from the stored dates', async t => {
  const { store, workspace } = await fixture(t); const seen = []; const asked = [];
  const conn = { ...connections(async body => { seen.push(structuredClone(body)); return content('Coucou.'); }),
    timeNotes: true, reminder: () => 'RAPPEL', liveContext: async last => { asked.push(last); return { text: '\n[HUMEUR : joyeuse]', reminder: game }; } };
  let game = '';
  const h = new Harness({ store, workspace, connections: conn }); const s = store.create('chat');
  await h.run(s, { text: 'salut', model: 'm' });
  // Five hours later, a second message: the first keeps its note word for word, the second says how long it has been.
  s.messages.forEach(m => { m.at -= 5 * 3600_000; });
  await h.run(s, { text: 'me revoilà', model: 'm' });
  await h.run(s, { text: 'encore', model: 'm' });
  assert.deepEqual(asked, ['salut', 'me revoilà', 'encore']);
  const users = seen[1].messages.filter(m => m.role === 'user').map(m => m.content);
  assert.equal(users[0], 'salut\n\nRAPPEL' + timeNote(s.messages[0].at));
  const third = seen[2].messages.filter(m => m.role === 'user').map(m => m.content);
  assert.equal(third[0], users[0], 'an old message is sent the same way every turn');
  assert.equal(third[1], users[1].replace('\n[HUMEUR : joyeuse]', ''), 'the live context leaves the message once it is no longer the last');
  assert.match(users[1], /\[Vous ne vous étiez pas parlé depuis quelques heures/); assert.match(users[1], /\[HUMEUR : joyeuse\]$/);
  assert.deepEqual(s.messages.filter(m => m.role === 'user').map(m => m.content), ['salut', 'me revoilà', 'encore'], 'the stored conversation stays clean');
  // A role-play game under way: its reminder replaces the profile's on every message, then the usual one comes back.
  game = '[Rappel : jeu de rôle « Le manoir »]';
  await h.run(s, { text: 'on joue', model: 'm' });
  const inGame = seen[3].messages.filter(m => m.role === 'user').map(m => m.content);
  assert.ok(inGame.every(c => c.includes('\n\n[Rappel : jeu de rôle « Le manoir »]') && !c.includes('RAPPEL')));
  game = '';
  await h.run(s, { text: 'fin du jeu', model: 'm' });
  assert.ok(seen[4].messages.filter(m => m.role === 'user').every(c => c.content.includes('\n\nRAPPEL')));
  // Work mode is left alone.
  const w = store.create('work'); seen.length = 0; asked.length = 0;
  await h.run(w, { text: 'code', model: 'm' });
  assert.equal(asked.length, 0); assert.doesNotMatch(JSON.stringify(seen[0].messages.at(-1)), /Maintenant|HUMEUR/);
});

test('chat: the mood at answer time is kept on the answer, never sent to the model, not asked in work', async t => {
  const { store, workspace } = await fixture(t); const seen = []; let asked = 0;
  const conn = { ...connections(async body => { seen.push(structuredClone(body)); return content('Coucou.'); }),
    emotions: async () => { asked++; return { mood: 'pétillante', emotions: [] }; } };
  const h = new Harness({ store, workspace, connections: conn }); const s = store.create('chat');
  await h.run(s, { text: 'salut', model: 'm' });
  await h.run(s, { text: 'encore', model: 'm' });
  assert.equal(s.messages.find(m => m.role === 'assistant').mood, 'pétillante');
  assert.equal(asked, 2, 'asked once per turn');
  assert.ok(seen[1].messages.every(m => !('mood' in m)), 'the mood stays out of the model request');
  const w = store.create('work'); asked = 0;
  await h.run(w, { text: 'code', model: 'm' });
  assert.equal(asked, 0); assert.ok(!('mood' in w.messages.find(m => m.role === 'assistant')));
});

test('timeNote words the hour and the silence', () => {
  const at = Date.UTC(2026, 9, 24, 10, 5); // 12h05 in Paris (summer time)
  assert.equal(timeNote(at), '\n[Maintenant : samedi 24 octobre, 12h05, le midi.]');
  assert.match(timeNote(at, at - 30 * 3600_000), /depuis hier/); assert.match(timeNote(at, at - 3 * 86400_000), /depuis plusieurs jours/);
  assert.doesNotMatch(timeNote(at, at - 3600_000), /pas parlé/);
});

test('chat gets web, memory and the sandbox code tools; tool errors are reported back to the work model', async t => {
  const { store, workspace } = await fixture(t);
  const chat = store.create(); let names; let system;
  await new Harness({ store, workspace, connections: connections(async b => { names = b.tools.map(x => x.function.name); system = b.messages[0].content; return content('Salut.'); }) }).run(chat, { text: 'Salut', model: 'local' });
  assert.equal(chat.status, 'done');
  // 29/10 : the assistant codes itself in the conversation (no delegated work sites), in the sandbox.
  // 06/11 : the same code agent as Travailler (plan, question, project overview, sub-agent).
  assert.deepEqual(names, ['web_search', 'web_fetch', 'search_memory', 'load_skill', 'update_plan', 'ask_user', 'inspect_project', 'list_files', 'find_files', 'read_file', 'search_text',
    'write_file', 'edit_file', 'run_command', 'start_background', 'read_background', 'stop_background', 'delegate_task']);
  assert.match(system, /atelier de code/); assert.match(system, /sous-dossier/); assert.doesNotMatch(system, /propose le mode Travailler/);
  let step = 0; const work = store.create('work');
  const h = new Harness({ store, workspace, connections: connections(async b => {
    if (!step++) return call('write_file', { path: '../mia.txt', content: 'bad' });
    assert.match(b.messages.at(-1).content, /error/); return content('Ce chemin est interdit.');
  }) });
  await h.run(work, { text: 'Essaie un mauvais chemin.', model: 'local' });
  assert.equal(work.status, 'done'); assert.equal(work.events.find(e => e.type === 'tool_end').ok, false);
});

test('in a conversation every work lives in its own sandbox subfolder, never at the root', async t => {
  const { store, workspace } = await fixture(t);
  const chat = store.create(); let step = 0; const seen = [];
  const plan = [['write_file', { path: 'main.py', content: 'print(1)\n' }], ['write_file', { path: './jeu-serpent/main.py', content: 'print(1)\n' }],
    ['edit_file', { path: 'jeu-serpent/main.py', old_text: 'print(1)', new_text: 'print(2)' }], ['edit_file', { path: 'main.py', old_text: 'a', new_text: 'b' }]];
  await new Harness({ store, workspace, connections: connections(async b => {
    if (step) seen.push(b.messages.at(-1).content);
    return step < plan.length ? call(...plan[step++]) : content('Fait.');
  }) }).run(chat, { text: 'Écris un petit jeu.', model: 'local' });
  assert.equal(chat.status, 'done');
  assert.match(seen[0], /sous-dossier/); assert.match(seen[3], /sous-dossier/);
  assert.equal(await fs.readFile(path.join(workspace.root, 'jeu-serpent', 'main.py'), 'utf8'), 'print(2)\n');
  await assert.rejects(fs.access(path.join(workspace.root, 'main.py')));
});

test('model failure is persisted honestly, never marked as completed', async t => {
  const { store, workspace } = await fixture(t); const s = store.create();
  await new Harness({ store, workspace, connections: connections(async () => new Response('unavailable', { status: 503 })) }).run(s, { text: 'Salut', model: 'local' });
  assert.equal(s.status, 'error'); assert.match(s.events.at(-1).text, /503/); assert.equal(s.messages.filter(m => m.role === 'assistant').length, 0);
});

test('truncated stream cannot be mistaken for a completed answer', async t => {
  const { store, workspace } = await fixture(t); const s = store.create();
  await new Harness({ store, workspace, connections: connections(async () => stream([{ choices: [{ delta: { content: 'partiel' } }] }])) }).run(s, { text: 'Salut', model: 'local' });
  assert.equal(s.status, 'error'); assert.equal(s.messages.at(-1).interrupted, true);
});

test('run cancellation aborts the model and is persisted; concurrent runs rejected', async t => {
  const { store, workspace } = await fixture(t);
  const h = new Harness({ store, workspace, connections: connections((body, signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))) });
  const s = store.create(); const run = h.run(s, { text: 'Attends', model: 'local' });
  await assert.rejects(h.run(store.create(), { text: 'Concurrent', model: 'local' }), /déjà/);
  assert.equal(h.cancel(s.id), true); await run;
  assert.equal(s.status, 'interrupted'); assert.equal(h.active.size, 0);
});

test('step budget bounds a looping model', async t => {
  const { store, workspace } = await fixture(t); const s = store.create('work');
  const h = new Harness({ store, workspace, connections: connections(async () => call('list_files', {})), maxSteps: 2 });
  await h.run(s, { text: 'Boucle', model: 'local' });
  assert.equal(s.status, 'error'); assert.match(s.events.at(-1).text, /2 étapes/);
});

test('connector reads identity and active practical memory, no production modifications', async t => {
  const { root } = await fixture(t); const runtime = path.join(root, 'production');
  await fs.mkdir(path.join(runtime, 'memoire-commune'), { recursive: true }); await fs.mkdir(path.join(runtime, 'anima'));
  const profile = path.join(runtime, 'prompt-systeme-home.md'); await fs.writeFile(profile, 'Tu es Ava.');
  await fs.writeFile(path.join(runtime, 'anima/vie-pour-chat.txt'), 'Instantané.');
  const dbFile = path.join(runtime, 'memoire-commune/memoire.db'); const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE fait(id INTEGER, rubrique TEXT, sujet TEXT, texte TEXT, source TEXT, maj INTEGER, statut TEXT); INSERT INTO fait VALUES(1,'profil','matériel','Une carte graphique locale','moi',10,'actif'),(2,'profil','privé','à valider','mia',9,'a_valider');"); db.close();
  const before = await fs.readFile(dbFile);
  const conn = new Connections({ personaFile: profile, lifeFile: path.join(runtime, 'anima/vie-pour-chat.txt'), memoryDb: dbFile });
  assert.match(conn.persona(true), /Instantané/); assert.doesNotMatch(conn.persona(false), /Instantané/);
  assert.equal(conn.memory().length, 1); assert.equal(conn.memory('graphique').length, 1); assert.equal(conn.memory("' OR 1=1 --").length, 0);
  assert.deepEqual(await fs.readFile(dbFile), before); assert.equal(await fs.readFile(profile, 'utf8'), 'Tu es Ava.');
  await assert.rejects(fs.stat(dbFile + '-wal'));
});

test('local connections reject remote endpoints and production proxy', () => {
  for (const url of ['https://example.com', 'http://example.com', 'http://127.0.0.1@evil.test', 'file:///a']) assert.throws(() => localEndpoint(url));
  assert.throws(() => new Connections({ router: 'http://127.0.0.1:8080', forbiddenUrls: ['http://127.0.0.1:8080'] }), /proxy/);
});

test('a second server cannot reopen or change an active server history', async t => {
  const { root } = await fixture(t);
  const options = { dataDir: path.join(root, 'locked-data'), workspaceDir: path.join(root, 'locked-work'), connections: connections(async () => content('ok')) };
  const app = await createApp(options);
  t.after(() => app.release());
  const session = app.store.create('work'); session.status = 'running'; app.store.save();
  await assert.rejects(createApp(options), /déjà ces données/);
  const saved = JSON.parse(await fs.readFile(path.join(options.dataDir, 'atelier.json'), 'utf8'));
  assert.equal(saved.sessions[0].status, 'running');
});

test('HTTP integration: own sessions, CSRF, DNS rebinding, stream and sandbox files', async t => {
  const { root } = await fixture(t); let step = 0;
  const conn = connections(async () => !step++ ? call('write_file', { path: 'resultat.txt', content: 'Travail réel du harness, modèle simulé pour ce test.' }) : content('Fichier créé.'));
  const app = await createApp({ root: path.resolve('..', 'atelier'), dataDir: path.join(root, 'http-data'), workspaceDir: path.join(root, 'http-work'), connections: conn });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const bootstrap = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'Content-Type': 'application/json', 'X-Atelier-Token': bootstrap.token };
  assert.equal((await fetch(base + '/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/sessions', { method: 'POST', headers: { ...headers, Origin: 'https://evil.test' }, body: '{}' })).status, 403);
  const rebound = await new Promise((resolve, reject) => {
    const request = http.get(base + '/api/bootstrap', { headers: { Host: 'evil.test:4318' } }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
  });
  assert.equal(rebound, 403);
  const s = await (await fetch(base + '/api/sessions', { method: 'POST', headers, body: '{"mode":"work"}' })).json();
  const response = await fetch(base + `/api/sessions/${s.id}/run`, { method: 'POST', headers, body: '{"text":"Écris un fichier","model":"fixture"}' });
  const events = await response.text(); assert.match(events, /event: tool_end/); assert.match(events, /event: done/);
  const saved = await (await fetch(base + `/api/sessions/${s.id}`)).json(); assert.equal(saved.status, 'done');
  const file = await (await fetch(base + '/api/file?path=resultat.txt')).json(); assert.match(file.content, /modèle simulé/);
  assert.equal((await fetch(base + '/api/file?path=..%2Foutside')).status, 400);
  assert.equal((await fetch(base + '/api/status')).status, 200);
  assert.equal((await fetch(base + '/api/sessions/' + s.id, { method: 'DELETE', headers })).status, 200);
});
