import test from 'node:test';
import assert from 'node:assert/strict';
import { globTest } from '../src/workspace.mjs';

test('** also matches no directory: root files are found by **/*.js and src/**/*.ts', () => {
  assert.equal(globTest('**/*.js')('sum.js'), true);
  assert.equal(globTest('**/*.js')('a/b/c.js'), true);
  assert.equal(globTest('**/*')('sum.js'), true);
  assert.equal(globTest('src/**/*.ts')('src/x.ts'), true);
  assert.equal(globTest('src/**/*.ts')('src/a/y.ts'), true);
  assert.equal(globTest('src/**/*.ts')('lib/x.ts'), false);
  assert.equal(globTest('*.js')('a/b.js'), true);
  assert.equal(globTest('a?.js')('ab.js'), true);
});
