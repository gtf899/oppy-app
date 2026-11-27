import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WorkVerification, verificationLevel } from '../src/work-verification.mjs';
import { Harness } from '../src/harness.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { runCommand } from '../src/system.mjs';

const write = (v, file) => v.observe('write_file', { path: file }, { path: file, saved: true });
const check = (v, cwd, exit_code = 0, command = 'npm test', output = '') => v.observe('run_command', { command, cwd }, { exit_code, output });

test('a successful check in one project cannot cover a sibling project', () => {
  const v = new WorkVerification(); write(v, 'api/main.js'); write(v, 'web/main.js');
  check(v, 'api');
  assert.equal(v.summary().status, 'unverified');
  assert.match(v.summary().pending.join('\n'), /web\/main.js/);
  check(v, 'web'); assert.equal(v.summary().status, 'verified');
  write(v, 'web/main.js'); assert.equal(v.summary().status, 'unverified');
  check(v, 'web'); assert.equal(v.summary().status, 'verified', 'untouched API does not need a redundant rerun');
});

test('identical commands in different projects keep independent failures', () => {
  const v = new WorkVerification(); write(v, 'api/main.js'); write(v, 'web/main.js');
  check(v, 'api', 1); check(v, 'web');
  assert.equal(v.summary().checks.length, 2);
  assert.match(v.summary().pending.join('\n'), /en échec.*api/);
  check(v, 'api'); assert.equal(v.summary().status, 'verified');
});

test('switching a legacy cd prefix to cwd can resolve the same failed check', () => {
  const v = new WorkVerification(); write(v, 'src/main.js');
  v.observe('run_command', { command: 'cd src; npm test' }, { exit_code: 1 });
  check(v, 'src'); assert.equal(v.summary().status, 'verified');
  assert.equal(v.summary().checks.length, 1);
});

test('legacy directory changes are scoped and computed or external paths prove nothing', () => {
  for (const command of ['Set-Location src; npm test', 'cd src && node --test', "Set-Location -LiteralPath 'src'; npm test"]) {
    const v = new WorkVerification(); write(v, 'src/main.js');
    v.observe('run_command', { command }, { exit_code: 0 });
    assert.equal(v.summary().status, 'verified', command);
    assert.equal(v.summary().checks[0].cwd, 'src');
  }
  for (const command of ['cd ../elsewhere; npm test', 'cd $env:TEMP; npm test', "cd 'C:\\other'; npm test"]) {
    const v = new WorkVerification(); write(v, 'main.js');
    v.observe('run_command', { command }, { exit_code: 0 });
    assert.equal(v.summary().status, 'unverified', command);
  }
});

test('zero tests cannot become evidence, even with exit code zero', () => {
  for (const output of ['TAP version 13\n1..0\n# tests 0\n# pass 0\n', 'ℹ tests 0\nℹ pass 0\n', '# tests 5\n# pass 0\n# skipped 5\n', 'No tests found, exiting with code 0', 'collected 0 items\nno tests collected']) {
    const v = new WorkVerification(); write(v, 'main.js'); check(v, '.', 0, 'node --test', output);
    assert.equal(v.summary().status, 'unverified', output);
    assert.match(v.summary().pending.join('\n'), /aucun test exécuté/);
    check(v, '.', 0, 'node --test', '# tests 2\n# pass 2\n');
    assert.equal(v.summary().status, 'verified');
  }
});

test('only the final test summary is considered when child runners print their own totals', () => {
  const v = new WorkVerification(); write(v, 'main.js');
  check(v, '.', 0, 'node --test', '# tests 0\n# pass 0\n# tests 5\n# pass 5\n# skipped 0\n');
  assert.equal(v.summary().status, 'verified');
});

test('the checkpoint distinguishes syntax, execution and functional tests', () => {
  const v = new WorkVerification(); write(v, 'main.js');
  check(v, '.', 0, 'node --check main.js');
  assert.match(v.context(), /syntaxe seulement/);
  assert.equal(verificationLevel('python -m pytest'), 'tests');
  assert.equal(verificationLevel('node --test main.test.mjs'), 'tests');
  assert.equal(verificationLevel('node main.mjs'), 'execution');
  assert.equal(verificationLevel('npm run build'), 'build');
  assert.equal(verificationLevel('npx tsc --noEmit'), 'analysis');
});

test('checking the syntax of one file cannot validate another file in the same directory', () => {
  const v = new WorkVerification(); write(v, 'demo/main.js'); write(v, 'demo/other.js');
  check(v, 'demo', 0, 'node --check main.js');
  assert.equal(v.summary().status, 'unverified');
  assert.match(v.summary().pending.join('\n'), /demo\/other.js/);
  check(v, 'demo', 0, 'node --check "other.js"');
  assert.equal(v.summary().status, 'verified');
});

