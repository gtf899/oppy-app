import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';

// edit_file: a passage copied without the exact spaces of the file (indentation, trailing spaces) is still
// found when it is unique. The exact match stays preferred, and ambiguous or absent passages are still refused.

async function fixture(t, content) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-edition-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  await fs.writeFile(path.join(root, 'a.js'), content);
  const ws = await new Workspace(root).initialize();
  return { ws, read: async () => fs.readFile(path.join(root, 'a.js'), 'utf8') };
}

test('edit : une copie exacte reste la voie normale, sans marque', async t => {
  const { ws, read } = await fixture(t, 'un\ndeux\ntrois\n');
  const r = await ws.edit('a.js', 'deux', 'DEUX');
  assert.equal(r.replaced, 1); assert.equal(r.approximate, undefined);
  assert.equal(await read(), 'un\nDEUX\ntrois\n');
});

test('edit : l’indentation copiée sans espaces prend celle du fichier', async t => {
  const { ws, read } = await fixture(t, 'function f() {\n    a();\n    b();\n}\n');
  const r = await ws.edit('a.js', 'a();\nb();', 'a2();\nb2();');
  assert.equal(r.approximate, true); assert.equal(r.replaced, 1);
  assert.equal(await read(), 'function f() {\n    a2();\n    b2();\n}\n');
});

test('edit : un passage copié avec trop d’espaces est recalé sur le fichier', async t => {
  const { ws, read } = await fixture(t, 'if (a) {\n    if (x) {\n        y();\n    }\n}\n');
  await ws.edit('a.js', '        if (x) {\n            y();\n        }', '        if (x) {\n            z();\n        }');
  assert.equal(await read(), 'if (a) {\n    if (x) {\n        z();\n    }\n}\n');
});

test('edit : les espaces en fin de ligne du fichier ne bloquent pas le passage', async t => {
  const { ws, read } = await fixture(t, 'const a = 1;   \nconst b = 2;\n');
  const r = await ws.edit('a.js', 'const a = 1;\nconst b = 2;', 'const a = 3;\nconst b = 2;');
  assert.equal(r.approximate, true);
  assert.equal(await read(), 'const a = 3;\nconst b = 2;\n');
});

test('edit : un passage ambigu à espaces près est refusé sans all=true, et all=true les remplace tous', async t => {
  const original = 'if (a) {\n    x();\n    y();\n}\nif (b) {\n        x();\n        y();\n}\n';
  const { ws, read } = await fixture(t, original);
  await assert.rejects(ws.edit('a.js', 'x();\ny();', 'z();'), /apparaît 2 fois, à espaces près/);
  assert.equal(await read(), original, 'rien n’a changé');
  const r = await ws.edit('a.js', 'x();\ny();', 'z();', true);
  assert.equal(r.replaced, 2);
  assert.equal(await read(), 'if (a) {\n    z();\n}\nif (b) {\n        z();\n}\n');
});

test('edit : un passage exact ambigu reste refusé tel quel', async t => {
  const { ws, read } = await fixture(t, 'x();\n  x();\n');
  await assert.rejects(ws.edit('a.js', 'x();', 'y();'), /apparaît 2 fois\. /);
  assert.equal(await read(), 'x();\n  x();\n');
});

test('edit : un passage absent, ou fait seulement d’espaces, reste refusé', async t => {
  const { ws, read } = await fixture(t, 'un\ndeux\n');
  await assert.rejects(ws.edit('a.js', 'trois', 'x'), /introuvable/);
  await assert.rejects(ws.edit('a.js', '   \n', 'x'), /introuvable/);
  assert.equal(await read(), 'un\ndeux\n');
});

test('edit : un fichier en CRLF accepte aussi le passage à espaces près', async t => {
  const { ws, read } = await fixture(t, 'a\r\n    b\r\n    c\r\n');
  const r = await ws.edit('a.js', 'b\nc', 'B\nC');
  assert.equal(r.approximate, true);
  assert.equal(await read(), 'a\r\n    B\r\n    C\r\n');
});
