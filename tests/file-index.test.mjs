// Tests for src/file-index.mjs: file listing, fuzzy search and @mention helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_IGNORE, applyMention, extractMentions, listProjectFiles, parseMention, searchFiles,
} from '../src/file-index.mjs';

// Creates a temporary project with the given relative files, runs fn, then removes it.
async function withTree(files, fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'file-index-'));
  try {
    for (const f of files) {
      const abs = path.join(root, ...f.split('/'));
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, 'x');
    }
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const paths = (list) => list.map((e) => e.path).sort();

test('listProjectFiles ignore les dossiers par défaut et les .atelier-*', async () => {
  const files = [
    'node_modules/x.js', '.git/HEAD', '.atelier-versions/v1.json', '.atelier-cache/c',
    'dist/bundle.js', 'build/x.js', '.env', 'src/app.mjs',
  ];
  await withTree(files, async (root) => {
    assert.deepEqual(paths(await listProjectFiles(root)), ['.env', 'src', 'src/app.mjs']);
  });
  assert.ok(DEFAULT_IGNORE.includes('node_modules'));
  assert.ok(DEFAULT_IGNORE.includes('.atelier-versions'));
});

test('ignore personnalisé remplace la liste par défaut', async () => {
  await withTree(['src/a.mjs', 'node_modules/y.js'], async (root) => {
    const list = await listProjectFiles(root, { ignore: ['src'] });
    assert.deepEqual(paths(list), ['node_modules', 'node_modules/y.js']);
  });
});

test('listProjectFiles respecte limit', async () => {
  const files = Array.from({ length: 10 }, (_, i) => `f${i}.txt`);
  await withTree(files, async (root) => {
    assert.equal((await listProjectFiles(root, { limit: 4 })).length, 4);
  });
});

test('listProjectFiles respecte maxDepth', async () => {
  await withTree(['a/b/c/d.txt'], async (root) => {
    const list = await listProjectFiles(root, { maxDepth: 2 });
    assert.deepEqual(list.map((e) => e.path), ['a', 'a/b']);
  });
});

test('listProjectFiles marque les dossiers dir: true sans / final', async () => {
  await withTree(['src/lib/a.mjs'], async (root) => {
    const list = await listProjectFiles(root);
    assert.deepEqual(list, [
      { path: 'src', dir: true },
      { path: 'src/lib', dir: true },
      { path: 'src/lib/a.mjs', dir: false },
    ]);
  });
});

test('listProjectFiles parcourt en largeur avec dossiers triés', async () => {
  await withTree(['b/x.txt', 'a/y/z.txt', 'top.md'], async (root) => {
    const list = await listProjectFiles(root);
    assert.deepEqual(list.map((e) => e.path), ['a', 'b', 'top.md', 'a/y', 'b/x.txt', 'a/y/z.txt']);
  });
});

test('listProjectFiles ne suit pas les liens symboliques', async (t) => {
  await withTree(['real/a.txt', 'docs/note.md'], async (root) => {
    try {
      await symlink(path.join(root, 'real'), path.join(root, 'alias'), 'junction');
    } catch (err) {
      t.skip(`liens symboliques non autorisés (${err.code})`);
      return;
    }
    try {
      await symlink(path.join(root, 'docs', 'note.md'), path.join(root, 'link.md'), 'file');
    } catch {
      // file link not permitted: the directory check below still applies
    }
    const p = paths(await listProjectFiles(root));
    assert.ok(p.includes('real/a.txt'));
    assert.ok(!p.some((x) => x === 'alias' || x.startsWith('alias/') || x === 'link.md'));
  });
});

test('searchFiles avec requête vide : fichiers peu profonds, puis alphabétique, sans dossiers', () => {
  const entries = [
    { path: 'src', dir: true },
    { path: 'b.txt', dir: false },
    { path: 'a/z.txt', dir: false },
    { path: 'a.md', dir: false },
    { path: 'deep/x/y.md', dir: false },
  ];
  assert.deepEqual(searchFiles(entries, ''), [
    { path: 'a.md', dir: false },
    { path: 'b.txt', dir: false },
    { path: 'a/z.txt', dir: false },
    { path: 'deep/x/y.md', dir: false },
  ]);
  assert.equal(searchFiles(entries, '', 2).length, 2);
});

