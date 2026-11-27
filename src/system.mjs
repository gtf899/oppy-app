import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { isWithin } from './containment.mjs';

const windows = process.platform === 'win32';

// ---------------------------------------------------------------- dossiers
const inside = (child, parent) => isWithin(parent, child);
// A folder as written and as it really is: a Windows short name (C:\Users\RUNNER~1), a link or a junction must not
// let a private folder through (found on GitHub's Windows machines, 27/11).
const forms = p => { const written = path.resolve(p); try { const real = fs.realpathSync.native(written); return real === written ? [written] : [written, real]; } catch { return [written]; } };
/** System folders no project may live in. */
export const systemRoots = () => (windows
  ? [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData].filter(Boolean)
  : ['/etc', '/usr', '/bin', '/sbin', '/boot', '/System', '/Library']);
/**
 * A project folder OPPY may work in, or an Error explaining why not.
 * privateFolders (from the profile) stay out of reach, and so does any parent that would contain them.
 */
export function checkFolder(folder, { privateFolders = [], home = process.env.USERPROFILE || process.env.HOME || '' } = {}) {
  if (typeof folder !== 'string' || !folder.trim() || !path.isAbsolute(folder)) throw new Error('Chemin absolu du dossier requis.');
  let real;
  try { real = fs.realpathSync.native(path.resolve(folder)); } catch { throw new Error('Ce dossier n’existe pas.'); }
  if (!fs.statSync(real).isDirectory()) throw new Error('Ce chemin n’est pas un dossier.');
  if (path.dirname(real) === real) throw new Error('Une racine de disque est trop large : choisis un dossier de projet.');
  const low = p => (windows ? path.resolve(p).toLowerCase() : path.resolve(p));
  if (home && forms(home).some(h => low(h) === low(real))) throw new Error('Ton dossier personnel entier est trop large : choisis un dossier de projet.');
  for (const root of systemRoots()) if (forms(root).some(r => inside(low(real), low(r)))) throw new Error('Les dossiers système sont exclus.');
  for (const root of privateFolders) {
    if (forms(root).some(r => inside(low(real), low(r)) || inside(low(r), low(real))))
      throw new Error('Ce dossier contient des données privées (assistant, profils d’application) : il reste fermé à OPPY.');
  }
  return real;
}

// Names never listed by the touch picker: hidden, system and trash folders.
const HIDDEN_DIR = /^(\.|\$)|^(System Volume Information|Recovery|Config\.Msi|PerfLogs|node_modules|AppData|Application Data|Local Settings|Cookies|Recent|SendTo|NetHood|PrintHood|Menu Démarrer|Modèles|Voisinage d.impression|Voisinage réseau|Mes documents)$/i;
const HIDDEN_FILE = /^(\.|\$|~\$)|^(desktop\.ini|thumbs\.db|ntuser\..*|pagefile\.sys|swapfile\.sys|hiberfil\.sys|DumpStack\.log.*)$/i;
const BROWSE_MAX = 300;
// Every drive letter that answers (C:, D:, a USB key…), A: and B: left out. Cached 20 s: a missing letter costs a call.
let drivesCache = { at: -Infinity, list: [] };
export function listDrives({ now = Date.now() } = {}) {
  if (!windows) return [];
  if (now - drivesCache.at < 20_000) return drivesCache.list;
  const list = [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    try { if (fs.statSync(root).isDirectory()) list.push({ path: root, label: `Disque ${letter}:`, kind: 'drive' }); } catch {}
  }
  drivesCache = { at: now, list };
  return list;
}
const space = p => { try { const s = fs.statfsSync(p); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return {}; } };

/**
 * The touch folder picker: without `target`, the roots (sandbox first); with it, the sub-folders of `target`,
 * which must be one of the roots or lie inside one. Nothing above a root is ever listed, private folders are
 * left out, and each entry says whether checkFolder would accept it (`reason` when not).
 * roots: [{ path, label?, kind? }] — absolute paths, missing ones skipped.
 */
