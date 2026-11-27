import fs from 'node:fs';
import path from 'node:path';

// Projects the person has approved. A project's own settings can run commands (hooks, MCP servers) or widen the
// permissions (allow rules, default mode, environment): none of it applies before an approval given from this PC.
// The approval is tied to a fingerprint of those settings (src/standards.mjs): when the files change, it asks again.
// Stored in data/trust.json as { projects: { "<folder>": { fingerprint, at } } }.

const key = folder => path.resolve(String(folder)).replace(/[\\/]+$/, '').toLowerCase();

export class TrustStore {
  #file; #data;

  constructor(dataDir = null) {
    this.#file = dataDir ? path.join(dataDir, 'trust.json') : null;
    this.#data = { projects: {} };
    if (this.#file) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.#file, 'utf8'));
        if (raw && typeof raw.projects === 'object' && raw.projects) {
          for (const [folder, v] of Object.entries(raw.projects)) {
            if (v && typeof v.fingerprint === 'string' && /^[0-9a-f]{8,64}$/.test(v.fingerprint)) this.#data.projects[folder] = { fingerprint: v.fingerprint, at: Number(v.at) || 0, ...(typeof v.folder === 'string' ? { folder: v.folder } : {}) };
          }
        }
      } catch { /* absent or unreadable: nothing approved */ }
    }
  }

  #save() {
    if (!this.#file) return;
    const tmp = `${this.#file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.#data, null, 2));
    fs.renameSync(tmp, this.#file);
  }

  /** True when `folder` was approved with exactly this fingerprint (a project without settings needs none). */
  isTrusted(folder, fingerprint) {
    if (!fingerprint) return true;
    if (!folder) return false;
    return this.#data.projects[key(folder)]?.fingerprint === fingerprint;
  }

  trust(folder, fingerprint) {
    if (!folder || typeof fingerprint !== 'string' || !/^[0-9a-f]{8,64}$/.test(fingerprint)) throw new Error('Projet ou empreinte invalide.');
    this.#data.projects[key(folder)] = { fingerprint, at: Date.now(), folder: path.resolve(String(folder)) };
    this.#save();
  }

  revoke(folder) {
    if (!folder || !this.#data.projects[key(folder)]) return false;
    delete this.#data.projects[key(folder)];
    this.#save();
    return true;
  }

  list() {
    return Object.entries(this.#data.projects).map(([k, v]) => ({ folder: v.folder || k, fingerprint: v.fingerprint, at: v.at }));
  }
}
