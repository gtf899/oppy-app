import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fileChanges,
  changedFiles,
  userTurns,
  changesSince,
  revertPlan,
  truncateAt,
} from '../src/checkpoints.mjs';

// Hand-made fixtures: messages and events share one clock (ms).
const session = ({ messages = [], events = [] } = {}) => ({ messages, events });
const user = (content, at, extra = {}) => ({ role: 'user', content, at, ...extra });
const assistant = (content, at) => ({ role: 'assistant', content, at });
const tool = (content, at, tool_call_id) => ({ role: 'tool', content, at, tool_call_id });

function edit({ callId, path, at, added = 0, removed = 0, created = false, undone, name = 'edit_file' }) {
  const e = {
    type: 'tool_end',
    callId,
    name,
    ok: true,
    path,
    at,
    diff: { added, removed, text: '' },
    undo: { path, version: 1, created },
  };
  if (undone !== undefined) e.undone = undone;
  return e;
}

test('fileChanges liste les modifications dans l ordre du journal', () => {
  const s = session({
    events: [
      edit({ callId: 'c1', path: 'a.md', at: 1200, added: 3, created: true, name: 'write_file' }),
      edit({ callId: 'c2', path: 'a.md', at: 2200, added: 1, removed: 2 }),
    ],
  });
  assert.deepEqual(fileChanges(s), [
    { callId: 'c1', path: 'a.md', created: true, added: 3, removed: 0, at: 1200, undone: false },
    { callId: 'c2', path: 'a.md', created: false, added: 1, removed: 2, at: 2200, undone: false },
  ]);
});

test('fileChanges ignore les echecs et les evenements sans undo', () => {
  const s = session({
    events: [
      { type: 'tool_end', callId: 'x', name: 'write_file', ok: false, path: 'b.md', at: 1 },
      { type: 'tool_end', callId: 'y', name: 'read_file', ok: true, path: 'c.md', at: 2 },
      { type: 'tool_start', callId: 'z', name: 'write_file', at: 3 },
      edit({ callId: 'c3', path: 'd.md', at: 4 }),
    ],
  });
  const changes = fileChanges(s);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].callId, 'c3');
});

test('fileChanges vaut 0 pour added et removed sans diff', () => {
  const s = session({
    events: [
      { type: 'tool_end', callId: 'c1', name: 'edit_file', ok: true, path: 'e.md', at: 10, undo: { path: 'e.md', version: 1, created: false } },
    ],
  });
  assert.deepEqual(fileChanges(s)[0], {
    callId: 'c1', path: 'e.md', created: false, added: 0, removed: 0, at: 10, undone: false,
  });
});

test('fileChanges marque undone quand le champ undone est present', () => {
  const s = session({
    events: [edit({ callId: 'c1', path: 'a.txt', at: 1200, undone: 1300 })],
  });
  assert.equal(fileChanges(s)[0].undone, true);
});

test('changedFiles agrege un fichier cree puis edite', () => {
  const s = session({
    messages: [user('Crée notes', 1000), assistant('ok', 1100), user('Ajoute', 2000), assistant('ok', 2100)],
    events: [
      edit({ callId: 'c1', path: 'notes.md', at: 1200, added: 3, created: true, name: 'write_file' }),
      edit({ callId: 'c2', path: 'notes.md', at: 2200, added: 1, removed: 2 }),
    ],
  });
  assert.deepEqual(changedFiles(s), [
    { path: 'notes.md', added: 4, removed: 2, edits: 2, created: true },
  ]);
});

test('changedFiles ignore les modifications annulees', () => {
  const s = session({
    events: [
      edit({ callId: 'c1', path: 'a.txt', at: 1200, added: 2, undone: 1300 }),
      edit({ callId: 'c2', path: 'a.txt', at: 1400, added: 1 }),
    ],
  });
  assert.deepEqual(changedFiles(s), [
    { path: 'a.txt', added: 1, removed: 0, edits: 1, created: false },
  ]);
});

test('changedFiles donne created a la premiere modification non annulee', () => {
  const s = session({
    events: [
      edit({ callId: 'c1', path: 'a.txt', at: 1200, created: true, undone: 1300 }),
      edit({ callId: 'c2', path: 'a.txt', at: 1400, created: true }),
    ],
  });
  assert.equal(changedFiles(s)[0].created, true);
  assert.equal(changedFiles(s)[0].edits, 1);
});

