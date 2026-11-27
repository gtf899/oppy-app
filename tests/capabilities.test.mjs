import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness, compact } from '../src/harness.mjs';
import { checkFolder, runCommand, webFetch } from '../src/system.mjs';
import { lineDiff } from '../src/diff.mjs';
import { createApp } from '../server.mjs';
import { DEFAULTS } from '../src/config.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-cap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  return { root, store, workspace };
}

test('HTTP capabilities show global and per-mode restrictions, including disabled MCP definitions', async t => {
  const { root } = await fixture(t);
  const config = structuredClone(DEFAULTS);
  config.mcpServers = { stopped: { command: 'node', enabled: false, modes: ['chat', 'work'] } };
  const app = await createApp({ config, dataDir: path.join(root, 'app-data'), workspaceDir: path.join(root, 'app-work') });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); await app.release(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  app.customization.patchTool('web_fetch', { modes: ['work'] });
  const caps = await (await fetch(base + '/api/capabilities')).json();
  const chat = caps.chat.builtin.find(t => t.name === 'web_fetch');
  const work = caps.work.builtin.find(t => t.name === 'web_fetch');
  assert.equal(chat.on, false); assert.match(chat.blocked, /Personnaliser/);
  assert.equal(work.on, true); assert.equal(work.blocked, null);
  const stopped = caps.chat.mcp.find(s => s.name === 'stopped');
  assert.equal(stopped.on, false); assert.match(stopped.blocked, /désactivé/);
  app.customization.patchTool('web_fetch', { enabled: false });
  const next = await (await fetch(base + '/api/capabilities')).json();
  assert.equal(next.work.builtin.find(t => t.name === 'web_fetch').on, false);
});
function stream(chunks) {
  const frames = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } });
}
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
// Scripted model: each step returns the next response; the last one repeats.
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(b); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });

test('project tools: find, search, exact edit; diff shown to the user, kept out of the model context', async t => {
  const { root, store } = await fixture(t);
  const project = path.join(root, 'projet'); await fs.mkdir(path.join(project, 'src'), { recursive: true }); await fs.mkdir(path.join(project, 'node_modules'));
  await fs.writeFile(path.join(project, 'src', 'app.js'), 'const a = 1;\nconsole.log("bonjour");\nconst b = 2;\n');
  await fs.writeFile(path.join(project, 'node_modules', 'x.js'), 'console.log("bonjour");');
  const ws = await new Workspace(project, { versionsDir: path.join(root, 'data', 'versions', 'p') }).initialize();
  assert.deepEqual((await ws.find('*.js')).files, ['src/app.js']);
  const found = await ws.search('bonjour'); assert.equal(found.matches.length, 1); assert.equal(found.matches[0].line, 2);
  await assert.rejects(ws.edit('src/app.js', 'const', 'let'), /2 fois/);
  await assert.rejects(ws.edit('src/app.js', 'absent', 'x'), /introuvable/);
  const r = await ws.edit('src/app.js', 'console.log("bonjour");', 'console.log("salut");');
  assert.equal(r.diff.added, 1); assert.equal(r.diff.removed, 1);
  assert.match(await fs.readFile(path.join(project, 'src', 'app.js'), 'utf8'), /salut/);
  // Replaced versions go to OPPY's data, never into the project.
  assert.equal((await fs.readdir(path.join(root, 'data', 'versions', 'p'))).length, 1);
  assert.equal((await fs.readdir(project)).some(n => n.startsWith('.atelier')), false);

  const s = store.create('work', project);
  const m = script(call('edit_file', { path: 'src/app.js', old_text: 'const b = 2;', new_text: 'const b = 3;' }), content('Modifié.'));
  const h = new Harness({ store, workspace: ws, dataDir: path.join(root, 'data'), connections: connections(m.complete) });
  await h.run(s, { text: 'Change b.', model: 'local' });
  assert.equal(s.status, 'done');
  const end = s.events.find(e => e.type === 'tool_end'); assert.equal(end.ok, true); assert.match(end.diff.text, /\+const b = 3;/);
  assert.doesNotMatch(s.messages.find(x => x.role === 'tool').content, /@@/);
  assert.match(m.seen[0].messages[0].content, /projet/);
});

