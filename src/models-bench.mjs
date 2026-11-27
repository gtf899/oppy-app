// Model bench: which local model suits this machine and these uses. A campaign finds candidates (Hugging Face and
// the GGUF files already here), then for each one downloads it, starts llama-server, runs the trials, measures the
// graphics memory really used, and keeps a ranked report. Everything is saved after each step: an interrupted
// campaign resumes where it stopped. See docs/choisir-modele.md.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { gpuInfo } from './system.mjs';
import { readLocalGguf, cacheBytes } from './models-gguf.mjs';
import { discover, download, localCandidates, pickQuant, needBytes, activeBytes } from './models-hub.mjs';
import { runTrials, overall } from './models-trials.mjs';

const GiB = 2 ** 30;
// What "best" means. Every key can be changed in data/banc-modeles/criteres.json, the configuration or on the command line.
export const CRITERIA = {
  contexte: 32768,            // tokens the model must hold (context window used for the trials)
  vitesseMin: 20,             // tokens written per second wanted at that context
  toleranceVitesse: 0.8,      // below vitesseMin × this, the model is not recommended
  reponseMaxS: 45,            // median seconds per answer considered comfortable (reasoning included)
  poids: { code: 2, outils: 2, consignes: 2, raisonnement: 1.5, contexte: 1, vitesse: 1.5, agent: 2 },
  vramGo: null,               // graphics memory allowed; null = the card's memory minus margeGo
  margeGo: 0.8,
  telechargementMaxGo: 30,    // largest model file accepted
  disqueLibreGo: 20,          // never download below this much free disk
  maxCandidats: 8,
  ageMaxMois: 18,             // Hugging Face repositories created within this many months
  quantMin: 'IQ3_XXS', quantMax: 'Q8_0', cache: 'q8_0',
  recherches: [], motsCles: [], exclure: [], inclure: [], licences: [], locaux: [],
  reflexion: 'auto',          // auto (model default), oui, non
  temperature: null, maxTokens: 4096, delaiS: 300,
  repetitions: 1, finalistes: 3, repetitionsFinale: 2, agent: true,
  garder: 3, nettoyer: true,  // keep the downloads of the best `garder` models, delete the others the bench downloaded
  heures: null,               // [start, end] hours when the campaign may use the card, e.g. [1, 7]; null = any time
  attenteMaxMin: 30,          // minutes to wait for the card to be free before moving on
  reposPct: 15,               // the card counts as idle below this use (%): the bench never cuts into someone else's work
};

const NUMBERS = ['contexte', 'vitesseMin', 'toleranceVitesse', 'reponseMaxS', 'vramGo', 'margeGo', 'telechargementMaxGo', 'disqueLibreGo', 'maxCandidats',
  'ageMaxMois', 'reposPct', 'temperature', 'maxTokens', 'delaiS', 'repetitions', 'finalistes', 'repetitionsFinale', 'garder', 'attenteMaxMin'];
const LISTS = ['recherches', 'motsCles', 'exclure', 'inclure', 'licences', 'locaux'];
/** Merges criteria layers and refuses values that would make a campaign meaningless. */
export function normalizeCriteria(...layers) {
  const out = structuredClone(CRITERIA);
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined || !(key in CRITERIA)) continue;
      if (key === 'poids') { for (const [k, w] of Object.entries(value || {})) if (k in CRITERIA.poids && Number.isFinite(Number(w)) && Number(w) >= 0) out.poids[k] = Number(w); continue; }
      if (NUMBERS.includes(key)) { if (value === null && ['vramGo', 'temperature'].includes(key)) { out[key] = null; continue; } const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new Error(`Critère ${key} : nombre positif attendu.`); out[key] = n; continue; }
      if (LISTS.includes(key)) { out[key] = (Array.isArray(value) ? value : String(value).split(',')).map(v => String(v).trim()).filter(Boolean); continue; }
      if (key === 'heures') { if (value === null) { out.heures = null; continue; } const h = (Array.isArray(value) ? value : String(value).split('-')).map(Number);
        if (h.length !== 2 || h.some(x => !Number.isInteger(x) || x < 0 || x > 24)) throw new Error('Critère heures : [début, fin] en heures entières.'); out.heures = h; continue; }
      if (['nettoyer', 'agent'].includes(key)) { out[key] = value === true || value === 'true' || value === 'oui'; continue; }
      if (key === 'reflexion' && !['auto', 'oui', 'non'].includes(value)) throw new Error('Critère reflexion : auto, oui ou non.');
      out[key] = String(value);
    }
  }
  if (out.contexte < 2048 || out.contexte > 1_048_576) throw new Error('Critère contexte : entre 2048 et 1048576 tokens.');
  for (const k of ['maxCandidats', 'repetitions', 'repetitionsFinale', 'finalistes', 'maxTokens', 'garder']) out[k] = Math.floor(out[k]);
  if (out.repetitions < 1) throw new Error('Critère repetitions : au moins 1.');
  return out;
}

