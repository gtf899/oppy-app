import test from 'node:test';
import assert from 'node:assert/strict';
import { Jobs } from '../src/system.mjs';

const command = 'node -e "console.log(\'pret\'); setInterval(() => {}, 1000)"';
const until = async (check, ms = 8000) => { for (let i = 0; i < ms / 100 && !check(); i++) await new Promise(r => setTimeout(r, 100)); return check(); };

// A shell stopped before it has started its own child used to leave that child running (the tree snapshot missed it).
test('background processes: stopped right after their start, nothing is left running', async t => {
  const jobs = new Jobs({ max: 6 }); t.after(() => jobs.stopAll());
  const ids = [];
  for (const delay of [0, 0, 40, 150]) {
    ids.push(jobs.start(command, { cwd: process.cwd() }));
    await new Promise(r => setTimeout(r, delay));
    jobs.stop(ids.at(-1));
  }
  assert.ok(await until(() => ids.every(id => !jobs.get(id).running)), 'every process stopped, whatever the delay');
});

test('background processes: stopAll ends everything, however young', async t => {
  const jobs = new Jobs({ max: 6 }); t.after(() => jobs.stopAll());
  const ids = [jobs.start(command, { cwd: process.cwd() }), jobs.start(command, { cwd: process.cwd() })];
  jobs.stopAll();
  assert.ok(await until(() => ids.every(id => !jobs.get(id).running)));
});
