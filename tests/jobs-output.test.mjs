import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Jobs, runCommand } from '../src/system.mjs';

function fixture() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  const jobs = new Jobs({ spawnImpl: () => child });
  const id = jobs.start('test', { cwd: '.' });
  return { child, jobs, id };
}

test('background output decodes split UTF-8 independently for each stream', () => {
  const { child, jobs, id } = fixture();
  const text = Buffer.from('été 🌿');
  child.stdout.emit('data', text.subarray(0, 1));
  child.stderr.emit('data', Buffer.from('!'));
  child.stdout.emit('data', text.subarray(1));
  child.stdout.emit('end'); child.stderr.emit('end');
  assert.equal(jobs.read(id).output, '!été 🌿');
});

test('background truncation reports unread loss only until it is read', () => {
  const { child, jobs, id } = fixture();
  child.stdout.emit('data', Buffer.from('a'.repeat(100_001)));
  assert.equal(jobs.read(id).truncated, true);
  child.stdout.emit('data', Buffer.from('ok'));
  const next = jobs.read(id);
  assert.equal(next.output, 'ok');
  assert.equal(next.truncated, undefined);
});

test('an already cancelled command never starts', async () => {
  const controller = new AbortController(); controller.abort();
  const result = await runCommand('node -e "process.exit(0)"', { cwd: '.', signal: controller.signal });
  assert.equal(result.exit_code, -1);
  assert.match(result.stopped, /arrêtée/);
  assert.equal(result.seconds, 0);
});
