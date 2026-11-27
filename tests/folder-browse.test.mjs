// Le sélecteur de dossier tactile (téléphone) : il ne liste que les racines permises et ce qu'elles contiennent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browseFolders, createFolder, listDrives } from '../src/system.mjs';

function tree() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'noeud-browse-')));
  for (const d of ['racine/projet-a/src', 'racine/projet-b', 'racine/.cache', 'racine/node_modules/x', 'racine/prive/notes', 'dehors/secret', 'bac'])
    fs.mkdirSync(path.join(base, d), { recursive: true });
  fs.writeFileSync(path.join(base, 'racine', 'lisez-moi.txt'), 'pas un dossier');
  return base;
}
const options = base => ({
  roots: [{ path: path.join(base, 'bac'), label: 'Bac à sable', kind: 'sandbox' }, { path: path.join(base, 'racine') }, { path: path.join(base, 'absente') }],
  privateFolders: [path.join(base, 'racine', 'prive')], home: path.join(base, 'personne'),
});

test('sans chemin : les racines existantes, bac à sable en premier', () => {
  const base = tree();
  const { roots } = browseFolders(options(base));
  assert.deepEqual(roots.map(r => [r.name, r.kind]), [['Bac à sable', 'sandbox'], ['racine', 'root']]);
  // « racine » contient un dossier privé : elle se parcourt, mais ne se choisit pas entière.
  assert.deepEqual(roots.map(r => r.selectable), [true, false]);
  assert.match(roots[1].reason, /privées/);
});

test('dans une racine : sous-dossiers triés, cachés et privés exclus, pas de parent au-dessus', () => {
  const base = tree();
  const r = browseFolders({ ...options(base), target: path.join(base, 'racine') });
  assert.deepEqual(r.folders.map(f => f.name), ['projet-a', 'projet-b']);
  assert.equal(r.parent, null);
  assert.equal(r.root, path.join(base, 'racine'));
  const deeper = browseFolders({ ...options(base), target: path.join(base, 'racine', 'projet-a') });
  assert.equal(deeper.parent, path.join(base, 'racine'));
  assert.deepEqual(deeper.folders.map(f => f.name), ['src']);
});

test('jamais hors des racines : chemin extérieur, remontée par .., dossier privé', () => {
  const base = tree();
  assert.throws(() => browseFolders({ ...options(base), target: path.join(base, 'dehors') }), /hors des dossiers/);
  assert.throws(() => browseFolders({ ...options(base), target: path.join(base, 'racine', '..', 'dehors') }), /hors des dossiers/);
  assert.throws(() => browseFolders({ ...options(base), target: path.join(base, 'racine', 'prive') }), /privées/);
  assert.throws(() => browseFolders({ ...options(base), target: 'racine' }), /absolu/);
});

test('un lien qui mène hors des racines n’est pas suivi', t => {
  const base = tree();
  try { fs.symlinkSync(path.join(base, 'dehors'), path.join(base, 'racine', 'raccourci'), 'junction'); }
  catch { return t.skip('liens non permis ici'); }
  const r = browseFolders({ ...options(base), target: path.join(base, 'racine') });
  assert.ok(!r.folders.some(f => f.name === 'raccourci'));
  assert.throws(() => browseFolders({ ...options(base), target: path.join(base, 'racine', 'raccourci') }), /hors des dossiers/);
});

test('une racine trop large se parcourt mais ne se choisit pas', () => {
  const base = tree();
  const home = path.join(base, 'racine');
  const r = browseFolders({ ...options(base), home, target: home });
  assert.equal(r.selectable, false);
  assert.match(r.reason, /personnel/);
  assert.ok(r.folders.every(f => f.selectable));
});

test('avec les fichiers : listés à part, triés, fichiers système cachés, dates données', () => {
  const base = tree();
  fs.writeFileSync(path.join(base, 'racine', 'b.txt'), 'b'); fs.writeFileSync(path.join(base, 'racine', 'desktop.ini'), 'x');
  const r = browseFolders({ ...options(base), target: path.join(base, 'racine'), withFiles: true });
  assert.deepEqual(r.files.map(f => f.name), ['b.txt', 'lisez-moi.txt']);
  assert.equal(r.files[1].size, 'pas un dossier'.length);
  assert.ok(r.folders.every(f => typeof f.modified === 'number'));
  assert.equal(browseFolders({ ...options(base), target: path.join(base, 'racine') }).files, undefined, 'sans withFiles, pas de fichiers');
});

test('nouveau dossier : créé dans une racine, refusé dehors, dans le privé, en double ou mal nommé', () => {
  const base = tree();
  const made = createFolder({ ...options(base), parent: path.join(base, 'racine', 'projet-b'), name: '  mon-jeu  ' });
  assert.equal(made.path, path.join(base, 'racine', 'projet-b', 'mon-jeu'));
  assert.ok(fs.statSync(made.path).isDirectory()); assert.equal(made.selectable, true);
  assert.throws(() => createFolder({ ...options(base), parent: path.join(base, 'racine', 'projet-b'), name: 'mon-jeu' }), /déjà/);
  assert.throws(() => createFolder({ ...options(base), parent: path.join(base, 'dehors'), name: 'x' }), /hors des dossiers/);
  assert.throws(() => createFolder({ ...options(base), parent: path.join(base, 'racine', 'prive'), name: 'x' }), /privées/);
  for (const bad of ['', '..', 'a/b', 'a\b', 'CON', 'fin.', 'x'.repeat(121)])
    assert.throws(() => createFolder({ ...options(base), parent: path.join(base, 'racine'), name: bad }), /requis|invalide|trop long/, bad);
  assert.ok(!fs.existsSync(path.join(base, 'dehors', 'x')));
});

test('racines emboîtées : on remonte jusqu’à la plus large (comme du Bureau vers le disque)', () => {
  const base = tree();
  const opts = { ...options(base), roots: [{ path: path.join(base, 'racine', 'projet-a') , label: 'Projet' }, { path: path.join(base, 'racine') }] };
  const r = browseFolders({ ...opts, target: path.join(base, 'racine', 'projet-a', 'src') });
  assert.equal(r.root, path.join(base, 'racine'));
  assert.equal(r.parent, path.join(base, 'racine', 'projet-a'));
});

test('disques : chaque lettre présente, avec l’espace libre à l’accueil', { skip: process.platform !== 'win32' }, () => {
  const drives = listDrives({ now: 1 });
  assert.ok(drives.length >= 1 && drives.every(d => /^[C-Z]:$/.test(d.path.slice(0, 2)) && d.path.length === 3 && d.kind === "drive"));
  const { roots } = browseFolders({ roots: drives, privateFolders: [] });
  const c = roots.find(r => r.kind === 'drive');
  assert.ok(c.total > 0 && c.free >= 0 && c.free <= c.total);
  assert.equal(c.selectable, false, 'un disque entier ne se choisit pas');
});