export const benchDir = dataDir => path.join(dataDir, 'banc-modeles');
const files = dataDir => {
  const dir = benchDir(dataDir);
  return { dir, state: path.join(dir, 'campagne.json'), criteria: path.join(dir, 'criteres.json'), lock: path.join(dir, 'campagne.lock'),
    stop: path.join(dir, 'arret'), report: path.join(dir, 'rapport.md'), journal: path.join(dir, 'journal.log'), logs: path.join(dir, 'serveurs') };
};
const writeJson = async (file, value) => { const tmp = `${file}.${process.pid}.tmp`; await fsp.writeFile(tmp, JSON.stringify(value, null, 2)); await fsp.rename(tmp, file); };
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Campaign as saved on disk, and whether a campaign process is running, for the API and the command line. */
export function benchStatus(dataDir) {
  const f = files(dataDir);
  const lock = readJson(f.lock, null);
  const state = readJson(f.state, null);
  let report = null; try { report = fs.readFileSync(f.report, 'utf8'); } catch {}
  return { running: Boolean(lock && alive(lock.pid)), pid: lock?.pid || null, state, report, criteria: readJson(f.criteria, null), stopping: fs.existsSync(f.stop) };
}
export async function saveCriteria(dataDir, criteria) {
  const clean = normalizeCriteria(criteria); const f = files(dataDir);
  await fsp.mkdir(f.dir, { recursive: true }); await writeJson(f.criteria, clean); return clean;
}
export async function requestStop(dataDir) { const f = files(dataDir); await fsp.mkdir(f.dir, { recursive: true }); await fsp.writeFile(f.stop, new Date().toISOString()); }

// ---------------------------------------------------------------- machine
/** Graphics cards, memory, processor and free disk, as the campaign sees them. */
export async function machine({ gpu = gpuInfo, disk } = {}) {
  const gpus = await gpu();
  let free = null; try { const s = await fsp.statfs(disk || os.tmpdir()); free = s.bavail * s.bsize; } catch {}
  return { gpus, ramGo: Math.round(os.totalmem() / GiB * 10) / 10, cpu: os.cpus()[0]?.model?.trim() || '?', coeurs: os.cpus().length, disqueLibreGo: free == null ? null : Math.round(free / GiB) };
}
/** Indexes of the cards the model will use (the `device` given to llama-server, else every card). */
export function measuredCards(settings, gpus) {
  if (Number.isInteger(settings.gpu)) return [settings.gpu];
  const named = [...String(settings.device || '').matchAll(/CUDA(\d+)/gi)].map(m => Number(m[1]));
  return named.length ? named : gpus.map((_, i) => i);
}
const usedMb = (gpus, cards) => cards.reduce((s, i) => s + (gpus[i]?.usedMb || 0), 0);
const totalMb = (gpus, cards) => cards.reduce((s, i) => s + (gpus[i]?.totalMb || 0), 0);