test('changedFiles trie par chemin avec deux fichiers', () => {
  const s = session({
    events: [
      edit({ callId: 'c1', path: 'z.md', at: 1, added: 1 }),
      edit({ callId: 'c2', path: 'a.md', at: 2, added: 2 }),
      edit({ callId: 'c3', path: 'z.md', at: 3, removed: 4 }),
    ],
  });
  assert.deepEqual(changedFiles(s), [
    { path: 'a.md', added: 2, removed: 0, edits: 1, created: false },
    { path: 'z.md', added: 1, removed: 4, edits: 2, created: false },
  ]);
});

test('userTurns ne garde que les messages utilisateur reels', () => {
  const s = session({
    messages: [
      user('Bonjour', 1000),
      assistant('Salut', 1100),
      tool('résultat', 1200, 'c1'),
      user('auto', 1300, { synthetic: true }),
      user('Contenu', 1400, { shown: 'Affiché' }),
    ],
  });
  assert.deepEqual(userTurns(s), [
    { index: 0, text: 'Bonjour', at: 1000 },
    { index: 4, text: 'Affiché', at: 1400 },
  ]);
});

test('userTurns tronque le texte a 120 caracteres', () => {
  const s = session({ messages: [user('a'.repeat(200), 1000)] });
  assert.equal(userTurns(s)[0].text.length, 120);
});

test('changesSince renvoie les modifications actives depuis le message, par ordre chronologique', () => {
  const s = session({
    messages: [user('p1', 1000), assistant('', 1100), user('p2', 2000), assistant('', 2100)],
    events: [
      edit({ callId: 'c1', path: 'a.txt', at: 1500 }),
      edit({ callId: 'c2', path: 'b.txt', at: 2200 }),
      edit({ callId: 'c3', path: 'a.txt', at: 2300, undone: 2400 }),
    ],
  });
  assert.deepEqual(changesSince(s, 2).map((c) => c.callId), ['c2']);
  assert.deepEqual(changesSince(s, 0).map((c) => c.callId), ['c1', 'c2']);
});

test('changesSince renvoie [] si le message est introuvable ou sans at', () => {
  const s = session({
    messages: [{ role: 'user', content: 'sans date' }],
    events: [edit({ callId: 'c1', path: 'a.txt', at: 1500 })],
  });
  assert.deepEqual(changesSince(s, 99), []);
  assert.deepEqual(changesSince(s, 0), []);
});

test('revertPlan renvoie les callId dans l ordre inverse, sans les annules', () => {
  const s = session({
    messages: [user('p1', 1000), assistant('', 1100), user('p2', 2000), assistant('', 2100)],
    events: [
      edit({ callId: 'c1', path: 'a.txt', at: 1500 }),
      edit({ callId: 'c2', path: 'b.txt', at: 2200 }),
      edit({ callId: 'c3', path: 'a.txt', at: 2300, undone: 2400 }),
    ],
  });
  assert.deepEqual(revertPlan(s, 0), ['c2', 'c1']);
  assert.deepEqual(revertPlan(s, 2), ['c2']);
  assert.deepEqual(revertPlan(s, 42), []);
});

test('truncateAt coupe messages et evenements sans muter la session', () => {
  const s = session({
    messages: [user('p1', 1000), assistant('', 1100), user('p2', 2000), assistant('', 2100)],
    events: [
      edit({ callId: 'c1', path: 'a.txt', at: 1500 }),
      edit({ callId: 'c2', path: 'b.txt', at: 2000 }),
      edit({ callId: 'c3', path: 'b.txt', at: 2200 }),
    ],
  });
  const before = structuredClone(s);
  const result = truncateAt(s, 2);
  assert.equal(result.messages.length, 2);
  assert.deepEqual(result.events.map((e) => e.callId), ['c1']);
  assert.deepEqual(s, before);
  assert.notEqual(result.messages, s.messages);
  assert.notEqual(result.events, s.events);
});

test('truncateAt refuse un message assistant', () => {
  const s = session({
    messages: [user('p1', 1000), assistant('réponse', 1100)],
  });
  assert.throws(() => truncateAt(s, 1), /utilisateur/);
});

test('truncateAt refuse un message de sortie d outil', () => {
  const s = session({
    messages: [user('p1', 1000), tool('résultat', 1100, 'c1')],
  });
  assert.throws(() => truncateAt(s, 1), /utilisateur/);
});

test('truncateAt garde tout si le message est introuvable', () => {
  const s = session({
    messages: [user('p1', 1000), assistant('', 1100)],
    events: [edit({ callId: 'c1', path: 'a.txt', at: 1500 })],
  });
  const result = truncateAt(s, 42);
  assert.equal(result.messages.length, 2);
  assert.deepEqual(result.events.map((e) => e.callId), ['c1']);
  assert.notEqual(result.messages, s.messages);
});