export function browseFolders({ roots = [], target = null, privateFolders = [], home = process.env.USERPROFILE || process.env.HOME || '', withFiles = false } = {}) {
  const low = p => (windows ? path.resolve(p).toLowerCase() : path.resolve(p));
  const real = p => { try { return fs.realpathSync.native(path.resolve(p)); } catch { return null; } };
  const isPrivate = p => privateFolders.some(r => forms(r).some(f => inside(low(p), low(f))));
  const verdict = p => { try { checkFolder(p, { privateFolders, home }); return { selectable: true }; } catch (e) { return { selectable: false, reason: e.message }; } };
  const seen = new Set(); const list = [];
  for (const r of roots) {
    const p = typeof r?.path === 'string' && path.isAbsolute(r.path) ? real(r.path) : null;
    if (!p || seen.has(low(p)) || isPrivate(p)) continue;
    try { if (!fs.statSync(p).isDirectory()) continue; } catch { continue; }
    seen.add(low(p));
    list.push({ path: p, name: r.label || path.basename(p) || p.replace(/[\\/]+$/, ''), kind: r.kind || 'root', ...(r.kind === 'drive' ? space(p) : {}), ...verdict(p) });
  }
  if (target == null || target === '') return { roots: list };
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Chemin absolu du dossier requis.');
  const dir = real(target);
  if (!dir) throw new Error('Ce dossier n’existe pas.');
  const root = list.filter(r => inside(low(dir), low(r.path))).sort((a, b) => a.path.length - b.path.length)[0];
  if (!root) throw new Error('Ce dossier est hors des dossiers proposés.');
  if (isPrivate(dir)) throw new Error('Ce dossier contient des données privées (assistant, profils d’application) : il reste fermé à OPPY.');
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new Error('Ce dossier ne se lit pas.'); }
  const folders = []; const files = [];
  const mtime = p => { try { return Math.round(fs.statSync(p).mtimeMs); } catch { return null; } };
  for (const e of entries) {
    if (folders.length >= BROWSE_MAX) break;
    if (e.isFile() && withFiles && files.length < BROWSE_MAX && !HIDDEN_FILE.test(e.name)) {
      try { const st = fs.statSync(path.join(dir, e.name)); files.push({ name: e.name, size: st.size, modified: Math.round(st.mtimeMs) }); } catch {}
      continue;
    }
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    if (HIDDEN_DIR.test(e.name)) continue;
    const child = path.join(dir, e.name);
    const r = real(child);
    // A link that leads out of every root is not followed.
    if (!r || isPrivate(r) || !list.some(x => inside(low(r), low(x.path)))) continue;
    try { if (!fs.statSync(r).isDirectory()) continue; } catch { continue; }
    folders.push({ name: e.name, path: r, modified: mtime(r), ...verdict(r) });
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base', numeric: true });
  folders.sort(byName); files.sort(byName);
  const parent = low(dir) === low(root.path) ? null : path.dirname(dir);
  return { path: dir, name: path.basename(dir) || dir, root: root.path, rootName: root.name, parent, ...verdict(dir),
    folders, ...(withFiles ? { files } : {}), truncated: folders.length >= BROWSE_MAX || files.length >= BROWSE_MAX, roots: list };
}

const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** A new empty folder `name` inside `parent`, which must be browsable (same rules as browseFolders). */
export function createFolder({ roots = [], parent, name, privateFolders = [], home } = {}) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) throw new Error('Nom du dossier requis.');
  if (clean.length > 120) throw new Error('Nom trop long (120 caractères au plus).');
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(clean) || clean === '.' || clean === '..' || /[. ]$/.test(clean) || RESERVED_NAME.test(clean))
    throw new Error('Nom de dossier invalide : pas de < > : " / \\ | ? *, ni de point ou d’espace à la fin.');
  const at = browseFolders({ roots, target: parent, privateFolders, home });
  const target = path.join(at.path, clean);
  try { fs.mkdirSync(target); } catch (e) {
    if (e.code === 'EEXIST') throw new Error('Un dossier ou un fichier porte déjà ce nom.');
    throw new Error('Ce dossier ne peut pas être créé ici.');
  }
  return browseFolders({ roots, target, privateFolders, home });
}

