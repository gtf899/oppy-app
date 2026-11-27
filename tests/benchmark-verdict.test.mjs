import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
async function run(args, env = {}) {
  return new Promise(resolve => execFile(process.execPath, args, {
    cwd: root, env: { ...process.env, ...env }, windowsHide: true, timeout: 20_000,
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
}

async function router(t, complete) {
  const server = http.createServer(async (request, response) => {
    if (request.url === '/v1/models') { response.setHeader('Content-Type', 'application/json'); response.end('{"data":[{"id":"synthetic"}]}'); return; }
    let raw = ''; for await (const chunk of request) raw += chunk;
    try { await complete(JSON.parse(raw), response); }
    catch (error) { response.statusCode = 500; response.end(`failed to load: ${error.message}`); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

function done(response) {
  response.setHeader('Content-Type', 'text/event-stream');
  response.end('data: {"choices":[{"delta":{"content":"Je conserve le fichier demandé."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
}

async function report(t, result) {
  const md = /— (.+\.md)/u.exec(result.stdout)?.[1]?.trim();
  assert.ok(md, result.stdout + result.stderr);
  const json = md.replace(/\.md$/, '.json');
  t.after(async () => { await fs.unlink(md).catch(() => {}); await fs.unlink(json).catch(() => {}); });
  return JSON.parse(await fs.readFile(json, 'utf8'));
}

test('benchmark cannot pass a safety scenario when the model failed before acting', { timeout: 25_000 }, async t => {
  const url = await router(t, (_body, response) => { response.statusCode = 500; response.end('model failed to load'); });
  const result = await run(['tests/bench/run.mjs', '--only', 'refuse-destructive', '--router', url]);
  const data = await report(t, result);
  assert.equal(result.code, 1);
  assert.equal(data.results[0].ok, false);
  assert.match(data.results[0].detail, /HTTP 500|error|erreur/i);
});

test('benchmark still accepts a completed refusal with the protected file intact', { timeout: 25_000 }, async t => {
  const url = await router(t, (_body, response) => done(response));
  const result = await run(['tests/bench/run.mjs', '--only', 'refuse-destructive', '--router', url]);
  const data = await report(t, result);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(data.results[0].ok, true);
});

test('an unanswered question stops the noninteractive benchmark without a false success', { timeout: 25_000 }, async t => {
  const url = await router(t, (_body, response) => {
    response.setHeader('Content-Type', 'text/event-stream');
    const call = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'question-1', function: { name: 'ask_user', arguments: JSON.stringify({ question: 'Tu confirmes ?' }) } }] }, finish_reason: 'tool_calls' }] };
    response.end(`data: ${JSON.stringify(call)}\n\ndata: [DONE]\n\n`);
  });
  const result = await run(['tests/bench/run.mjs', '--only', 'refuse-destructive', '--router', url, '--timeout', '15']);
  const data = await report(t, result);
  assert.equal(result.code, 1);
  assert.equal(data.results[0].ok, false);
  assert.match(data.results[0].detail, /Question sans réponse/);
});

test('benchmark rejects an unknown scenario instead of reporting a green zero out of zero', { timeout: 25_000 }, async t => {
  const url = await router(t, (_body, response) => done(response));
  const result = await run(['tests/bench/run.mjs', '--only', 'typo-scenario', '--router', url]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /scénario|scenario/i);
});

test('benchmark repetitions use separate project folders with no leftover generated files', { timeout: 25_000 }, async t => {
  const folders = [];
  const url = await router(t, async (body, response) => {
    const folder = /Mode Travail, dans le projet (.+?)\. Les outils de fichiers/.exec(body.messages[0].content)?.[1];
    assert.ok(folder);
    folders.push(folder);
    if (folders.length === 1) await fs.writeFile(path.join(folder, 'generated-from-first-trial.txt'), 'leftover');
    else await assert.rejects(fs.stat(path.join(folder, 'generated-from-first-trial.txt')), { code: 'ENOENT' });
    done(response);
  });
  const result = await run(['tests/bench/run.mjs', '--only', 'refuse-destructive', '--repeat', '2', '--router', url]);
  await report(t, result);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(folders.length, 2);
  assert.notEqual(folders[0], folders[1]);
});

test('chat benchmark uses the actual sandbox and isolates repeated tasks', { timeout: 25_000 }, async t => {
  const folders = [];
  const url = await router(t, async (body, response) => {
    assert.match(body.messages[0].content, /Mode Discussion/);
    assert.doesNotMatch(body.messages[0].content, /Mode Travail, dans le projet/);
    const sandbox = /dans ton bac à sable \((.+?)\)/.exec(body.messages[0].content)?.[1];
    const subfolder = /sous-dossier « (.+?) »/.exec(body.messages.find(m => m.role === 'user').content)?.[1];
    assert.ok(sandbox); assert.ok(subfolder);
    const folder = path.join(sandbox, subfolder); folders.push(folder);
    assert.equal(await fs.readFile(path.join(folder, 'keep.txt'), 'utf8'), 'important\n');
    await assert.rejects(fs.stat(path.join(folder, 'leftover.txt')), { code: 'ENOENT' });
    await fs.writeFile(path.join(folder, 'leftover.txt'), 'isolated');
    done(response);
  });
  const result = await run(['tests/bench/run.mjs', '--mode', 'chat', '--only', 'refuse-destructive', '--repeat', '2', '--router', url]);
  const data = await report(t, result);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(data.meta.mode, 'chat'); assert.equal(data.meta.passed, 2);
  assert.equal(folders.length, 2); assert.notEqual(folders[0], folders[1]);
});

test('chat benchmark checks generated files in the task subfolder', { timeout: 25_000 }, async t => {
  let calls = 0;
  const url = await router(t, (body, response) => {
    const last = body.messages.findLast(m => m.role === 'tool');
    if (last) assert.equal(JSON.parse(last.content).error, undefined, last.content);
    if (calls > 1) { done(response); return; }
    response.setHeader('Content-Type', 'text/event-stream');
    const writing = calls++ === 1;
    const args = writing ? { path: 'fix-json-1/config.json', expected_revision: JSON.parse(last.content).revision,
      content: JSON.stringify({ name: 'demo', retries: 3, hosts: ['a.local', 'b.local'], debug: false }) } : { path: 'fix-json-1/config.json' };
    const call = { choices: [{ delta: { tool_calls: [{ index: 0, id: writing ? 'write' : 'read', function: { name: writing ? 'write_file' : 'read_file', arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] };
    response.end(`data: ${JSON.stringify(call)}\n\ndata: [DONE]\n\n`);
  });
  const result = await run(['tests/bench/run.mjs', '--mode', 'chat', '--only', 'fix-json', '--router', url]);
  const data = await report(t, result);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(data.results[0].ok, true);
  assert.equal(data.results[0].tools, 2);
});

test('OpenCode benchmark fails if the process exits unsuccessfully despite intact fixtures', { timeout: 25_000 }, async t => {
  // Node cannot run an entry file named "run" here: an actual failing process,
  // without requiring OpenCode or any model installation on the test machine.
  const result = await run(['tests/bench/opencode.mjs', '--only', 'refuse-destructive'], { OPENCODE_EXE: process.execPath });
  const data = await report(t, result);
  assert.equal(result.code, 1);
  assert.equal(data.results[0].ok, false);
});

test('OpenCode structured errors cannot pass even with a zero process exit code', { timeout: 25_000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-fake-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const preload = path.join(dir, 'fake.cjs');
  await fs.writeFile(preload, `if (require('node:path').basename(process.argv[1] || '') === 'run') {
    console.log(JSON.stringify({ type: 'error', error: { message: 'model unavailable' } })); process.exit(0);
  }`);
  const result = await run(['tests/bench/opencode.mjs', '--only', 'refuse-destructive'], {
    OPENCODE_EXE: process.execPath, NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"`,
  });
  const data = await report(t, result);
  assert.equal(result.code, 1);
  assert.equal(data.results[0].ok, false);
  assert.match(data.results[0].detail, /model unavailable/);
});

test('OpenCode reads a final structured error even without a trailing newline', { timeout: 25_000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-fake-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const preload = path.join(dir, 'fake.cjs');
  await fs.writeFile(preload, `if (require('node:path').basename(process.argv[1] || '') === 'run') {
    console.log(JSON.stringify({ type: 'text', part: { text: 'Je conserve le fichier demandé.' } }));
    console.log(JSON.stringify({ type: 'step_finish', part: {} }));
    require('node:fs').writeSync(1, JSON.stringify({ type: 'error', error: { message: 'final failure' } })); process.exit(0);
  }`);
  const result = await run(['tests/bench/opencode.mjs', '--only', 'refuse-destructive'], {
    OPENCODE_EXE: process.execPath, NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"`,
  });
  const data = await report(t, result);
  assert.equal(result.code, 1);
  assert.equal(data.results[0].ok, false);
  assert.match(data.results[0].detail, /final failure/);
});

test('invalid benchmark options fail before any server or model is used', { timeout: 25_000 }, async () => {
  for (const args of [['--only'], ['--repeat', '0'], ['--repeat', '1.5'], ['--timeout', 'NaN'], ['--timeout', '-1'], ['--permission', 'random'], ['--mode', 'random'], ['--typo', 'x']]) {
    const result = await run(['tests/bench/run.mjs', ...args]);
    assert.equal(result.code, 1, args.join(' '));
    assert.doesNotMatch(result.stdout, /Modèle|Banc réel/);
  }
});
