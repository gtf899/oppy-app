import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { Hooks } from '../src/hooks.mjs';
import { Prefs } from '../src/prefs.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-engine-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const project = path.join(root, 'projet'); await fs.mkdir(project);
  return { root, store, workspace, project };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = (text, usage) => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], ...(usage ? { usage } : {}) }]);
const call = (name, args, id = 'c1', usage) => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }], ...(usage ? { usage } : {}) }]);
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(structuredClone(b)); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });
const toolsOf = body => (body.tools || []).map(t => t.function.name);
const results = s => s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));
const collect = (h, s, extra = () => {}) => { const events = []; return { events, emit: (type, d) => { events.push({ type, ...d }); extra(type, d); } }; };
const fakeRun = (log = []) => async (command, opts) => { log.push(command); return { command, exit_code: 0, output: `ran ${command}`, seconds: 0 }; };

test('plan mode: write tools leave the request and are refused if called anyway', async t => {
  const { store, workspace, project } = await fixture(t);
  const m = script(call('write_file', { path: 'x.txt', content: 'x' }), content('Voici le plan.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), prefs: () => ({ permission: 'ask' }) });
  const s = store.create('work', project); h.setPermission(s, 'plan');
  await h.run(s, { text: 'Prépare un plan', model: 'm' });
  assert.ok(m.seen[0].tools.length > 0 && !toolsOf(m.seen[0]).some(n => ['write_file', 'edit_file', 'run_command', 'start_background'].includes(n)));
  assert.ok(toolsOf(m.seen[0]).includes('read_file'));
  assert.match(m.seen[0].messages[0].content, /MODE PLAN/);
  assert.match(results(s)[0].error, /Mode plan/);
  await assert.rejects(fs.stat(path.join(project, 'x.txt')));
  assert.equal(s.status, 'done');
});

test('permission modes: ask asks, allow patterns skip the question, auto never asks', async t => {
  const { store, workspace, project } = await fixture(t);
  const log = [];
  const mk = (prefs, ...steps) => { const m = script(...steps); return { m, h: new Harness({ store, workspace, connections: connections(m.complete), system: { runCommand: fakeRun(log) }, prefs: () => prefs }) }; };
  // ask: the approval event carries the suggested pattern
  let a = mk({ allow: [], deny: [] }, call('run_command', { command: 'npm test' }), content('ok'));
  let s = store.create('work', project); const asked = [];
  await a.h.run(s, { text: 'Teste', model: 'm' }, (type, d) => { if (type === 'approval') { asked.push(d); a.h.approve(s.id, d.callId, 'allow'); } });
  assert.equal(asked.length, 1); assert.equal(asked[0].canAlways, true); assert.equal(asked[0].pattern, 'npm test *');
  // allow pattern: no question
  a = mk({ allow: ['npm test *'], deny: [] }, call('run_command', { command: 'npm test' }), content('ok'));
  s = store.create('work', project); let questions = 0;
  await a.h.run(s, { text: 'Teste', model: 'm' }, type => { if (type === 'approval') questions++; });
  assert.equal(questions, 0); assert.equal(results(s)[0].exit_code, 0);
  // auto: no question for an unknown command
  a = mk({ allow: [], deny: [] }, call('run_command', { command: 'make build' }), content('ok'));
  s = store.create('work', project); s.permission = 'auto'; questions = 0;
  await a.h.run(s, { text: 'Construis', model: 'm' }, type => { if (type === 'approval') questions++; });
  assert.equal(questions, 0); assert.ok(log.includes('make build'));
});

test('deny patterns and the default deny list win in every mode', async t => {
  const { store, workspace, project } = await fixture(t);
  const log = [];
  const m = script(call('run_command', { command: 'git push --force origin main' }, 'a'), call('run_command', { command: 'npm publish' }, 'b'), call('start_background', { command: 'npm publish --tag x' }, 'c'), content('Compris.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), system: { runCommand: fakeRun(log) }, prefs: () => ({ allow: ['npm *'], deny: ['npm publish*'] }) });
  const s = store.create('work', project); s.permission = 'auto';
  await h.run(s, { text: 'Publie', model: 'm' });
  const r = results(s);
  assert.equal(r.length, 3); assert.ok(r.every(x => x.denied && /interdit/.test(x.error)));
  assert.deepEqual(log, []);
});

test('always_pattern remembers the pattern in the preferences, the next command is not asked', async t => {
  const { root, store, workspace, project } = await fixture(t);
  const prefs = new Prefs(path.join(root, 'prefs'));
  const log = [];
  const m = script(call('run_command', { command: 'npm run build' }, 'a'), call('run_command', { command: 'npm run lint' }, 'b'), content('Fait.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), system: { runCommand: fakeRun(log) }, prefs, hooks: null });
  const s = store.create('work', project); const asked = [];
  await h.run(s, { text: 'Build puis lint', model: 'm' }, (type, d) => { if (type === 'approval') { asked.push(d.command); h.approve(s.id, d.callId, 'always_pattern'); } });
  assert.deepEqual(asked, ['npm run build']);
  assert.deepEqual(prefs.get().allow, ['npm run *']);
  assert.deepEqual(log, ['npm run build', 'npm run lint']);
});

test('hooks: PreToolUse blocks, PostToolUse adds its message, UserPromptSubmit vetoes, Stop runs', async t => {
  const { store, workspace, project } = await fixture(t);
  await fs.writeFile(path.join(project, 'a.txt'), 'hello');
  const ran = [];
  const hooks = new Hooks({
    PreToolUse: [{ match: 'write_file', command: 'pre' }], PostToolUse: [{ match: 'read_file', command: 'post' }],
    UserPromptSubmit: [{ command: 'submit' }], Stop: [{ command: 'stop' }],
  }, { runCommand: async (command, opts) => {
    ran.push(command);
    const input = JSON.parse(opts.input || '{}');
    if (command === 'pre') return { exit_code: 2, output: 'écriture interdite ici' };
    if (command === 'post') return { exit_code: 1, output: 'pensez au lint' };
    if (command === 'submit') return { exit_code: input.prompt?.includes('interdit') ? 1 : 0, output: 'message refusé' };
    return { exit_code: 0, output: '' };
  } });
  const m = script(call('write_file', { path: 'b.txt', content: 'x' }, 'a'), call('read_file', { path: 'a.txt' }, 'b'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), hooks });
  const s = store.create('work', project); const { events, emit } = collect();
  await h.run(s, { text: 'Fais', model: 'm' }, emit);
  const r = results(s);
  assert.match(r[0].error, /Bloqué par un hook : écriture interdite ici/);
  await assert.rejects(fs.stat(path.join(project, 'b.txt')));
  assert.equal(r[1].content, 'hello'); assert.equal(r[1].hook, 'pensez au lint');
  assert.ok(events.some(e => e.type === 'hook' && e.event === 'PostToolUse' && e.text === 'pensez au lint'));
  assert.ok(ran.includes('stop'));
  // a vetoed prompt: no model call, no message, a "blocked" event
  const m2 = script(content('jamais'));
  const h2 = new Harness({ store, workspace, connections: connections(m2.complete), hooks });
  const s2 = store.create('work', project); const c2 = collect();
  await h2.run(s2, { text: 'chose interdit', model: 'm' }, c2.emit);
  assert.equal(m2.seen.length, 0); assert.equal(s2.messages.length, 0);
  assert.ok(c2.events.some(e => e.type === 'blocked' && /message refusé/.test(e.text)));
  assert.equal(h2.active.size, 0);
});

test('automatic summary when the last call used more than autoCompact percent of the window', async t => {
  const { store, workspace, project } = await fixture(t);
  const s = store.create('work', project);
  for (let i = 0; i < 12; i++) s.messages.push({ role: 'user', content: `Question ${i}`, at: 1 }, { role: 'assistant', content: `Réponse ${i}`, at: 1 });
  // step 1 answers with a tool call reporting 900 of 1000 tokens; the summary must come before step 2
  const m = script(call('list_files', { path: '.' }, 'a', { prompt_tokens: 900, completion_tokens: 5 }), content('RÉSUMÉ auto.'), content('Terminé.', { prompt_tokens: 200, completion_tokens: 3 }));
  const h = new Harness({ store, workspace, connections: connections(m.complete), prefs: () => ({ autoCompact: 80, autoTitle: false, parallel: 1 }) });
  const { events, emit } = collect();
  await h.run(s, { text: 'Continue', model: 'm', window: 1000 }, emit);
  assert.equal(m.seen.length, 3);
  assert.match(m.seen[1].messages[0].content, /résumes un travail/);
  assert.ok(events.some(e => e.type === 'compact' && /résumée/.test(e.text)));
  assert.ok(s.summary?.text.includes('RÉSUMÉ auto.'));
  // under the threshold nothing is summarised
  const m2 = script(call('list_files', { path: '.' }, 'a', { prompt_tokens: 100, completion_tokens: 5 }), content('Ok.'));
  const h2 = new Harness({ store, workspace, connections: connections(m2.complete), prefs: () => ({ autoCompact: 80, autoTitle: false, parallel: 1 }) });
  await h2.run(store.create('work', project), { text: 'Salut', model: 'm', window: 1000 });
  assert.equal(m2.seen.length, 2);
});

test('stats at the end of a turn, notice at 90 percent of the window', async t => {
  const { store, workspace, project } = await fixture(t);
  const m = script(content('Voilà.', { prompt_tokens: 930, completion_tokens: 20 }));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', project); const { events, emit } = collect();
  await h.run(s, { text: 'Dis', model: 'm', window: 1000 }, emit);
  const stats = events.find(e => e.type === 'stats');
  assert.match(stats.text, /^Terminé en .* 930 tokens/);
  assert.ok(events.some(e => e.type === 'notice' && /93 %/.test(e.text)));
  assert.ok(events.findIndex(e => e.type === 'stats') < events.findIndex(e => e.type === 'done'));
});

test('parallel runs: one per conversation, limited by prefs().parallel', async t => {
  const { store, workspace, project } = await fixture(t);
  let release; const gate = new Promise(r => { release = r; });
  const complete = async () => { await gate; return content('Fini.')(); };
  const h = new Harness({ store, workspace, connections: connections(complete), prefs: () => ({ parallel: 2, autoTitle: false }) });
  const a = store.create('work', project), b = store.create('work', project), c = store.create('work', project);
  const ra = h.run(a, { text: 'A', model: 'm' }), rb = h.run(b, { text: 'B', model: 'm' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(h.active.size, 2);
  assert.match(h.canStart(a).reason, /travaille déjà/);
  assert.match(h.canStart(c).reason, /2 travaux/);
  await assert.rejects(h.run(c, { text: 'C', model: 'm' }), /2 travaux/);
  release(); await Promise.all([ra, rb]);
  assert.equal(h.canStart(c).ok, true);
  assert.deepEqual([a.status, b.status], ['done', 'done']);
  // without prefs the engine stays single-job, as before
  const legacy = new Harness({ store, workspace, connections: connections(complete) });
  assert.equal(legacy.canStart(c).ok, true);
});

test('automatic title after the first exchange, only if the user did not rename', async t => {
  const { store, workspace, project } = await fixture(t);
  const m = script(content('Voici la réponse.'), content('Titre « Réglage du lecteur ».'), content('Deuxième.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), prefs: () => ({ autoTitle: true, parallel: 1 }) });
  const s = store.create('work', project); const { events, emit } = collect();
  await h.run(s, { text: 'Comment régler le lecteur ?', model: 'm' }, emit);
  assert.equal(s.title, 'Réglage du lecteur'); assert.ok(events.some(e => e.type === 'title' && e.title === 'Réglage du lecteur'));
  assert.match(m.seen[1].messages[0].content, /titre/i);
  const before = m.seen.length;
  await h.run(s, { text: 'Et ensuite ?', model: 'm' });
  assert.equal(m.seen.length, before + 1, 'no second title call');
  // a failing title call is invisible
  const bad = new Harness({ store, workspace, connections: connections(async b => { if (b.max_tokens === 40) throw new Error('boom'); return content('Ok.')(); }), prefs: () => ({ autoTitle: true, parallel: 1 }) });
  const s2 = store.create('chat'); const c2 = collect();
  await bad.run(s2, { text: 'Bonjour', model: 'm' }, c2.emit);
  assert.equal(s2.status, 'done'); assert.ok(!c2.events.some(e => e.type === 'error'));
});

test('setPermission during a run is announced and rebuilds the tools', async t => {
  const { store, workspace, project } = await fixture(t);
  let h; const s = store.create('work', project);
  const m = script(() => { h.setPermission(s, 'plan'); return call('list_files', { path: '.' })(); }, content('Ok.'));
  h = new Harness({ store, workspace, connections: connections(m.complete) });
  const { events, emit } = collect();
  await h.run(s, { text: 'Va', model: 'm' }, emit);
  assert.ok(toolsOf(m.seen[0]).includes('run_command')); assert.ok(!toolsOf(m.seen[1]).includes('run_command'));
  assert.ok(events.some(e => e.type === 'permission' && e.mode === 'plan'));
  assert.throws(() => h.setPermission(s, 'nimporte'), /inconnu/);
});

test('rewindTo goes back to a message (files too) and revertAll undoes every change', async t => {
  const { store, workspace, project } = await fixture(t);
  await fs.writeFile(path.join(project, 'a.txt'), 'un');
  const m = script(call('edit_file', { path: 'a.txt', old_text: 'un', new_text: 'deux' }), content('Fait 1.'), call('write_file', { path: 'b.txt', content: 'nouveau' }), content('Fait 2.'));
  const h = new Harness({ store, workspace, dataDir: path.join(path.dirname(project), 'data'), connections: connections(m.complete), system: {}, finishGate: false });
  const s = store.create('work', project); s.permission = 'auto';
  await h.run(s, { text: 'Premier', model: 'm' });
  await new Promise(r => setTimeout(r, 5));
  await h.run(s, { text: 'Second', model: 'm' });
  const second = s.messages.findIndex(x => x.role === 'user' && x.content === 'Second');
  assert.equal(await fs.readFile(path.join(project, 'a.txt'), 'utf8'), 'deux');
  const back = await h.rewindTo(s, second, { revertFiles: true });
  assert.equal(back.text, 'Second'); assert.equal(back.reverted, 1);
  await assert.rejects(fs.stat(path.join(project, 'b.txt')));
  assert.equal(await fs.readFile(path.join(project, 'a.txt'), 'utf8'), 'deux', 'the first turn stays');
  assert.equal(s.messages.length, second); assert.equal(s.status, 'idle');
  assert.ok(!s.events.some(e => e.at >= 0 && e.type === 'tool_end' && e.path === 'b.txt'));
  const all = await h.revertAll(s, 0);
  assert.deepEqual(all, { reverted: 1, skipped: 0 });
  assert.equal(await fs.readFile(path.join(project, 'a.txt'), 'utf8'), 'un');
  await assert.rejects(h.rewindTo(s, 99), /ne permet pas/);
});

test('local commands: !command, #note, /status, /plan, /ask, /diff, /undo never call the model', async t => {
  const { store, workspace, project } = await fixture(t);
  const log = [];
  const m = script(content('jamais'));
  const h = new Harness({ store, workspace, connections: connections(m.complete),
    system: { runCommand: fakeRun(log), gitInfo: async () => ({ branch: 'main', dirty: 2 }), gitDiff: async () => 'diff --git a/x b/x\n+ligne' },
    prefs: () => ({ allow: ['echo *'], deny: [], autoTitle: false, parallel: 1 }) });
  const s = store.create('work', project);
  const say = async text => { const c = collect(); await h.run(s, { text, model: 'm' }, c.emit); return c.events.filter(e => e.type === 'delta').map(e => e.text).join(''); };
  assert.match(await say('!echo salut'), /ran echo salut/); assert.deepEqual(log, ['echo salut']);
  assert.match(await say('!git push --force'), /interdit/); assert.deepEqual(log, ['echo salut']);
  assert.match(await say('# toujours utiliser des tabulations'), /Note ajoutée/);
  assert.match(await fs.readFile(path.join(project, 'AGENTS.md'), 'utf8'), /toujours utiliser des tabulations/);
  assert.match(await say('# toujours utiliser des tabulations'), /déjà/);
  const status = await say('/status'); assert.match(status, /main/); assert.match(status, /Demande l'accord/);
  assert.match(await say('/plan'), /Mode plan/); assert.equal(s.permission, 'plan');
  assert.match(await say('!echo non'), /Mode plan/); assert.deepEqual(log, ['echo salut']);
  assert.match(await say('/ask'), /Mode normal/); assert.equal(s.permission, 'ask');
  assert.match(await say('/auto'), /Mode auto/); assert.equal(s.permission, 'auto');
  assert.match(await say('/diff'), /```diff[\s\S]*ligne/);
  assert.match(await say('/undo'), /Aucune modification/);
  assert.equal(m.seen.length, 0);
  assert.ok(s.messages.every(x => x.role !== 'assistant' || x.local));
  assert.equal(h.active.size, 0);
});

test('!command asks for approval in ask mode, and the answer reaches the model as context later', async t => {
  const { store, workspace, project } = await fixture(t);
  const m = script(content('Je vois la sortie.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), system: { runCommand: fakeRun() } });
  const s = store.create('work', project); const asked = [];
  await h.run(s, { text: '!make all', model: 'm' }, (type, d) => { if (type === 'approval') { asked.push(d.command); h.approve(s.id, d.callId, 'allow'); } });
  assert.deepEqual(asked, ['make all']);
  await h.run(s, { text: 'Qu’en penses-tu ?', model: 'm' });
  const sent = m.seen[0].messages.map(x => x.content).join('\n');
  assert.match(sent, /ran make all/);
  assert.ok(!m.seen[0].messages.some(x => 'local' in x));
});

test('/init sends INIT_PROMPT and stays visible, /resume asks to go on and stays out of the thread', async t => {
  const { store, workspace, project } = await fixture(t);
  const m = script(content('Je lis.'), content('Je reprends.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', project);
  await h.run(s, { text: '/init', model: 'm' });
  assert.match(m.seen[0].messages.at(-1).content, /AGENTS\.md/); assert.equal(s.messages[0].shown, '/init');
  await h.run(s, { text: '/resume', model: 'm' });
  assert.match(m.seen[1].messages.at(-1).content, /Reprends le travail/);
  assert.equal(s.messages[0].quiet, undefined); assert.equal(s.messages.findLast(x => x.role === 'user').quiet, true);
  const empty = store.create('work', project); const c = collect();
  await h.run(empty, { text: '/resume', model: 'm' }, c.emit);
  assert.ok(c.events.some(e => e.type === 'notice' && /vide/.test(e.text)));
});

test('@file mentions are read inside the project and attached as text', async t => {
  const { store, workspace, project } = await fixture(t);
  await fs.mkdir(path.join(project, 'src'));
  await fs.writeFile(path.join(project, 'src', 'a.js'), 'const a = 1;');
  await fs.writeFile(path.join(project, 'big.txt'), 'x'.repeat(60_000));
  const m = script(content('Vu.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', project); const c = collect();
  await h.run(s, { text: 'Explique @src/a.js et @big.txt puis @absent.md et @../secret', model: 'm' }, c.emit);
  const user = s.messages[0];
  assert.deepEqual(user.attachments.map(a => a.name), ['src/a.js', 'big.txt']);
  const sent = m.seen[0].messages.at(-1).content;
  assert.match(sent, /\[Pièce jointe : src\/a\.js\][\s\S]*const a = 1;/);
  assert.match(sent, /tronqué à 40 000/); assert.ok(sent.length < 45_000);
  assert.equal(c.events.filter(e => e.type === 'notice').length, 2);
  // in chat mode a mention is just text
  const chat = store.create('chat'); const m2 = script(content('Ok.'));
  await new Harness({ store, workspace, connections: connections(m2.complete) }).run(chat, { text: 'voir @src/a.js', model: 'm' });
  assert.equal(chat.messages[0].attachments, undefined);
});