/** Native folder dialog, or null if cancelled. Windows only: the profile's picker exe, else the system dialog. */
export function pickFolder({ exe = null, initial = '', resultDir }) {
  if (!windows) return Promise.reject(new Error('Le sélecteur de dossier n’existe que sous Windows : tape le chemin.'));
  if (!exe || !fs.existsSync(exe)) return pickWithPowerShell(initial);
  fs.mkdirSync(resultDir, { recursive: true });
  const result = path.join(resultDir, `dossier-${Date.now()}.txt`);
  return new Promise((resolve, reject) => {
    execFile(exe, [result, initial || process.env.USERPROFILE || 'C:\\'], { timeout: 10 * 60_000, windowsHide: false }, error => {
      let payload = '';
      try { payload = fs.readFileSync(result, 'utf8'); fs.rmSync(result, { force: true }); } catch {}
      if (payload.startsWith('OK\n')) return resolve(payload.slice(3).trim());
      if (payload === 'CANCEL') return resolve(null);
      reject(error || new Error('Le sélecteur de dossier n’a rien renvoyé.'));
    });
  });
}
function pickWithPowerShell(initial) {
  const quoted = String(initial || '').replace(/'/g, "''");
  const script = 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; ' +
    "$d.Description = 'Dossier de travail'; $d.ShowNewFolderButton = $true; " + (quoted ? `$d.SelectedPath = '${quoted}'; ` : '') +
    '$top = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; ' +
    'if ($d.ShowDialog($top) -eq "OK") { [Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output $d.SelectedPath }';
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { timeout: 10 * 60_000 }, (error, stdout) => {
    if (error) return reject(new Error('Le sélecteur de dossier a échoué : tape le chemin.'));
    resolve(stdout.trim() || null);
  }));
}

// ---------------------------------------------------------------- commandes
export const SHELL = windows ? 'Windows PowerShell 5.1' : (fs.existsSync('/bin/bash') ? 'bash' : 'sh');
// The start and the end of a long output are kept; together they fit the 16 000-character tool budget,
// so the model sees the failure at the end without having to page through the result.
const OUTPUT_HEAD = 5_000;
const OUTPUT_TAIL = 9_000;
/** Runs one shell command in `cwd` (PowerShell on Windows, bash elsewhere). Output is UTF-8, start and end kept; the whole tree dies on timeout or abort. */
function spawnShell(command, cwd, extraEnv = null) {
  if (windows) command = unwrapPowerShell(command) ?? command;
  const env = { ...process.env, ...(extraEnv || {}), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', NO_COLOR: '1', FORCE_COLOR: '0' };
  const prelude = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";';
  // PowerShell's own exit status is only 0 or 1: a native program's code (npm, git, python) would be lost. The
  // last line hands it back: 0 on success, the program's code after a native failure, 1 for a cmdlet error.
  const status = '\nexit $(if ($?) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 })';
  return windows
    ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', prelude + command + status], { cwd, windowsHide: true, env })
    : spawn(SHELL === 'bash' ? '/bin/bash' : '/bin/sh', ['-c', command], { cwd, env, detached: true });
}
// taskkill works from a snapshot of the process tree: a shell stopped in its first moments, before it has started its own
// child, would leave that child running for ever. A process younger than SETTLE_MS is therefore stopped once it has settled.
const SETTLE_MS = 350;
function killTree(child, started = 0) {
  if (child.exitCode !== null) return;
  if (!windows) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} return; }
  const kill = () => { if (child.exitCode === null) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); };
  const wait = SETTLE_MS - (Date.now() - started);
  if (wait > 0) setTimeout(kill, wait); else kill();
}

