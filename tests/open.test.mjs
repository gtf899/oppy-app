// Tests for src/open.mjs. A fake spawn is always used: no real window opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { openCommand, openPath } from '../src/open.mjs';

const noCode = () => null;
const withCode = () => 'C:\\Programs\\Microsoft VS Code\\bin\\code';
const SPACED_FILE = 'C:\\Projets\\Mon dossier\\notes.md';

function fakeSpawn(mode) {
  const calls = [];
  const spawnImpl = (file, args, options) => {
    const child = new EventEmitter();
    child.unrefCalled = false;
    child.unref = () => {
      child.unrefCalled = true;
    };
    calls.push({ file, args, options, child });
    setImmediate(() => {
      if (mode === 'error') child.emit('error', new Error('spawn ENOENT'));
      else child.emit('spawn');
    });
    return child;
  };
  return { spawnImpl, calls };
}

test('folder sous Windows passe par explorer.exe avec un seul argument', () => {
  assert.deepEqual(openCommand('folder', SPACED_FILE.replace('\\notes.md', ''), { platform: 'win32', which: noCode }), {
    file: 'explorer.exe',
    args: ['C:\\Projets\\Mon dossier'],
  });
});

test('folder sous macOS passe par open', () => {
  assert.deepEqual(openCommand('folder', '/Users/a/Mon dossier', { platform: 'darwin', which: noCode }), {
    file: 'open',
    args: ['/Users/a/Mon dossier'],
  });
});

test('folder sous Linux passe par xdg-open', () => {
  assert.deepEqual(openCommand('folder', '/home/a/projet', { platform: 'linux', which: noCode }), {
    file: 'xdg-open',
    args: ['/home/a/projet'],
  });
});

test('file avec VS Code présent ouvre le chemin seul sans numéro de ligne', () => {
  assert.deepEqual(openCommand('file', SPACED_FILE, { platform: 'win32', which: withCode }), {
    file: 'code',
    args: [SPACED_FILE],
  });
});

test('file avec VS Code présent et une ligne utilise --goto chemin:ligne', () => {
  assert.deepEqual(openCommand('file', { path: SPACED_FILE, line: 42 }, { platform: 'win32', which: withCode }), {
    file: 'code',
    args: ['--goto', `${SPACED_FILE}:42`],
  });
});

test('file sans VS Code sous Windows ouvre notepad.exe', () => {
  assert.deepEqual(openCommand('file', SPACED_FILE, { platform: 'win32', which: noCode }), {
    file: 'notepad.exe',
    args: [SPACED_FILE],
  });
});

test('file sans VS Code sous macOS utilise open -t', () => {
  assert.deepEqual(openCommand('file', '/Users/a/notes.md', { platform: 'darwin', which: noCode }), {
    file: 'open',
    args: ['-t', '/Users/a/notes.md'],
  });
});

test('file sans VS Code sous Linux utilise xdg-open', () => {
  assert.deepEqual(openCommand('file', '/home/a/notes.md', { platform: 'linux', which: noCode }), {
    file: 'xdg-open',
    args: ['/home/a/notes.md'],
  });
});

test('reveal sous Windows utilise /select, en un seul argument', () => {
  assert.deepEqual(openCommand('reveal', SPACED_FILE, { platform: 'win32', which: noCode }), {
    file: 'explorer.exe',
    args: [`/select,${SPACED_FILE}`],
  });
});

test('reveal sous macOS utilise open -R', () => {
  assert.deepEqual(openCommand('reveal', '/Users/a/Mon dossier/a.txt', { platform: 'darwin', which: noCode }), {
    file: 'open',
    args: ['-R', '/Users/a/Mon dossier/a.txt'],
  });
});

test('reveal sous Linux ouvre le dossier parent avec xdg-open', () => {
  assert.deepEqual(openCommand('reveal', '/home/a/Mon dossier/a.txt', { platform: 'linux', which: noCode }), {
    file: 'xdg-open',
    args: ['/home/a/Mon dossier'],
  });
});

test('un type inconnu lève une erreur', () => {
  assert.throws(() => openCommand('video', 'C:\\a.mp4', { platform: 'win32', which: noCode }), /inconnu/);
});

test('un chemin vide lève une erreur en français', () => {
  assert.throws(() => openCommand('folder', '', { platform: 'linux', which: noCode }), /Chemin manquant/);
});

test('file sans numéro de ligne accepte un objet { path }', () => {
  assert.deepEqual(openCommand('file', { path: '/home/a/x.md' }, { platform: 'linux', which: withCode }), {
    file: 'code',
    args: ['/home/a/x.md'],
  });
});

test('openPath lance le processus détaché, appelle unref et renvoie ok', async () => {
  const { spawnImpl, calls } = fakeSpawn('spawn');
  const result = await openPath('folder', SPACED_FILE.replace('\\notes.md', ''), {
    platform: 'win32',
    which: noCode,
    spawnImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(result.file, 'explorer.exe');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options, { detached: true, stdio: 'ignore', windowsHide: false });
  assert.equal(calls[0].child.unrefCalled, true);
});

test('openPath renvoie ok false quand le processus émet une erreur', async () => {
  const { spawnImpl } = fakeSpawn('error');
  const result = await openPath('file', '/home/a/x.md', { platform: 'linux', which: noCode, spawnImpl });
  assert.equal(result.ok, false);
  assert.match(result.error.message, /ENOENT/);
});

test('openPath refuse un type inconnu sans lancer de processus', async () => {
  const { spawnImpl, calls } = fakeSpawn('spawn');
  await assert.rejects(() => openPath('video', 'C:\\a.mp4', { platform: 'win32', spawnImpl }), /inconnu/);
  assert.equal(calls.length, 0);
});

test('file : si `code` ne démarre pas (.cmd sous Windows), repli sur le Bloc-notes', async () => {
  const calls = [];
  const spawnImpl = (file, args) => {
    const child = new EventEmitter(); child.unref = () => {}; calls.push(file);
    setImmediate(() => (file === 'code' ? child.emit('error', new Error('spawn ENOENT')) : child.emit('spawn')));
    return child;
  };
  const result = await openPath('file', SPACED_FILE, { platform: 'win32', which: withCode, spawnImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['code', 'notepad.exe']);
});

test('un chemin qui commence par un tiret est refusé (injection d’option)', () => {
  for (const kind of ['folder', 'file', 'reveal']) assert.throws(() => openCommand(kind, '--install-extension x', { platform: 'win32', which: withCode }), /tiret/);
});
