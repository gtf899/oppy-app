import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/store.mjs';

function fixture(t) {
  const base = path.resolve('output', 'tests'); fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'store-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new Store(dir) };
}

test('recovery inserts missing tool results before later messages and preserves existing results', t => {
  const { dir, store } = fixture(t); const s = store.create('work');
  s.status = 'running';
  s.messages = [
    { role: 'assistant', tool_calls: [{ id: 'first' }, { id: 'second' }] },
    { role: 'tool', tool_call_id: 'first', content: 'done' },
    { role: 'assistant', content: 'later response' },
  ];
  store.save();
  const recovered = new Store(dir).get(s.id);
  assert.equal(recovered.status, 'interrupted');
  assert.deepEqual(recovered.messages.map(m => m.role), ['assistant', 'tool', 'tool', 'assistant']);
  assert.equal(recovered.messages[1].content, 'done');
  assert.equal(recovered.messages[2].tool_call_id, 'second');
  assert.match(recovered.messages[2].content, /arrêté/);
  assert.match(recovered.messages[2].content, /résultat inconnu.*vérifie leur état/);
  assert.equal(recovered.messages[3].content, 'later response');
});

test('duplicating an ephemeral conversation keeps its copy in memory only', t => {
  const { dir, store } = fixture(t); const s = store.create('chat', null, { ephemeral: true });
  s.messages.push({ role: 'user', content: 'private text' });
  const copy = store.duplicate(s.id);
  assert.equal(copy.ephemeral, true);
  assert.equal(store.get(copy.id), copy);
  assert.equal(store.list().length, 0);
  assert.equal(store.search('private').length, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'atelier.json'), 'utf8'), /private text/);
});

test('duplicating a running session repairs only the copy and keeps the original active', t => {
  const { store } = fixture(t); const s = store.create('work');
  s.status = 'running'; s.messages.push({ role: 'assistant', tool_calls: [{ id: 'pending' }] });
  const copy = store.duplicate(s.id);
  assert.equal(s.status, 'running'); assert.equal(s.messages.length, 1);
  assert.equal(copy.status, 'idle'); assert.equal(copy.messages[1].tool_call_id, 'pending');
});

test('conversation previews use the user-visible text instead of hidden expanded content', t => {
  const { store } = fixture(t); const s = store.create('chat');
  s.messages.push({ role: 'user', shown: 'Texte visible', content: 'Contenu étendu privé' });
  assert.equal(store.list()[0].preview, 'Texte visible');
});