// The shell OPPY starts is already PowerShell. A model used to bash writes `powershell -Command "$f=...; $f.Length"`: the
// outer PowerShell then expands every $variable inside the double quotes (to nothing) before the inner one starts, and the
// script fails with "empty pipe element". When the whole command is one such wrapper, the inner script is what is meant.
const PS_VALUE_FLAGS = new Set(['-executionpolicy', '-ep', '-windowstyle', '-w', '-outputformat', '-of', '-inputformat', '-if', '-version', '-configurationname', '-workingdirectory', '-wd']);
const PS_COMMAND_FLAG = /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i;
/** The script inside `powershell [options] -Command "script"`, or null when the command is anything else. */
export function unwrapPowerShell(command) {
  const text = String(command ?? '').trim();
  const head = /^(?:&\s*)?(?:"?[\w:\\/. -]*?[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?=\s)/i.exec(text);
  if (!head) return null;
  let rest = text.slice(head[0].length).trimStart();
  for (;;) {
    const flag = /^(-[A-Za-z]+)(?=\s|$)\s*/.exec(rest);
    if (!flag) return null;
    rest = rest.slice(flag[0].length);
    const name = flag[1].toLowerCase();
    if (PS_COMMAND_FLAG.test(flag[1])) break;
    if (PS_VALUE_FLAGS.has(name)) { const value = /^\S+\s*/.exec(rest); if (!value) return null; rest = rest.slice(value[0].length); }
  }
  const quote = rest[0];
  if (quote !== '"' && quote !== "'") return null;
  if (rest.length < 2 || rest.at(-1) !== quote) return null;
  let body = rest.slice(1, -1);
  if (quote === '"') {
    // Only \" (bash style) or "" (PowerShell style) may appear inside; a bare quote means several strings, not one script.
    if (/(?<!\\)"(?!")/.test(body.replaceAll('""', '')) ) return null;
    body = body.replaceAll('\\"', '"').replaceAll('""', '"');
  } else {
    if (/(?<!')'(?!')/.test(body.replaceAll("''", ''))) return null;
    body = body.replaceAll("''", "'");
  }
  return body.trim() ? body : null;
}

/**
 * Long-running commands (dev servers, watchers) that outlive one tool call.
 * Output is kept in memory (last 100 000 characters) and read incrementally; everything dies with the server.
 */
export class Jobs {
  constructor({ max = 4, spawnImpl = spawnShell } = {}) { this.max = max; this.spawn = spawnImpl; this.jobs = new Map(); this.counter = 0; }
  start(command, { cwd, session = null } = {}) {
    if ([...this.jobs.values()].filter(j => j.running).length >= this.max) throw new Error(`${this.max} processus en arrière-plan au plus : arrête-en un (stop_background).`);
    const id = `job${++this.counter}`;
    const child = this.spawn(command, cwd);
    const job = { id, command, cwd, session, child, output: '', lostUnread: false, read: 0, running: true, exit_code: null, started: Date.now() };
    const add = chunk => {
      job.output += chunk;
      if (job.output.length > 100_000) { const cut = job.output.length - 100_000; job.output = job.output.slice(cut); if (cut > job.read) job.lostUnread = true; job.read = Math.max(0, job.read - cut); }
    };
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      stream.on('data', chunk => add(decoder.write(chunk)));
      stream.on('end', () => add(decoder.end()));
    }
    child.on('error', e => { add(String(e.message)); job.running = false; job.exit_code = -1; });
    child.on('close', code => { job.running = false; job.exit_code = code ?? -1; });
    this.jobs.set(id, job);
    return id;
  }
  get(id) { const job = this.jobs.get(id); if (!job) throw new Error(`Processus inconnu : ${id}`); return job; }
  // New output since the last read.
  read(id) {
    const job = this.get(id);
    const output = job.output.slice(job.read).replace(/\r\n/g, '\n'); job.read = job.output.length;
    const truncated = output.length > 12_000 || job.lostUnread; job.lostUnread = false;
    return { id, command: job.command, running: job.running, exit_code: job.exit_code, seconds: Math.round((Date.now() - job.started) / 1000), output: output.slice(-12_000), truncated: truncated || undefined };
  }
  stop(id) { const job = this.get(id); killTree(job.child, job.started); return { id, stopped: true, running: false }; }
  list() { return [...this.jobs.values()].map(j => ({ id: j.id, command: j.command.slice(0, 120), running: j.running, exit_code: j.exit_code })); }
  stopAll() { for (const job of this.jobs.values()) killTree(job.child, job.started); }
}

/** Keeps the start and the end of a command's output. The start shows what ran and the first errors; the end
 *  holds the summary and the failure, which is what a model needs when a test run or a build fails. */
export class OutputKeeper {
  constructor(head = OUTPUT_HEAD, tail = OUTPUT_TAIL) { this.headSize = head; this.tailSize = tail; this.start = ''; this.end = ''; this.omitted = 0; }
  push(text) {
    if (this.start.length < this.headSize) { const room = this.headSize - this.start.length; this.start += text.slice(0, room); text = text.slice(room); }
    if (!text) return;
    this.end += text;
    if (this.end.length > this.tailSize) { this.omitted += this.end.length - this.tailSize; this.end = this.end.slice(-this.tailSize); }
  }
  get truncated() { return this.omitted > 0; }
  toString() {
    if (!this.omitted) return this.start + this.end;
    return `${this.start}\n\n… ${this.omitted} caractères omis au milieu de la sortie …\n\n${this.end}`;
  }
}

export function runCommand(command, { cwd, timeoutMs = 120_000, signal, env = null } = {}) {
  if (signal?.aborted) return Promise.resolve({ command, exit_code: -1, output: '', stopped: 'Commande arrêtée à ta demande.', seconds: 0 });
  return new Promise(resolve => {
    const started = Date.now();
    const unwrapped = windows && unwrapPowerShell(command) !== null;
    const child = spawnShell(command, cwd, env);
    const keeper = new OutputKeeper(); let reason = '';
    // One decoder per stream: a multi-byte character split across two chunks stays whole.
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    child.stdout.on('data', chunk => keeper.push(decoders.stdout.write(chunk)));
    child.stderr.on('data', chunk => keeper.push(decoders.stderr.write(chunk)));
    const kill = why => {
      if (child.exitCode !== null || reason) return;
      reason = why; killTree(child, started);
    };
    const timer = setTimeout(() => kill(`Délai de ${Math.round(timeoutMs / 1000)} s dépassé : commande arrêtée.`), timeoutMs);
    const onAbort = () => kill('Commande arrêtée à ta demande.');
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = code => {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
      keeper.push(decoders.stdout.end() + decoders.stderr.end());
      resolve({ command, exit_code: code, output: keeper.toString().replace(/\r\n/g, '\n').trimEnd(), truncated: keeper.truncated || undefined,
        stopped: reason || undefined, seconds: Math.round((Date.now() - started) / 100) / 10,
        note: unwrapped ? 'Le shell d’OPPY est déjà PowerShell : le script de ton « powershell -Command "…" » a été lancé directement, avec ses $variables. Écris-le sans ce wrapper la prochaine fois.' : undefined });
    };
    child.on('error', e => { keeper.push(String(e.message)); finish(-1); });
    child.on('close', code => finish(code ?? -1));
  });
}

/**
 * Runs a hook command the way other harnesses do (Claude Code, Gemini CLI, Cursor): the event as JSON on its standard
 * input, extra environment variables, and standard output kept apart from standard error (a JSON answer is read from
 * stdout, a blocking message from stderr). Resolves { exit_code, stdout, stderr, output, stopped }.
 */
export function runHook(command, { cwd, timeoutMs = 60_000, signal, input = '', env = null } = {}) {
  if (signal?.aborted) return Promise.resolve({ command, exit_code: -1, stdout: '', stderr: '', output: '', stopped: 'Arrêté.' });
  return new Promise(resolve => {
    const started = Date.now();
    let child;
    try { child = spawnShell(command, cwd, env); } catch (e) { resolve({ command, exit_code: -1, stdout: '', stderr: String(e.message), output: String(e.message) }); return; }
    const out = new OutputKeeper(); const err = new OutputKeeper(); let reason = '';
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    child.stdout.on('data', chunk => out.push(decoders.stdout.write(chunk)));
    child.stderr.on('data', chunk => err.push(decoders.stderr.write(chunk)));
    // A hook that does not read its input must not fail on a closed pipe.
    child.stdin.on('error', () => {});
    child.stdin.end(String(input ?? ''));
    const kill = why => { if (child.exitCode !== null || reason) return; reason = why; killTree(child, started); };
    const timer = setTimeout(() => kill(`Délai de ${Math.round(timeoutMs / 1000)} s dépassé.`), timeoutMs);
    const onAbort = () => kill('Arrêté.');
    signal?.addEventListener('abort', onAbort, { once: true });
    let done = false;
    const finish = code => {
      if (done) return; done = true;
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
      out.push(decoders.stdout.end()); err.push(decoders.stderr.end());
      const stdout = out.toString().replace(/\r\n/g, '\n').trimEnd(); const stderr = err.toString().replace(/\r\n/g, '\n').trimEnd();
      resolve({ command, exit_code: code, stdout, stderr, output: [stdout, stderr].filter(Boolean).join('\n'), stopped: reason || undefined });
    };
    child.on('error', e => { err.push(String(e.message)); finish(-1); });
    child.on('close', code => finish(code ?? -1));
  });
}

// ---------------------------------------------------------------- git
const git = (cwd, args, exec = execFile) => new Promise(resolve => exec('git', ['-C', cwd, ...args], { timeout: 3000, windowsHide: true, maxBuffer: 1 << 20 }, (error, stdout) => resolve(error ? null : String(stdout))));
/** Branch and number of changed files of a folder; null when it is not a git work tree. */
export async function gitInfo(folder, { exec = execFile } = {}) {
  const branch = await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD'], exec);
  if (branch === null) return null;
  const status = await git(folder, ['status', '--porcelain'], exec);
  return { branch: branch.trim(), dirty: status ? status.split('\n').filter(Boolean).length : 0 };
}
/** Commits written by this repository's own author (git config user.email) since `since` (ms), on every branch:
 *  [{ hash, at }] with `at` in ms; null when the folder is not in a git repository. */
export async function gitCommits(folder, since, { exec = execFile } = {}) {
  const email = await git(folder, ['config', 'user.email'], exec);
  if (email === null && (await git(folder, ['rev-parse', '--git-dir'], exec)) === null) return null;
  const author = String(email || '').trim();
  const out = await git(folder, ['log', '--all', '--no-merges', `--since=${new Date(since).toISOString()}`, '--format=%H %at',
    ...(author ? [`--author=<${author}>`, '--fixed-strings'] : [])], exec);
  if (out === null) return [];
  return out.split('\n').map(l => /^([0-9a-f]{7,64}) (\d+)$/.exec(l.trim())).filter(Boolean).map(m => ({ hash: m[1], at: Number(m[2]) * 1000 }));
}
/** Unified diff of the work tree (or of one path), capped. */
export async function gitDiff(folder, { exec = execFile, limit = 60_000 } = {}) {
  const out = await git(folder, ['diff', '--stat', '--patch', '--no-color'], exec);
  if (out === null) return null;
  return out.length > limit ? out.slice(0, limit) + '\n(diff tronqué)' : out;
}

// ---------------------------------------------------------------- GPU
/** One line per GPU from nvidia-smi (csv, no header, no units). */
export function parseGpu(text) {
  return String(text || '').split(/\r?\n/).map(l => l.split(',').map(x => x.trim())).filter(c => c.length >= 5 && c[0]).map(c => ({
    name: c[0].replace(/^NVIDIA\s+(GeForce\s+)?/i, ''), usedMb: Number(c[1]), totalMb: Number(c[2]), temperature: Number(c[3]), utilization: Number(c[4]) }))
    .filter(g => Number.isFinite(g.usedMb) && g.totalMb > 0);
}
/** When process `pid` started (ms since epoch), or null when the system will not say (gone, access denied, no tool). */
export function processStartTime(pid, { exec = execFile, platform = process.platform } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  const [cmd, args] = platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`]]
    : ['ps', ['-o', 'lstart=', '-p', String(pid)]];
  return new Promise(resolve => exec(cmd, args, { windowsHide: true, timeout: 8000, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) => {
    const t = err ? NaN : Date.parse(String(stdout || '').trim());
    resolve(Number.isFinite(t) ? t : null);
  }));
}
/** Graphics cards as nvidia-smi sees them; an empty list when there is none or it does not answer. */
export function gpuInfo({ exec = execFile } = {}) {
  return new Promise(resolve => exec('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,temperature.gpu,utilization.gpu', '--format=csv,noheader,nounits'],
    { timeout: 4000, windowsHide: true }, (error, stdout) => resolve(error ? [] : parseGpu(stdout))));
}

// ---------------------------------------------------------------- web
// Matched by address value, not by text: the URL parser turns [::ffff:127.0.0.1] into [::ffff:7f00:1], which a text
// pattern missed. Node's BlockList reads IPv4-mapped IPv6 addresses against the IPv4 rules.
const PRIVATE = new net.BlockList();
for (const [address, bits, family] of [
  ['0.0.0.0', 8, 'ipv4'], ['10.0.0.0', 8, 'ipv4'], ['100.64.0.0', 10, 'ipv4'], ['127.0.0.0', 8, 'ipv4'], ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['224.0.0.0', 4, 'ipv4'],
  ['::', 128, 'ipv6'], ['::1', 128, 'ipv6'], ['::', 96, 'ipv6'], ['fc00::', 7, 'ipv6'], ['fe80::', 10, 'ipv6'], ['2002::', 16, 'ipv6'], ['64:ff9b::', 96, 'ipv6'],
]) PRIVATE.addSubnet(address, bits, family);
const isPrivate = address => PRIVATE.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');
const timeout = (signal, ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

// Reading a page or a search response must be bounded before allocation. In
// particular, response.text().slice(...) buffers the entire (possibly endless)
// upstream response first. Race each read against cancellation because a
// custom fetch or a faulty source may ignore the request signal.
export async function readWebText(response, signal, limit = 2_000_000) {
  signal?.throwIfAborted();
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader(); const decoder = new TextDecoder();
  let remaining = limit, text = '', done = false, chunks = 0;
  try {
    for (;;) {
      const part = await new Promise((resolve, reject) => {
        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        const onAbort = () => { cleanup(); reject(signal.reason); };
        signal?.addEventListener('abort', onAbort, { once: true });
        try { signal?.throwIfAborted(); Promise.resolve(reader.read()).then(v => { cleanup(); resolve(v); }, e => { cleanup(); reject(e); }); }
        catch (e) { cleanup(); reject(e); }
      });
      signal?.throwIfAborted();
      if (part.done) { done = true; break; }
      const bytes = part.value.subarray(0, remaining);
      text += decoder.decode(bytes, { stream: true }); remaining -= bytes.byteLength;
      if (remaining <= 0 || ++chunks >= 65_536) break;
    }
    return { text: text + decoder.decode(), truncated: !done };
  } finally {
    if (!done) { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* do not block cancellation */ } }
    try { reader.releaseLock(); } catch { /* a pending read may still own the lock */ }
  }
}
const discardResponse = response => { try { Promise.resolve(response.body?.cancel()).catch(() => {}); } catch { /* no body */ } };

/** A SearXNG instance (JSON format enabled). */
export async function webSearch(query, { searxng = 'http://127.0.0.1:8888', fetchImpl = fetch, signal } = {}) {
  if (typeof query !== 'string' || !query.trim()) throw new Error('Recherche vide.');
  const url = `${searxng}/search?format=json&q=${encodeURIComponent(query.trim().slice(0, 300))}`;
  let response; const reading = timeout(signal, 20_000);
  try { response = await fetchImpl(url, { signal: reading, redirect: 'error' }); }
  catch { signal?.throwIfAborted(); throw new Error(`Recherche web indisponible : ${searxng} ne répond pas.`); }
  if (!response.ok) { discardResponse(response); throw new Error(`Recherche web : HTTP ${response.status}.`); }
  const body = await readWebText(response, reading);
  if (body.truncated) throw new Error('Résultats de recherche trop volumineux.');
  let data; try { data = JSON.parse(body.text); } catch { throw new Error('Résultats de recherche illisibles.'); }
  if (!Array.isArray(data?.results)) throw new Error('Résultats de recherche invalides.');
  return { query, results: (data.results || []).slice(0, 8).map(r => ({ title: r.title, url: r.url, snippet: String(r.content || '').slice(0, 300) })) };
}

function htmlToText(html) {
  // A regex searching for a closing tag from each unmatched opening tag can
  // take quadratic time on attacker-controlled HTML. Scan left-to-right and
  // skip the contents of each opaque element with a single forward search.
  const lower = html.toLowerCase(); const parts = []; let cursor = 0;
  const opaque = new Set(['script', 'style', 'noscript', 'svg', 'template']);
  const breaks = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'section', 'article', 'header', 'footer', 'pre']);
  while (cursor < html.length) {
    const start = html.indexOf('<', cursor);
    if (start < 0) { parts.push(html.slice(cursor)); break; }
    parts.push(html.slice(cursor, start));
    if (html.startsWith('<!--', start)) {
      const close = html.indexOf('-->', start + 4); if (close < 0) break;
      cursor = close + 3; parts.push(' '); continue;
    }
    const end = html.indexOf('>', start + 1);
    if (end < 0) { parts.push(html.slice(start)); break; }
    const tag = /^\s*(\/?)\s*([a-z][\w:-]*)/i.exec(html.slice(start + 1, end));
    const closing = Boolean(tag?.[1]); const name = tag?.[2]?.toLowerCase();
    cursor = end + 1;
    if (!closing && opaque.has(name) && !/\/\s*$/.test(html.slice(start + 1, end))) {
      let close = lower.indexOf(`</${name}`, cursor);
      while (close >= 0 && !/[\s>\/]/.test(lower[close + name.length + 2] || '>')) close = lower.indexOf(`</${name}`, close + name.length + 2);
      if (close < 0) break;
      const closeEnd = html.indexOf('>', close + name.length + 2); if (closeEnd < 0) break;
      cursor = closeEnd + 1; parts.push(' '); continue;
    }
    parts.push(name === 'br' || closing && breaks.has(name) ? '\n' : ' ');
  }
  return parts.join('')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();
}

/** GET that connects to the address already checked (`pin`), never to a second lookup of the name: a name that answers
 *  with a public address first and a private one when the connection opens (DNS rebinding) reaches nothing. */
export function pinnedFetch(url, { headers = {}, signal, pin } = {}) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const family = net.isIPv6(pin.address) ? 6 : 4;
    const lookupPinned = (_host, options, done) => (options?.all ? done(null, [{ address: pin.address, family }]) : done(null, pin.address, family));
    const request = client.request(url, { method: 'GET', headers, signal, lookup: lookupPinned }, response => {
      const status = response.statusCode;
      resolve(new Response([204, 205, 304].includes(status) ? null : Readable.toWeb(response), { status, headers: response.headers }));
    });
    request.on('error', reject);
    request.end();
  });
}

/** Reads a public web page as text. Local and private addresses are refused (local services included). */
export async function webFetch(target, { fetchImpl = pinnedFetch, lookup = dns.lookup, signal, maxChars = 20_000 } = {}) {
  let url;
  try { url = new URL(target); } catch { throw new Error('Adresse invalide.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Seules les adresses http(s) publiques sont lues.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || /\.(local|localhost|internal|ts\.net)$/i.test(host)) throw new Error('Les adresses locales sont refusées.');
  const addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw new Error('Nom de domaine introuvable.'); });
  if (!addresses.length || addresses.some(a => isPrivate(a.address))) throw new Error('Les adresses locales ou privées sont refusées.');
  const pin = { address: addresses[0].address };
  const reading = timeout(signal, 20_000);
  const response = await fetchImpl(url, { redirect: 'manual', signal: reading, pin,
    headers: { 'User-Agent': 'Mozilla/5.0 (OPPY)', Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' } });
  if (response.status >= 300 && response.status < 400) {
    const next = response.headers.get('location');
    discardResponse(response);
    return { url: url.href, redirect: next ? new URL(next, url).href : null, note: 'Redirection : relis cette adresse avec web_fetch si elle convient.' };
  }
  if (!response.ok) { discardResponse(response); throw new Error(`Page : HTTP ${response.status}.`); }
  const type = response.headers.get('content-type') || '';
  if (!/text|json|xml/i.test(type)) { discardResponse(response); throw new Error(`Contenu non textuel (${type || 'inconnu'}).`); }
  const body = await readWebText(response, reading); const raw = body.text;
  const text = /html/i.test(type) ? htmlToText(raw) : raw;
  const title = /<title[^>]*>([^<]*)/i.exec(raw)?.[1]?.trim();
  return { url: url.href, title, content: text.slice(0, maxChars), truncated: body.truncated || text.length > maxChars || undefined };
}
