import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { parseSSE } from '../src/protocol.mjs';
import { Harness } from '../src/harness.mjs';

const collect = async (body, signal) => {
  const events = [];
  for await (const event of parseSSE(body, { signal })) events.push(event);
  return events;
};

test('SSE : un flux silencieux expire et libère sa lecture sans attendre son nettoyage', { timeout: 2000 }, async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}); } });
  const reading = (async () => { for await (const _ of parseSSE(body, { firstByteTimeoutMs: 20, idleTimeoutMs: 20 })) {} })();
  await assert.rejects(reading, { code: 'MODEL_STREAM_IDLE' });
  assert.equal(cancelled, true); assert.equal(body.locked, false);
});

test('SSE : chaque arrivée réarme le délai, une génération longue active continue', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  const reading = (async () => { const values = []; for await (const value of parseSSE(body, { firstByteTimeoutMs: 100, idleTimeoutMs: 20 })) values.push(value); return values; })();
  for (let i = 0; i < 4; i++) {
    controller.enqueue(new TextEncoder().encode(`data: {"n":${i}}\n\n`));
    await new Promise(setImmediate); t.mock.timers.tick(15);
  }
  controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
  assert.deepEqual(await reading, [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }]);
});

test('SSE accepts a reader-only stream and releases its lock', async () => {
  const bytes = new TextEncoder().encode('data: {"ok":true}\n\ndata: [DONE]\n\n');
  let reads = 0; let released = false; let cancelled = false;
  const body = { getReader: () => ({
    read: async () => reads++ ? { done: true } : { value: bytes, done: false },
    cancel: async () => { cancelled = true; },
    releaseLock: () => { released = true; },
  }) };
  assert.deepEqual(await collect(body), [{ ok: true }]);
  assert.equal(cancelled, true);
  assert.equal(released, true);
});

test('SSE cancellation wakes a silent stream and releases its reader', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const reason = new Error('Arrêt demandé pendant le silence.');
  let cancelled;
  const body = new ReadableStream({ cancel(value) { cancelled = value; } });
  const reading = collect(body, controller.signal);
  controller.abort(reason);
  await assert.rejects(reading, error => error === reason);
  assert.equal(cancelled, reason);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('SSE already cancelled does not wait for the first byte', { timeout: 2000 }, async () => {
  const reason = new Error('Déjà arrêté.');
  let cancelled;
  const body = new ReadableStream({ cancel(value) { cancelled = value; } });
  await assert.rejects(collect(body, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(cancelled, reason);
  assert.equal(body.locked, false);
});

test('SSE cancellation does not wait for an uncooperative source cleanup', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const body = new ReadableStream({ cancel() { return new Promise(() => {}); } });
  const reading = collect(body, controller.signal);
  controller.abort(new Error('stop'));
  await assert.rejects(reading, /stop/);
  assert.equal(body.locked, false);
});

test('SSE async iterables can be cancelled while next is pending', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  let returned = 0;
  const body = {
    [Symbol.asyncIterator]() { return this; },
    next() { return new Promise(() => {}); },
    return() { returned++; return new Promise(() => {}); },
  };
  const reading = collect(body, controller.signal);
  controller.abort(new Error('stop'));
  await assert.rejects(reading, /stop/);
  assert.equal(returned, 1);
});

test('SSE listeners are removed after every chunk and successful completion', async () => {
  const controller = new AbortController();
  const encoder = new TextEncoder();
  let count = 0;
  const body = new ReadableStream({
    pull(source) {
      assert.ok(getEventListeners(controller.signal, 'abort').length <= 1);
      if (count === 30) source.close();
      else source.enqueue(encoder.encode(`data: {"n":${count++}}\n\n`));
    },
  });
  const events = await collect(body, controller.signal);
  assert.equal(events.length, 30);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(body.locked, false);
});

test('SSE DONE cancels the remaining body without waiting for its cleanup', { timeout: 2000 }, async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(source) { source.enqueue(new TextEncoder().encode('data: {"ok":true}\n\ndata: [DONE]\n\n')); },
    cancel() { cancelled = true; return new Promise(() => {}); },
  });
  assert.deepEqual(await collect(body), [{ ok: true }]);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('a summary/model step can be interrupted even if its provider ignores the signal', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  let begin;
  const started = new Promise(resolve => { begin = resolve; });
  const body = new ReadableStream({ pull() { begin(); } });
  const harness = new Harness({ connections: { complete: async () => new Response(body) } });
  const pending = harness.streamStep({ model: 'synthetic', messages: [], signal: controller.signal });
  await started;
  controller.abort(new Error('Résumé arrêté.'));
  await assert.rejects(pending, /Résumé arrêté/);
  assert.equal(body.locked, false);
});

test('the main run records its partial answer and frees its slot when a silent stream is cancelled', { timeout: 2000 }, async () => {
  let begin;
  const started = new Promise(resolve => { begin = resolve; });
  const body = new ReadableStream({
    start(source) { source.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Début de réponse"}}]}\n\n')); },
  });
  const session = { id: 'synthetic-cancellation', mode: 'chat', messages: [], events: [] };
  const harness = new Harness({
    store: { touch() {} },
    connections: { persona: () => 'Assistant de test.', complete: async () => new Response(body) },
  });
  const pending = harness.run(session, { text: 'Réponds.', model: 'synthetic' }, type => { if (type === 'delta') begin(); });
  await started;
  assert.equal(harness.cancel(session.id), true);
  await pending;
  assert.equal(session.status, 'interrupted');
  assert.equal(session.messages.at(-1).content, 'Début de réponse');
  assert.equal(session.messages.at(-1).interrupted, true);
  assert.equal(harness.active.size, 0);
  assert.equal(harness.approvals.size, 0);
  assert.equal(body.locked, false);
});

test('SSE malformed data closes the source and removes cancellation listeners', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    start(source) { source.enqueue(new TextEncoder().encode('data: broken\n\n')); },
    cancel() { cancelled = true; throw new Error('cleanup failed'); },
  });
  await assert.rejects(collect(body, controller.signal), /JSON du modèle invalide/);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
