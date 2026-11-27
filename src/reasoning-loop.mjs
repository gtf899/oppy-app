// Spots a reasoning that goes round in circles, while it is still being streamed.
// Two signals, the same an external reasoning proxy may use, computed inside OPPY:
// - one sentence (punctuation and case ignored, at least 30 characters) coming back 4 times in the last 6000 characters;
// - a tight word-for-word loop: the last 160 characters already present twice higher up.
// Digits are kept when normalising: "cas 1", "cas 2", "cas 3" are three steps, not a loop.
// Returns the index where the loop starts (so the caller can keep the idea once), or null.
const WINDOW = 6000;
const TAIL = 160;
const MIN_SENTENCE = 30;
const REPEATS = 4;

export function detectReasoningLoop(reasoning) {
  const text = String(reasoning || '');
  const start = Math.max(0, text.length - WINDOW);
  const window = text.slice(start);

  const seen = new Map(); let pos = 0;
  for (const piece of window.split(/(?<=[.!?\n])/u)) {
    const key = piece.replace(/[^\p{L}\p{N}_]+/gu, ' ').trim().toLowerCase();
    if (key.length >= MIN_SENTENCE) {
      const at = pos + (piece.length - piece.trimStart().length);
      const list = seen.get(key) || []; list.push(at); seen.set(key, list);
      if (list.length >= REPEATS) return start + list[1];
    }
    pos += piece.length;
  }

  const tail = window.slice(-TAIL);
  if (tail.length === TAIL && tail.trim()) {
    const first = window.indexOf(tail);
    if (first !== -1 && first < window.length - TAIL) {
      const second = window.indexOf(tail, first + 1);
      if (second !== -1 && second < window.length - TAIL) return start + second;
    }
  }
  return null;
}
