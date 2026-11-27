import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';

// search_text runs a model-written regular expression on a worker thread with a time limit. A pattern such as
// (a+)+b takes minutes on a 34-character line; it must end with a message, and the server must keep answering.

async function fixture(t, files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-recherche-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, name), text);
  return new Workspace(root).initialize();
}

test('search_text : une expression régulière trouve les lignes, une requête simple est littérale', async t => {
  const ws = await fixture(t, { 'a.txt': 'foo1\nbar\nfoo22\n', 'b.txt': 'a.b\naxb\n' });
  const r = await ws.search('foo\\d+', { regex: true });
  assert.deepEqual(r.matches.map(m => [m.path, m.line]), [['a.txt', 1], ['a.txt', 3]]);
  const literal = await ws.search('a.b');
  assert.deepEqual(literal.matches.map(m => [m.path, m.line]), [['b.txt', 1]], 'le point n’est pas un joker');
});

test('search_text : une expression qui revient en arrière sans fin est arrêtée avec un message', { timeout: 30_000 }, async t => {
  const ws = await fixture(t, { 'piege.txt': `${'a'.repeat(34)}!\nautre\n` });
  const started = Date.now();
  await assert.rejects(ws.search('(a+)+b', { regex: true, timeoutMs: 500 }), /Expression trop lente/);
  assert.ok(Date.now() - started < 10_000, 'rendu la main sans attendre la fin du calcul');
  const after = await ws.search('autre');
  assert.equal(after.matches.length, 1, 'la recherche suivante fonctionne encore');
});

test('search_text : une expression invalide est refusée avant toute lecture', async t => {
  const ws = await fixture(t, { 'a.txt': 'x\n' });
  await assert.rejects(ws.search('(', { regex: true }), /Expression régulière invalide/);
});
