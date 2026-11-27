import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CodeContext } from '../src/code-context.mjs';
import { Harness } from '../src/harness.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { WorkVerification } from '../src/work-verification.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'agent-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const ws = await new Workspace(path.join(root, 'project')).initialize();
  return { root, ws, context: new CodeContext(ws) };
}

test('rules follow the target ancestors in order, never a sibling directory', async t => {
  const { ws, context } = await fixture(t);
  await ws.write('AGENTS.md', 'ROOT'); await ws.write('apps/AGENTS.md', 'APPS');
  await ws.write('apps/api/CLAUDE.md', 'API'); await ws.write('apps/web/AGENTS.md', 'WEB_ONLY');
  const got = await context.prepare('write_file', { path: 'apps/api/src/new.js' });
  assert.equal(got.defer, true);
  assert.deepEqual(got.instructions.map(item => item.source), ['AGENTS.md', 'apps/AGENTS.md', 'apps/api/CLAUDE.md']);
  assert.deepEqual(got.instructions.map(item => item.scope), ['.', 'apps', 'apps/api']);
  assert.doesNotMatch(context.context(), /WEB_ONLY/);
  assert.equal(await context.prepare('write_file', { path: 'apps/api/src/new.js' }), null, 'the informed retry can act');
});

test('reading code delivers rules without deferring the read; later writes can proceed', async t => {
  const { ws, context } = await fixture(t); await ws.write('app/AGENTS.md', 'LOCAL');
  const guidance = await context.prepare('read_file', { path: 'app/module.js' });
  assert.equal(guidance.defer, false);
  const result = context.decorate({ content: 'source', revision: 'r' }, guidance);
  assert.equal(result.content, 'source'); assert.match(result.project_instructions[0].text, /LOCAL/);
  assert.equal(await context.prepare('edit_file', { path: 'app/module.js' }), null);
});

test('command rules are loaded for cwd, including a directory with spaces', async t => {
  const { ws, context } = await fixture(t); await ws.write('my app/AGENTS.md', 'NO_INSTALL');
  const got = await context.prepare('run_command', { command: 'npm test', cwd: 'my app' });
  assert.equal(got.defer, true); assert.equal(got.instructions[0].scope, 'my app');
  assert.equal(await context.prepare('start_background', { command: 'npm start', cwd: 'my app' }), null);
});

test('literal legacy directory prefixes also load the subproject rules', async t => {
  const { ws, context } = await fixture(t); await ws.write('app/AGENTS.md', 'LOCAL');
  const result = await context.prepare('run_command', { command: 'Set-Location app; npm test' });
  assert.equal(result.defer, true); assert.equal(result.instructions[0].source, 'app/AGENTS.md');
});

test('rules edited or removed during a run are refreshed before the next action', async t => {
  const { ws, context } = await fixture(t); await ws.write('app/AGENTS.md', 'OLD');
  await context.prepare('read_file', { path: 'app/a.js' });
  await ws.write('app/AGENTS.md', 'NEW');
  const got = await context.prepare('edit_file', { path: 'app/a.js' });
  assert.equal(got.defer, true); assert.match(context.context(), /NEW/); assert.doesNotMatch(context.context(), /OLD/);
  await fs.unlink(path.join(ws.root, 'app', 'AGENTS.md'));
  assert.equal((await context.prepare('edit_file', { path: 'app/a.js' })).defer, true);
  assert.equal(await context.prepare('edit_file', { path: 'app/a.js' }), null);
  assert.match(context.context(), /Consignes supprimées : app\/AGENTS.md/);
  assert.doesNotMatch(context.context(), /NEW/);
});

test('imports are confined to the project and may refer to a project ancestor', async t => {
  const { root, ws, context } = await fixture(t);
  await fs.writeFile(path.join(root, 'outside.md'), 'OUTSIDE_SECRET');
  await ws.write('guide.md', 'INSIDE_GUIDE');
  await ws.write('app/AGENTS.md', '@../guide.md\n@../../outside.md');
  const got = await context.prepare('write_file', { path: 'app/a.js' });
  assert.match(got.instructions[0].text, /INSIDE_GUIDE/);
  assert.doesNotMatch(context.context(), /OUTSIDE_SECRET/);
  await assert.rejects(context.prepare('write_file', { path: '../escape.js' }), /interdit|hors/);
});

test('many large rules stay bounded without indefinitely deferring the same action', async t => {
  const { ws, context } = await fixture(t);
  await ws.write('AGENTS.md', 'a'.repeat(20000));
  await ws.write('a/AGENTS.md', 'b'.repeat(20000));
  await ws.write('a/b/CLAUDE.md', 'c'.repeat(20000));
  assert.equal((await context.prepare('write_file', { path: 'a/b/c.js' })).defer, true);
  assert.ok(context.context().length <= 16000);
  assert.match(context.context(), /Consigne tronquée/);
  assert.equal(await context.prepare('write_file', { path: 'a/b/c.js' }), null);
  await ws.write('a/AGENTS.md', 'b'.repeat(18000) + 'NEW END');
  assert.equal((await context.prepare('write_file', { path: 'a/b/c.js' })).defer, true, 'changes beyond the excerpt still invalidate its hash');
});

