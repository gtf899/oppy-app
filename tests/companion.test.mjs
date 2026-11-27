// Desktop companion: the bridge (src/companion.mjs), its HTTP routes and the tool offered to Ava. No real window:
// the companion folder is a fake one in a temp directory and the process launcher is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';
import { DesktopCompanion, companionIntention, COMPANION_TOOL } from '../src/companion.mjs';

const SESSION = 'a'.repeat(32);
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const say = text => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const wait = ms => new Promise(r => setTimeout(r, ms));

// A companion folder as the real one leaves it: main.py, assets/animations.json, .local/session.json and the live frame.
async function fakeCompanion(t, { running = true, platform = 'win32' } = {}) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-companion-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const dir = path.join(root, 'compagnon'); const live = path.join(dir, '.local', SESSION);
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true }); await fs.mkdir(path.join(live, 'inbox'), { recursive: true });
  await fs.writeFile(path.join(dir, 'main.py'), '# fake'); await fs.writeFile(path.join(dir, 'assets', 'animations.json'), JSON.stringify({ clips: { walk: { ready: false }, idle: { ready: true } } }));
  await fs.writeFile(path.join(dir, 'assets', 'mia-original-transparent.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const clock = { t: 1_000_000_000_000 };
  const frame = (extra = {}) => fs.writeFile(path.join(live, 'frame.json'), JSON.stringify({ session: SESSION, running: true, generated_at: clock.t / 1000, state: 'idle', visible: true, paused: false, asset_mode: 'static_preview', x: 0.5, y: 0.9, results: [], ...extra }));
  if (running) { await fs.writeFile(path.join(dir, '.local', 'session.json'), JSON.stringify({ session: SESSION })); await frame(); }
  const spawned = [];
  const spawnImpl = (...args) => { spawned.push(args); const child = new EventEmitter(); child.unref = () => {}; return child; };
  const companion = new DesktopCompanion({ directory: dir, python: process.execPath }, { spawnImpl, platform, now: () => clock.t++, ackTimeout: 0 });
  const inbox = async () => Promise.all((await fs.readdir(path.join(live, 'inbox'))).filter(n => n.endsWith('.json')).sort().map(async n => JSON.parse(await fs.readFile(path.join(live, 'inbox', n), 'utf8'))));
  return { root, dir, companion, spawned, clock, frame, inbox };
}

test('companionIntention : seules les commandes connues et bornées passent', () => {
  assert.equal(companionIntention({ action: 'status' }), null);
  assert.deepEqual(companionIntention({ action: 'express', state: 'happy' }), { kind: 'express', duration: 2, state: 'happy' });
  assert.deepEqual(companionIntention({ action: 'move_to', x: 50, y: 100, duration_ms: 500 }), { kind: 'move_to', duration: 0.5, x: 0.5, y: 1 });
  assert.deepEqual(companionIntention({ action: 'move_to', position: 'left' }), { kind: 'move_to', duration: 2, x: .15, y: 1 });
  assert.throws(() => companionIntention({ action: 'move_to', position: 'left', x: 15, y: 100 }));
  assert.equal(companionIntention({ action: 'bubble', text: 'Coucou' }).text, 'Coucou');
  for (const bad of [null, [], {}, { action: 'start' }, { action: 'quit' }, { action: 'status', x: 1 }, { action: 'express', state: 'dance' }, { action: 'express' },
    { action: 'move_to', x: 101, y: 0 }, { action: 'move_to', x: 1.5, y: 0 }, { action: 'move_to', x: 1 }, { action: 'look_at', x: 0, y: -1 },
    { action: 'express', state: 'idle', duration_ms: 99 }, { action: 'express', state: 'idle', duration_ms: 20001 }, { action: 'express', state: 'idle', duration_ms: '500' },
    { action: 'bubble', text: '' }, { action: 'bubble', text: '   ' }, { action: 'bubble', text: 'x'.repeat(181) }, { action: 'bubble', text: 'a\u0000b' }, { action: 'bubble', text: 'a\rb' },
    { action: 'results', id: 'pas-un-id' }, { action: 'bubble', text: 'ok', command: 'rm' }]) assert.throws(() => companionIntention(bad), undefined, JSON.stringify(bad));
  assert.equal(companionIntention({ action: 'bubble', text: 'deux\nlignes' }).text, 'deux\nlignes', 'a line break is allowed');
  assert.ok(!COMPANION_TOOL.function.parameters.properties.action.enum.includes('start'), 'the model has no way to start it');
});

test('accusé direct : attend le moteur, distingue action appliquée, différée et refusée', async t => {
  for (const status of ['applied', 'deferred', 'paused']) {
    const f = await fakeCompanion(t); f.companion.ackTimeout = 600;
    const receipt = f.companion.act({ action: 'express', state: 'agree' });
    await f.companion.serial;
    const [packet] = await f.inbox();
    await f.frame({ results: [{ id: packet.id, status }] });
    const result = await receipt;
    assert.equal(result.status, status); assert.equal(result.applied, status === 'applied');
    assert.equal(result.accepted, status !== 'paused');
    if (status === 'paused') assert.match(result.reason, /pause/);
  }
});

test('réglages persistants : à l’arrêt, à chaud, sérialisés et bornés sans lancer de processus', async t => {
  const f = await fakeCompanion(t, { running: false });
  await Promise.all([f.companion.configure({ height: 700 }), f.companion.configure({ ambient: false, motion: .5 })]);
  assert.deepEqual(await f.companion.settings(), { height: 700, ambient: false, motion: .5 });
  assert.equal(f.spawned.length, 0);
  const copy = new DesktopCompanion({ directory: f.dir, python: process.execPath });
  assert.deepEqual(await copy.settings(), { height: 700, ambient: false, motion: .5 });
  for (const bad of [{height: 901}, {height: 179}, {height: '500'}, {motion: 99}, {ambient: 'yes'}, {shell: 'calc.exe'}]) assert.throws(() => f.companion.configure(bad));
  const live = await fakeCompanion(t);
  await live.companion.configure({ height: 600 });
  assert.equal((await live.inbox())[0].command.kind, 'configure');
});

test('contexte incarné : corps, état et confirmations expliqués sans imposer un geste à chaque phrase', async t => {
  const f = await fakeCompanion(t);
  const context = await f.companion.context();
  assert.match(context, /ta représentation visible/);
  assert.match(context, /automatiquement/);
  assert.match(context, /pas.*chaque phrase/);
  assert.match(context, /sans|Ne vérifie pas/);
  const { app, run, seen } = await boot(t, { companion: f.companion });
  const session = app.store.create('chat');
  await run(session);
  assert.match(seen[0].messages[0].content, /Ton corps de bureau/);
});

test('HTTP : taille et aperçu restent locaux, validés et distincts des outils du modèle', async t => {
  const f = await fakeCompanion(t, { running: false });
  const { request } = await boot(t, { companion: f.companion, hosts: ['machine.tail123.ts.net'] });
  assert.equal((await request('POST', '/api/companion/configure', { height: 750 })).status, 200);
  assert.equal((await f.companion.settings()).height, 750);
  assert.equal((await request('POST', '/api/companion/configure', { height: 9999 })).status, 400);
  assert.equal((await request('POST', '/api/companion/preview', { state: 'unknown' })).status, 400);
  assert.equal(f.spawned.length, 0);
});

test('état : non configuré, installé mais arrêté, vivant, périmé, et assets manquants', async t => {
  assert.deepEqual(await new DesktopCompanion({}).status(), { configured: false, available: false, supported: process.platform === 'win32', running: false, starting: false, visible: false, paused: false, state: 'stopped', asset_mode: 'static_preview', missing_clips: [], x: null, y: null, settings: {height: 500, ambient: true, motion: 1}, height: 500 });
  const off = await fakeCompanion(t, { running: false }); const s = await off.companion.status();
  assert.equal(s.available, true); assert.equal(s.running, false); assert.deepEqual(s.missing_clips, ['walk']);
  const on = await fakeCompanion(t); const live = await on.companion.status();
  assert.equal(live.running, true); assert.equal(live.visible, true); assert.equal(live.asset_mode, 'static_preview'); assert.equal(live.x, 0.5);
  on.clock.t += 6000; assert.equal((await on.companion.status()).running, false, 'a frame older than 5 s means it stopped');
  const other = await fakeCompanion(t, { platform: 'linux' }); assert.equal((await other.companion.status()).supported, false);
});

test('commandes : file d’attente atomique, paquet borné, refus quand arrêté, plafond de 64', async t => {
  const stopped = await fakeCompanion(t, { running: false });
  const refused = await stopped.companion.act({ action: 'express', state: 'happy' });
  assert.equal(refused.accepted, false); assert.match(refused.reason, /Réglages/);
  const { companion, inbox, dir, clock } = await fakeCompanion(t);
  const r = await companion.act({ action: 'express', state: 'agree', duration_ms: 3000 });
  assert.equal(r.accepted, true); assert.equal(r.applied, false); assert.match(r.id, /^[a-f0-9]{32}$/);
  const [packet] = await inbox();
  assert.deepEqual({ version: packet.version, id: packet.id, session: packet.session, ttl: packet.ttl, command: packet.command }, { version: 1, id: r.id, session: SESSION, ttl: 10, command: { kind: 'express', duration: 3, state: 'agree' } });
  assert.equal((await fs.readdir(path.join(dir, '.local', SESSION, 'inbox'))).some(n => n.endsWith('.tmp')), false, 'no half-written file is left');
  for (let i = 0; i < 63; i++) { clock.t += 1; await companion.act({ action: 'bubble', text: `m${i}` }); }
  await assert.rejects(companion.act({ action: 'bubble', text: 'de trop' }), { status: 429 });
});

test('results : renvoie seulement les résultats demandés, au plus 32', async t => {
  const { companion, frame } = await fakeCompanion(t);
  const id = n => String(n).padStart(32, '0');
  await frame({ results: Array.from({ length: 40 }, (_, i) => ({ id: id(i), applied: true })) });
  const all = await companion.act({ action: 'results' }); assert.equal(all.running, true); assert.equal(all.results.length, 32); assert.equal(all.results[0].id, id(8));
  assert.equal((await companion.act({ action: 'results', id: id(39) })).results.length, 1);
});

test('le modèle ne démarre jamais le compagnon : ni start, ni quit, ni lancement de processus', async t => {
  const { companion, spawned } = await fakeCompanion(t, { running: false });
  for (const action of ['start', 'quit', 'pause']) await assert.rejects(companion.act({ action }), /invalide/);
  assert.equal(spawned.length, 0); assert.equal((await companion.act({ action: 'status' })).running, false);
  const live = await fakeCompanion(t); await assert.rejects(live.companion.act({ action: 'quit' })); assert.deepEqual(await live.inbox(), []);
});

test('démarrage explicite : un seul lancement même appelé deux fois, sans shell, refusé hors Windows', async t => {
  const { companion, spawned, dir, clock } = await fakeCompanion(t, { running: false });
  const live = path.join(dir, '.local', SESSION); await fs.mkdir(path.join(live, 'inbox'), { recursive: true });
  clock.t = Date.now();
  // It comes up only once OPPY has launched it: a fixed delay let it look already running on a slow machine.
  const rise = async () => { for (const until = Date.now() + 10_000; !spawned.length && Date.now() < until;) await wait(5); await wait(30); await fs.writeFile(path.join(dir, '.local', 'session.json'), JSON.stringify({ session: SESSION }));
    await fs.writeFile(path.join(live, 'frame.json'), JSON.stringify({ session: SESSION, running: true, generated_at: Date.now() / 1000, state: 'idle' }));
    await fs.writeFile(path.join(live, 'renderer-heartbeat.txt'), 'ok'); };
  const up = rise(); const [a, b] = await Promise.all([companion.start(), companion.start()]); await up;
  assert.equal(a.running, true); assert.equal(b.running, true); assert.equal(spawned.length, 1);
  assert.equal(spawned[0][0], process.execPath); assert.deepEqual(spawned[0][1].slice(1), ['run', '--activate']); assert.equal(spawned[0][2].shell, undefined); assert.equal(spawned[0][2].detached, true);
  const linux = await fakeCompanion(t, { running: false, platform: 'linux' }); await assert.rejects(linux.companion.start(), { status: 409 }); assert.equal(linux.spawned.length, 0);
  await assert.rejects(new DesktopCompanion({}).start(), { status: 409 });
});

test('lecture audio : le personnage reste en jeu tant que la voix parle, la réponse prête n’arrête pas la lecture', async t => {
  const { companion, inbox, clock } = await fakeCompanion(t);
  const names = async () => (await inbox()).map(p => p.command.name).filter(Boolean);
  // Wait for the asynchronous writes before inspecting the inbox.
  const flush = async () => { await companion.serial; clock.t += 1; };
  const turn = companion.beginTurn(SESSION); await flush();
  companion.audioEvent({ name: 'speech_start', session_id: SESSION, playback_id: 'p1', turn_id: turn }); await flush();
  companion.finishTurn(turn, true); await flush(); assert.deepEqual(await names(), ['turn_start', 'speech_start', 'reply_ready']);
  assert.equal(companion.active?.key, turn, 'still on while the voice plays: no turn_end timer');
  assert.equal(companion.audioEvent({ name: 'speech_end', session_id: SESSION, playback_id: 'autre', turn_id: turn }).accepted, false, 'a replaced playback is ignored');
  assert.equal(companion.audioEvent({ name: 'speech_end', session_id: SESSION, playback_id: 'p1', turn_id: turn }).accepted, true); await flush(); await flush(); assert.deepEqual(await names(), ['turn_start', 'speech_start', 'reply_ready', 'speech_end', 'turn_end']); assert.equal(companion.active, null);
  companion.close();
});

test('lecture audio : sans voix la fin du tour est retardée, une autre conversation ne vole pas le personnage, entrées validées', async t => {
  const { companion, inbox, clock } = await fakeCompanion(t);
  const turn = companion.beginTurn(SESSION); await companion.serial; clock.t += 1; companion.finishTurn(turn, true);
  assert.ok(companion.endTimer, 'the end of the turn waits ~1.7 s in case speech starts'); clock.t += 1;
  assert.deepEqual(companion.audioEvent({ name: 'speech_start', session_id: SESSION, playback_id: 'p2', turn_id: turn }), { accepted: true });
  assert.equal(companion.audioEvent({ name: 'listening_start', session_id: 'autre' }).accepted, false);
  assert.throws(() => companion.audioEvent({ name: 'explode', session_id: SESSION }), /inconnu/);
  assert.throws(() => companion.audioEvent({ name: 'speech_start', session_id: '' }), /Conversation/);
  assert.throws(() => companion.audioEvent({ name: 'speech_start', session_id: SESSION, playback_id: '../x', turn_id: turn }), /Identifiant/);
  await companion.serial; clock.t += 1; companion.close(); await companion.serial; await companion.serial; assert.ok((await inbox()).some(p => p.command.name === 'turn_end'), 'close ends the turn');
});

test('un tour échoué ou interrompu termine le personnage tout de suite', async t => {
  const { companion, inbox, clock } = await fakeCompanion(t);
  const turn = companion.beginTurn(SESSION); await companion.serial; clock.t += 1; companion.finishTurn(turn, false);
  await companion.serial; await companion.serial; assert.deepEqual((await inbox()).map(p => p.command.name), ['turn_start', 'turn_end']); assert.equal(companion.active, null);
  assert.equal(companion.audioEvent({ name: 'speech_start', session_id: SESSION, playback_id: 'late', turn_id: turn }).accepted, false, 'an interrupted generation cannot resume the character');
  companion.finishTurn('périmé', true); companion.endTurn('périmé');
});

test('désactiver le pilotage libère l’écoute et refuse les lectures retardées de la génération fermée', async t => {
  const { companion, inbox } = await fakeCompanion(t);
  const turn = companion.beginTurn(SESSION);
  companion.audioEvent({ name: 'listening_start', session_id: SESSION });
  companion.close(); await companion.serial;
  assert.equal(companion.active, null);
  assert.equal(companion.audioEvent({ name: 'speech_start', session_id: SESSION, playback_id: 'late', turn_id: turn }).accepted, false);
  assert.deepEqual((await inbox()).map(p => p.command.name), ['turn_start', 'listening_start', 'turn_end', 'listening_end']);
});

// ---------------------------------------------------------------- HTTP et outil
async function boot(t, { companion, hosts = [], steps = [] } = {}) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-companion-app-'));
  const seen = []; let i = 0;
  const connections = { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], hasMemory: false, searxng: null, status: async () => ({ router: { ok: true }, models: [{ id: 'm', loaded: true }] }),
    pickModel: async () => 'm', complete: async body => { seen.push(structuredClone(body)); return (steps[Math.min(i++, steps.length - 1)] || (() => say('Ok')))(); } };
  const config = { ...loadConfig(root, {}), privateFolders: [], remote: { hosts, file: null }, companion: { directory: companion.directory, python: companion.python } };
  const app = await createApp({ root, connections, companion, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), config });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  const request = (method, route, body, headers = H) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...headers, ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }) } }, res => {
      let text = ''; res.on('data', d => { text += d; }); res.on('end', () => { let data; try { data = JSON.parse(text); } catch { data = text; } resolve({ status: res.statusCode, data, raw: text }); });
    }); r.on('error', reject); r.end(payload);
  });
  return { app, seen, request, H, port, run: async (session, text = 'Salut') => (await fetch(`http://127.0.0.1:${port}/api/sessions/${session.id}/run`, { method: 'POST', headers: H, body: JSON.stringify({ text, model: 'm' }) })).text() };
}

