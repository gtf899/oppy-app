import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { lineDiff } from './diff.mjs';
import { isWithin } from './containment.mjs';

// Folders never worth walking: dependencies, caches, version control internals.
const SKIP = new Set(['node_modules', '.git', '.hg', '.svn', '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache',
  '.next', '.svelte-kit', 'dist', 'build', '.cache', 'target', '.idea', '.vs']);
const TEXT_LIMIT = 400_000;
const WALK_LIMIT = 4000;
// UTF-8 byte order mark. Windows PowerShell 5.1 reads a script without it as ANSI: accents and curly quotes then break the script.
const BOM = '\uFEFF';
const unBom = text => (text.startsWith(BOM) ? text.slice(1) : text);
const NEEDS_BOM = /\.(ps1|psm1|psd1)$/i;
const revisionOf = content => createHash('sha256').update(content).digest('hex');

export class Workspace {
  // versionsDir: where replaced files are kept. Default inside the root (sandbox);
  // a real project gets a folder in OPPY's own data so it is not polluted.
  constructor(root, { versionsDir = null, label = 'bac à sable' } = {}) {
    this.root = path.resolve(root); this.versionsDir = versionsDir; this.label = label;
  }
  async initialize() {
    await fs.mkdir(this.root, { recursive: true });
    const stat = await fs.lstat(this.root);
    if (stat.isSymbolicLink()) throw new Error('Le dossier de travail ne peut pas être un lien.');
    this.realRoot = await fs.realpath(this.root);
    return this;
  }
  async resolve(relative = '.', create = false) {
    if (typeof relative === 'string' && !relative.includes('\0') && (path.isAbsolute(relative) || /^[a-z]:/i.test(relative)))
      throw new Error(`Chemin absolu refusé (${relative.slice(0, 200)}) : les outils de fichiers ne voient que le ${this.label} (${this.root}) et veulent un chemin relatif. ` +
        (this.label === 'bac à sable'
          ? 'Ce fichier est chez l’utilisateur, hors du bac à sable : dis-lui d’ouvrir le dossier qui le contient comme projet (bouton du dossier, en haut de la conversation), puis reprends avec un chemin relatif. Ne le copie pas ici.'
          : 'Ce chemin est hors du projet : dis-le à l’utilisateur au lieu de contourner la limite.'));
    if (typeof relative !== 'string' || relative.includes('\0') || relative.includes(':'))
      throw new Error(`Chemin relatif au ${this.label} requis.`);
    const normalized = relative.replaceAll('\\', '/');
    const parts = normalized.split('/').filter(p => p && p !== '.');
    if (parts.some(p => p === '..' || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)))
      throw new Error(`Chemin interdit hors du ${this.label}.`);
    // Inspect each existing ancestor: no symbolic link or Windows junction can escape.
    let current = this.root;
    for (const part of parts) {
      current = path.join(current, part);
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) throw new Error('Les liens ne sont pas autorisés.');
        const real = await fs.realpath(current);
        if (!isWithin(this.realRoot, real)) throw new Error(`Chemin hors du ${this.label}.`);
      } catch (e) {
        if (e.code !== 'ENOENT' || !create) throw e;
      }
    }
    return current;
  }
  rel(absolute) { return path.relative(this.root, absolute).replaceAll('\\', '/') || '.'; }
  async list(relative = '.') {
    const dir = await this.resolve(relative);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter(e => !e.isSymbolicLink() && !e.name.startsWith('.atelier-')).slice(0, 300)
      .map(e => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file', path: path.posix.join(relative.replaceAll('\\', '/'), e.name) }));
  }
  // Depth-first walk, bounded, skipping dependency folders and links.
  async *walk(relative = '.', limit = WALK_LIMIT) {
    const start = await this.resolve(relative);
    // A single file is a valid scope too (search_text path="access.log"): it used to match nothing, silently.
    if ((await fs.stat(start).catch(() => null))?.isFile()) { yield start; return; }
    const stack = [start]; let seen = 0;
    while (stack.length && seen < limit) {
      const dir = stack.pop();
      let entries; try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.isSymbolicLink() || e.name.startsWith('.atelier-')) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (!SKIP.has(e.name)) stack.push(full); continue; }
        if (e.isFile()) { seen++; yield full; if (seen >= limit) return; }
      }
    }
  }
  async find(pattern = '', relative = '.') {
    const test = globTest(pattern);
    const files = []; let visited = 0;
    for await (const full of this.walk(relative, WALK_LIMIT + 1)) {
      if (++visited > WALK_LIMIT) return { pattern, files: files.sort(), truncated: true };
      const rel = this.rel(full);
      if (test(rel)) {
        if (files.length === 300) return { pattern, files: files.sort(), truncated: true };
        files.push(rel);
      }
    }
    return { pattern, files: files.sort(), truncated: false };
  }
  async search(query, { relative = '.', regex = false, glob = '', timeoutMs = REGEX_TIMEOUT_MS } = {}) {
    if (typeof query !== 'string' || !query) throw new Error('Texte à chercher requis.');
    const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try { new RegExp(source, 'i'); }
    catch { throw new Error('Expression régulière invalide.'); }
    // A regular expression written by the model may backtrack for ever: it runs on another thread, with a time limit.
    const matcher = regex ? await workerMatcher(source, timeoutMs) : localMatcher(source);
    const test = globTest(glob); const matches = []; let files = 0; let visited = 0; let skipped = 0;
    const result = truncated => ({ query, matches, truncated: truncated || skipped > 0, files, ...(skipped ? { skipped } : {}) });
    try {
      for await (const full of this.walk(relative, WALK_LIMIT + 1)) {
        if (++visited > WALK_LIMIT) return result(true);
        const rel = this.rel(full);
        if (glob && !test(rel)) continue;
        let text;
        try { const stat = await fs.stat(full); if (stat.size > TEXT_LIMIT) { skipped++; continue; } text = await fs.readFile(full, 'utf8'); }
        catch { skipped++; continue; }
        if (text.includes('\0')) continue;
        files++;
        const lines = text.split('\n');
        for (const i of await matcher.hits(lines)) {
          if (matches.length === 200) return result(true);
          matches.push({ path: rel, line: i + 1, text: lines[i].trim().slice(0, 240) });
        }
      }
      return result(false);
    } finally { await matcher.close(); }
  }
  async readText(file) {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('Ce chemin n’est pas un fichier.');
    if (stat.size > TEXT_LIMIT) throw new Error('Fichier texte de 400 Ko maximum.');
    const content = await fs.readFile(file, 'utf8');
    if (content.includes('\0')) throw new Error('Ce fichier est binaire.');
    return { content, bytes: stat.size, revision: revisionOf(content) };
  }
  async read(relative, { start, end } = {}) {
    if ((start !== undefined && (!Number.isSafeInteger(start) || start < 1)) ||
        (end !== undefined && (!Number.isSafeInteger(end) || end < 1)) ||
        (start !== undefined && end !== undefined && end < start)) throw new Error('Plage de lignes invalide : utilise des entiers positifs et une fin après le début.');
    const file = await this.resolve(relative);
    const { content: raw, bytes, revision } = await this.readText(file); const content = unBom(raw);
    if (!start && !end && content.length <= 120_000) return { path: relative, content, bytes, revision };
    // Large file or explicit range: numbered lines, at most 2000 at a time.
    const lines = content.split('\n');
    if (start && start > lines.length) throw new Error(`Début de plage au-delà du fichier (${lines.length} lignes).`);
    const from = start || 1;
    const to = Math.min(lines.length, Number(end) || from + 1999, from + 1999);
    return { path: relative, bytes, revision, lines: lines.length, from, to,
      content: lines.slice(from - 1, to).map((l, i) => `${from + i}\t${l}`).join('\n'),
      more: to < lines.length ? `Lignes ${to + 1} à ${lines.length} non lues : relis avec start=${to + 1}.` : undefined };
  }
  get versionsRoot() { return this.versionsDir || path.join(this.root, '.atelier-versions'); }
  async keepVersion(file) {
    const versions = this.versionsRoot;
    if (!this.versionsDir) await this.resolve('.atelier-versions', true);
    await fs.mkdir(versions, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${path.basename(file)}-${randomUUID().slice(0, 8)}.txt`;
    await fs.copyFile(file, path.join(versions, name));
    return name;
  }
  // Undo support: put a kept version back, or remove a file the assistant created.
  // The content being replaced is itself kept first, so an undo can be undone by hand.
  async restore(relative, version) {
    if (!/^[\w.-]+$/.test(version)) throw new Error('Version invalide.');
    const { content } = await this.readText(path.join(this.versionsRoot, version));
    return this.write(relative, content);
  }
  async remove(relative) {
    const file = await this.resolve(relative);
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('La cible doit être un fichier.');
    await this.keepVersion(file);
    await fs.rm(file);
    return { path: relative, removed: true };
  }
  async write(relative, content, { expectedContent, expectedRevision, requireRevision = false } = {}) {
    if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > TEXT_LIMIT) throw new Error('Contenu texte sans caractère nul, limité à 400 Ko.');
    if (!relative || relative.split(/[\\/]/).some(p => p.startsWith('.atelier-'))) throw new Error('Nom de fichier réservé.');
    const file = await this.resolve(relative, true);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await this.resolve(relative, true);
    // A previous version is retained before replacement.
    let before = ''; let version = null; let existed = false;
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error('La cible doit être un fichier.');
      existed = true;
      before = (await this.readText(file)).content;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (expectedRevision !== undefined && (!/^[a-f0-9]{64}$/.test(expectedRevision) || !existed || revisionOf(before) !== expectedRevision))
      throw new Error('Le fichier a changé depuis sa lecture : relis-le avec read_file et reprends sa revision avant de le remplacer.');
    if (requireRevision && existed && expectedRevision === undefined)
      throw new Error('Ce fichier existe déjà : préfère edit_file pour une modification ciblée. Pour le remplacer entièrement, lis-le avec read_file puis fournis sa revision dans expected_revision.');
    if (expectedContent !== undefined && (!existed || before !== expectedContent)) throw new Error('Le fichier a changé depuis sa lecture : relis-le avant de modifier.');
    // The file keeps its BOM when it had one; a new PowerShell script with non-ASCII text gets one.
    const bom = !content.startsWith(BOM) && (before.startsWith(BOM) || (!existed && NEEDS_BOM.test(relative) && /[^\x00-\x7f]/.test(content)));
    const out = bom ? BOM + content : content;
    if (Buffer.byteLength(out) > TEXT_LIMIT) throw new Error('Contenu texte limité à 400 Ko, marque UTF-8 comprise.');
    if (existed) version = await this.keepVersion(file);
    const temporary = path.join(path.dirname(file), '.atelier-' + randomUUID());
    try {
      await fs.writeFile(temporary, out, { flag: 'wx' });
      if (existed) {
        if (await fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; }) !== before)
          throw new Error('Le fichier a changé depuis sa lecture : relis-le avant de modifier.');
        await fs.rename(temporary, file);
      } else {
        // Publish without replacing a file that another actor just created.
        // The hard link is atomic; filesystems without hard links use an
        // exclusive copy, which also preserves any existing destination.
        try { await fs.link(temporary, file); }
        catch (error) {
          if (['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP'].includes(error.code)) await fs.copyFile(temporary, file, constants.COPYFILE_EXCL);
          else throw error;
        }
      }
    }
    finally { await fs.rm(temporary, { force: true }); }
    return { path: relative, bytes: Buffer.byteLength(out), revision: revisionOf(out), saved: true, created: !existed, version, diff: lineDiff(unBom(before), unBom(content)) };
  }
  // Replacement: the model must quote the text it changes, so it has read it. An exact copy is preferred; when none is
  // found, a passage that matches line by line once the spaces at the start and end of each line are ignored is
  // accepted, but only if it is unique (or all=true), and the new text takes the file's indentation.
  async edit(relative, oldText, newText, all = false) {
    if (typeof oldText !== 'string' || !oldText) throw new Error('Texte à remplacer requis (copie exacte, retours à la ligne compris).');
    if (typeof newText !== 'string') throw new Error('Nouveau texte requis.');
    if (oldText === newText) throw new Error('Le nouveau texte est identique.');
    const file = await this.resolve(relative);
    const { content: raw } = await this.readText(file); const content = unBom(raw);
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const find = oldText.replace(/\r?\n/g, eol), put = newText.replace(/\r?\n/g, eol);

    const exact = content.split(find).length - 1;
    if (exact) {
      if (exact > 1 && !all) throw new Error(`Ce texte apparaît ${exact} fois. Donne plus de contexte pour n’en viser qu’un, ou all=true pour tous.`);
      const next = all ? content.split(find).join(put) : content.replace(find, () => put);
      const result = await this.write(relative, raw.startsWith(BOM) ? BOM + next : next, { expectedContent: raw });
      return { path: relative, replaced: all ? exact : 1, saved: true, revision: result.revision, version: result.version, diff: result.diff };
    }
    const spans = looseSpans(content, find, eol);
    if (!spans.length) throw new Error('Texte introuvable dans le fichier. ' + (nearestPassage(content, find, eol) || 'Relis le fichier et recopie le passage exactement.'));
    if (spans.length > 1 && !all) throw new Error(`Ce texte apparaît ${spans.length} fois, à espaces près. Donne plus de contexte pour n’en viser qu’un, ou all=true pour tous.`);
    let next = content;
    for (const span of [...spans].reverse()) next = next.slice(0, span.start) + reindent(put, span, eol) + next.slice(span.end);
    const result = await this.write(relative, raw.startsWith(BOM) ? BOM + next : next, { expectedContent: raw });
    return { path: relative, replaced: spans.length, saved: true, revision: result.revision, approximate: true, version: result.version, diff: result.diff };

  }
}

const indentOf = line => line.slice(0, line.length - line.trimStart().length);

// When old_text is not in the file, the passage that looks most like it (same number of lines, letter pairs in common),
// numbered, with the first line that differs: a small model copies it right the second time instead of guessing again.
const pairs = text => { const t = text.trim().toLowerCase(); const s = new Set(); for (let i = 0; i < t.length - 1; i++) s.add(t.slice(i, i + 2)); return s; };
const likeness = (a, b) => {
  if (!a.size && !b.size) return 1;
  let shared = 0; for (const p of a) if (b.has(p)) shared++;
  return (2 * shared) / (a.size + b.size || 1);
};
export function nearestPassage(content, find, eol = '\n') {
  const wanted = find.split(eol); while (wanted.length > 1 && !wanted.at(-1).trim()) wanted.pop();
  const lines = content.split(eol);
  if (wanted.length > 60 || lines.length > 20_000 || !lines.length) return '';
  const want = wanted.map(pairs); const have = lines.map(pairs); const n = Math.min(wanted.length, lines.length);
  let best = { score: 0, at: 0 };
  for (let i = 0; i + n <= lines.length; i++) {
    let score = 0; for (let k = 0; k < n; k++) score += likeness(want[k], have[i + k]);
    if (score > best.score) best = { score, at: i };
  }
  const ratio = best.score / wanted.length;
  if (ratio < 0.5) return '';
  const first = wanted.findIndex((w, k) => w.trim() !== (lines[best.at + k] ?? '').trim());
  const from = Math.max(0, best.at - 1); const to = Math.min(lines.length, best.at + n + 1);
  const shown = lines.slice(from, to).map((l, k) => `${from + k + 1}\t${l}`).join('\n').slice(0, 2000);
  const diff = first >= 0 ? `\nPremière différence, ligne ${best.at + first + 1} : le fichier a « ${(lines[best.at + first] ?? '').trim().slice(0, 160)} », ton texte a « ${wanted[first].trim().slice(0, 160)} ».` : '';
  return `Le passage le plus proche (lignes ${best.at + 1}-${best.at + n}, ressemblance ${Math.round(ratio * 100)} %) est :\n${shown}${diff}\nRecopie old_text exactement depuis ces lignes (sans les numéros), puis réessaie.`;
}

// Line matching for search_text: indexes of the matching lines of one file.
const REGEX_TIMEOUT_MS = 3000;
function localMatcher(source) {
  const re = new RegExp(source, 'i');
  return { hits: async lines => lines.flatMap((line, i) => (re.test(line) ? [i] : [])), close: async () => {} };
}
function workerMatcher(source, timeoutMs) {
  const worker = new Worker(new URL('./search-worker.mjs', import.meta.url), { workerData: { source } });
  const waiting = new Map(); let seq = 0;
  worker.on('message', ({ id, hits }) => { waiting.get(id)?.resolve(hits); waiting.delete(id); });
  worker.on('error', error => { for (const call of waiting.values()) call.reject(error); waiting.clear(); });
  return {
    hits: lines => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        waiting.delete(id); void worker.terminate();
        reject(new Error(`Expression trop lente (plus de ${Math.round(timeoutMs / 1000)} s sur un fichier) : simplifie-la.`));
      }, timeoutMs);
      waiting.set(id, { resolve: hits => { clearTimeout(timer); resolve(hits); }, reject: error => { clearTimeout(timer); reject(error); } });
      worker.postMessage({ id, lines });
    }),
    close: () => worker.terminate().then(() => {}, () => {}),
  };
}

// Where `find` occurs line by line, ignoring the spaces at the start and end of each line: character spans of the file,
// with the indentation the file uses on the first line. A passage of blank lines alone matches nowhere.
function looseSpans(content, find, eol) {
  const newline = find.endsWith(eol);
  const oldLines = find.split(eol);
  if (newline) oldLines.pop();
  const want = oldLines.map(line => line.trim());
  if (!want.some(Boolean)) return [];
  const lines = content.split(eol);
  const starts = []; let at = 0;
  for (const line of lines) { starts.push(at); at += line.length + eol.length; }
  const spans = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    if (!want.every((line, j) => lines[i + j].trim() === line)) continue;
    const last = i + want.length - 1;
    spans.push({ start: starts[i], end: starts[last] + lines[last].length + (newline ? eol.length : 0),
      indent: indentOf(lines[i]), oldIndent: indentOf(oldLines[0]), newline });
    i = last;
  }
  return spans;
}

// The new text as it should sit in the file: the file's indentation replaces the one the model quoted.
function reindent(put, span, eol) {
  const lines = put.split(eol).map(line => {
    if (!line.trim() || span.indent === span.oldIndent) return line;
    return line.startsWith(span.oldIndent) ? span.indent + line.slice(span.oldIndent.length) : span.indent + line.trimStart();
  });
  let text = lines.join(eol);
  if (span.newline && !text.endsWith(eol)) text += eol;
  if (!span.newline && text.endsWith(eol)) text = text.slice(0, -eol.length);
  return text;
}

// Minimal glob: * (no slash), ** (any), ? ; `**/` also matches no directory at all (`**/*.js` finds a root file); no pattern matches everything.
export function globTest(pattern) {
  if (!pattern) return () => true;
  const normalized = pattern.replaceAll('\\', '/');
  const source = normalized.split('**/').map(chunk => chunk.split('**').map(part =>
    part.replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*')).join('(?:.*/)?');
  const re = new RegExp((normalized.includes('/') ? '^' : '(^|/)') + source + '$', 'i');
  return rel => re.test(rel);
}
