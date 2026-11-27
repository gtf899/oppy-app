import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';

function workspaceWithFiles(count) {
  const workspace = new Workspace(path.resolve('synthetic-project'));
  workspace.walk = async function* (_relative, limit) {
    for (let i = 0; i < Math.min(count, limit); i++) yield path.join(this.root, `file-${i}.txt`);
  };
  return workspace;
}

test('find reports a partial scan even when none of the first 4000 files match', async () => {
  const partial = await workspaceWithFiles(4001).find('*.js');
  assert.deepEqual(partial.files, []);
  assert.equal(partial.truncated, true);
  assert.equal((await workspaceWithFiles(4000).find('*.js')).truncated, false);
});

test('search reports a partial scan even when the glob excludes every visited file', async () => {
  const partial = await workspaceWithFiles(4001).search('needle', { glob: '*.js' });
  assert.deepEqual(partial.matches, []);
  assert.equal(partial.files, 0);
  assert.equal(partial.truncated, true);
  assert.equal((await workspaceWithFiles(4000).search('needle', { glob: '*.js' })).truncated, false);
});
