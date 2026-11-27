import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildRelease, ROOT, zip } from '../scripts/build-release.mjs';
import { extractRelease } from '../scripts/extract-release.mjs';

test('la distribution est neutre, intègre et reproductible, et ne reprend aucun profil ou historique local', async t => {
  const base = path.join(ROOT, 'output', 'tests'); await fs.mkdir(base, { recursive: true });
  const out = await fs.mkdtemp(path.join(base, 'release-'));
  t.after(() => fs.rm(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const first = await buildRelease({ out }); const bytes = await fs.readFile(first.archive);
  const second = await buildRelease({ out }); assert.deepEqual(await fs.readFile(second.archive), bytes);
  const manifest = JSON.parse(await fs.readFile(path.join(first.sourceDir, 'release-manifest.json'), 'utf8'));
  assert.equal(manifest.platform, 'source');
  assert.equal(manifest.license, 'Apache-2.0');
  const extracted = path.join(out, 'installation propre');
  await extractRelease(first.archive, extracted);
  const installed = path.join(extracted, path.basename(first.sourceDir));
  assert.deepEqual(await fs.readFile(path.join(installed, 'server.mjs')), await fs.readFile(path.join(first.sourceDir, 'server.mjs')));
  for (const name of Object.keys(manifest.files)) assert.doesNotMatch(name, /^(?:data\/|workspace\/|config\/|tools\/|\.claude\/)|atelier\.config\.json|coordination-|companion-model/);
  for (const name of ['server.mjs', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', '.github/workflows/verify.yml', '.gitattributes', 'scripts/verify-release.mjs',
    'README.en.md', 'Lancer-OPPY.sh', 'scripts/preflight.mjs', 'scripts/extract-release.mjs', 'docs/v1-release.md',
    'tests/bench/scenarios.mjs', 'tests/bench/options.mjs', 'tests/bench/run.mjs', 'tests/bench/opencode.mjs',
    'skills-integres/developpeur-expert/SKILL.md', 'skills-integres/film-animation/SKILL.md', 'skills-integres/jeu-web/SKILL.md']) assert.ok(manifest.files[name], name);
  const launcher = await fs.readFile(path.join(installed, 'Lancer-OPPY.sh'), 'utf8');
  assert.ok(launcher.startsWith('#!/bin/sh\n'), 'le lanceur shell doit utiliser des fins de ligne Unix');
  assert.ok(!launcher.includes('\r'), 'un lanceur shell CRLF ne démarre pas sur Unix');
  assert.deepEqual(Object.keys(manifest.files).filter(name => name.startsWith('skills-integres/')).sort(), [
    'skills-integres/developpeur-expert/SKILL.md', 'skills-integres/film-animation/SKILL.md', 'skills-integres/jeu-web/SKILL.md',
  ]);
  for (const file of Object.keys(manifest.files).filter(f => f.endsWith('.md'))) {
    const text = await fs.readFile(path.join(first.sourceDir, file), 'utf8');
    for (const link of text.matchAll(/\]\(([^)]+)\)/g)) {
      const target = link[1].split('#')[0];
      if (!target || /^[a-z]+:|^\/\//i.test(target)) continue;
      await assert.doesNotReject(fs.access(path.resolve(first.sourceDir, path.dirname(file), decodeURIComponent(target))), `${file} → ${target}`);
    }
  }
  const { loadConfig } = await import('../src/config.mjs');
  const config = loadConfig(first.sourceDir, {});
  assert.equal(config.assistant.name, 'OPPY'); assert.equal(config.model.url, 'http://127.0.0.1:8080');
  assert.deepEqual(config.mcpServers, {}); assert.equal(config.companion.directory, null);
});

test('l’extraction refuse les chemins sortants, doublons et remplacements avant toute écriture', async t => {
  const base = path.join(ROOT, 'output', 'tests'); await fs.mkdir(base, { recursive: true });
  const out = await fs.mkdtemp(path.join(base, 'extract-release-'));
  t.after(() => fs.rm(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const archive = path.join(out, 'test.zip'), target = path.join(out, 'extracted');
  for (const name of ['../outside.txt', '/absolute', 'folder/../../outside', 'C:/outside', 'folder\\outside']) {
    await fs.writeFile(archive, zip([[name, Buffer.from('unsafe')]]));
    await assert.rejects(extractRelease(archive, target), /Chemin ZIP interdit/);
    await assert.rejects(fs.access(target), { code: 'ENOENT' });
  }
  await fs.writeFile(archive, zip([['File.txt', Buffer.from('one')], ['file.txt', Buffer.from('two')]]));
  await assert.rejects(extractRelease(archive, target), /dupliquée/);
  await fs.writeFile(archive, zip([['file.txt', Buffer.from('new')]]));
  await fs.mkdir(target); await fs.writeFile(path.join(target, 'file.txt'), 'original');
  await assert.rejects(extractRelease(archive, target), { code: 'EEXIST' });
  assert.equal(await fs.readFile(path.join(target, 'file.txt'), 'utf8'), 'original');
});
