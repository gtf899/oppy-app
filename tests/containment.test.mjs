import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isWithin } from '../src/containment.mjs';
import { Workspace } from '../src/workspace.mjs';
import { resolveMedia } from '../src/media.mjs';
import { checkFolder } from '../src/system.mjs';

// Containment compares path segments. A text prefix check used to refuse every name that
// starts with two dots ("..notes", "..clip.mp4"), and let a path on another drive through.

test('isWithin : dedans, soi-même, dehors, et noms qui commencent par deux points', () => {
  const root = path.resolve('/srv/projet');
  assert.equal(isWithin(root, path.join(root, 'src', 'a.js')), true);
  assert.equal(isWithin(root, root), true);
  assert.equal(isWithin(root, root, { self: false }), false);
  assert.equal(isWithin(root, path.join(root, '..notes')), true, 'un nom « ..notes » est dedans');
  assert.equal(isWithin(root, path.join(root, '..notes', 'a.txt')), true);
  assert.equal(isWithin(root, path.join(root, '..')), false);
  assert.equal(isWithin(root, path.resolve(root, '..', 'autre')), false);
  assert.equal(isWithin(root, path.resolve('/srv/projet-voisin')), false, 'un préfixe de nom n’est pas un dossier parent');
});

test('isWithin : un autre lecteur Windows est dehors', { skip: process.platform !== 'win32' }, () => {
  assert.equal(isWithin('C:\\projet', 'D:\\projet\\a.txt'), false);
});

test('Workspace : accepte « ..notes » et refuse toujours la remontée', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-contenu-'));
  try {
    await fs.mkdir(path.join(root, '..notes'));
    await fs.writeFile(path.join(root, '..notes', 'a.txt'), 'x');
    const ws = await new Workspace(root).initialize();
    // The path stays under the root as given (a Windows short name such as RUNNER~1 included); containment is checked on real paths.
    assert.equal(await ws.resolve('..notes/a.txt'), path.join(ws.root, '..notes', 'a.txt'));
    assert.equal(await ws.resolve('..notes/nouveau.txt', true), path.join(ws.root, '..notes', 'nouveau.txt'));
    for (const p of ['..', '../x', 'src/../../x', '..\\x']) {
      await assert.rejects(ws.resolve(p, true), /Chemin/, `${p} refusé`);
    }
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
});

test('resolveMedia : un fichier « ..clip.mp4 » du dossier est servi, les remontées sont refusées', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-media-'));
  try {
    const root = path.join(base, 'videos'); const outside = path.join(base, 'dehors');
    await fs.mkdir(root); await fs.mkdir(outside);
    await fs.writeFile(path.join(root, '..clip.mp4'), 'x');
    await fs.writeFile(path.join(outside, 'secret.mp4'), 'x');
    const served = resolveMedia([root], path.join(root, '..clip.mp4'));
    assert.equal(served.type, 'video/mp4');
    assert.equal(resolveMedia([root], path.join(root, '..', 'dehors', 'secret.mp4')).status, 403);
    assert.equal(resolveMedia([root], path.join(outside, 'secret.mp4')).status, 403);
  } finally { await fs.rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
});

test('un dossier privé déclaré par un autre chemin (jonction, lien, nom court) reste fermé', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-prive-'));
  try {
    const real = path.join(base, 'vrai'); await fs.mkdir(path.join(real, 'projet'), { recursive: true });
    const link = path.join(base, 'lien'); await fs.symlink(real, link, 'junction');
    assert.throws(() => checkFolder(path.join(real, 'projet'), { privateFolders: [link], home: '' }), /privées/, 'déclaré par le lien, demandé par le vrai chemin');
    assert.throws(() => checkFolder(link, { privateFolders: [real], home: '' }), /privées/, 'déclaré par le vrai chemin, demandé par le lien');
    assert.equal(checkFolder(base, { privateFolders: [], home: '' }) !== null, true);
  } finally { await fs.rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
});
