import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'workspace-revision-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return new Workspace(root).initialize();
}

test('full and paged reads identify the same actual file revision, including BOM', async t => {
  const ws = await fixture(t); await ws.write('a.ps1', 'é\nline2\n');
  const full = await ws.read('a.ps1'); const range = await ws.read('a.ps1', { start: 2, end: 2 });
  assert.match(full.revision, /^[a-f0-9]{64}$/); assert.equal(full.revision, range.revision);
  assert.equal(full.content.startsWith('\uFEFF'), false);
  const saved = await ws.write('a.ps1', 'updated', { expectedRevision: full.revision });
  assert.notEqual(saved.revision, full.revision); assert.equal(saved.revision, (await ws.read('a.ps1')).revision);
});

test('a stale whole-file replacement cannot destroy an external edit', async t => {
  const ws = await fixture(t); await ws.write('a.js', 'original'); const read = await ws.read('a.js');
  await fs.writeFile(path.join(ws.root, 'a.js'), 'external edit');
  await assert.rejects(ws.write('a.js', 'replacement', { expectedRevision: read.revision }), /changé depuis/);
  assert.equal((await ws.read('a.js')).content, 'external edit');
});

test('a replacement rechecks the file even when called by a trusted workspace user', async t => {
  const ws = await fixture(t); await ws.write('a.js', 'original');
  const keep = ws.keepVersion.bind(ws);
  ws.keepVersion = async target => { const version = await keep(target); await fs.writeFile(target, 'external edit'); return version; };
  await assert.rejects(ws.write('a.js', 'replacement'), /changé depuis/);
  assert.equal((await ws.read('a.js')).content, 'external edit');
});

test('a concurrently created file is never replaced by a new-file write', async t => {
  const ws = await fixture(t); const original = fs.writeFile;
  fs.writeFile = async (file, ...args) => {
    const result = await original(file, ...args);
    if (path.basename(file).startsWith('.atelier-')) await original(path.join(ws.root, 'new.js'), 'external file');
    return result;
  };
  try { await assert.rejects(ws.write('new.js', 'replacement'), /EEXIST|existe/); }
  finally { fs.writeFile = original; }
  assert.equal((await ws.read('new.js')).content, 'external file');
  assert.deepEqual((await fs.readdir(ws.root)).filter(name => name.startsWith('.atelier-')), []);
});

test('filesystems without hard links still create files and preserve existing destinations', async t => {
  const ws = await fixture(t); const original = fs.link;
  fs.link = async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); };
  try {
    await ws.write('new.js', 'new');
    assert.equal((await ws.read('new.js')).content, 'new');
  } finally { fs.link = original; }
});

test('file tools require the read revision before a whole-file replacement, while targeted editing remains available', async t => {
  const ws = await fixture(t); await ws.write('a.js', 'original');
  const h = new Harness({ workspace: ws, store: { touch() {} }, connections: {}, system: { checkSyntax: async () => null } }); t.after(() => h.close());
  const session = { mode: 'work' }; const env = { ws, emit() {}, signal: new AbortController().signal };
  const call = name => ({ id: name, function: { name } });
  await assert.rejects(h.execute(session, call('write_file'), { path: 'a.js', content: 'blind replacement' }, env), /expected_revision/);
  assert.equal((await ws.read('a.js')).content, 'original');
  const read = await h.execute(session, call('read_file'), { path: 'a.js' }, env);
  await h.execute(session, call('write_file'), { path: 'a.js', content: 'replacement', expected_revision: read.revision }, env);
  assert.equal((await ws.read('a.js')).content, 'replacement');
  await h.execute(session, call('edit_file'), { path: 'a.js', old_text: 'replacement', new_text: 'targeted' }, env);
  assert.equal((await ws.read('a.js')).content, 'targeted');
  await h.execute(session, call('write_file'), { path: 'new.js', content: 'new' }, env);
  assert.equal((await ws.read('new.js')).content, 'new');
});