test('HTTP : état, avatar, jeton exigé, commandes locales seulement, entrées bornées', async t => {
  const f = await fakeCompanion(t); const { request, H } = await boot(t, { companion: f.companion, hosts: ['pc.exemple.ts.net'] });
  const state = await request('GET', '/api/companion'); assert.equal(state.status, 200); assert.equal(state.data.running, true); assert.equal(state.data.local, true); assert.equal(state.data.model_control, true);
  assert.equal((await request('GET', '/api/companion/avatar')).status, 200);
  assert.equal((await request('POST', '/api/companion/test', { action: 'status' }, { 'Content-Type': 'application/json' })).status, 403, 'no token, no command');
  assert.equal((await request('POST', '/api/companion/test', { action: 'express', state: 'happy' })).data.accepted, true);
  assert.equal((await request('POST', '/api/companion/test', { action: 'express', state: 'nope' })).status, 400);
  assert.equal((await request('POST', '/api/companion/control', { action: 'format-c' })).status, 400);
  assert.equal((await request('POST', '/api/companion/inconnu', {})).status, 404);
  assert.ok([400, 413].includes((await request('POST', '/api/companion/test', { action: 'bubble', text: 'x'.repeat(5000) })).status), 'a body over 4000 bytes is refused');
  // The phone (private name over HTTPS) may read the state but never drive the character.
  const remoteHeaders = { ...H, Host: 'pc.exemple.ts.net:4318', Origin: 'https://pc.exemple.ts.net:4318' };
  assert.equal((await request('GET', '/api/companion', undefined, remoteHeaders)).data.local, false);
  for (const route of ['control', 'test', 'verify', 'event']) assert.equal((await request('POST', `/api/companion/${route}`, { action: 'show' }, remoteHeaders)).status, 403, route);
  assert.equal((await request('POST', '/api/companion/test', { action: 'bubble', text: 'x' }, { ...H, Host: 'evil.test:4318' })).status, 403);
  assert.equal((await f.inbox()).length, 1, 'only the local command reached the character');
});