test('searchFiles classe : nom exact > préfixe > nom contient > chemin contient > sous-séquence', () => {
  const entries = [
    { path: 'deep/app.mjs/index.md', dir: false },
    { path: 'app/util.mjs', dir: false },
    { path: 'lib/myapp.mjs', dir: false },
    { path: 'app.mjs.bak', dir: false },
    { path: 'x/app.mjs', dir: false },
    { path: 'zzz.txt', dir: false },
  ];
  assert.deepEqual(searchFiles(entries, 'app.mjs').map((e) => e.path), [
    'x/app.mjs', 'app.mjs.bak', 'lib/myapp.mjs', 'deep/app.mjs/index.md', 'app/util.mjs',
  ]);
});

test('searchFiles à score égal : chemin le plus court d abord', () => {
  const entries = [{ path: 'a/bb/util.js', dir: false }, { path: 'a/util.js', dir: false }];
  assert.deepEqual(searchFiles(entries, 'util').map((e) => e.path), ['a/util.js', 'a/bb/util.js']);
});

test('searchFiles ignore les accents', () => {
  const entries = [{ path: 'docs/Été.md', dir: false }, { path: 'docs/autre.md', dir: false }];
  assert.deepEqual(searchFiles(entries, 'ete').map((e) => e.path), ['docs/Été.md']);
  assert.deepEqual(searchFiles(entries, 'été').map((e) => e.path), ['docs/Été.md']);
  assert.deepEqual(searchFiles(entries, 'ÉTÉ').map((e) => e.path), ['docs/Été.md']);
});

test('searchFiles est insensible à la casse', () => {
  const entries = [{ path: 'README.md', dir: false }];
  assert.deepEqual(searchFiles(entries, 'readme').map((e) => e.path), ['README.md']);
  assert.deepEqual(searchFiles(entries, 'ReadMe').map((e) => e.path), ['README.md']);
});

test('searchFiles exclut les non-correspondances, accepte la sous-séquence et borne à n', () => {
  const entries = [
    { path: 'src/parser/index.mjs', dir: false },
    { path: 'a1.txt', dir: false },
    { path: 'a2.txt', dir: false },
    { path: 'a3.txt', dir: false },
  ];
  assert.deepEqual(searchFiles(entries, 'zzzq'), []);
  assert.deepEqual(searchFiles(entries, 'sPi').map((e) => e.path), ['src/parser/index.mjs']);
  assert.equal(searchFiles(entries, 'a', 2).length, 2);
});

test('parseMention renvoie le mot sous le curseur', () => {
  assert.deepEqual(parseMention('lis @src/fi', 11), { start: 4, end: 11, query: 'src/fi' });
  assert.deepEqual(parseMention('@abc def', 2), { start: 0, end: 2, query: 'a' });
  assert.deepEqual(parseMention('@', 1), { start: 0, end: 1, query: '' });
});

test('parseMention renvoie null hors mention, pour un e-mail ou un curseur avant le @', () => {
  assert.equal(parseMention('mail@test.com', 13), null);
  assert.equal(parseMention('bonjour', 7), null);
  assert.equal(parseMention('@a b', 4), null);
  assert.equal(parseMention('a @', 2), null);
});

test('applyMention insère le chemin avec un espace final', () => {
  const text = 'lis @src/fi fin';
  const r = applyMention(text, parseMention(text, 11), 'src/file-index.mjs');
  assert.equal(r.text, 'lis @src/file-index.mjs  fin');
  assert.equal(r.text.slice(0, r.caret), 'lis @src/file-index.mjs ');
});

test('applyMention entoure de guillemets un chemin avec espace', () => {
  const r = applyMention('@ma', { start: 0, end: 3, query: 'ma' }, 'mon dossier/a.md');
  assert.equal(r.text, '@"mon dossier/a.md" ');
  assert.equal(r.caret, r.text.length);
});

test('extractMentions lit les chemins simples et entre guillemets', () => {
  assert.deepEqual(
    extractMentions('regarde @src/a.mjs et @"mon dossier/b c.md".'),
    ['src/a.mjs', 'mon dossier/b c.md'],
  );
  assert.deepEqual(extractMentions('voir @src/a.mjs.'), ['src/a.mjs']);
});

test('extractMentions ignore les e-mails, les guillemets non fermés et les doublons', () => {
  assert.deepEqual(extractMentions('écris à bob@example.com ou @x'), ['x']);
  assert.deepEqual(extractMentions('@"abc'), []);
  assert.deepEqual(extractMentions('@a @a @b'), ['a', 'b']);
  assert.deepEqual(extractMentions(''), []);
});

test('extractMentions est limité à 8 chemins', () => {
  const text = Array.from({ length: 10 }, (_, i) => `@f${i}`).join(' ');
  assert.deepEqual(extractMentions(text), ['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7']);
});
