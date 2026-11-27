import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../public/notify.js';

// Fake Notification class: records constructions, settable permission.
function fakeNotification(permission = 'granted', answer = 'granted') {
  const calls = [];
  const state = { permission, answer, requests: 0 };
  class Notification {
    constructor(title, options) { calls.push({ title, options }); }
    static get permission() { return state.permission; }
    static async requestPermission() { state.requests += 1; state.permission = state.answer; return state.answer; }
  }
  return { Notification, calls, state };
}

// Fake AudioContext: records the oscillator, gain and close calls.
function fakeAudio() {
  const log = { created: 0, closed: 0, osc: null, gain: null };
  class AudioContext {
    constructor() { log.created += 1; this.currentTime = 0; this.destination = {}; }
    createOscillator() {
      log.osc = { type: '', frequency: { value: 0 }, stopAt: null, connect() {}, start() {}, stop(t) { this.stopAt = t; } };
      return log.osc;
    }
    createGain() { log.gain = { gain: { value: 1 }, connect() {} }; return log.gain; }
    close() { log.closed += 1; return Promise.resolve(); }
  }
  return { AudioContext, log };
}

const make = (over = {}) => {
  const n = fakeNotification();
  const audio = fakeAudio();
  const deps = {
    Notification: n.Notification,
    AudioContext: audio.AudioContext,
    isHidden: () => true,
    prefs: () => ({ notify: true, sound: false }),
    now: () => 0,
    ...over,
  };
  return { notifier: createNotifier(deps), n, audio };
};

test('notify does nothing when notifications are disabled in prefs', async () => {
  const { notifier, n } = make({ prefs: () => ({ notify: false, sound: false }) });
  assert.equal(await notifier.notify('Titre', 'Corps'), false);
  assert.equal(n.calls.length, 0);
});

test('notify does nothing unless permission is granted', async () => {
  for (const perm of ['default', 'denied']) {
    const n = fakeNotification(perm);
    const notifier = createNotifier({ Notification: n.Notification, isHidden: () => true, prefs: () => ({ notify: true, sound: false }) });
    assert.equal(await notifier.notify('T', 'B'), false, perm);
  }
  assert.equal(createNotifier({ isHidden: () => true, prefs: () => ({ notify: true }) }).supported, false);
});

test('notify skips a visible page unless forced', async () => {
  const { notifier, n } = make({ isHidden: () => false });
  assert.equal(await notifier.notify('T', 'B'), false);
  assert.equal(await notifier.notify('T', 'B', { force: true }), true);
  assert.equal(n.calls.length, 1);
});

test('notify builds a silent Notification with body and tag', async () => {
  const { notifier, n } = make();
  assert.equal(await notifier.notify('Réponse prête', 'Ava a terminé', { tag: 'reply' }), true);
  assert.deepEqual(n.calls[0], { title: 'Réponse prête', options: { body: 'Ava a terminé', tag: 'reply', silent: true } });
});

test('notify limits to one notification per tag within 5 seconds', async () => {
  let t = 0;
  const { notifier, n } = make({ now: () => t });
  assert.equal(await notifier.notify('A', '1', { tag: 'x' }), true);
  t = 4000;
  assert.equal(await notifier.notify('A', '2', { tag: 'x' }), false);
  assert.equal(await notifier.notify('B', '3', { tag: 'y' }), true);
  t = 5000;
  assert.equal(await notifier.notify('A', '4', { tag: 'x' }), true);
  assert.equal(n.calls.length, 3);
});

test('beep plays only when sound is enabled and AudioContext exists', async () => {
  const off = make({ prefs: () => ({ notify: true, sound: false }) });
  off.notifier.beep();
  assert.equal(off.audio.log.created, 0);

  const on = make({ prefs: () => ({ notify: true, sound: true }) });
  on.notifier.beep();
  assert.equal(on.audio.log.created, 1);
  assert.equal(on.audio.log.osc.frequency.value, 880);
  assert.equal(on.audio.log.gain.gain.value, 0.05);

  const noCtx = make({ AudioContext: undefined, prefs: () => ({ notify: true, sound: true }) });
  assert.doesNotThrow(() => noCtx.notifier.beep());
});

test('beep closes its AudioContext after the 180 ms tone', async () => {
  const { notifier, audio } = make({ prefs: () => ({ notify: true, sound: true }) });
  notifier.beep();
  assert.equal(audio.log.closed, 0);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(audio.log.closed, 1);
  assert.equal(audio.log.osc.stopAt, 0.18);
});

test('notify also beeps when sound is enabled', async () => {
  const { notifier, audio } = make({ prefs: () => ({ notify: true, sound: true }) });
  assert.equal(await notifier.notify('T', 'B'), true);
  assert.equal(audio.log.created, 1);
});

test('errors are swallowed by notify and beep', async () => {
  class Boom { constructor() { throw new Error('refusée'); } static get permission() { return 'granted'; } }
  const a = createNotifier({ Notification: Boom, isHidden: () => true, prefs: () => ({ notify: true, sound: false }) });
  assert.equal(await a.notify('T', 'B'), false);

  const b = createNotifier({ isHidden: () => { throw new Error('x'); }, prefs: () => ({ notify: true }) });
  assert.equal(await b.notify('T', 'B'), false);

  class BadAudio { constructor() { throw new Error('audio bloqué'); } }
  const c = createNotifier({ AudioContext: BadAudio, prefs: () => ({ sound: true }) });
  assert.doesNotThrow(() => c.beep());
});

test('request asks for permission only when it is default and returns the final value', async () => {
  const asked = fakeNotification('default', 'granted');
  const a = createNotifier({ Notification: asked.Notification, prefs: () => ({}) });
  assert.equal(a.supported, true);
  assert.equal(await a.request(), 'granted');
  assert.equal(asked.state.requests, 1);

  const already = fakeNotification('denied');
  const b = createNotifier({ Notification: already.Notification, prefs: () => ({}) });
  assert.equal(await b.request(), 'denied');
  assert.equal(already.state.requests, 0);

  const none = createNotifier({ prefs: () => ({}) });
  assert.equal(await none.request(), 'unsupported');
  assert.equal(none.permission(), 'unsupported');
});
