// Provider boundaries: bounded, incremental SSE and one shared tool-call assembler.
// A provider may ignore the fetch signal or leave its body silent. Race each read
// against cancellation and never let a slow source cleanup delay the user's stop.
async function* streamChunks(body, signal, idleTimeoutMs = 0, firstByteTimeoutMs = idleTimeoutMs) {
  const reader = typeof body.getReader === 'function' ? body.getReader() : null;
  const iterator = reader ? null : body[Symbol.asyncIterator]();
  let ended = false; let received = false;
  try {
    signal?.throwIfAborted();
    for (;;) {
      const chunk = await new Promise((resolve, reject) => {
        let timer;
        const onAbort = () => { cleanup(); reject(signal.reason); };
        signal?.addEventListener('abort', onAbort, { once: true });
        const cleanup = () => { signal?.removeEventListener('abort', onAbort); clearTimeout(timer); };
        const waitMs = received ? idleTimeoutMs : firstByteTimeoutMs;
        if (waitMs > 0) timer = setTimeout(() => {
          cleanup(); reject(Object.assign(new Error('Le flux du modèle ne répond plus.'), { code: 'MODEL_STREAM_IDLE' }));
        }, waitMs);
        try {
          signal?.throwIfAborted();
          Promise.resolve(reader ? reader.read() : iterator.next()).then(
            value => { cleanup(); resolve(value); },
            error => { cleanup(); reject(error); });
        } catch (error) { cleanup(); reject(error); }
      });
      signal?.throwIfAborted();
      if (chunk.done) { ended = true; return; }
      received = true;
      yield chunk.value;
    }
  } finally {
    if (!ended) {
      try { Promise.resolve(reader ? reader.cancel(signal?.reason) : iterator.return?.()).catch(() => {}); }
      catch { /* Preserve the stream/abort error even if source cleanup throws. */ }
    }
    try { reader?.releaseLock(); } catch { /* Do not mask the error or block cancellation on a faulty reader. */ }
  }
}

// Error pages need only a small diagnostic. A broken proxy must not force us to
// buffer its whole body or wait forever before retrying or reporting the error.
export async function responseText(response, { signal, limit = 8192, timeoutMs = 3000 } = {}) {
  signal?.throwIfAborted();
  if (!response.body) return '';
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('Lecture du diagnostic expirée.')), timeoutMs);
  const reading = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const decoder = new TextDecoder();
  let text = ''; let remaining = limit;
  try {
    for await (const bytes of streamChunks(response.body, reading)) {
      const part = bytes.subarray(0, remaining);
      text += decoder.decode(part, { stream: true });
      remaining -= part.byteLength;
      if (remaining <= 0) break;
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!timeout.signal.aborted) throw error;
  } finally { clearTimeout(timer); }
  return text + decoder.decode();
}

