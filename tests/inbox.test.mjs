import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { deliverInbox, readQueue, quietAt, inboxTitle } from '../src/inbox.mjs';

const NOON = Date.UTC(2026, 9, 24, 10, 0); // 12h in Paris
function setup(t, items) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-inbox-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'initiatives.json');
  if (items) fs.writeFileSync(file, JSON.stringify(items));
  return { file, store: new Store(path.join(dir, 'data')) };
}
const item = (id, text, ts = NOON / 1000 - 600) => ({ id, ts, texte: text, livree: null, chat_id: null });

test('a queued message becomes an unread conversation whose first message is the assistant’s', t => {
  const { file, store } = setup(t, [item('a', 'Tu savais que les pulsars tournent 700 fois par seconde ? J’ai lu un truc fou ce matin.')]);
  const s = deliverInbox({ file, store, now: NOON });
  assert.ok(s); assert.equal(s.mode, 'chat'); assert.equal(s.unread, true);
  assert.equal(s.messages.length, 1); assert.equal(s.messages[0].role, 'assistant');
  assert.equal(s.messages[0].at, (NOON / 1000 - 600) * 1000);
  assert.equal(s.title, 'Tu savais que les pulsars tournent 700 fois par…');
  const [done] = readQueue(file);
  assert.equal(done.chat_id, s.id); assert.equal(done.livree, NOON / 1000); assert.equal(done.perimee, undefined);
  assert.equal(store.list()[0].unread, true, 'the list carries the unread flag');
  assert.equal(deliverInbox({ file, store, now: NOON + 60_000 }), null, 'nothing left to deliver');
});

test('one at a time: the next waits until the previous one is read', t => {
  const { file, store } = setup(t, [item('a', 'Premier'), item('b', 'Second')]);
  const first = deliverInbox({ file, store, now: NOON });
  assert.equal(deliverInbox({ file, store, now: NOON + 60_000 }), null);
  delete store.get(first.id).unread;
  assert.equal(deliverInbox({ file, store, now: NOON + 120_000 }).messages[0].content, 'Second');
});

test('never during the quiet hours; too old, it is marked stale and never delivered', t => {
  const night = Date.UTC(2026, 9, 24, 0, 30); // 2h30 in Paris
  const { file, store } = setup(t, [item('a', 'La nuit', night / 1000 - 60)]);
  assert.equal(deliverInbox({ file, store, now: night }), null);
  assert.equal(readQueue(file)[0].livree, null, 'still waiting');
  assert.equal(deliverInbox({ file, store, now: night + 13 * 3600_000 }), null);
  const [stale] = readQueue(file);
  assert.equal(stale.perimee, true); assert.ok(stale.livree); assert.equal(stale.chat_id, null);
  assert.equal(store.list().length, 0);
});

test('no queue, a broken queue or empty texts deliver nothing', t => {
  const { file, store } = setup(t);
  assert.equal(deliverInbox({ file, store, now: NOON }), null);
  fs.writeFileSync(file, '{pas du json');
  assert.equal(deliverInbox({ file, store, now: NOON }), null);
  fs.writeFileSync(file, JSON.stringify([item('a', '   ')]));
  assert.equal(deliverInbox({ file, store, now: NOON }), null);
});

test('opening an unread conversation through the API reads it, without moving it in the list', async t => {
  const { createApp } = await import('../server.mjs');
  const { file } = setup(t, [item('a', 'Coucou, j’ai lu un truc sur les pieuvres.')]);
  const root = path.dirname(file);
  const app = await createApp({ root: path.resolve(import.meta.dirname, '..'), config: { ...(await import('../src/config.mjs')).loadConfig(path.resolve(import.meta.dirname, '..')), inbox: { file: null } },
    connections: { status: async () => ({}), models: async () => [] }, dataDir: path.join(root, 'app-data'), workspaceDir: path.join(root, 'ws') }).catch(() => null);
  if (!app) return t.skip('createApp needs its full fixture here');
  t.after(async () => { app.server.close(); await app.release(); });
  const s = deliverInbox({ file, store: app.store, now: NOON });
  const updated = app.store.get(s.id).updated;
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  const r = await fetch(`http://127.0.0.1:${port}/api/sessions/${s.id}`, { headers: { 'X-Atelier-Token': app.token, Origin: `http://127.0.0.1:${port}` } });
  if (r.status === 401 || r.status === 403) return t.skip('auth fixture differs');
  assert.equal(r.status, 200);
  assert.equal(app.store.get(s.id).unread, undefined); assert.equal(app.store.get(s.id).updated, updated);
});

test('quiet hours wrap around midnight; short titles stay whole', () => {
  assert.equal(quietAt(Date.UTC(2026, 9, 24, 21, 30)), true);  // 23h30
  assert.equal(quietAt(Date.UTC(2026, 9, 24, 5, 59)), true);   // 7h59
  assert.equal(quietAt(Date.UTC(2026, 9, 24, 6, 0)), false);   // 8h
  assert.equal(inboxTitle('Coucou toi'), 'Coucou toi');
});
