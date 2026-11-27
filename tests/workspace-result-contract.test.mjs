import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace, globTest } from '../src/workspace.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'workspace-contract-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return new Workspace(root).initialize();
}

test('Windows glob paths are anchored like their slash equivalents', () => {
  assert.equal(globTest('src\\*.js')('src/file.js'), true);
  assert.equal(globTest('src\\*.js')('nested/src/file.js'), false);
});

test('exactly 300 matching files are complete; a 301st makes results partial', async t => {
  const ws = await fixture(t); let count = 300;
  ws.walk = async function* () { for (let i = 0; i < count; i++) yield path.join(ws.root, `file${i}.js`); };
  assert.equal((await ws.find('*.js')).truncated, false);
  count = 301;
  const r = await ws.find('*.js'); assert.equal(r.truncated, true); assert.equal(r.files.length, 300);
});

test('search warns when an oversized file cannot be searched', async t => {
  const ws = await fixture(t);
  await fs.writeFile(path.join(ws.root, 'large.log'), 'a'.repeat(400_001));
  await fs.writeFile(path.join(ws.root, 'small.log'), 'needle');
  const r = await ws.search('needle');
  assert.equal(r.matches.length, 1); assert.equal(r.skipped, 1); assert.equal(r.truncated, true);
});

test('exactly 200 matches are complete; an extra match marks them truncated', async t => {
  const ws = await fixture(t); const file = path.join(ws.root, 'many.txt');
  await fs.writeFile(file, Array(200).fill('needle').join('\n'));
  assert.equal((await ws.search('needle')).truncated, false);
  await fs.appendFile(file, '\nneedle');
  const r = await ws.search('needle'); assert.equal(r.truncated, true); assert.equal(r.matches.length, 200);
});

test('read rejects invalid or out-of-bounds ranges instead of returning misleading lines', async t => {
  const ws = await fixture(t); await fs.writeFile(path.join(ws.root, 'file.txt'), 'one\ntwo');
  for (const range of [{ start: 0 }, { start: 1.5 }, { start: 2, end: 1 }, { start: 3 }])
    await assert.rejects(ws.read('file.txt', range), /plage/i);
  const r = await ws.read('file.txt', { start: 2, end: 2 });
  assert.equal(r.content, '2\ttwo');
});
