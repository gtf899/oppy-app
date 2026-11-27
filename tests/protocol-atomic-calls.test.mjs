import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolCalls, boundedResult } from '../src/protocol.mjs';

test('a malformed tool delta cannot partially mutate a previous call', () => {
  const calls = new ToolCalls();
  calls.add([{ index: 0, id: 'id0', function: { name: 'read_file', arguments: '{"path":' } }]);
  assert.throws(() => calls.add([
    { index: 0, function: { arguments: '"file"}' } },
    { index: 1, function: { name: 42 } },
  ]), /Fragment name invalide/);
  assert.equal(calls.size, 1);
  assert.equal(calls.values()[0].function.arguments, '{"path":');
  calls.add([{ index: 0, function: { arguments: '"next"}' } }]);
  assert.equal(calls.values()[0].function.arguments, '{"path":"next"}');
});

test('tool delta arrays are not accepted as objects', () => {
  const calls = new ToolCalls();
  assert.throws(() => calls.add([[]]), /Appel d’outil invalide/);
  assert.equal(calls.size, 0);
});

test('bounded result remains valid and within budget even with oversized metadata', () => {
  const text = boundedResult('x'.repeat(1000), 64, { note: 'z'.repeat(1000), truncated: false });
  assert.ok(text.length <= 64);
  assert.equal(JSON.parse(text).truncated, true);
  const tiny = boundedResult('x'.repeat(1000), 18);
  assert.equal(tiny, '{"truncated":true}');
  assert.throws(() => boundedResult('x', 17), RangeError);
});