test('HTTP : événements audio réservés à la discussion, et coupés par toolsOff', async t => {
  const f = await fakeCompanion(t); const { request, app } = await boot(t, { companion: f.companion });
  const chat = app.store.create('chat'); const work = app.store.create('work');
  const event = (session_id, name = 'listening_start') => request('POST', '/api/companion/event', { session_id, name });
  assert.equal((await event(chat.id)).data.accepted, true);
  assert.equal((await event(work.id)).status, 400);
  assert.equal((await request('PATCH', '/api/prefs', { toolsOff: ['chat:desktop_companion'] })).status, 200);
  assert.deepEqual((await event(chat.id)).data, { accepted: false, disabled: true });
  assert.equal((await request('GET', '/api/companion')).data.model_control, false);
  assert.equal((await request('GET', '/api/capabilities')).data.chat.builtin.find(x => x.name === 'desktop_companion').on, false);
});

// Review finding (Claude → Codex): an unknown session answers 500 (TypeError on `s.mode`), it should be a 404.
test('HTTP : session inconnue dans un événement audio : 404 attendu, pas 500', async t => {
  const f = await fakeCompanion(t); const { request } = await boot(t, { companion: f.companion });
  const r = await request('POST', '/api/companion/event', { session_id: 'inexistante', name: 'listening_start' });
  assert.ok(r.status >= 400 && r.status < 500, `statut ${r.status}`);
});