export async function* parseSSE(body, { maxFrame = 2_000_000, signal, idleTimeoutMs = 120_000, firstByteTimeoutMs = 300_000 } = {}) {
  if (!body || (typeof body.getReader !== 'function' && typeof body[Symbol.asyncIterator] !== 'function')) throw new Error('Flux du modèle absent.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let line = '', data = [], length = 0, pendingCR = false;
  const consume = () => {
    const current = line; line = '';
    if (!current) {
      const value = data.join('\n'); data = []; length = 0;
      if (!value) return null;
      if (value.trim() === '[DONE]') return { done: true };
      let parsed;
      try { parsed = JSON.parse(value); } catch { throw new Error('Événement JSON du modèle invalide.'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Événement du modèle : objet JSON requis.');
      return { value: parsed };
    }
    if (current.startsWith('data:')) {
      const value = current.slice(5).replace(/^ /, '');
      length += value.length + 1;
      if (length > maxFrame) throw new Error('Événement du modèle trop volumineux.');
      data.push(value);
    }
    return null;
  };
  for await (const bytes of streamChunks(body, signal, idleTimeoutMs, firstByteTimeoutMs)) {
    signal?.throwIfAborted();
    const text = decoder.decode(bytes, { stream: true });
    for (const char of text) {
      if (pendingCR && char === '\n') { pendingCR = false; continue; }
      pendingCR = char === '\r';
      if (char === '\r' || char === '\n') {
        const event = consume();
        if (event?.done) return;
        if (event) yield event.value;
      } else {
        line += char;
        if (line.length > maxFrame) throw new Error('Ligne du modèle trop volumineuse.');
      }
    }
  }
  signal?.throwIfAborted();
  line += decoder.decode();
  // Accommodate compatible servers that omit the last empty line.
  if (line) consume();
  const event = consume();
  if (event && !event.done) yield event.value;
}

export class ToolCalls {
  constructor({ maxCalls = 12, maxArguments = 500_000 } = {}) {
    this.calls = new Map(); this.maxCalls = maxCalls; this.maxArguments = maxArguments;
  }
  get size() { return this.calls.size; }
  add(fragments = []) {
    if (!Array.isArray(fragments)) throw new Error('Liste d’appels d’outils invalide.');
    // Validate a complete delta before changing the accumulated calls: callers
    // must never observe a half-applied batch after a malformed fragment.
    const pending = new Map(this.calls);
    for (const fragment of fragments) {
      if (!fragment || typeof fragment !== 'object' || Array.isArray(fragment)) throw new Error('Appel d’outil invalide.');
      const index = fragment.index ?? 0;
      if (!Number.isSafeInteger(index) || index < 0 || index >= this.maxCalls) throw new Error('Index d’outil invalide ou trop d’outils demandés.');
      if (fragment.type !== undefined && fragment.type !== 'function') throw new Error('Type d’outil invalide.');
      const previous = pending.get(index);
      const item = previous ? { ...previous, function: { ...previous.function } } : { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (fragment.id !== undefined) {
        if (typeof fragment.id !== 'string' || !fragment.id || fragment.id.length > 200) throw new Error('Identifiant d’outil invalide.');
        if (item.id && item.id !== fragment.id) throw new Error('Identifiant d’outil modifié pendant le flux.');
        item.id = fragment.id;
      }
      if (fragment.function !== undefined) {
        if (!fragment.function || typeof fragment.function !== 'object' || Array.isArray(fragment.function)) throw new Error('Fonction d’outil invalide.');
        for (const key of ['name', 'arguments']) if (fragment.function[key] !== undefined) {
          if (typeof fragment.function[key] !== 'string') throw new Error(`Fragment ${key} invalide.`);
          item.function[key] += fragment.function[key];
        }
      }
      if (item.function.name.length > 200) throw new Error('Nom d’outil trop long.');
      if (item.function.arguments.length > this.maxArguments) throw new Error('Arguments d’outil trop volumineux.');
      pending.set(index, item);
    }
    this.calls = pending;
  }
  values(prefix = 'atelier') {
    const ids = new Set();
    return [...this.calls].sort(([a], [b]) => a - b).map(([index, call]) => {
      if (!/^[a-zA-Z_][\w.-]*$/.test(call.function.name)) throw new Error('Nom d’outil invalide ou absent.');
      const id = call.id || `${prefix}_${index}`;
      if (ids.has(id)) throw new Error('Identifiant d’outil dupliqué.');
      ids.add(id);
      return { ...call, id, function: { ...call.function } };
    });
  }
}

// Keep outputs valid JSON even when truncated; do not execute provider toJSON methods.
export function resultJSON(value) {
  const seen = new WeakSet();
  const visit = (item, depth = 0) => {
    if (item === undefined) return null;
    if (typeof item === 'bigint') return item.toString();
    if (typeof item === 'number' && !Number.isFinite(item)) return null;
    if (typeof item === 'function' || typeof item === 'symbol') return null;
    if (!item || typeof item !== 'object') return item;
    if (seen.has(item)) return '[référence circulaire]';
    if (depth >= 32) return '[profondeur limitée]';
    seen.add(item);
    const result = Array.isArray(item) ? item.map(v => visit(v, depth + 1)) : Object.fromEntries(
      Object.keys(item).map(key => [key, visit(item[key], depth + 1)]));
    seen.delete(item);
    return result;
  };
  return JSON.stringify(visit(value));
}

export function boundedResult(value, limit = 16_000, extra = {}) {
  if (!Number.isSafeInteger(limit) || limit < 18) throw new RangeError('Budget de résultat invalide.');
  const content = resultJSON(value);
  if (content.length <= limit) return content;
  // A string's escaping can grow the envelope sixfold: budget the encoded envelope.
  let preview = content.slice(0, Math.max(0, limit - 500));
  let output = resultJSON({ ...extra, truncated: true, characters: content.length, preview });
  while (output.length > limit && preview.length) {
    preview = preview.slice(0, Math.floor(preview.length * 0.75));
    output = resultJSON({ ...extra, truncated: true, characters: content.length, preview });
  }
  if (output.length > limit) output = resultJSON({ truncated: true, characters: content.length });
  if (output.length > limit) output = '{"truncated":true}';
  return output;
}