// ---------------------------------------------------------------- llama-server
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
export const DEFAULT_SERVER_ARGS = ['-ngl', '999', '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '--jinja', '--parallel', '1'];
export function serverArgs(settings, file, contexte, port, shape = null) {
  return [...(settings.serverArgs || DEFAULT_SERVER_ARGS), ...(settings.device ? ['-dev', settings.device] : []),
    ...(shape?.mtp && Array.isArray(settings.mtpArgs) ? settings.mtpArgs : []),
    '-m', file, '-c', String(contexte), '--host', '127.0.0.1', '--port', String(port)];
}
/** Starts llama-server on a free port and waits until it answers; the reason of a failure comes from its log. */
export async function startServer({ exe, args, logFile, env = {}, timeoutS = 600, spawnImpl = spawn }) {
  await fsp.mkdir(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, 'w');
  const child = spawnImpl(exe, args, { stdio: ['ignore', log, log], windowsHide: true, env: withEnv(env) });
  fs.closeSync(log);
  let exited = null; child.on('exit', code => { exited = code ?? -1; }); child.on('error', e => { exited = e.message; });
  const port = args[args.indexOf('--port') + 1]; const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutS * 1000;
  while (Date.now() < deadline) {
    if (exited !== null) break;
    try { const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }); if (r.ok) return { url, child, stop: () => stopChild(child) }; } catch {}
    await new Promise(r => setTimeout(r, 1000));
  }
  await stopChild(child);
  const tail = (() => { try { return fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-40).join('\n'); } catch { return ''; } })();
  throw Object.assign(new Error(serverFailure(tail, exited)), { architecture: /unknown model architecture: '([^']+)'/.exec(tail)?.[1] || null });
}
export function serverFailure(tail, exited) {
  if (/unknown model architecture/i.test(tail)) return `architecture inconnue de ce llama-server (${/architecture: '([^']+)'/.exec(tail)?.[1] || '?'}) : mettre llama.cpp à jour`;
  if (/out of memory|failed to allocate|cudaMalloc failed|ErrorOutOfDeviceMemory/i.test(tail)) return 'mémoire graphique insuffisante au chargement';
  if (/error: invalid argument|unknown argument/i.test(tail)) return `option refusée par llama-server : ${/(?:invalid|unknown) argument:? (\S+)/i.exec(tail)?.[1] || '?'} (voir serverArgs)`;
  if (typeof exited === 'string') return `llama-server ne démarre pas : ${exited}`;
  return exited !== null ? `llama-server s’est arrêté (code ${exited}) : ${tail.split('\n').filter(l => /error|fail/i.test(l)).at(-1)?.slice(0, 160) || 'voir son journal'}` : 'llama-server n’a pas répondu à temps';
}
// Extra variables for llama-server (a DLL folder, the cards it may see…); PATH entries are put first.
function withEnv(extra) {
  const out = { ...process.env };
  for (const [k, v] of Object.entries(extra || {})) {
    const key = Object.keys(out).find(x => x.toUpperCase() === k.toUpperCase()) || k;
    out[key] = key.toUpperCase() === 'PATH' ? `${v}${path.delimiter}${out[key] || ''}` : String(v);
  }
  return out;
}
function stopChild(child) {
  if (child.exitCode !== null || child.signalCode) return Promise.resolve();
  return new Promise(resolve => { const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 10_000); child.once('exit', () => { clearTimeout(t); resolve(); }); try { child.kill(); } catch { clearTimeout(t); resolve(); } });
}
/** Unloads what a llama.cpp router (llama-server --models-dir / presets) holds, so the card is free for the bench. */
export async function unloadRouter(url, log = () => {}) {
  try {
    const models = (await (await fetch(`${url}/models`, { signal: AbortSignal.timeout(5000) })).json()).data || [];
    for (const m of models.filter(m => m.status?.value === 'loaded')) {
      await fetch(`${url}/models/unload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m.id }), signal: AbortSignal.timeout(60_000) });
      log(`  routeur : ${m.id} déchargé`);
    }
    return true;
  } catch (e) { log(`  routeur : déchargement impossible (${e.message})`); return false; }
}
const findOnPath = name => new Promise(resolve => execFile(process.platform === 'win32' ? 'where' : 'which', [name], { windowsHide: true, timeout: 5000 },
  (e, out) => resolve(e ? null : out.split(/\r?\n/)[0].trim() || null)));

// ---------------------------------------------------------------- results
const mean = list => { const xs = list.filter(x => Number.isFinite(x)); return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null; };
/** Several runs of the trials into one: means of every score and speed. */
export function mergeRuns(runs) {
  const keys = [...new Set(runs.flatMap(r => Object.keys(r.scores)))];
  const speeds = [...new Set(runs.flatMap(r => Object.keys(r.speed)))];
  return { scores: Object.fromEntries(keys.map(k => [k, mean(runs.map(r => r.scores[k]))])),
    speed: Object.fromEntries(speeds.map(k => [k, mean(runs.map(r => r.speed[k]))])), runs: runs.length, details: runs.at(-1)?.details || [] };
}
/** Tested candidates, recommendable ones first (fast enough, within the memory limit), best total first. */
export function ranking(state) {
  return state.candidates.filter(c => c.status === 'testé' && c.result)
    .sort((a, b) => (b.result.eligible - a.result.eligible) || b.result.total - a.result.total);
}
const pct = x => (x == null ? '—' : `${Math.round(x * 100)} %`);
const fix = (x, d = 0) => (x == null ? '—' : x.toFixed(d));
const label = c => (c.repo ? `${c.repo} · ${c.quant}` : `${path.basename(c.file || c.id)}`);

export function reportMarkdown(state) {
  const c = state.criteria; const ranked = ranking(state); const best = ranked[0];
  const lines = [`# Choisir un modèle local — ${new Date(state.updated || Date.now()).toLocaleString('fr-FR')}`, ''];
  const g = state.machine?.gpus?.map(x => `${x.name} (${(x.totalMb / 1024).toFixed(1)} Go)`).join(' + ') || 'aucune carte NVIDIA vue';
  lines.push(`Machine : ${g}, ${state.machine?.ramGo ?? '?'} Go de mémoire vive. Budget graphique : ${fix(state.budgetGo, 1)} Go.`,
    `Critères : contexte ${c.contexte} tokens, au moins ${c.vitesseMin} tokens/s, poids ${Object.entries(c.poids).map(([k, w]) => `${k} ${w}`).join(', ')}.`, '');
  if (best) {
    lines.push(best.result.eligible ? `**Recommandé : ${label(best)}** — ${pct(best.result.total)} au total, ${fix(best.result.speed.long ?? best.result.speed.court, 1)} tokens/s à ${c.contexte} tokens${best.result.vramGo ? `, ${fix(best.result.vramGo, 1)} Go de mémoire graphique` : ''}.`
      : `**Aucun modèle testé n’atteint les critères.** Le meilleur reste ${label(best)} (${pct(best.result.total)}), ${best.result.why || ''}.`);
    if (best.command) lines.push('', 'Pour le lancer :', '', '```', best.command, '```');
    lines.push('');
  }
  lines.push('| Rang | Modèle | Taille | Mémoire graphique | Écriture courte / longue | Lecture | Code | Outils | Consignes | Raisonnement | Contexte | Agent | Total |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  ranked.forEach((m, i) => { const r = m.result; const s = r.scores;
    lines.push(`| ${i + 1}${r.eligible ? '' : ' ⚠'} | ${label(m)} | ${fix(m.bytes / GiB, 1)} Go | ${r.vramGo ? `${fix(r.vramGo, 1)} Go` : '—'} | ${fix(r.speed.court, 1)} / ${fix(r.speed.long, 1)} | ${fix(r.speed.lecture)} | ${pct(s.code)} | ${pct(s.outils)} | ${pct(s.consignes)} | ${pct(s.raisonnement)} | ${pct(s.contexte)} | ${pct(s.agent)} | **${pct(r.total)}** |`); });
  const left = state.candidates.filter(x => x.status !== 'testé');
  if (left.length) { lines.push('', '## Pas encore classés', ''); for (const x of left) lines.push(`- ${label(x)} — ${x.status}${x.reason ? ` : ${x.reason}` : ''}`); }
  lines.push('', '⚠ = hors critères (trop lent, ou plus de mémoire graphique que permis). Vitesses en tokens par seconde. Les épreuves sont vérifiées par programme : tests cachés pour le code, réponses exactes tirées au hasard pour le raisonnement, contraintes vérifiables pour les consignes, appels d’outils contrôlés, trois codes cachés dans le long contexte. « Agent » : tâches réelles d’OPPY sur des projets d’essai, pour les finalistes seulement.');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- campaign
export class Campaign {
  constructor({ config, dataDir, root, criteria = {}, gpu = gpuInfo, fetchImpl = fetch, spawnImpl = spawn, log = console.log, now = () => new Date(), idleMs = 5000 }) {
    this.idleMs = idleMs;
    this.settings = { ...(config.modelBench || {}) };
    this.root = root; this.gpu = gpu; this.fetchImpl = fetchImpl; this.spawnImpl = spawnImpl; this.now = now;
    this.f = files(dataDir);
    this.criteria = normalizeCriteria(this.settings.criteria, readJson(this.f.criteria, null), criteria);
    this.modelsDir = this.settings.modelsDir || path.join(this.f.dir, 'modeles');
    this.token = process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || null;
    this.print = log;
  }
  log(line) { this.print(line); try { fs.appendFileSync(this.f.journal, `${this.now().toISOString()} ${line}\n`); } catch {} }
  stopped() { return fs.existsSync(this.f.stop); }

  async open() {
    await fsp.mkdir(this.f.dir, { recursive: true });
    const lock = readJson(this.f.lock, null);
    if (lock && lock.pid !== process.pid && alive(lock.pid)) throw new Error(`Une campagne tourne déjà (processus ${lock.pid}).`);
    await writeJson(this.f.lock, { pid: process.pid, since: this.now().toISOString() });
    await fsp.rm(this.f.stop, { force: true });
    this.state = readJson(this.f.state, null) || { version: 1, created: this.now().toISOString(), candidates: [], badArchitectures: [], calibration: [] };
    this.state.criteria = this.criteria;
    this.state.machine = await machine({ gpu: this.gpu, disk: fs.existsSync(this.modelsDir) ? this.modelsDir : this.f.dir });
    this.cards = measuredCards(this.settings, this.state.machine.gpus);
    const total = totalMb(this.state.machine.gpus, this.cards) / 1024;
    this.state.budgetGo = this.criteria.vramGo ?? Math.max(0, total - this.criteria.margeGo);
    if (!this.state.budgetGo && !this.settings.server) this.log('Aucune carte graphique NVIDIA vue : donne vramGo dans les critères (Go de mémoire graphique, ou de mémoire vive pour un modèle sur processeur).');
    await this.save();
  }
  async close() { this.state.current = null; await this.save(); await fsp.rm(this.f.lock, { force: true }); await fsp.rm(this.f.stop, { force: true }); }
  // One write at a time, in order: a download progress save started earlier must never land after a later state.
  save() {
    this.saving = (this.saving || Promise.resolve()).catch(() => {}).then(async () => {
      this.state.updated = this.now().toISOString(); await writeJson(this.f.state, this.state); await fsp.writeFile(this.f.report, reportMarkdown(this.state));
    });
    return this.saving;
  }
  speedCalibration() { const xs = this.state.calibration.map(c => c.debitGo).sort((a, b) => a - b); return xs.length ? xs[Math.floor(xs.length / 2)] : null; }

  /** Phase 1: candidates from Hugging Face, the local folders and an existing server. Already tested ones are kept. */
  async discover() {
    const budget = this.state.budgetGo * GiB; const c = { ...this.criteria, debitGo: this.speedCalibration() };
    const found = [];
    if (this.settings.server) {
      this.log(`Modèles du serveur ${this.settings.server}…`);
      try {
        const list = (await (await this.fetchImpl(`${this.settings.server}/v1/models`, { signal: AbortSignal.timeout(10_000) })).json()).data || [];
        const wanted = this.settings.serverModels || null;
        for (const m of list) if (!wanted || wanted.includes(m.id)) found.push({ id: `serveur:${m.id}`, source: 'serveur', model: m.id, base: m.id.toLowerCase(), quant: '', bytes: 0, prior: 0, sampling: {} });
      } catch (e) { this.log(`  serveur injoignable : ${e.message}`); }
    }
    // With a server already running, only its models: starting llama-server next to it would fight for the card.
    if (c.locaux.length && !this.settings.server) {
      this.log(`Modèles déjà présents dans ${c.locaux.join(', ')}…`);
      for (const local of await localCandidates(c.locaux, { readHeader: readLocalGguf })) {
        local.needBytes = Math.round(local.bytes + cacheBytes(local.shapeFull, c.contexte, c.cache) + 0.6 * GiB + 0.03 * local.bytes);
        // Trying a file already here costs nothing: the estimate may overshoot by 10 %, the measure decides.
        if (local.needBytes > budget * 1.1 && this.state.budgetGo) { this.log(`  ${path.basename(local.file)} : ${(local.needBytes / GiB).toFixed(1)} Go nécessaires, au-delà du budget`); continue; }
        found.push(local);
      }
    }
    if (this.settings.hub !== false && !this.settings.server) {
      this.log('Recherche sur Hugging Face…');
      found.push(...await discover(c, { budgetBytes: budget, fetchImpl: this.fetchImpl, token: this.token, skipArchitectures: this.state.badArchitectures, log: l => this.log(l) }));
    }
    const known = new Map(this.state.candidates.map(x => [x.id, x]));
    for (const x of found) if (!known.has(x.id) && !this.state.candidates.some(y => y.base === x.base && y.source === x.source && y.status === 'testé')) {
      this.state.candidates.push({ ...x, status: 'à tester' }); known.set(x.id, x);
    }
    this.log(`${this.state.candidates.filter(x => x.status === 'à tester').length} modèles à tester.`);
    await this.save();
  }

  async waitForHours() {
    const h = this.criteria.heures; if (!h) return;
    const inside = () => { const n = this.now().getHours(); return h[0] <= h[1] ? n >= h[0] && n < h[1] : n >= h[0] || n < h[1]; };
    if (!inside()) this.log(`Hors des heures permises (${h[0]} h – ${h[1]} h) : attente…`);
    while (!inside()) { if (this.stopped()) throw new Error('arrêt demandé'); await new Promise(r => setTimeout(r, 60_000)); }
  }

  /** Waits until nobody uses the card (three readings in a row below reposPct): a model answering someone, a game… */
  async waitForIdle() {
    if (!this.state.machine.gpus.length) return;
    const until = Date.now() + this.criteria.attenteMaxMin * 60_000; let said = false;
    for (;;) {
      let idle = true;
      for (let i = 0; i < 3 && idle; i++) {
        const g = await this.gpu(); idle = this.cards.every(c => (g[c]?.utilization ?? 0) < this.criteria.reposPct);
        if (idle && i < 2) await new Promise(r => setTimeout(r, this.idleMs));
      }
      if (idle) return;
      if (Date.now() > until) throw Object.assign(new Error('carte graphique occupée (utilisée par un autre programme)'), { retry: true });
      if (this.stopped()) throw new Error('arrêt demandé');
      if (!said) { this.log(`  carte en cours d’utilisation : attente qu’elle se repose (au plus ${this.criteria.attenteMaxMin} min)…`); said = true; }
      await new Promise(r => setTimeout(r, this.idleMs * 6));
    }
  }

  /** Free graphics memory for `bytes`: unload the router when there is one, then wait a little for the card. */
  async waitForCard(bytes) {
    if (!this.state.machine.gpus.length) return;
    const free = async () => { const g = await this.gpu(); return (totalMb(g, this.cards) - usedMb(g, this.cards)) * 2 ** 20; };
    if (await free() >= bytes) return;
    if (this.settings.unloadUrl) { await unloadRouter(this.settings.unloadUrl, l => this.log(l)); await new Promise(r => setTimeout(r, 5000)); }
    const until = Date.now() + this.criteria.attenteMaxMin * 60_000;
    let said = false;
    while (await free() < bytes) {
      if (Date.now() > until) throw Object.assign(new Error('carte graphique occupée par un autre programme'), { retry: true });
      if (this.stopped()) throw new Error('arrêt demandé');
      if (!said) { this.log(`  carte occupée : il faut ${(bytes / GiB).toFixed(1)} Go libres, attente (au plus ${this.criteria.attenteMaxMin} min)…`); said = true; }
      await new Promise(r => setTimeout(r, 30_000));
    }
  }

  async llamaServer() {
    const exe = this.settings.llamaServer || await findOnPath('llama-server');
    if (!exe) throw new Error('llama-server introuvable : installe llama.cpp et indique son chemin dans modelBench.llamaServer (voir docs/choisir-modele.md).');
    return exe;
  }

  /** One candidate through the trials: `repetitions` runs with different seeds; the result replaces an older one. */
  async test(candidate, { repetitions = this.criteria.repetitions, seed = 1, agent = false } = {}) {
    await this.waitForHours();
    const set = async (status, extra = {}) => { Object.assign(candidate, { status, ...extra }); this.state.current = { id: candidate.id, status, since: this.now().toISOString(), ...extra.progress && { progress: extra.progress } }; await this.save(); };
    let server = null, sampler = null, peak = 0, base = 0, overflow = false;
    try {
      let url = this.settings.server, model = candidate.model || null;
      if (candidate.source === 'hub') {
        const debit = this.speedCalibration();
        if (debit && candidate.options && !candidate.downloaded) {
          const q = pickQuant(candidate.options, candidate.shapeFull, { ...this.criteria, debitGo: debit }, this.state.budgetGo * GiB);
          if (q && q.quant !== candidate.quant) { this.log(`  ${candidate.repo} : ${q.quant} au lieu de ${candidate.quant} d’après la vitesse mesurée`); Object.assign(candidate, { quant: q.quant, bits: q.bits, files: q.files, bytes: q.bytes, needBytes: Math.round(needBytes(q, candidate.shapeFull, this.criteria)) }); }
        }
        const disk = await machine({ gpu: async () => [], disk: fs.existsSync(this.modelsDir) ? this.modelsDir : this.f.dir });
        if (!candidate.downloaded && disk.disqueLibreGo != null && disk.disqueLibreGo - candidate.bytes / GiB < this.criteria.disqueLibreGo)
          throw Object.assign(new Error(`disque trop plein (${disk.disqueLibreGo} Go libres, ${(candidate.bytes / GiB).toFixed(1)} Go à télécharger)`), { retry: true });
        this.log(`  téléchargement de ${candidate.repo} ${candidate.quant} (${(candidate.bytes / GiB).toFixed(1)} Go)…`);
        let lastSave = 0;
        const got = await download(candidate, this.modelsDir, { fetchImpl: this.fetchImpl, token: this.token,
          onProgress: p => { if (Date.now() - lastSave > 5000) { lastSave = Date.now(); this.state.current = { id: candidate.id, status: 'téléchargement', progress: p }; this.save().catch(() => {}); } } });
        Object.assign(candidate, { file: got.file, folder: got.folder, downloaded: true });
      }
      await this.waitForIdle();
      if (candidate.source !== 'serveur') {
        const exe = await this.llamaServer();
        await this.waitForCard(candidate.needBytes || candidate.bytes);
        await set('chargement');
        base = usedMb(await this.gpu(), this.cards);
        const port = await freePort(); const args = serverArgs(this.settings, candidate.file, this.criteria.contexte, port, candidate.shape);
        server = await startServer({ exe, args, env: this.settings.env, spawnImpl: this.spawnImpl, logFile: path.join(this.f.logs, `${candidate.id.replace(/[^\w.-]+/g, '_')}.log`) });
        url = server.url;
        candidate.command = [exe, ...args.slice(0, -4)].map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
        // Over the budget plus the margin, the model is stopped at once: a full card freezes the screen and cuts the sound.
        const limitMb = (this.state.budgetGo + this.criteria.margeGo) * 1024;
        const sample = async () => { const g = await this.gpu(); peak = Math.max(peak, usedMb(g, this.cards) - base);
          if (this.state.budgetGo && peak > limitMb && !overflow) { overflow = true; this.log(`  mémoire graphique ${(peak / 1024).toFixed(1)} Go : au-delà de la limite, arrêt du modèle`); await server.stop(); } };
        await sample(); sampler = setInterval(() => sample().catch(() => {}), 3000);
        model = model || (await (await fetch(`${url}/v1/models`)).json()).data?.[0]?.id || 'modele';
      }
      await set('épreuves');
      const tokenize = candidate.source === 'serveur' ? null : async text => {
        const r = await fetch(`${url}/tokenize`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text }) });
        return r.ok ? (await r.json()).tokens.length : null;
      };
      const runs = [];
      for (let i = 0; i < repetitions; i++) {
        this.log(`  essai ${i + 1}/${repetitions}`);
        runs.push(await runTrials({ url, model, seed: seed + i, criteria: this.criteria, sampling: candidate.sampling || {}, apiKey: this.settings.apiKey,
          report: l => this.log(l), stop: () => this.stopped() || overflow, tokenize }));
      }
      const merged = mergeRuns(runs);
      if (agent) {
        const a = await this.agentBench(url, model);
        if (a) { merged.scores.agent = a.score; merged.agent = a; }
      } else if (candidate.result?.scores?.agent != null) { merged.scores.agent = candidate.result.scores.agent; merged.agent = candidate.result.agent; }
      const total = overall(merged, this.criteria);
      const vramGo = server ? peak / 1024 : null;
      const fits = vramGo == null || !this.state.budgetGo || vramGo <= this.state.budgetGo;
      const result = { ...merged, total: total.total, parts: total.parts, vramGo, eligible: total.meetsSpeed && fits,
        why: !fits ? `${vramGo.toFixed(1)} Go de mémoire graphique, au-delà de ${this.state.budgetGo.toFixed(1)} Go` : !total.meetsSpeed ? 'trop lent pour l’objectif de vitesse' : null,
        when: this.now().toISOString() };
      const write = merged.speed.long ?? merged.speed.court;
      if (write && candidate.bytes) this.state.calibration.push({ id: candidate.id, debitGo: write * activeBytes(candidate, candidate.shapeFull) / GiB });
      await set('testé', { result, reason: null });
      this.log(`  → ${Math.round(total.total * 100)} %${result.eligible ? '' : ` (${result.why})`}`);
    } catch (e) {
      if (overflow) { await set('écarté', { reason: `${(peak / 1024).toFixed(1)} Go de mémoire graphique mesurés, au-delà de ${this.state.budgetGo.toFixed(1)} Go (+ ${this.criteria.margeGo} de marge)` }); return; }
      if (e.stop || /arrêt demandé/.test(e.message)) { await set(candidate.result ? 'testé' : 'à tester'); throw e; }
      if (e.architecture && !this.state.badArchitectures.includes(e.architecture)) this.state.badArchitectures.push(e.architecture);
      await set(e.retry ? 'à tester' : 'écarté', { reason: e.message.slice(0, 300) });
      this.log(`  ✗ ${e.message}`);
      if (e.retry) return 'retry';
    } finally {
      if (sampler) clearInterval(sampler);
      if (server) await server.stop();
      this.state.current = null; await this.save();
      await this.cleanup();
    }
  }

  /** OPPY's own work scenarios (tests/bench), when this copy has them: real tasks on small synthetic projects. */
  async agentBench(url, model) {
    const script = path.join(this.root, 'tests', 'bench', 'run.mjs');
    if (!this.criteria.agent || !fs.existsSync(script)) return null;
    this.log('  tâches réelles d’OPPY (banc agent)…');
    const out = await new Promise(resolve => execFile(process.execPath, [script, '--router', url, '--model', model, '--timeout', String(this.criteria.delaiS)],
      { cwd: this.root, windowsHide: true, timeout: 3 * 3600_000, maxBuffer: 16 << 20 }, (error, stdout) => resolve(stdout || '')));
    const m = /(\d+) \/ (\d+) réussis/.exec(out);
    if (!m) { this.log('  banc agent sans résultat lisible'); return null; }
    this.log(`  banc agent : ${m[1]} / ${m[2]}`);
    return { score: Number(m[1]) / Number(m[2]), passed: Number(m[1]), total: Number(m[2]) };
  }

  /** Deletes the models this bench downloaded that are not among the best `garder` (files it did not download stay). */
  async cleanup() {
    if (!this.criteria.nettoyer) return;
    const keep = new Set(ranking(this.state).slice(0, this.criteria.garder).map(c => c.id));
    for (const c of this.state.candidates) {
      if (!c.downloaded || !c.folder || keep.has(c.id) || ['à tester', 'téléchargement', 'chargement', 'épreuves'].includes(c.status)) continue;
      // Only a folder inside the bench's models folder, named after the repository, is ever removed.
      if (path.dirname(path.resolve(c.folder)) !== path.resolve(this.modelsDir)) continue;
      for (const f of c.files) await fsp.rm(path.join(c.folder, path.basename(f.path)), { force: true });
      await fsp.rmdir(c.folder).catch(() => {});
      c.downloaded = false; this.log(`  ${label(c)} : fichiers supprimés (hors des ${this.criteria.garder} meilleurs)`);
    }
  }

  /** Phase 2: every candidate not yet tested, best prior first. */
  async testAll() {
    const order = () => this.state.candidates.filter(c => c.status === 'à tester' || ['téléchargement', 'chargement', 'épreuves'].includes(c.status)).sort((a, b) => b.prior - a.prior);
    const delayed = new Set();
    for (let next = order()[0]; next; next = order().find(c => !delayed.has(c.id))) {
      if (this.stopped()) throw new Error('arrêt demandé');
      this.log(`\n${label(next)}`);
      if (await this.test(next) === 'retry') delayed.add(next.id);
    }
  }

  /** Phase 3: the best ones again with other seeds and OPPY's real tasks, so the order does not rest on one run. */
  async final() {
    const top = ranking(this.state).filter(c => c.result.runs < 1 + this.criteria.repetitionsFinale || (this.criteria.agent && c.result.scores.agent == null)).slice(0, this.criteria.finalistes);
    for (const c of top) {
      if (this.stopped()) throw new Error('arrêt demandé');
      if (c.source === 'hub' && !c.downloaded) continue;
      this.log(`\nFinale : ${label(c)}`);
      const before = c.result;
      await this.test(c, { repetitions: this.criteria.repetitionsFinale, seed: 101, agent: true });
      // The final runs add to the first ones instead of replacing them.
      if (c.result && before && c.result !== before) {
        const n = before.runs + c.result.runs; const w = (a, b) => (a == null ? b : b == null ? a : (a * before.runs + b * c.result.runs) / n);
        for (const k of Object.keys(c.result.scores)) if (k !== 'agent') c.result.scores[k] = w(before.scores[k], c.result.scores[k]);
        for (const k of Object.keys(c.result.speed)) c.result.speed[k] = w(before.speed[k], c.result.speed[k]);
        c.result.runs = n; const t = overall(c.result, this.criteria); c.result.total = t.total; c.result.parts = t.parts;
        c.result.eligible = t.meetsSpeed && (c.result.vramGo == null || c.result.vramGo <= this.state.budgetGo);
      }
      c.final = true; await this.save();
    }
  }

  async run(phase = 'tout', { refresh = false } = {}) {
    await this.open();
    try {
      this.log(`Campagne : ${phase}. Budget graphique ${this.state.budgetGo.toFixed(1)} Go, contexte ${this.criteria.contexte}, objectif ${this.criteria.vitesseMin} tokens/s.`);
      if (phase === 'decouvrir' || (phase === 'tout' && (refresh || !this.state.candidates.some(c => c.status === 'à tester')))) await this.discover();
      if (phase === 'tester' || phase === 'tout') await this.testAll();
      if (phase === 'finale' || phase === 'tout') await this.final();
      await this.save();
      this.log(`\nRapport : ${this.f.report}`);
    } catch (e) {
      if (/arrêt demandé/.test(e.message)) this.log('Campagne arrêtée ; elle reprendra là où elle en est.'); else throw e;
    } finally { await this.close(); }
    return this.state;
  }
}