test('outil desktop_companion : proposé en discussion seulement, jamais en travail, absent si non configuré ou coupé', async t => {
  const f = await fakeCompanion(t); const { app, seen, run, request } = await boot(t, { companion: f.companion });
  const chat = app.store.create('chat'); const work = app.store.create('work');
  const tools = body => (body.tools || []).map(x => x.function.name);
  await request('PATCH', '/api/prefs', { autoTitle: false });  // the title request would be the last one seen
  await run(chat); assert.ok(tools(seen.at(-1)).includes('desktop_companion'));
  await run(work); assert.ok(!tools(seen.at(-1)).includes('desktop_companion'));
  await request('PATCH', '/api/prefs', { toolsOff: ['chat:desktop_companion'] });
  await run(chat); assert.ok(!tools(seen.at(-1)).includes('desktop_companion'), 'switched off in the Réglages');
  const none = await boot(t, { companion: new DesktopCompanion({}) });
  await none.request('PATCH', '/api/prefs', { autoTitle: false });
  await none.run(none.app.store.create('chat')); assert.ok(!tools(none.seen.at(-1)).includes('desktop_companion'), 'not configured: not offered');
});

test('outil desktop_companion : un geste part dans le dossier du compagnon, start est refusé et rien n’est lancé', async t => {
  const f = await fakeCompanion(t);
  const { app, run } = await boot(t, { companion: f.companion, steps: [() => call('desktop_companion', { action: 'express', state: 'greeting' }, 'g1'), () => call('desktop_companion', { action: 'start' }, 'g2'), () => say('Salut !')] });
  const chat = app.store.create('chat'); await run(chat);
  const results = chat.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  assert.equal(results[0].accepted, true); assert.ok(results[1].error, 'start is refused'); assert.equal(f.spawned.length, 0);
  await wait(100);
  const names = (await f.inbox()).map(p => p.command.name || p.command.kind);
  assert.ok(names.includes('express') && names.includes('turn_start') && names.includes('reply_ready'), names.join());
  assert.ok(!names.includes('start'));
  assert.equal(chat.status, 'done');
});

