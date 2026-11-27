import { setTimeout as delay } from 'node:timers/promises';
import { responseText } from './protocol.mjs';
import { contextOverflow } from './context-budget.mjs';

function release(response) {
  try { Promise.resolve(response.body?.cancel()).catch(() => {}); }
  catch { /* Failed cleanup must not prevent the next attempt. */ }
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

// A provider can ignore cancellation while establishing the response. The caller
// must still stop immediately, and a late response must be released.
async function request(complete, body, signal) {
  signal?.throwIfAborted();
  if (!signal) return complete(body, signal);
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => { settled = true; signal.removeEventListener('abort', onAbort); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    Promise.resolve().then(() => { signal.throwIfAborted(); return complete(body, signal); }).then(response => {
      if (settled) { release(response); return; }
      settled = true; signal.removeEventListener('abort', onAbort); resolve(response);
    }, error => {
      if (settled) return;
      settled = true; signal.removeEventListener('abort', onAbort); reject(error);
    });
  });
}
export function retryDelay(response, attempt, now = Date.now()) {
  const header = response?.headers?.get('retry-after');
  const seconds = header && /^\d+(?:\.\d+)?$/.test(header.trim()) ? Number(header) * 1000 : NaN;
  const date = header ? Date.parse(header) - now : NaN;
  const value = Number.isFinite(seconds) ? seconds : Number.isFinite(date) ? date : 500 * 2 ** attempt;
  return Math.max(0, Math.min(10_000, value));
}

// Retry only before a response stream is handed to the caller: never replay tools.
export async function completeWithRetry(complete, body, signal, { retries = 2, sleep = delay, onRetry = () => {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    let response;
    try { response = await request(complete, body, signal); }
    catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof TypeError || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error?.cause?.code || error?.code)) || attempt >= retries) throw error;
      const ms = retryDelay(null, attempt);
      onRetry({ attempt: attempt + 1, delayMs: ms, reason: 'network' });
      await sleep(ms, undefined, { signal }); continue;
    }
    if (signal?.aborted) { release(response); signal.throwIfAborted(); }
    if (!RETRYABLE.has(response.status) || attempt >= retries) return response;
    // A model the router cannot load fails the same way every time (about 20 s each): hand it back at once.
    if (response.status === 500) {
      let text;
      try { text = await responseText(response.clone(), { signal }); }
      catch (error) {
        if (signal?.aborted) { release(response); throw error; }
        text = '';
      }
      if (/failed to load|failed to start|unable to load|out of memory/i.test(text) || contextOverflow(response.status, text)) return response;
    }
    const ms = retryDelay(response, attempt);
    release(response);
    onRetry({ attempt: attempt + 1, delayMs: ms, status: response.status });
    await sleep(ms, undefined, { signal });
  }
}