test('a fresh actor has to load its own instructions', async t => {
  const { ws, context } = await fixture(t); await ws.write('AGENTS.md', 'ROOT');
  await context.prepare('read_file', { path: 'a.js' });
  assert.equal((await new CodeContext(ws).prepare('write_file', { path: 'a.js' })).defer, true);
});

test('a junction cannot make local instructions escape the project', async t => {
  const { root, ws, context } = await fixture(t);
  const outside = path.join(root, 'outside'); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'AGENTS.md'), 'OUTSIDE_SECRET');
  await fs.symlink(outside, path.join(ws.root, 'linked'), 'junction');
  await assert.rejects(context.prepare('write_file', { path: 'linked/a.js' }), /liens|hors/);
  assert.doesNotMatch(context.context(), /OUTSIDE_SECRET/);
});

test('deferred, denied and plan-only test calls never create false failures or evidence', () => {
  const verification = new WorkVerification();
  for (const result of [{ not_executed: true }, { denied: true }, { plan_mode: true }]) verification.observe('run_command', { command: 'npm test' }, result);
  assert.equal(verification.summary().checks.length, 0);
});

async function drive(t, mode, steps) {
  const { root, ws } = await fixture(t); const store = new Store(path.join(root, 'data'));
  await ws.write('task/AGENTS.md', 'Chaque fichier commence par // LOCAL.');
  const requests = []; let index = 0; let commands = 0; let session;
  const connections = { persona: () => 'Test.', complete: async body => {
    requests.push(structuredClone(body));
    let step = steps[Math.min(index++, steps.length - 1)]; if (typeof step === 'function') step = await step({ body, ws, session });
    const delta = typeof step === 'string' ? { content: step } : { tool_calls: [{ index: 0, id: `t${index}`, function: { name: step[0], arguments: JSON.stringify(step[1]) } }] };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: typeof step === 'string' ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  } };
  const h = new Harness({ store, workspace: ws, connections, prefs: () => ({ permission: 'auto', autoTitle: false }),
    system: { checkSyntax: async () => ({ ok: true, kind: 'JavaScript' }), runCommand: async () => { commands++; return { exit_code: 0, output: '# tests 1\n# pass 1\n' }; } } });
  t.after(() => h.close());
  session = store.create(mode);
  await h.run(session, { text: 'Corrige le code dans task.', model: 'synthetic' });
  return { session, requests, ws, commands };
}

for (const mode of ['chat', 'work']) {
  test(`${mode}: an uninformed write is deferred before any bytes change`, async t => {
    const result = await drive(t, mode, [
      ['write_file', { path: 'task/main.js', content: 'incorrect' }],
      async ({ body, ws }) => {
        await assert.rejects(fs.stat(path.join(ws.root, 'task/main.js')), { code: 'ENOENT' });
        const previous = JSON.parse(body.messages.findLast(item => item.role === 'tool').content);
        assert.equal(previous.not_executed, true);
        assert.match(body.messages.at(-1).content, /task\/AGENTS.md/);
        return ['write_file', { path: 'task/main.js', content: '// LOCAL\nexport const n = 1;' }];
      },
      ['run_command', { command: 'node --test', cwd: 'task' }], 'Terminé.',
    ]);
    assert.equal(result.session.status, 'done'); assert.equal(result.commands, 1);
    assert.match((await result.ws.read('task/main.js')).content, /^\/\/ LOCAL/);
    assert.equal(result.session.verification.revision, 1, 'the deferred write never counts as an edit');
    assert.equal(result.session.verification.status, 'verified');
    assert.equal(result.session.events.filter(item => item.type === 'tool_end' && item.undo).length, 1);
    assert.equal(result.session.events.find(item => item.type === 'tool_end').ok, null, 'loading instructions is a neutral event, not a tool failure');
  });

  test(`${mode}: local instructions survive a summary that omitted them`, async t => {
    const result = await drive(t, mode, [
      ['read_file', { path: 'task/AGENTS.md' }],
      ({ session }) => { session.summary = { upto: session.messages.length, text: 'Résumé sans consignes.' }; return ['write_file', { path: 'task/main.js', content: '// LOCAL\nexport const n=1;' }]; },
      ({ body }) => { assert.match(body.messages.findLast(item => item.role === 'user').content, /Chaque fichier commence/); return ['run_command', { command: 'node --test', cwd: 'task' }]; },
      'Terminé.',
    ]);
    assert.equal(result.session.status, 'done'); assert.equal(result.session.verification.status, 'verified');
  });
}
