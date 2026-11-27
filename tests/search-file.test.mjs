import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';

test('search_text et find_files acceptent un fichier comme portée (régression du banc réel : 0 résultat)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-sf-'));
  try {
    await fs.writeFile(path.join(root, 'access.log'), 'a req=r1\nb req=r1777 duration_ms=9341\n');
    await fs.mkdir(path.join(root, 'sub')); await fs.writeFile(path.join(root, 'sub', 'other.log'), 'req=r1777\n');
    const ws = await new Workspace(root, { versionsDir: path.join(root, '.v') }).initialize();
    const one = await ws.search('req=r1777', { relative: 'access.log' });
    assert.equal(one.files, 1); assert.deepEqual(one.matches.map(m => `${m.path}:${m.line}`), ['access.log:2']);
    assert.equal((await ws.search('req=r1777', { relative: '.' })).matches.length, 2);
    assert.deepEqual((await ws.find('access.log', 'access.log')).files, ['access.log']);
    await assert.rejects(ws.search('x', { relative: '../hors' }));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
