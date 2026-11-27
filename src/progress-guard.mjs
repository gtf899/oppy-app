import { createHash } from 'node:crypto';
import { resultJSON } from './protocol.mjs';

const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
export const toolKey = (name, args) => `${name}\0${JSON.stringify(sorted(args))}`;
const hash = value => createHash('sha256').update(value).digest('hex');

// Detect A→B→A→B as well as a repeated multi-tool batch. Distinct results,
// new file revisions and user steering distinguish progress from a stalled cycle.
// Single-call repetition remains handled by the existing consecutive guard.
export class ProgressGuard {
  constructor() { this.reset(); }
  reset() { this.history = []; this.results = new Map(); }
  observe(batch) {
    if (!batch.length) return null;
    if (batch.some(({ name, result }) => result?.running === true || ['ask_user', 'read_background'].includes(name))) { this.reset(); return null; }
    const entries = batch.map(({ name, args, result }) => {
      const key = toolKey(name, args);
      const previous = this.results.get(key);
      const receipt = result?.saved ? { saved: true, path: result.path, revision: result.revision, syntax_error: result.syntax_error } : result;
      const value = result?.already_done && previous ? previous : hash(resultJSON(receipt));
      this.results.delete(key); this.results.set(key, value);
      return key + '\0' + value;
    });
    while (this.results.size > 64) this.results.delete(this.results.keys().next().value);
    const signature = hash(entries.join('\n'));
    this.history.push(signature);
    if (this.history.length > 32) this.history.shift();
    for (let period = batch.length > 1 || batch.some(item => item.result?.saved) ? 1 : 2; period <= 4; period++) {
      const recent = this.history.slice(-period);
      if (recent.length !== period || (period > 1 && new Set(recent).size < 2)) continue;
      let repeats = 1;
      for (let end = this.history.length - period; end >= period; end -= period) {
        if (!this.history.slice(end - period, end).every((value, i) => value === recent[i])) break;
        repeats++;
      }
      if (repeats >= 3) return { period, repeats, stop: repeats >= 4 };
    }
    return null;
  }
}
