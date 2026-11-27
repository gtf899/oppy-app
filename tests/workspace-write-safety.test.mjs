import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'write-safety-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return new Workspace(root).initialize();
}

test('edit refuses to overwrite a file changed after it was read', async t => {
  const ws = await fixture(t); const file = path.join(ws.root, 'file.txt');
  await fs.writeFile(file, 'original');
  const write = ws.write.bind(ws);
  ws.write = async (...args) => { await fs.writeFile(file, 'external change'); return write(...args); };
  await assert.rejects(ws.edit('file.txt', 'original', 'edited'), /changé depuis sa lecture/);
  assert.equal(await fs.readFile(file, 'utf8'), 'external change');
});

test('edit rechecks after saving the previous version', async t => {
  const ws = await fixture(t); const file = path.join(ws.root, 'file.txt');
  await fs.writeFile(file, 'original');
  const keep = ws.keepVersion.bind(ws);
  ws.keepVersion = async target => { const version = await keep(target); await fs.writeFile(file, 'external change'); return version; };
  await assert.rejects(ws.edit('file.txt', 'original', 'edited'), /changé depuis sa lecture/);
  assert.equal(await fs.readFile(file, 'utf8'), 'external change');
  assert.equal((await fs.readdir(ws.root)).filter(name => name.startsWith('.atelier-') && name !== '.atelier-versions').length, 0);
});

test('write rejects NUL content instead of creating an unreadable binary file', async t => {
  const ws = await fixture(t);
  await assert.rejects(ws.write('file.txt', 'hello\0world'), /caractère nul/);
  await assert.rejects(fs.stat(path.join(ws.root, 'file.txt')), { code: 'ENOENT' });
});

test('PowerShell BOM counts toward file size limit', async t => {
  const ws = await fixture(t);
  const text = 'a'.repeat(399_998) + 'é';
  await assert.rejects(ws.write('file.ps1', text), /marque UTF-8 comprise/);
  await assert.rejects(fs.stat(path.join(ws.root, 'file.ps1')), { code: 'ENOENT' });
});
