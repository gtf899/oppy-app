// The assistant's mood in the context window: read from presence.emotions, names and percentages only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Connections } from '../src/connections.mjs';

const answer = body => async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

test('no emotions address: nothing is asked', async () => {
  let asked = 0;
  const c = new Connections({ router: 'http://127.0.0.1:1', fetchImpl: async () => { asked++; return new Response('{}'); } });
  assert.equal(c.emotionsUrl, null);
  assert.equal(await c.emotions(), null);
  assert.equal(asked, 0);
});

test('only the mood, its reason and the emotion percentages pass, clamped to 0-100', async () => {
  const c = new Connections({ router: 'http://127.0.0.1:1', emotions: 'http://127.0.0.1:4092/emotions', fetchImpl: answer({
    nom: 'Ava', humeur: 'pétillante', raison: 'Elle a lu un truc qui lui plaît.', intensite: 70,
    emotions: [{ cle: 'curiosite', nom: 'curiosité', valeur: 82, normale: 60 }, { nom: 'ennui', valeur: 140, normale: -5 }, { nom: 'sans valeur' }],
    traits: [{ nom: 'jalousie', valeur: 3 }], secret: 'ne doit pas passer',
  }) });
  assert.equal(c.emotionsUrl, 'http://127.0.0.1:4092/emotions');
  assert.deepEqual(await c.emotions(), {
    mood: 'pétillante', reason: 'Elle a lu un truc qui lui plaît.', intensity: 70,
    emotions: [{ name: 'curiosité', value: 82, usual: 60 }, { name: 'ennui', value: 100, usual: 0 }],
  });
});

test('a remote address is refused, an absent service answers null', async () => {
  assert.throws(() => new Connections({ router: 'http://127.0.0.1:1', emotions: 'http://example.com/emotions' }));
  const c = new Connections({ router: 'http://127.0.0.1:1', emotions: 'http://127.0.0.1:4092/emotions', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(await c.emotions(), null);
});

test('the mood log keeps one sample per ten minutes unless the mood changes, forgets after 48 h, survives a restart', async t => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const { MoodLog } = await import('../src/mood-log.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-humeur-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let clock = Date.UTC(2026, 9, 24, 8); const now = () => clock;
  const mood = (word, curiosity) => ({ mood: word, emotions: [{ name: 'curiosité', value: curiosity, usual: 60 }, { name: 'ennui', value: 10, usual: 25 }] });
  const log = new MoodLog(dir, { now });
  assert.equal(log.record(mood('pétillante', 80)), true);
  clock += 5 * 60_000; assert.equal(log.record(mood('pétillante', 82)), false, 'same mood within ten minutes: not kept');
  clock += 1 * 60_000; assert.equal(log.record(mood('fatiguée', 30)), true, 'a new mood is kept at once');
  clock += 11 * 60_000; assert.equal(log.record(mood('fatiguée', 31)), true);
  assert.equal(log.record({ mood: 'x', emotions: [] }), false, 'nothing to keep without emotions');
  assert.deepEqual(log.recent(24).map(s => s.values['curiosité']), [80, 30, 31]);
  assert.ok(log.recent(24).every(s => Object.keys(s).join() === 'at,values'), 'only the time and the percentages leave');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(new MoodLog(dir, { now }).recent(24).length, 3, 'read back after a restart');
  clock += 49 * 3_600_000; log.record(mood('joueuse', 55));
  assert.deepEqual(log.recent(72).map(s => s.values['curiosité']), [55], 'samples older than 48 h are dropped');
  assert.equal(new MoodLog(dir, { now }).recent(72).length, 1, 'and the file is rewritten without them');
});
