import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { parseSSE } from '../src/protocol.mjs';
import { completeWithRetry } from '../src/resilience.mjs';

test('a silent reader removes its abort listener immediately and preserves the abort error', async () => {
  const controller = new AbortController(); let cancelled = 0;
  const body = { getReader: () => ({
    read: () => new Promise(() => {}),
    cancel: () => { cancelled++; return new Promise(() => {}); },
    releaseLock: () => { throw new Error('reader release failed'); },
  }) };
  const reading = (async () => { for await (const _ of parseSSE(body, { signal: controller.signal })) {} })();
  await new Promise(resolve => setImmediate(resolve));
  const reason = new Error('user stopped'); controller.abort(reason);
  await assert.rejects(reading, error => error === reason);
  assert.equal(cancelled, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('abort stops a pending provider request and disposes a late response', async () => {
  const controller = new AbortController(); let resolveRequest; let cancelled = 0; let calls = 0;
  const request = completeWithRetry(() => { calls++; return new Promise(resolve => { resolveRequest = resolve; }); }, {}, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  const reason = new Error('user stopped'); controller.abort(reason);
  await assert.rejects(request, error => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  resolveRequest({ status: 200, body: { cancel: () => { cancelled++; } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, 1); assert.equal(calls, 1);
});

test('abort before the queued provider invocation prevents it from starting', async () => {
  const controller = new AbortController(); let calls = 0;
  const request = completeWithRetry(() => { calls++; return new Response('ok'); }, {}, controller.signal);
  controller.abort(new Error('stop'));
  await assert.rejects(request, /stop/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});
