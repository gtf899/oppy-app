// The assistant's mood over time, for the curves of the context window: one line per sample in
// <data>/humeur.jsonl ({ at, mood, values: { name: percent } }), names and percentages only.
// A sample is kept at most every `every` ms unless the mood word changed; samples older than `keep` ms go.
import fs from 'node:fs';
import path from 'node:path';

const HOUR = 3_600_000;

export class MoodLog {
  constructor(directory, { every = 10 * 60_000, keep = 48 * HOUR, now = () => Date.now() } = {}) {
    this.file = path.join(directory, 'humeur.jsonl'); this.every = every; this.keep = keep; this.now = now;
    this.samples = [];
    try {
      this.samples = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean)
        .map(line => { try { return JSON.parse(line); } catch { return null; } })
        .filter(s => s && Number.isFinite(s.at) && s.values && typeof s.values === 'object');
    } catch { /* no file yet */ }
  }

  // Adds the mood answered by the service (connections.emotions()); returns true when a sample was kept.
  record(mood) {
    if (!mood?.emotions?.length) return false;
    const at = this.now(); const last = this.samples.at(-1);
    if (last && at - last.at < this.every && last.mood === mood.mood) return false;
    const values = Object.fromEntries(mood.emotions.map(e => [e.name, e.value]));
    this.samples.push({ at, mood: mood.mood || '', values });
    const old = this.samples.findIndex(s => at - s.at <= this.keep);
    if (old > 0) { this.samples.splice(0, old); this.rewrite(); }
    else fs.appendFile(this.file, JSON.stringify(this.samples.at(-1)) + '\n', () => {});
    return true;
  }

  rewrite() {
    try { fs.writeFileSync(this.file, this.samples.map(s => JSON.stringify(s)).join('\n') + '\n'); } catch { /* next sample retries */ }
  }

  // Samples of the last `hours`, oldest first.
  recent(hours = 24) {
    const since = this.now() - hours * HOUR;
    return this.samples.filter(s => s.at >= since).map(({ at, values }) => ({ at, values }));
  }
}