test('saved evidence restores revisions, scopes and outstanding failures', () => {
  const before = new WorkVerification(); write(before, 'api/main.js'); check(before, 'api', 1);
  write(before, 'web/main.js'); check(before, 'web');
  const after = new WorkVerification(JSON.parse(JSON.stringify(before.summary())));
  assert.deepEqual(after.summary(), before.summary());
  assert.match(after.context(), /api\/main.js/);
  check(after, 'api'); assert.equal(after.summary().status, 'verified');
  write(after, 'web/main.js'); assert.equal(after.summary().status, 'unverified');
});

test('malformed imported evidence and a forged verified status cannot erase pending work', () => {
  const v = new WorkVerification({ status: 'verified', revision: 4, files: [{ path: 'src/main.js' }, null], checks: [null,
    { command: 'npm test', ok: true, revision: 99 }, { command: 'echo OK', ok: true, revision: 4 }] });
  assert.equal(v.summary().status, 'unverified');
  assert.equal(v.summary().checks.length, 0);
  assert.doesNotThrow(() => new WorkVerification({ files: {}, checks: 'invalid' }).context());
  const legacy = new WorkVerification({ revision: 1, files: [{ path: 'main.js' }], checks: [{ command: 'cd sibling; npm test', ok: true, revision: 1 }] });
  assert.equal(legacy.summary().status, 'unverified', 'old directory prefixes are not upgraded to project-wide coverage');
});

async function fixture(t, mode = 'work', { system = {} } = {}) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'coding-continuity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const requests = []; let answers = []; let index = 0;
  const connections = { persona: () => 'Test.', complete: async body => {
    requests.push(structuredClone(body));
    const answer = answers[Math.min(index++, answers.length - 1)] ?? 'Terminé.';
    const delta = typeof answer === 'string' ? { content: answer } : { tool_calls: [{ index: 0, id: `c_${requests.length}`, function: { name: answer[0], arguments: JSON.stringify(answer[1]) } }] };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: typeof answer === 'string' ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  } };
  const settings = { store, workspace, connections, prefs: () => ({ permission: 'auto', autoTitle: false }),
    system: { checkSyntax: async () => ({ ok: true, kind: 'JavaScript' }), runCommand: async () => ({ exit_code: 0, output: '# tests 1\n# pass 1\n' }), ...system } };
  const h = new Harness(settings); t.after(() => h.close());
  const session = store.create(mode);
  const run = async (text, steps) => { answers = steps; index = 0; await h.run(session, { text, model: 'synthetic' }); };
  return { root, store, workspace, h, session, run, requests, settings, setAnswers: steps => { answers = steps; index = 0; } };
}

for (const mode of ['work', 'chat']) {
  test(`${mode}: a new user message and process reload retain unverified edits`, async t => {
    const f = await fixture(t, mode);
    await f.run('Corrige le code.', [['write_file', { path: 'demo/main.js', content: 'export const n = 1;' }], 'Terminé.']);
    assert.equal(f.session.verification.status, 'unverified');
    const store = new Store(path.join(f.root, 'data')); const session = store.get(f.session.id);
    const h = new Harness({ ...f.settings, store }); t.after(() => h.close());
    f.setAnswers([['run_command', { command: 'node --test', cwd: 'demo' }], 'Vérifié.']);
    const start = f.requests.length;
    await h.run(session, { text: 'Continue et teste le code.', model: 'synthetic' });
    assert.equal(session.verification.status, 'verified');
    assert.equal(session.verification.files[0].path, 'demo/main.js');
    assert.match(f.requests[start].messages.at(-1).content, /Bilan du code conservé/);
    assert.match(f.requests[start].messages.at(-1).content, /À vérifier/);
    assert.doesNotMatch(session.messages.findLast(m => m.role === 'user' && !m.synthetic).content, /Bilan du code conservé/);
  });

  test(`${mode}: a continuation cannot silently conclude with an old failing test`, async t => {
    const f = await fixture(t, mode, { system: { runCommand: async () => ({ exit_code: 1, output: 'AssertionError' }) } });
    await f.run('Corrige le code.', [['write_file', { path: 'demo/main.js', content: 'export const n = 1;' }], ['run_command', { command: 'npm test', cwd: 'demo' }], 'Terminé.']);
    const start = f.requests.length;
    await f.run('Continue.', ['Tout marche.']);
    assert.equal(f.requests.length - start, 3, 'at most two reminders, then an honest incomplete state');
    assert.equal(f.session.verification.status, 'unverified');
    assert.match(f.session.verification.pending.join('\n'), /npm test/);
  });

  test(`${mode}: deterministic facts survive a summary that forgot all the code`, async t => {
    const f = await fixture(t, mode);
    await f.run('Corrige le code.', [['write_file', { path: 'demo/main.js', content: 'export const n = 1;' }], 'Terminé.']);
    f.session.summary = { upto: f.session.messages.length, text: 'Résumé sans aucune information utile.' };
    const start = f.requests.length;
    await f.run('Continue le code.', ['Je dois encore vérifier.']);
    assert.match(f.requests[start].messages.at(-1).content, /demo\/main.js/);
    assert.match(f.requests[start].messages.at(-1).content, /À vérifier/);
  });
}

