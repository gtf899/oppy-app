import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PromptHistory, Drafts, memoryStorage } from '../public/history.js';

function throwingStorage() {
  return {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('full'); },
  };
}

test('previous and next walk history and restore the draft', () => {
  const h = new PromptHistory(memoryStorage());
  h.add('one');
  h.add('two');
  h.add('three');
  assert.equal(h.previous('brouillon'), 'three');
  assert.equal(h.previous('ignore'), 'two');
  assert.equal(h.previous(''), 'one');
  assert.equal(h.previous(''), 'one', 'stops on the oldest entry');
  assert.equal(h.next(), 'two');
  assert.equal(h.next(), 'three');
  assert.equal(h.next(), 'brouillon', 'past the newest returns the draft');
  assert.equal(h.next(), null, 'not navigating anymore');
});

test('previous returns null without history and does not enter navigation', () => {
  const h = new PromptHistory(memoryStorage());
  assert.equal(h.previous('x'), null);
  assert.equal(h.next(), null);
});

test('add ignores empty text and text identical to the last entry', () => {
  const h = new PromptHistory(memoryStorage());
  h.add('');
  h.add('   ');
  h.add(null);
  h.add('a');
  h.add('a');
  assert.deepEqual(h.all(), ['a']);
});

test('add removes an older duplicate and keeps order', () => {
  const h = new PromptHistory(memoryStorage());
  h.add('a');
  h.add('b');
  h.add('a');
  assert.deepEqual(h.all(), ['b', 'a']);
});

test('add keeps only the max most recent entries', () => {
  const h = new PromptHistory(memoryStorage(), { max: 3 });
  for (const t of ['1', '2', '3', '4', '5']) h.add(t);
  assert.deepEqual(h.all(), ['3', '4', '5']);
});

test('add resets navigation', () => {
  const h = new PromptHistory(memoryStorage());
  h.add('a');
  h.add('b');
  h.previous('draft');
  h.add('c');
  assert.equal(h.next(), null);
  assert.equal(h.previous('new'), 'c');
});

test('history persists across instances sharing storage', () => {
  const storage = memoryStorage();
  new PromptHistory(storage).add('hello');
  new PromptHistory(storage, { key: 'other' }).add('other key');
  const again = new PromptHistory(storage);
  assert.deepEqual(again.all(), ['hello']);
  again.add('world');
  assert.deepEqual(new PromptHistory(storage).all(), ['hello', 'world']);
});

test('corrupted JSON is ignored', () => {
  const storage = memoryStorage();
  storage.setItem('atelier-prompts', '{not json');
  const h = new PromptHistory(storage);
  assert.deepEqual(h.all(), []);
  h.add('ok');
  assert.deepEqual(new PromptHistory(storage).all(), ['ok']);
});

test('non-array or non-string entries in storage are ignored', () => {
  const storage = memoryStorage();
  storage.setItem('atelier-prompts', JSON.stringify({ a: 1 }));
  assert.deepEqual(new PromptHistory(storage).all(), []);
  storage.setItem('atelier-prompts', JSON.stringify(['x', 3, null, 'y']));
  assert.deepEqual(new PromptHistory(storage).all(), ['x', 'y']);
});

test('storage exceptions do not break PromptHistory', () => {
  const h = new PromptHistory(throwingStorage());
  assert.deepEqual(h.all(), []);
  h.add('still works');
  assert.deepEqual(h.all(), ['still works']);
  assert.equal(h.previous(''), 'still works');
});

test('Drafts: get returns empty string for unknown id', () => {
  const d = new Drafts(memoryStorage());
  assert.equal(d.get('new-chat'), '');
});

test('Drafts: set and get, persistence across instances', () => {
  const storage = memoryStorage();
  new Drafts(storage).set('new-work', 'texte en cours');
  assert.equal(new Drafts(storage).get('new-work'), 'texte en cours');
});

test('Drafts: ids may be arbitrary strings', () => {
  const storage = memoryStorage();
  const d = new Drafts(storage);
  d.set('__proto__', 'p');
  d.set('new-chat', 'c');
  const again = new Drafts(storage);
  assert.equal(again.get('__proto__'), 'p');
  assert.equal(again.get('new-chat'), 'c');
  assert.equal(again.get('constructor'), '');
});

test('Drafts: empty or whitespace text removes the entry', () => {
  const storage = memoryStorage();
  const d = new Drafts(storage);
  d.set('a', 'texte');
  d.set('a', '   ');
  assert.equal(d.get('a'), '');
  assert.equal(new Drafts(storage).get('a'), '');
});

test('Drafts: over max, the least recently modified entries are evicted', (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  const d = new Drafts(storage, { max: 2 });
  d.set('a', 'A'); now += 1;
  d.set('b', 'B'); now += 1;
  d.set('a', 'A2'); now += 1; // a is now the most recent
  d.set('c', 'C');
  assert.equal(d.get('b'), '', 'b was the oldest and is evicted');
  assert.equal(d.get('a'), 'A2');
  assert.equal(d.get('c'), 'C');
  const again = new Drafts(storage, { max: 2 });
  assert.equal(again.get('b'), '');
  assert.equal(again.get('c'), 'C');
});

test('Drafts: clear removes one entry and persists', () => {
  const storage = memoryStorage();
  const d = new Drafts(storage);
  d.set('a', 'A');
  d.set('b', 'B');
  d.clear('a');
  assert.equal(d.get('a'), '');
  const again = new Drafts(storage);
  assert.equal(again.get('a'), '');
  assert.equal(again.get('b'), 'B');
});

test('Drafts: corrupted JSON and storage exceptions are tolerated', () => {
  const storage = memoryStorage();
  storage.setItem('atelier-drafts', '[[broken');
  const d = new Drafts(storage);
  assert.equal(d.get('x'), '');
  d.set('x', 'X');
  assert.equal(d.get('x'), 'X');

  const failing = new Drafts(throwingStorage());
  failing.set('y', 'Y');
  assert.equal(failing.get('y'), 'Y');
  failing.clear('y');
  assert.equal(failing.get('y'), '');
});

test('memoryStorage returns null for missing keys and stores strings', () => {
  const s = memoryStorage();
  assert.equal(s.getItem('missing'), null);
  s.setItem('k', 'v');
  assert.equal(s.getItem('k'), 'v');
  s.removeItem('k');
  assert.equal(s.getItem('k'), null);
});
