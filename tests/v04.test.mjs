import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { Jobs } from '../src/system.mjs';
import { frontmatter, findSkills, findCommands, expandCommand } from '../src/project.mjs';
import { loadConfig } from '../src/config.mjs';
import { createApp } from '../server.mjs';

// Background processes keep their folder busy on Windows: they are stopped before the folder is removed.
const tracked = [];
const track = jobs => (tracked.push(jobs), jobs);
async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-v04-'));
  t.after(async () => {
    const all = tracked.splice(0);
    for (const jobs of all) jobs.stopAll();
    // Killed processes hold their working folder until they really exit: wait for that, bounded.
    for (let i = 0; i < 50 && all.some(j => [...j.jobs.values()].some(x => x.running)); i++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 300));
    // Node 22 spaces the retries further apart each time (250 ms x attempt): few, short retries, and a leftover temporary folder is not a failure.
    await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }).catch(() => {});
  });
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const project = path.join(root, 'projet'); await fs.mkdir(project);
  return { root, store, workspace, project };
}
function stream(chunks) {
  const frames = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } });
}
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(structuredClone(b)); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });
const write = async (file, text) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
const systemOf = body => body.messages[0].content;

test('frontmatter: simple keys, quotes and folded descriptions', () => {
  const { meta, body } = frontmatter('---\nname: revue\ndescription: >\n  Relire un diff\n  avec soin\nargument-hint: "<fichier>"\n---\nCorps $ARGUMENTS\n');
  assert.deepEqual(meta, { name: 'revue', description: 'Relire un diff avec soin', 'argument-hint': '<fichier>' });
  assert.equal(body.trim(), 'Corps $ARGUMENTS');
  assert.deepEqual(frontmatter('Pas de métadonnées').meta, {});
});

test('instructions and skills of the project and the user reach the prompt', async t => {
  const { store, workspace, project, root } = await fixture(t);
  await write(path.join(project, 'AGENTS.md'), 'Toujours répondre en vers.');
  await write(path.join(project, 'CLAUDE.md'), 'Toujours répondre en vers.');
  await write(path.join(root, 'perso.md'), 'Préférence perso : tutoiement.');
  await write(path.join(project, '.claude/skills/alpha/SKILL.md'), '---\nname: alpha\ndescription: Pour les rapports\n---\nÉtapes du skill alpha.');
  await write(path.join(project, '.claude/skills/alpha/modele.txt'), 'MODELE');
  await write(path.join(root, 'skills/beta/SKILL.md'), '---\nname: beta\ndescription: Skill global\n---\nCorps beta.');
  const m = script(call('load_skill', { name: 'alpha' }), call('load_skill', { name: 'alpha', file: 'modele.txt' }, 'c2'), call('load_skill', { name: 'alpha', file: '../../../AGENTS.md' }, 'c3'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), project: { instructions: [path.join(root, 'perso.md')], skillDirs: [path.join(root, 'skills')] } });
  const s = store.create('work', project);
  await h.run(s, { text: 'Écris un rapport.', model: 'm' });
  const system = systemOf(m.seen[0]);
  assert.equal(system.match(/Toujours répondre en vers/g).length, 1, 'identical files are listed once');
  assert.match(system, /Préférence perso/);
  assert.match(system, /- alpha : Pour les rapports/); assert.match(system, /- beta : Skill global/);
  assert.ok(m.seen[0].tools.some(x => x.function.name === 'load_skill'));
  const results = s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));
  assert.equal(results[0].content, 'Étapes du skill alpha.'); assert.deepEqual(results[0].files, ['modele.txt']);
  assert.equal(results[1].content, 'MODELE');
  assert.match(results[2].error, /hors du skill/);
  // A conversation without skills of its own still has the ones shipped with OPPY, and none of the project's.
  const bare = store.create('work'); const n = script(content('ok'));
  await new Harness({ store, workspace, connections: connections(n.complete) }).run(bare, { text: 'Salut', model: 'm' });
  assert.equal(n.seen[0].tools.some(x => x.function.name === 'load_skill'), true);
  assert.match(systemOf(n.seen[0]), /- developpeur-expert :/); assert.match(systemOf(n.seen[0]), /- jeu-web :/);
  assert.doesNotMatch(systemOf(n.seen[0]), /- alpha :|- beta :/);
});