test('a normal conversation preserves code evidence without restarting checks', async t => {
  const f = await fixture(t, 'chat');
  await f.run('Corrige le code.', [['write_file', { path: 'demo/main.js', content: 'export const n = 1;' }], 'Terminé.']);
  const evidence = structuredClone(f.session.verification); const start = f.requests.length;
  await f.run('Salut, comment tu vas ?', ['Ça va.']);
  assert.equal(f.requests.length - start, 1);
  assert.deepEqual(f.session.verification, evidence);
});

test('undoing a verified edit invalidates the evidence', async t => {
  const f = await fixture(t);
  await f.run('Corrige le code.', [['write_file', { path: 'demo/main.js', content: 'export const n = 1;' }], ['run_command', { command: 'node --test', cwd: 'demo' }], 'Terminé.']);
  assert.equal(f.session.verification.status, 'verified');
  const event = f.session.events.find(e => e.type === 'tool_end' && e.undo);
  await f.h.undo(f.session, event.callId);
  assert.equal(f.session.verification.status, 'unverified');
});

test('a user test command can clear the saved verification debt without a model call', async t => {
  const f = await fixture(t);
  await f.run('Corrige le code.', [['write_file', { path: 'demo/main.js', content: 'export const n = 1;' }], 'Terminé.']);
  const start = f.requests.length;
  await f.run('!node --test', []);
  assert.equal(f.requests.length, start);
  assert.equal(f.session.verification.status, 'verified');
});

test('cwd selects the actual execution folder, including names with spaces', async t => {
  const f = await fixture(t, 'work', { system: { runCommand } });
  await fs.mkdir(path.join(f.workspace.root, 'my project'));
  await fs.writeFile(path.join(f.workspace.root, 'my project', 'probe.mjs'), "import fs from 'node:fs'; console.log(fs.readFileSync('marker.txt','utf8'));");
  await fs.writeFile(path.join(f.workspace.root, 'my project', 'marker.txt'), 'right-folder');
  const result = await f.h.execute(f.session, { id: 'cwd', function: { name: 'run_command' } }, { command: 'node probe.mjs', cwd: 'my project' }, { ws: f.workspace, emit() {}, signal: new AbortController().signal });
  assert.equal(result.exit_code, 0, result.output);
  assert.equal(result.output.trim(), 'right-folder');
  assert.equal(result.cwd, 'my project');
});

test('cwd cannot escape the project, name a file or bypass plan mode', async t => {
  let runs = 0;
  const f = await fixture(t, 'work', { system: { runCommand: async () => { runs++; return { exit_code: 0 }; } } });
  await fs.writeFile(path.join(f.workspace.root, 'file.txt'), 'x');
  for (const cwd of ['../outside', 'C:\\Windows', 'file.txt']) {
    await assert.rejects(f.h.execute(f.session, { id: 'cwd', function: { name: 'run_command' } }, { command: 'npm test', cwd }, { ws: f.workspace, emit() {}, signal: new AbortController().signal }));
  }
  f.session.permission = 'plan';
  const result = await f.h.execute(f.session, { id: 'plan', function: { name: 'run_command' } }, { command: 'npm test', cwd: '.' }, { ws: f.workspace, emit() {}, signal: new AbortController().signal });
  assert.equal(result.plan_mode, true); assert.equal(runs, 0);
});

test('approval shows the same directory that will actually execute the command', async t => {
  const f = await fixture(t); await fs.mkdir(path.join(f.workspace.root, 'project'));
  f.session.permission = 'ask';
  f.h.askApproval = async (_session, _call, info) => { assert.equal(info.cwd, path.join(f.workspace.root, 'project')); return 'deny'; };
  const result = await f.h.execute(f.session, { id: 'ask', function: { name: 'run_command' } }, { command: 'npm test', cwd: 'project' }, { ws: f.workspace, emit() {}, signal: new AbortController().signal });
  assert.equal(result.refused, true);
});
