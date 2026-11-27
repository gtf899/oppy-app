// Prompt history and per-conversation drafts.
// Pure module: storage is injected (localStorage-like), no document or window access.

// Read and parse a JSON value; any error or invalid JSON yields null.
function readJson(storage, key) {
  try {
    const raw = storage.getItem(key);
    if (raw == null) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Write a JSON value; storage errors are ignored.
function writeJson(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable: keep working in memory.
  }
}

// In-memory storage with the same getItem/setItem shape as localStorage.
export function memoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

export class PromptHistory {
  constructor(storage, { key = 'atelier-prompts', max = 200 } = {}) {
    this.storage = storage;
    this.key = key;
    this.max = max;
    const saved = readJson(storage, key);
    this.items = Array.isArray(saved)
      ? saved.filter((item) => typeof item === 'string').slice(-max)
      : [];
    // null when not navigating; otherwise steps back from the newest entry.
    this.pos = null;
    this.draft = '';
  }

  add(text) {
    if (typeof text !== 'string' || !text.trim()) return;
    if (this.items[this.items.length - 1] === text) return;
    this.items = this.items.filter((item) => item !== text);
    this.items.push(text);
    this.items = this.items.slice(-this.max);
    writeJson(this.storage, this.key, this.items);
    this.reset();
  }

  // Step back in history. The first call stores `current` as the draft.
  previous(current) {
    if (this.items.length === 0) return null;
    const last = this.items.length - 1;
    if (this.pos === null) {
      this.draft = current;
      this.pos = 0;
    } else if (this.pos < last) {
      this.pos += 1;
    }
    return this.items[last - this.pos];
  }

  // Step forward. Past the newest entry, returns the stored draft and stops navigating.
  next() {
    if (this.pos === null) return null;
    if (this.pos > 0) {
      this.pos -= 1;
      return this.items[this.items.length - 1 - this.pos];
    }
    this.pos = null;
    const draft = this.draft;
    this.draft = '';
    return draft;
  }

  reset() {
    this.pos = null;
    this.draft = '';
  }

  all() {
    return this.items.slice();
  }
}

export class Drafts {
  constructor(storage, { key = 'atelier-drafts', max = 50 } = {}) {
    this.storage = storage;
    this.key = key;
    this.max = max;
    this.entries = new Map();
    const saved = readJson(storage, key);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [id, entry] of Object.entries(saved)) {
        if (entry && typeof entry.text === 'string' && typeof entry.at === 'number') {
          this.entries.set(id, { text: entry.text, at: entry.at });
        }
      }
    }
  }

  get(id) {
    return this.entries.get(id)?.text ?? '';
  }

  set(id, text) {
    const value = typeof text === 'string' ? text : '';
    this.entries.delete(id);
    if (value.trim()) {
      this.entries.set(id, { text: value, at: Date.now() });
    }
    while (this.entries.size > this.max) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [entryId, entry] of this.entries) {
        if (entry.at < oldestAt) {
          oldestAt = entry.at;
          oldestId = entryId;
        }
      }
      this.entries.delete(oldestId);
    }
    this.persist();
  }

  clear(id) {
    this.entries.delete(id);
    this.persist();
  }

  persist() {
    writeJson(this.storage, this.key, Object.fromEntries(this.entries));
  }
}