test('slash commands: a command file expands, the user still sees what they typed', async t => {
  const { store, workspace, project } = await fixture(t);
  await write(path.join(project, '.claude/commands/revue.md'), '---\ndescription: Relire un fichier\n---\nRelis le fichier $1 et résume : $ARGUMENTS');
  await write(path.join(project, '.claude/commands/doc/api.md'), 'Documente l’API.');
  const m = script(content('Relu.'), content('Encore.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', project);
  assert.deepEqual(h.commandsFor(s).map(c => c.name).sort(), ['doc:api', 'revue']);
  await h.run(s, { text: '/revue src/app.py les risques', model: 'm' });
  assert.equal(m.seen[0].messages.at(-1).content, 'Relis le fichier src/app.py et résume : src/app.py les risques');
  assert.equal(s.messages[0].shown, '/revue src/app.py les risques'); assert.equal(s.title, '/revue src/app.py les risques');
  assert.equal(m.seen[0].messages.at(-1).shown, undefined);
  assert.equal(h.rewind(s).text, '/revue src/app.py les risques');
  await h.run(s, { text: '/inconnue tel quel', model: 'm' });
  assert.equal(m.seen[1].messages.at(-1).content, '/inconnue tel quel');
  assert.equal(expandCommand({ body: 'Fais ceci.' }, 'vite'), 'Fais ceci.\n\nvite');
});

test('sub-agent: explores with its own context, read-only, and returns only its report', async t => {
  const { store, workspace, project } = await fixture(t);
  await write(path.join(project, 'src/a.py'), 'def f():\n    return 42\n');
  const m = script(call('delegate_task', { task: 'Où est f ?' }), call('search_text', { query: 'def f' }, 's1'), content('f est dans src/a.py ligne 1.'), content('Voilà.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', project); const events = [];
  s.autoApprove = true;
  await h.run(s, { text: 'Trouve f.', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done');
  const sub = m.seen[1];
  assert.equal(sub.messages.length, 2, 'the sub-agent starts from the task alone');
  assert.match(sub.messages[1].content, /Où est f/);
  const names = sub.tools.map(x => x.function.name);
  assert.ok(names.includes('read_file')); for (const banned of ['write_file', 'edit_file', 'run_command', 'delegate_task', 'start_background']) assert.ok(!names.includes(banned), banned);
  const tool = JSON.parse(s.messages.find(x => x.role === 'tool').content);
  assert.match(tool.report, /src\/a.py ligne 1/);
  assert.ok(!s.messages.some(x => x.role === 'tool' && /def f/.test(x.content)), 'the sub-agent’s reads stay out of the main conversation');
  assert.ok(events.some(e => e.type === 'subagent' && /search_text/.test(e.text)));
  // It cannot be talked into using a tool it was not given.
  const m2 = script(call('delegate_task', { task: 'Écris' }), call('write_file', { path: 'x.txt', content: 'x' }, 's1'), content('Impossible.'), content('Ok.'));
  const s2 = store.create('work', project);
  await new Harness({ store, workspace, connections: connections(m2.complete) }).run(s2, { text: 'Essaie', model: 'm' });
  await assert.rejects(fs.access(path.join(project, 'x.txt')));
});

test('background processes: start, read what is new, stop; refused without approval; one owner', async t => {
  const { store, workspace, project } = await fixture(t);
  const command = process.platform === 'win32' ? 'node -e "console.log(\'pret\'); setInterval(() => {}, 1000)"' : 'node -e "console.log(\'pret\'); setInterval(() => {}, 1000)"';
  const jobs = track(new Jobs());
  // A busy Windows runner may need more than the initial 1.5 s to start PowerShell.
  // Wait for real output before the next read, without assuming which read receives it.
  const readWhenReady = async () => {
    const deadline = Date.now() + 15000;
    while (!jobs.get('job1').output.includes('pret') && jobs.get('job1').running && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
    return call('read_background', { id: 'job1' }, 'c2')();
  };
  const m = script(call('start_background', { command }), readWhenReady, call('read_background', { id: 'job1' }, 'c3'), call('stop_background', { id: 'job1' }, 'c4'), call('read_background', { id: 'job1' }, 'c5'), content('Fait.'));
  const h = new Harness({ store, workspace, jobs, connections: connections(m.complete) });
  const s = store.create('work', project); s.autoApprove = true;
  await h.run(s, { text: 'Lance le serveur', model: 'm' });
  const results = s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));
  assert.equal(results[0].id, 'job1'); assert.match(results[0].output + results[1].output, /pret/); assert.equal(results[0].running, true);
  assert.equal(results[2].output, '', 'already-read output is not repeated');
  assert.equal(results[3].stopped, true);
  for (let i = 0; i < 40 && jobs.get('job1').running; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(jobs.get('job1').running, false);
  // Without approval nothing starts.
  const fresh = track(new Jobs());
  const m2 = script(call('start_background', { command }), content('Refusé.'));
  const h2 = new Harness({ store, workspace, jobs: fresh, connections: connections(m2.complete) });
  const s2 = store.create('work', project);
  const run = h2.run(s2, { text: 'Lance', model: 'm' }, (type, d) => { if (type === 'approval') h2.approve(s2.id, d.callId, 'deny'); });
  await run; assert.deepEqual(fresh.list(), []);
  // Another conversation cannot read or stop it.
  const id = fresh.start(command, { cwd: project, session: 'autre' });
  const m3 = script(call('read_background', { id }), content('Non.')); const s3 = store.create('work', project);
  await new Harness({ store, workspace, jobs: fresh, connections: connections(m3.complete) }).run(s3, { text: 'Lis', model: 'm' });
  assert.match(JSON.parse(s3.messages.find(x => x.role === 'tool').content).error, /autre conversation/);
  assert.throws(() => { const j = track(new Jobs({ max: 1 })); j.start(command, { cwd: project }); j.start(command, { cwd: project }); }, /au plus/);
});

test('long conversations: the oldest part is summarised for the model, the history stays whole', async t => {
  const { store, workspace } = await fixture(t);
  const s = store.create('chat'); const big = 'x'.repeat(15_000);
  for (let i = 0; i < 20; i++) s.messages.push({ role: 'user', content: `Question ${i} ${big}`, at: 1 }, { role: 'assistant', content: `Réponse ${i} ${big}`, at: 1 });
  const m = script(content('RÉSUMÉ : objectif A, fichier a.py modifié.'), content('Suite.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const events = [];
  await h.run(s, { text: 'Et ensuite ?', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done');
  assert.match(m.seen[0].messages[0].content, /résumes un travail/);
  assert.match(m.seen[0].messages[1].content, /Question 0/);
  assert.equal(m.seen[0].tools, undefined, 'the summary call offers no tools');
  const asked = m.seen[1].messages;
  assert.match(asked[1].content, /Résumé de la conversation/); assert.match(asked[1].content, /fichier a\.py modifié/);
  assert.ok(asked.length < 15 && !asked.some(x => /Question 0 /.test(x.content)));
  assert.equal(s.messages.length, 42, 'stored messages are all still there');
  assert.ok(events.some(e => e.type === 'compact' && /résumée/.test(e.text)));
  // Rewinding below the summary drops it instead of leaving the model with a stale one.
  while (s.messages.length > s.summary.upto - 2) s.messages.pop();
  assert.equal(h.view(s), s.messages); assert.equal(s.summary, undefined);
});

test('/compact summarises on demand, and says so when there is nothing to summarise', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(content('Résumé manuel.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('chat'); const events = [];
  s.messages.push({ role: 'user', content: 'Salut', at: 1 }, { role: 'assistant', content: 'Bonjour', at: 1 });
  await h.run(s, { text: '/compact', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.ok(events.some(e => e.type === 'notice' && /Rien à résumer/.test(e.text)));
  assert.equal(m.seen.length, 0); assert.equal(s.messages.length, 2, '/compact itself is not a message');
  for (let i = 0; i < 12; i++) s.messages.push({ role: 'user', content: `q${i}`, at: 1 }, { role: 'assistant', content: `r${i}`, at: 1 });
  await h.run(s, { text: '/compact', model: 'm' });
  assert.equal(s.summary.text, 'Résumé manuel.'); assert.equal(s.summary.upto, s.messages.length - 10);
});

test('profile: ~ and relative paths of instructions, skills and commands', async t => {
  const { root } = await fixture(t);
  await write(path.join(root, 'cfg', 'p.json'), JSON.stringify({ instructions: ['~/x/CLAUDE.md', 'a.md'], skillDirs: ['sk'], commandDirs: ['cm'] }));
  const config = loadConfig(root, { ATELIER_CONFIG: path.join(root, 'cfg', 'p.json') });
  const home = process.env.USERPROFILE || process.env.HOME;
  assert.equal(config.instructions[0], path.join(home, 'x', 'CLAUDE.md'));
  assert.equal(config.instructions[1], path.join(root, 'cfg', 'a.md'));
  assert.equal(config.skillDirs[0], path.join(root, 'cfg', 'sk')); assert.equal(config.commandDirs[0], path.join(root, 'cfg', 'cm'));
  assert.deepEqual(loadConfig(root, {}).skillDirs, []);
});

test('HTTP: the command list for the composer, built-in /compact first', async t => {
  const { root, project } = await fixture(t);
  await write(path.join(project, '.claude/commands/revue.md'), 'Relis.');
  const conn = connections(async () => content('x')());
  const { server, release } = await createApp({ root, connections: conn, dataDir: path.join(root, 'd2'), workspaceDir: path.join(root, 'w2'), config: { ...loadConfig(root, {}), privateFolders: [] } });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(async () => { server.close(); await release(); });
  const port = server.address().port;
  const list = await (await fetch(`http://127.0.0.1:${port}/api/commands?folder=${encodeURIComponent(project)}`)).json();
  // Contract: built-ins (slash.BUILTINS, filtered by mode) first, then the project's own commands.
  assert.ok(list.some(c => c.name === 'compact' && c.builtin === true));
  assert.deepEqual(list.filter(c => !c.builtin).map(c => [c.name, c.kind]), [['revue', 'custom']]);
});

test('NOEUD_* variables win over the ATELIER_* names of the first versions, which still work', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'nouveau.json'), JSON.stringify({ port: 4401 }));
  await fs.writeFile(path.join(root, 'ancien.json'), JSON.stringify({ port: 4402 }));
  assert.equal(loadConfig(root, { NOEUD_CONFIG: path.join(root, 'nouveau.json'), ATELIER_CONFIG: path.join(root, 'ancien.json') }).port, 4401);
  assert.equal(loadConfig(root, { ATELIER_CONFIG: path.join(root, 'ancien.json') }).port, 4402);
  assert.equal(loadConfig(root, { NOEUD_PORT: '4403', ATELIER_PORT: '4404' }).port, 4403);
  await fs.writeFile(path.join(root, 'atelier.config.json'), JSON.stringify({ port: 4405 }));
  assert.equal(loadConfig(root, {}).port, 4405, 'an old personal config file is still read');
  await fs.writeFile(path.join(root, 'noeud.config.json'), JSON.stringify({ port: 4406 }));
  assert.equal(loadConfig(root, {}).port, 4406, 'the newer name wins when both exist');
  await fs.writeFile(path.join(root, 'oppy.config.json'), JSON.stringify({ port: 4407 }));
  assert.equal(loadConfig(root, {}).port, 4407, 'oppy.config.json, the current name, wins over the older ones');
  assert.equal(loadConfig(root, { OPPY_PORT: '4408', NOEUD_PORT: '4403', ATELIER_PORT: '4404' }).port, 4408, 'OPPY_* wins over the older variables');
});