test('commands wait for approval: deny, always for the conversation, then no more asking', async t => {
  const { store, workspace } = await fixture(t); const runs = [];
  const system = { runCommand: async (command, o) => { runs.push({ command, cwd: o.cwd }); return { command, exit_code: 0, output: 'ok' }; } };
  const s = store.create('work');
  const m = script(call('run_command', { command: 'echo un' }, 'a'), call('run_command', { command: 'echo deux' }, 'b'), call('run_command', { command: 'echo trois' }, 'c'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), system });
  const decisions = { a: 'deny', b: 'always' };
  await h.run(s, { text: 'Lance.', model: 'local' }, (type, data) => {
    if (type === 'approval') setTimeout(() => assert.equal(h.approve(s.id, data.callId, decisions[data.callId] || 'allow'), true), 5);
  });
  assert.equal(s.status, 'done');
  assert.deepEqual(runs.map(r => r.command), ['echo deux', 'echo trois']);
  assert.equal(runs[0].cwd, workspace.root);
  assert.equal(s.events.filter(e => e.type === 'approval').length, 2, 'always skips the third approval');
  assert.match(s.messages.find(x => x.tool_call_id === 'a').content, /refusé/);
  assert.equal(s.autoApprove, true);
});

test('a pending approval is denied when the run is cancelled', async t => {
  const { store, workspace } = await fixture(t); let ran = false;
  const s = store.create('work');
  const h = new Harness({ store, workspace, connections: connections(script(call('run_command', { command: 'echo x' })).complete), system: { runCommand: async () => { ran = true; return {}; } } });
  await h.run(s, { text: 'Lance.', model: 'local' }, type => { if (type === 'approval') setTimeout(() => h.cancel(s.id), 5); });
  assert.equal(ran, false); assert.equal(s.status, 'interrupted'); assert.equal(h.approvals.size, 0);
});

test('real shell command: UTF-8 output, exit code, timeout kills it', async t => {
  const { root } = await fixture(t);
  const ok = await runCommand(process.platform === 'win32' ? 'Write-Output "été ✓"; exit 3' : 'echo "été ✓"; exit 3', { cwd: root });
  assert.equal(ok.exit_code, 3); assert.match(ok.output, /été ✓/);
  const slow = await runCommand(process.platform === 'win32' ? 'Start-Sleep -Seconds 20' : 'sleep 20', { cwd: root, timeoutMs: 1500 });
  assert.match(slow.stopped, /Délai/); assert.ok(slow.seconds < 15);
});

test('project folders: private data, system folders and drive roots are refused', async t => {
  const { root } = await fixture(t);
  const privateDir = path.join(root, 'prive'); await fs.mkdir(path.join(privateDir, 'x'), { recursive: true });
  const project = path.join(root, 'projet-ok'); await fs.mkdir(project);
  const rules = { privateFolders: [privateDir] };
  assert.equal(checkFolder(project, rules).toLowerCase(), (await fs.realpath(project)).toLowerCase());
  assert.throws(() => checkFolder(path.join(privateDir, 'x'), rules), /privées/);
  assert.throws(() => checkFolder(root, rules), /privées/, 'a parent of a private folder would expose it');
  assert.throws(() => checkFolder(path.parse(root).root, rules), /racine/);
  assert.throws(() => checkFolder(path.join(root, 'absent'), rules), /existe pas/);
  assert.throws(() => checkFolder('relatif', rules), /absolu/);
});

