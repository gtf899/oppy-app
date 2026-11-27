import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';
import { projectOverview } from '../src/project-overview.mjs';
import { Harness } from '../src/harness.mjs';
import { Store } from '../src/store.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'project-overview-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const ws = await new Workspace(path.join(root, 'project')).initialize();
  return { root, ws };
}

test('inspecte les scripts et dépendances sans les exécuter ni lire les secrets', async t => {
  const { ws } = await fixture(t);
  await ws.write('package.json', JSON.stringify({ name: 'example', packageManager: 'pnpm@9', scripts: { test: 'node --test', postinstall: 'write-secret' }, dependencies: { express: '1' }, devDependencies: { typescript: '1' } }));
  await ws.write('pnpm-lock.yaml', 'lockfileVersion: 9'); await ws.write('AGENTS.md', 'Consignes'); await ws.write('.env', 'VERY_PRIVATE=secret');
  const original = ws.read.bind(ws); const reads = [];
  ws.read = async file => { reads.push(file); return original(file); };
  const got = await projectOverview(ws, '.', { gitInfo: async folder => { assert.equal(folder, ws.root); return { branch: 'main', dirty: 2 }; } });
  assert.deepEqual(reads, ['package.json']);
  assert.equal(got.node.scripts.test, 'node --test'); assert.equal(got.node.packageManager, 'pnpm@9');
  assert.deepEqual(got.node.dependencies, ['express', 'typescript']); assert.deepEqual(got.lockfiles, ['pnpm-lock.yaml']);
  assert.deepEqual(got.git, { branch: 'main', dirty: 2 }); assert.deepEqual(got.instructions, ['AGENTS.md']);
  assert.equal(JSON.stringify(got).includes('VERY_PRIVATE'), false);
});

test('un sous-projet, un manifeste invalide et un projet sans Git restent explorables', async t => {
  const { ws } = await fixture(t);
  await ws.write('apps/api/package.json', '{ broken'); await ws.write('apps/api/pyproject.toml', '[project]');
  const got = await projectOverview(ws, 'apps/api', { gitInfo: async () => { throw new Error('no git'); } });
  assert.equal(got.git, null); assert.equal(got.node, undefined);
  assert.equal(got.manifestError.path, 'apps/api/package.json'); assert.ok(got.manifests.includes('pyproject.toml'));
  await assert.rejects(projectOverview(ws, '../outside'), /interdit|hors/);
});

test('les métadonnées volumineuses sont bornées avec une troncature explicite', async t => {
  const { ws } = await fixture(t);
  const scripts = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`test:${i}`, 'a'.repeat(1000)]));
  await ws.write('package.json', JSON.stringify({ scripts, dependencies: Array(100).fill('invalid') }));
  for (let i = 0; i < 65; i++) await ws.write(`file-${i}.txt`, 'x');
  const got = await projectOverview(ws);
  assert.equal(got.truncated, true); assert.equal(got.node.scriptsTruncated, true);
  assert.equal(Object.keys(got.node.scripts).length, 20); assert.deepEqual(got.node.dependencies, []);
  assert.ok(JSON.stringify(got).length <= 12000);
});

test('inspect_project est disponible en mode plan et ne contourne pas les permissions', async t => {
  const { root, ws } = await fixture(t);
  const store = new Store(path.join(root, 'data'));
  let commands = 0;
  const h = new Harness({ store, workspace: ws, connections: {}, system: { gitInfo: async () => null, runCommand: async () => { commands++; } } });
  const session = store.create('work'); session.permission = 'plan';
  const tools = h.toolNames(session); assert.ok(tools.includes('inspect_project')); assert.ok(!tools.includes('run_command'));
  const got = await h.execute(session, { id: 'overview', function: { name: 'inspect_project' } }, {}, { ws, signal: new AbortController().signal, emit: () => {} });
  assert.equal(got.path, '.'); assert.equal(commands, 0);
  const refused = await h.execute(session, { id: 'run', function: { name: 'run_command' } }, { command: 'npm test' }, { ws, signal: new AbortController().signal, emit: () => {} });
  assert.equal(refused.plan_mode, true); assert.equal(commands, 0);
});