// Regression found during the integration review: tied timestamps used to order commands by random UUID.
test('file d’attente : deux commandes dans la même milliseconde gardent leur ordre', async t => {
  const f = await fakeCompanion(t); const frozen = new DesktopCompanion({ directory: f.dir, python: process.execPath }, { now: () => f.clock.t });
  let wrong = 0;
  for (let n = 0; n < 30; n++) {
    for (const name of await fs.readdir(path.join(f.dir, '.local', SESSION, 'inbox'))) await fs.unlink(path.join(f.dir, '.local', SESSION, 'inbox', name));
    frozen.notify({ kind: 'event', name: 'speech_end' }); frozen.notify({ kind: 'event', name: 'turn_end' }); await frozen.serial; await frozen.serial;
    if ((await f.inbox()).map(p => p.command.name).join() !== 'speech_end,turn_end') wrong++;
  }
  assert.equal(wrong, 0, `${wrong}/30 ordres inversés`);
});

test('lecture audio : lecture tardive après la fin du tour, deux phrases de suite, anciennes générations refusées', async t => {
  const { companion, inbox, clock } = await fakeCompanion(t);
  const flush = async () => { await companion.serial; clock.t += 1; };
  const events = async () => (await inbox()).map(p => p.command.name).filter(Boolean);
  const first = companion.beginTurn(SESSION); await flush(); companion.finishTurn(first, true); await flush();
  companion.endTurn(first); await flush();  // the text-only grace period is over
  const late = { session_id: SESSION, turn_id: first };
  assert.equal(companion.audioEvent({ name: 'speech_start', playback_id: 's1', ...late }).accepted, true, 'a late start is accepted'); await flush();
  assert.equal(companion.audioEvent({ name: 'speech_end', playback_id: 's1', ...late }).accepted, true, 'and its end too (the public key is not overwritten)'); await flush(); await flush();
  assert.equal(companion.audioEvent({ name: 'speech_start', playback_id: 's2', ...late }).accepted, true, 'second sentence of the same generation'); await flush();
  assert.equal(companion.audioEvent({ name: 'speech_end', playback_id: 's2', ...late }).accepted, true); await flush(); await flush();
  const names = await events(); assert.equal(names.filter(n => n === 'speech_start').length, 2); assert.equal(names.filter(n => n === 'speech_end').length, 2);
  const second = companion.beginTurn(SESSION); await flush();
  assert.equal(companion.audioEvent({ name: 'speech_start', playback_id: 's3', ...late }).accepted, false, 'an older generation is refused even for the same conversation');
  assert.equal(companion.audioEvent({ name: 'speech_start', playback_id: 's3', session_id: SESSION }).accepted, false, 'no turn_id once a generation exists: refused');
  assert.equal(companion.audioEvent({ name: 'speech_start', playback_id: 's4', session_id: SESSION, turn_id: second }).accepted, true);
  companion.close();
});