test('web_fetch refuses local and private addresses, the suite services included', async () => {
  const never = async () => { throw new Error('must not fetch'); };
  for (const url of ['http://127.0.0.1:8081/', 'http://localhost:4318/', 'http://[::1]/', 'http://192.168.1.2/', 'file:///C:/x', 'http://user:pw@example.com/'])
    await assert.rejects(webFetch(url, { fetchImpl: never }));
  await assert.rejects(webFetch('http://rebind.example/', { fetchImpl: never, lookup: async () => [{ address: '10.0.0.5' }] }), /privées/);
  const page = await webFetch('https://example.com/', { lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: async () => new Response('<html><title>Ex</title><script>x()</script><p>Bonjour &amp; bienvenue</p></html>', { headers: { 'content-type': 'text/html' } }) });
  assert.equal(page.title, 'Ex'); assert.match(page.content, /Bonjour & bienvenue/); assert.doesNotMatch(page.content, /x\(\)/);
});

test('context compaction drops old tool outputs first and keeps recent ones', () => {
  const big = 'x'.repeat(5000);
  const messages = [{ role: 'system', content: 's' }, ...Array.from({ length: 20 }, (_, i) => ({ role: 'tool', tool_call_id: String(i), content: big }))];
  const r = compact(messages, 60_000, 8);
  assert.equal(r.fits, true); assert.ok(r.removed > 0);
  assert.match(r.messages[1].content, /retiré/); assert.equal(r.messages.at(-1).content, big);
  assert.equal(compact([{ role: 'user', content: big }], 100).fits, false);
});

test('line diff marks added and removed lines with context', () => {
  const d = lineDiff('a\nb\nc\nd', 'a\nb\nC\nd');
  assert.equal(d.added, 1); assert.equal(d.removed, 1); assert.match(d.text, /-c\n\+C/);
  assert.equal(lineDiff('same', 'same').text, '');
});

test('HTTP: work session in a project folder, approval route, files of that folder', async t => {
  const { root } = await fixture(t);
  const project = path.join(root, 'http-projet'); await fs.mkdir(project); await fs.writeFile(path.join(project, 'lisez-moi.md'), '# Projet');
  const m = script(call('run_command', { command: 'echo test' }), content('Fini.'));
  const app = await createApp({ root: path.resolve('..', 'atelier'), dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), connections: connections(m.complete) });
  app.harness.system.runCommand = async c => ({ command: c, exit_code: 0, output: 'test' });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'Content-Type': 'application/json', 'X-Atelier-Token': token };
  assert.equal((await fetch(base + '/api/sessions', { method: 'POST', headers, body: JSON.stringify({ mode: 'work', folder: path.parse(root).root }) })).status, 400);
  const s = await (await fetch(base + '/api/sessions', { method: 'POST', headers, body: JSON.stringify({ mode: 'work', folder: project }) })).json();
  assert.equal(s.folder.toLowerCase(), (await fs.realpath(project)).toLowerCase());
  const files = await (await fetch(base + `/api/files?session=${s.id}`)).json(); assert.deepEqual(files.map(f => f.name), ['lisez-moi.md']);
  assert.deepEqual((await (await fetch(base + '/api/folders')).json()).recent, [s.folder]);
  const response = await fetch(base + `/api/sessions/${s.id}/run`, { method: 'POST', headers, body: '{"text":"Teste","model":"m"}' });
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let text = ''; let approved = null;
  while (true) {
    const { done, value } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true });
    const ask = /event: approval\ndata: (.+)/.exec(text);
    if (ask && !approved) {
      approved = JSON.parse(ask[1]).callId;
      const r = await (await fetch(base + `/api/sessions/${s.id}/approve`, { method: 'POST', headers, body: JSON.stringify({ callId: approved, decision: 'allow' }) })).json();
      assert.equal(r.ok, true);
    }
  }
  assert.match(text, /event: done/);
  assert.equal((await fetch(base + `/api/sessions/${s.id}`, { method: 'PATCH', headers, body: JSON.stringify({ folder: null }) })).status, 200);
});
