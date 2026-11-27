import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { createApp, openSpawner } from '../server.mjs';
import { loadConfig, cleanHooks } from '../src/config.mjs';

const conn = { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete: async () => new Response('data: [DONE]\n\n'), status: async () => ({ router: { ok: true }, models: [] }) };

async function boot(t, { config = {}, opener, pcViewer } = {}) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-s2-'));
  const project = path.join(root, 'projet'); await fs.mkdir(project, { recursive: true });
  const app = await createApp({ root, connections: conn, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'),
    config: { ...loadConfig(root, {}), privateFolders: [], ...config }, ...(opener ? { opener } : {}), ...(pcViewer ? { pcViewer } : {}) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  const call = async (method, route, body, headers = H) => {
    const r = await fetch(url + route, { method, headers: method === 'GET' ? {} : headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { app, root, project, url, call, H };
}

test('le démarrage du PC exige un clic local authentifié et ignore les commandes du navigateur', async t => {
  let starts = 0;
  const pcViewer = { url: 'http://127.0.0.1:6090', open: async (...args) => { starts++; assert.deepEqual(args, []); return { url: 'http://127.0.0.1:6090/' }; } };
  const { call, url, H } = await boot(t, { pcViewer, config: { remote: { hosts: ['pc.test.ts.net'] } } });
  assert.equal((await call('GET', '/api/status')).data.pcView, pcViewer.url);
  assert.equal(starts, 0, 'le statut ne démarre jamais le PC');
  assert.equal((await call('GET', '/api/pc-view/start')).status, 404);
  assert.equal((await call('POST', '/api/pc-view/start', {}, {})).status, 403);
  assert.equal((await call('POST', '/api/pc-view/start', {}, { ...H, Origin: 'https://exemple.com' })).status, 403);
  const remoteStatus = await new Promise((resolve, reject) => {
    const req = http.request(url + '/api/pc-view/start', { method: 'POST', headers: { ...H, Host: 'pc.test.ts.net' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(remoteStatus, 403); assert.equal(starts, 0);
  const opened = await call('POST', '/api/pc-view/start', { command: 'ne pas exécuter', url: 'https://exemple.com' });
  assert.equal(opened.status, 200); assert.equal(starts, 1);
  assert.equal(opened.data.url, 'http://127.0.0.1:6090/');
});

test('prefs: read, patch, French validation errors, token required', async t => {
  const { call, H } = await boot(t);
  assert.equal((await call('GET', '/api/prefs')).data.parallel, 2);
  const ok = await call('PATCH', '/api/prefs', { parallel: 3, allow: ['npm test'] });
  assert.equal(ok.status, 200); assert.equal(ok.data.parallel, 3); assert.deepEqual(ok.data.allow, ['npm test']);
  assert.equal((await call('GET', '/api/prefs')).data.parallel, 3);
  const bad = await call('PATCH', '/api/prefs', { parallel: 99 });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /parallel/);
  assert.match((await call('PATCH', '/api/prefs', { nope: 1 })).data.error, /inconnue/);
  assert.equal((await call('PATCH', '/api/prefs', [1])).status, 400);
  assert.equal((await call('PATCH', '/api/prefs', { sound: true }, { 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await call('GET', '/api/prefs')).data.parallel, 3, 'a refused patch changes nothing');
  assert.ok(H);
});

test('permission is patched per work session only, and validated', async t => {
  const { app, project, call } = await boot(t);
  const work = (await call('POST', '/api/sessions', { mode: 'work', folder: project })).data;
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  const r = await call('PATCH', `/api/sessions/${work.id}`, { permission: 'plan' });
  assert.equal(r.data.permission, 'plan'); assert.equal(app.store.get(work.id).permission, 'plan');
  assert.equal((await call('PATCH', `/api/sessions/${work.id}`, { permission: 'dieu' })).status, 400);
  assert.match((await call('PATCH', `/api/sessions/${chat.id}`, { permission: 'auto' })).data.error, /Travailler/);
  assert.equal(app.store.get(work.id).permission, 'plan');
});

test('new work session retains the permission selected before the first message', async t => {
  const { app, project, call } = await boot(t);
  const created = await call('POST', '/api/sessions', { mode: 'work', folder: project, permission: 'plan' });
  assert.equal(created.status, 201); assert.equal(created.data.permission, 'plan');
  assert.equal(app.store.get(created.data.id).permission, 'plan');
  const count = app.store.list().length;
  assert.equal((await call('POST', '/api/sessions', { mode: 'work', folder: project, permission: 'invalid' })).status, 400);
  assert.equal((await call('POST', '/api/sessions', { mode: 'chat', permission: 'auto' })).status, 400);
  assert.equal(app.store.list().length, count, 'invalid permission cannot create an orphan session');
});

test('run: parallel gate, window validation and window passed to the engine', async t => {
  const { app, call, url } = await boot(t);
  const s = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  const seen = [];
  app.harness.run = async (session, options, emit) => { seen.push(options); emit('done', { text: 'ok' }); };
  const post = body => fetch(`${url}/api/sessions/${s.id}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token }, body: JSON.stringify(body) });
  const good = await post({ text: 'Salut', model: 'm', window: 131072 });
  assert.equal(good.status, 200); assert.match(await good.text(), /event: done/);
  assert.equal(seen[0].window, 131072);
  assert.equal((await post({ text: 'Salut', model: 'm', window: 3 })).status, 400);
  assert.equal((await post({ text: 'Salut', model: 'm', window: '131072' })).status, 400);
  app.harness.canStart = () => ({ ok: false, reason: 'Deux travaux tournent déjà : attends-en un.' });
  const refused = await post({ text: 'Salut', model: 'm' });
  assert.equal(refused.status, 409); assert.match((await refused.json()).error, /Deux travaux/);
  delete app.harness.canStart;
  // Without canStart, only the same conversation is refused.
  app.harness.active.set(s.id, new AbortController());
  assert.equal((await post({ text: 'Salut', model: 'm' })).status, 409);
  app.harness.active.clear();
  // An engine failure reaches the client as an event, not a broken stream.
  app.harness.run = async () => { throw new Error('Un travail est déjà en cours.'); };
  assert.match(await (await post({ text: 'Salut', model: 'm' })).text(), /event: error/);
});

test('rewind-to and revert call the engine and validate their input', async t => {
  const { app, call } = await boot(t);
  const s = app.store.create('chat');
  s.messages.push({ role: 'user', content: 'Un', at: 1 }, { role: 'assistant', content: 'Deux', at: 2 }, { role: 'user', content: 'x', synthetic: true, at: 3 });
  const calls = [];
  const url = id => `/api/sessions/${s.id}/${id}`;
  // An engine without these methods answers 501, not a crash.
  const real = [app.harness.rewindTo, app.harness.revertAll]; app.harness.rewindTo = undefined; app.harness.revertAll = undefined;
  assert.equal((await call('POST', url('rewind-to'), { index: 0 })).status, 501);
  assert.equal((await call('POST', url('revert'), {})).status, 501);
  assert.ok(real[0] && real[1]);
  app.harness.rewindTo = async (...a) => { calls.push(['rewind', a[1], a[2]]); };
  app.harness.revertAll = async (...a) => { calls.push(['revert', a[1]]); return { reverted: 2, skipped: 1 }; };
  assert.deepEqual((await call('POST', url('rewind-to'), { index: 0, revertFiles: true })).data, { text: 'Un', attachments: [], reverted: 0, skipped: 0 });
  assert.deepEqual(calls[0], ['rewind', 0, { revertFiles: true }]);
  for (const index of [1, 2, 9, -1, '0', 1.5]) assert.equal((await call('POST', url('rewind-to'), { index })).status, 400, `index ${index}`);
  assert.deepEqual((await call('POST', url('revert'), { fromIndex: 0 })).data, { reverted: 2, skipped: 1 });
  assert.deepEqual((await call('POST', url('revert'), {})).data, { reverted: 2, skipped: 1 });
  assert.equal((await call('POST', url('revert'), { fromIndex: 50 })).status, 400);
  app.harness.active.set(s.id, new AbortController());
  assert.equal((await call('POST', url('rewind-to'), { index: 0 })).status, 409);
  assert.equal((await call('POST', url('revert'), {})).status, 409);
});

test('changes lists modified files and the user turns', async t => {
  const { app, call } = await boot(t);
  const s = app.store.create('chat');
  s.messages.push({ role: 'user', content: 'Corrige a.js', at: 10 }, { role: 'assistant', content: 'ok', at: 11 });
  s.events.push({ type: 'tool_end', ok: true, callId: 'c1', path: 'a.js', undo: { path: 'a.js', created: false }, diff: { added: 3, removed: 1 }, at: 12 });
  const r = (await call('GET', `/api/sessions/${s.id}/changes`)).data;
  assert.deepEqual(r.files.map(f => [f.path, f.added, f.removed]), [['a.js', 3, 1]]);
  assert.deepEqual(r.turns.map(x => [x.index, x.text]), [[0, 'Corrige a.js']]);
});

test('jobs: list, read without consuming, stop', async t => {
  const { app, call } = await boot(t);
  const kids = [];
  app.harness.jobs.spawn = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.exitCode = 0; kids.push(c); return c; };
  const s = app.store.create('chat');
  const id = app.harness.jobs.start('npm run dev', { cwd: '.', session: s.id });
  kids[0].stdout.emit('data', Buffer.from('prêt sur 3000\n'));
  const list = (await call('GET', '/api/jobs')).data;
  assert.deepEqual([list[0].id, list[0].command, list[0].session, list[0].running], [id, 'npm run dev', s.id, true]);
  assert.equal((await call('GET', `/api/jobs/${id}`)).data.output, 'prêt sur 3000\n');
  assert.equal(app.harness.jobs.read(id).output, 'prêt sur 3000\n', 'the model still reads the output');
  assert.equal((await call('GET', '/api/jobs/job999')).status, 404);
  assert.equal((await call('GET', '/api/jobs/..%2Fx')).status, 404);
  assert.equal((await call('POST', `/api/jobs/${id}/stop`, {})).data.stopped, true);
  assert.equal((await call('POST', `/api/jobs/${id}/stop`, {}, { 'Content-Type': 'application/json' })).status, 403);
});

test('files-index: search, 12 results, cache of 10 s, private and outside folders refused', async t => {
  const priv = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-priv-'));
  t.after(() => fs.rm(priv, { recursive: true, force: true }));
  const { project, call, root } = await boot(t, { config: { privateFolders: [priv] } });
  await fs.mkdir(path.join(project, 'src'), { recursive: true });
  for (let i = 0; i < 30; i++) await fs.writeFile(path.join(project, 'src', `module${i}.js`), 'x');
  await fs.writeFile(path.join(project, 'README.md'), 'x');
  const q = encodeURIComponent(project);
  const all = (await call('GET', `/api/files-index?folder=${q}&q=module`)).data;
  assert.equal(all.length, 12); assert.ok(all.every(f => f.path.startsWith('src/module')));
  assert.equal((await call('GET', `/api/files-index?folder=${q}&q=readme`)).data[0].path, 'README.md');
  await fs.writeFile(path.join(project, 'nouveau.txt'), 'x');
  assert.equal((await call('GET', `/api/files-index?folder=${q}&q=nouveau`)).data.length, 0, 'cached for 10 s');
  assert.match((await call('GET', `/api/files-index?folder=${encodeURIComponent(priv)}`)).data.error, /privées/);
  assert.equal((await call('GET', `/api/files-index?folder=${encodeURIComponent(path.join(root, 'd'))}`)).status, 400, 'data dir is private');
  assert.equal((await call('GET', '/api/files-index?folder=relatif')).status, 400);
  assert.equal((await call('GET', '/api/files-index?session=00000000-0000-0000-0000-000000000000')).status, 404);
  assert.equal((await call('GET', '/api/files-index?session=abc')).status, 404);
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  assert.equal((await call('GET', `/api/files-index?session=${chat.id}`)).status, 400);
  const work = (await call('POST', '/api/sessions', { mode: 'work', folder: project })).data;
  assert.ok((await call('GET', `/api/files-index?session=${work.id}&q=readme`)).data.length === 1);
});

test('note: appended to AGENTS.md of the project, confined, validated', async t => {
  const { project, call } = await boot(t);
  const r = await call('POST', '/api/note', { folder: project, text: '# Toujours lancer les tests' });
  assert.equal(r.data.added, true); assert.equal(r.data.path, 'AGENTS.md');
  assert.match(await fs.readFile(path.join(project, 'AGENTS.md'), 'utf8'), /- Toujours lancer les tests/);
  assert.equal((await call('POST', '/api/note', { folder: project, text: 'Toujours lancer les tests' })).data.added, false);
  assert.equal((await call('POST', '/api/note', { folder: project, text: '   ' })).status, 400);
  assert.equal((await call('POST', '/api/note', { folder: project, text: 'x'.repeat(600) })).status, 400);
  assert.equal((await call('POST', '/api/note', { folder: 'C:\\', text: 'x' })).status, 400);
  const chat = (await call('POST', '/api/sessions', { mode: 'chat' })).data;
  assert.equal((await call('POST', '/api/note', { session: chat.id, text: 'x' })).status, 400);
  const work = (await call('POST', '/api/sessions', { mode: 'work', folder: project })).data;
  assert.equal((await call('POST', '/api/note', { session: work.id, text: 'Autre note' })).data.added, true);
  // A link planted in place of AGENTS.md must not carry the note outside the project.
  const outside = path.join(path.dirname(project), 'dehors.md'); await fs.writeFile(outside, 'secret');
  const proj2 = path.join(path.dirname(project), 'p2'); await fs.mkdir(proj2);
  try { await fs.symlink(outside, path.join(proj2, 'AGENTS.md')); } catch { return; }
  assert.equal((await call('POST', '/api/note', { folder: proj2, text: 'piège' })).status, 400);
  assert.equal(await fs.readFile(outside, 'utf8'), 'secret');
});

test('open: stays inside the project, validates kind and path, reports opener failures', async t => {
  const opened = [];
  let fail = false;
  const { project, call } = await boot(t, { opener: async (kind, target) => { opened.push([kind, target]); return fail ? { ok: false, error: new Error('pas de programme\nsuite') } : { ok: true }; } });
  await fs.mkdir(path.join(project, 'src')); await fs.writeFile(path.join(project, 'src', 'a.js'), 'x');
  assert.deepEqual((await call('POST', '/api/open', { kind: 'folder', folder: project })).data, { ok: true });
  assert.equal(opened[0][0], 'folder'); assert.equal(path.resolve(opened[0][1]).toLowerCase(), path.resolve(project).toLowerCase());
  await call('POST', '/api/open', { kind: 'file', folder: project, path: 'src/a.js', line: 4 });
  assert.deepEqual([opened[1][0], opened[1][1].line, path.basename(opened[1][1].path)], ['file', 4, 'a.js']);
  await call('POST', '/api/open', { kind: 'reveal', folder: project, path: 'src' });
  assert.equal(opened[2][0], 'reveal');
  const n = opened.length;
  for (const p of ['../x', '..\\x', 'C:\\Windows', '/etc/passwd', 'src/../../x', 'a\0b', 'src/a.js:stream']) {
    const r = await call('POST', '/api/open', { kind: 'file', folder: project, path: p });
    assert.ok(r.status >= 400, `path ${JSON.stringify(p)} refused`);
  }
  assert.equal((await call('POST', '/api/open', { kind: 'file', folder: project, path: 'absent.js' })).status, 404);
  assert.equal((await call('POST', '/api/open', { kind: 'file', folder: project, path: 'src' })).status, 400);
  assert.equal((await call('POST', '/api/open', { kind: 'folder', folder: project, path: 'src/a.js' })).status, 400);
  assert.equal((await call('POST', '/api/open', { kind: 'file', folder: project })).status, 400);
  assert.equal((await call('POST', '/api/open', { kind: 'exec', folder: project, path: 'src/a.js' })).status, 400);
  assert.equal((await call('POST', '/api/open', { kind: 'folder', folder: project, path: 5 })).status, 400);
  assert.equal(opened.length, n, 'nothing refused reached the opener');
  fail = true;
  const f = (await call('POST', '/api/open', { kind: 'folder', folder: project })).data;
  assert.equal(f.ok, false); assert.match(f.error, /Impossible d’ouvrir : pas de programme$/);
});

test('open on Windows: code is started through cmd without letting metacharacters through', () => {
  const calls = [];
  const spawnImpl = (file, args) => { calls.push([file, args]); return {}; };
  const win = openSpawner(spawnImpl, 'win32');
  win('code', ['C:\\p\\a b.js']);
  assert.deepEqual(calls.at(-1), ['cmd.exe', ['/d', '/c', 'code', 'C:\\p\\a b.js']]);
  win('code', ['--goto', 'C:\\p\\a&calc.js:12']);
  assert.deepEqual(calls.at(-1), ['notepad.exe', ['C:\\p\\a&calc.js']]);
  win('explorer.exe', ['C:\\p']);
  assert.deepEqual(calls.at(-1), ['explorer.exe', ['C:\\p']]);
  openSpawner(spawnImpl, 'linux')('code', ['x.js']);
  assert.deepEqual(calls.at(-1), ['code', ['x.js']]);
});

test('commands: built-ins by mode, then the project’s own', async t => {
  const { project, call } = await boot(t);
  await fs.mkdir(path.join(project, '.claude', 'commands'), { recursive: true });
  await fs.writeFile(path.join(project, '.claude', 'commands', 'revue.md'), 'Relis.');
  await fs.writeFile(path.join(project, '.claude', 'commands', 'plan.md'), 'Collision avec une commande intégrée.');
  const work = (await call('GET', `/api/commands?folder=${encodeURIComponent(project)}`)).data;
  assert.ok(work.some(c => c.name === 'init' && c.builtin && c.kind === 'prompt'));
  assert.deepEqual(work.filter(c => !c.builtin).map(c => c.name), ['revue']);
  assert.equal(work.filter(c => c.name === 'plan').length, 1);
  const chat = (await call('GET', '/api/commands?mode=chat')).data;
  assert.ok(chat.some(c => c.name === 'compact')); assert.ok(!chat.some(c => c.name === 'init' || c.name === 'diff'));
  assert.equal((await call('GET', '/api/commands?mode=zzz')).status, 400);
  assert.equal((await call('GET', '/api/commands?session=nope')).status, 404);
});

test('git/diff: not a repository gives an empty answer; private folders are refused', async t => {
  const plain = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-nogit-'));
  t.after(() => fs.rm(plain, { recursive: true, force: true }));
  const { call } = await boot(t);
  assert.deepEqual((await call('GET', `/api/git/diff?folder=${encodeURIComponent(plain)}`)).data, { git: false, diff: '' });
  assert.equal((await call('GET', '/api/git/diff?folder=relatif')).status, 400);
});

test('config: hooks are read tolerantly and parallel is no longer a profile key', async t => {
  assert.deepEqual(cleanHooks({ PreToolUse: [{ match: 'run_command', command: 'echo a' }, { command: '' }, 5, { command: 'x', match: 7 }], Inconnu: [{ command: 'y' }], Stop: 'non' }),
    { PreToolUse: [{ command: 'echo a', match: 'run_command' }] });
  assert.deepEqual(cleanHooks('texte'), {}); assert.deepEqual(cleanHooks(null), {});
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-cfg-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'p.json');
  await fs.writeFile(file, '\ufeff' + JSON.stringify({ parallel: 3, hooks: { Stop: [{ command: 'echo fin' }, { nope: true }] } }));
  const config = loadConfig(root, { ATELIER_CONFIG: file });
  assert.deepEqual(config.hooks, { Stop: [{ command: 'echo fin' }] }); assert.equal('parallel' in config, false);
  assert.deepEqual(loadConfig(root, {}).hooks, {});
});

test('the existing profile of the suite still loads', async () => {
  const config = loadConfig(path.resolve('.'), {});
  assert.equal(typeof config.hooks, 'object'); assert.ok(Array.isArray(config.privateFolders));
});

test('lock: a dead server whose number went to another program does not block the restart', async t => {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-lock-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const dataDir = path.join(root, 'd'); await fs.mkdir(dataDir, { recursive: true });
  const lockFile = path.join(dataDir, 'server.lock');
  // A living pid (this test), written four hours ago: only its start time tells whether it wrote the lock.
  const writeLock = async () => { await fs.writeFile(lockFile, JSON.stringify({ pid: process.pid, id: 'ancien' })); const old = new Date(Date.now() - 4 * 3600_000); await fs.utimes(lockFile, old, old); };
  const boot = processStart => createApp({ root, connections: conn, dataDir, workspaceDir: path.join(root, 'w'), config: { ...loadConfig(root, {}), privateFolders: [] }, processStart });
  await writeLock();
  await assert.rejects(boot(async () => Date.now() - 5 * 3600_000), /utilise déjà ces données/, 'born before the lock: it may be the server');
  await assert.rejects(boot(async () => null), /utilise déjà ces données/, 'unknown start time: the lock stays');
  const app = await boot(async () => Date.now());
  assert.equal(JSON.parse(await fs.readFile(lockFile, 'utf8')).pid, process.pid);
  assert.notEqual(JSON.parse(await fs.readFile(lockFile, 'utf8')).id, 'ancien', 'born after the lock: the lock is taken over');
  app.server.close(); await app.release();
});

test('processStartTime reads the system answer and gives null when it cannot', async () => {
  const { processStartTime } = await import('../src/system.mjs');
  const exec = out => (cmd, args, opts, cb) => cb(out instanceof Error ? out : null, out instanceof Error ? '' : out);
  assert.equal(await processStartTime(42, { exec: exec('2026-11-14T11:06:23.0000000Z\r\n'), platform: 'win32' }), Date.parse('2026-11-14T11:06:23Z'));
  assert.equal(await processStartTime(42, { exec: exec('Sat Nov 14 12:06:23 2026\n'), platform: 'linux' }), new Date(2026, 10, 14, 12, 6, 23).getTime());
  assert.equal(await processStartTime(42, { exec: exec(new Error('Accès refusé')), platform: 'win32' }), null);
  assert.equal(await processStartTime(0), null);
  const mine = await processStartTime(process.pid);
  assert.ok(mine === null || Math.abs(mine - (Date.now() - process.uptime() * 1000)) < 5000, 'the real system agrees with this process uptime');
});

test('défis : depuis le téléphone, on regarde ou on arrête, on ne lance pas (commandes sans accord)', async t => {
  const { app, project, url, H, call } = await boot(t, { config: { remote: { hosts: ['pc.test.ts.net'] } } });
  const fromPhone = (method, route, body) => new Promise((resolve, reject) => {
    const req = http.request(url + route, { method, headers: { ...H, Host: 'pc.test.ts.net' } }, res => { let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => resolve({ status: res.statusCode, text: raw })); });
    req.on('error', reject); req.end(JSON.stringify(body));
  });
  const s = app.store.create('work', project); app.store.save();
  for (const text of ['/defi fais passer les tests juge: npm test', '/goal plus vite', '/defi reprends']) {
    const run = await fromPhone('POST', `/api/sessions/${s.id}/run`, { text });
    assert.equal(run.status, 403, text); assert.match(run.text, /depuis ce PC/);
    assert.equal((await fromPhone('POST', `/api/sessions/${s.id}/steer`, { text })).status, 403, `${text} (file d’attente)`);
  }
  assert.equal((await fromPhone('POST', '/api/challenges', { goal: 'x', check: 'npm test', folder: project })).status, 403);
  // From this PC the same route creates it; the phone may still pause it.
  const made = await call('POST', '/api/challenges', { goal: 'Tests verts', check: 'npm test', folder: project });
  assert.equal(made.status, 201);
  const paused = await fromPhone('PATCH', `/api/challenges/${made.data.id}`, { action: 'pause' });
  assert.equal(paused.status, 200); assert.equal(JSON.parse(paused.text).state, 'paused');
  assert.equal((await fromPhone('PATCH', `/api/challenges/${made.data.id}`, { action: 'resume' })).status, 403);
});
