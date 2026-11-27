import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { responseText } from '../src/protocol.mjs';
import { completeWithRetry } from '../src/resilience.mjs';
import { Harness } from '../src/harness.mjs';

test('error diagnostics stop at a byte budget and close an endless body', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(source) { source.enqueue(new TextEncoder().encode('abcdefgh')); },
    cancel() { cancelled = true; },
  });
  assert.equal(await responseText(new Response(body), { limit: 13 }), 'abcdefghabcde');
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('error diagnostics decode multibyte UTF-8 split across chunks', async () => {
  const bytes = new TextEncoder().encode('été 🌿');
  const body = new ReadableStream({ start(source) {
    for (const byte of bytes) source.enqueue(Uint8Array.of(byte));
    source.close();
  } });
  assert.equal(await responseText(new Response(body)), 'été 🌿');
});

test('a silent error body times out with the diagnostic already received', { timeout: 2000 }, async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(source) { source.enqueue(new TextEncoder().encode('proxy indisponible')); },
    cancel() { cancelled = true; return new Promise(() => {}); },
  });
  assert.equal(await responseText(new Response(body), { timeoutMs: 20 }), 'proxy indisponible');
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('a user cancellation of an error body remains an interruption', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const reason = new Error('Arrêt de la lecture.');
  const body = new ReadableStream();
  const reading = responseText(new Response(body), { signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(reading, error => error === reason);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('an error-body read failure is preserved instead of becoming a timeout', async () => {
  const body = new ReadableStream({ start(source) { source.error(new Error('connexion perdue')); } });
  await assert.rejects(responseText(new Response(body)), /connexion perdue/);
  assert.equal(body.locked, false);
});

test('empty error bodies preserve user cancellation too', async () => {
  assert.equal(await responseText(new Response(null)), '');
  await assert.rejects(responseText(new Response(null), { signal: AbortSignal.abort(new Error('stop')) }), /stop/);
});

test('retry does not wait for a failed response whose cancellation never settles', { timeout: 2000 }, async () => {
  let calls = 0; let cancelled = 0;
  const failed = new Response(new ReadableStream({ cancel() { cancelled++; return new Promise(() => {}); } }), { status: 503 });
  const response = await completeWithRetry(async () => ++calls === 1 ? failed : new Response('ok'), {}, undefined, { sleep: async () => {} });
  assert.equal(await response.text(), 'ok');
  assert.equal(calls, 2);
  assert.equal(cancelled, 1);
});

test('a response received after cancellation is closed without retrying', async () => {
  const controller = new AbortController();
  const reason = new Error('Arrêt avant les en-têtes.');
  let cancelled = 0; let calls = 0;
  await assert.rejects(completeWithRetry(async () => {
    calls++; controller.abort(reason);
    return new Response(new ReadableStream({ cancel() { cancelled++; } }));
  }, {}, controller.signal), error => error === reason);
  assert.equal(calls, 1);
  assert.equal(cancelled, 1);
});

test('HTTP 500 inspection is cancellable and closes both clone branches', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  let calls = 0; let cancelled = 0;
  const body = new ReadableStream({ cancel() { cancelled++; } });
  const reading = completeWithRetry(async () => {
    calls++;
    return new Response(body, { status: 500 });
  }, {}, controller.signal, { sleep: async () => {} });
  // Allow completeWithRetry to start reading the diagnostic clone.
  await new Promise(resolve => setImmediate(resolve));
  controller.abort(new Error('Inspection arrêtée.'));
  await assert.rejects(reading, /Inspection arrêtée/);
  assert.equal(calls, 1);
  assert.equal(cancelled, 1);
});

test('an oversized HTTP 500 body is bounded before retrying', { timeout: 2000 }, async () => {
  let calls = 0; let cancelled = 0;
  const body = new ReadableStream({
    pull(source) { source.enqueue(new Uint8Array(4096).fill(120)); },
    cancel() { cancelled++; },
  });
  const response = await completeWithRetry(async () => ++calls === 1 ? new Response(body, { status: 500 }) : new Response('ok'), {}, undefined, { sleep: async () => {} });
  assert.equal(await response.text(), 'ok');
  assert.equal(calls, 2);
  assert.equal(cancelled, 1);
});

test('fatal model diagnostics still skip retries and preserve the response', async () => {
  let calls = 0;
  const failure = new Response('model failed to load: out of memory', { status: 500 });
  const response = await completeWithRetry(async () => { calls++; return failure; }, {});
  assert.equal(response, failure);
  assert.equal(await response.text(), 'model failed to load: out of memory');
  assert.equal(calls, 1);
});

test('a model that failed to start goes directly to fallback instead of retrying the same load', async () => {
  let calls = 0;
  const response = await completeWithRetry(async () => { calls++; return new Response('model failed to start', { status: 500 }); }, {}, undefined, { sleep: async () => {} });
  assert.equal(calls, 1);
  assert.equal(await response.text(), 'model failed to start');
});

test('a summary step can be cancelled while reading its HTTP error', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const harness = new Harness({ connections: { complete: async () => new Response(new ReadableStream(), { status: 400 }) } });
  const pending = harness.streamStep({ model: 'synthetic', messages: [], signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort(new Error('Arrêt du résumé.'));
  await assert.rejects(pending, /Arrêt du résumé/);
});
