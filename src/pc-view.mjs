import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localEndpoint } from './connections.mjs';

const runFile = promisify(execFile);
const fail = (message, status = 502) => Object.assign(new Error(message), { status });

// Only the trusted profile supplies a launcher. Browser requests supply no command or URL.
export class PcView {
  constructor(config = {}, { fetchImpl = fetch, run = runFile, platform = process.platform } = {}) {
    this.url = config?.url ? localEndpoint(config.url) : null;
    this.script = config?.startScript || null;
    this.fetch = fetchImpl; this.run = run; this.platform = platform;
    this.starting = null;
  }

  async ready() {
    // The static viewer can answer while the actual desktop is blocked or still starting.
    try { return (await this.fetch(`${this.url}/sante`, { signal: AbortSignal.timeout(2500), redirect: 'error' })).ok; }
    catch { return false; }
  }

  // Several tabs share the same startup, including the first readiness check.
  open() {
    if (!this.url) return Promise.reject(fail('Le PC de l’assistant n’est pas configuré.', 404));
    if (!this.starting) this.starting = this.ensureReady().finally(() => { this.starting = null; });
    return this.starting;
  }

  async ensureReady() {
    if (await this.ready()) return { url: `${this.url}/` };
    if (!this.script) throw fail('Son PC est éteint. Aucun démarrage automatique n’est configuré.');
    if (this.platform !== 'win32') throw fail('Le démarrage de ce PC nécessite Windows.', 501);
    try {
      await this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, 'demarrer'],
        { windowsHide: true, timeout: 150_000, maxBuffer: 128 * 1024 });
    } catch {
      throw fail('Son PC n’a pas pu démarrer. Réessaie ; si le problème persiste, vérifie son installation.');
    }
    if (!await this.ready()) throw fail('Son écran ne répond pas encore. Réessaie dans un instant.');
    return { url: `${this.url}/` };
  }
}
