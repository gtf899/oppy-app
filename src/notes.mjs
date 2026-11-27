// Adds user notes (the # key of the input) to a project's AGENTS.md.
import { lstat, open, writeFile, rename, link, copyFile, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const HEADER = "# Notes pour l'assistant\n\n";
const MAX_NOTE_LENGTH = 500;
const MAX_FILE_BYTES = 100_000;

// Refuses names that could point outside the project folder.
function assertFileName(fileName) {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    throw new Error('Nom de fichier vide.');
  }
  if (/[\\/]/.test(fileName) || fileName.includes('..')) {
    throw new Error(`Nom de fichier refusé : ${fileName}`);
  }
}

function cleanNote(text) {
  const cleaned = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#\s*/, '')
    .trim();
  if (cleaned === '') throw new Error('La note est vide.');
  if (cleaned.length > MAX_NOTE_LENGTH) {
    throw new Error(`La note dépasse ${MAX_NOTE_LENGTH} caractères.`);
  }
  return cleaned;
}

async function readIfExists(filePath) {
  let handle;
  try {
    const before = await lstat(filePath);
    if (before.isSymbolicLink() || !before.isFile()) throw new Error('Les liens et dossiers ne sont pas autorisés pour les notes.');
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('Le fichier de notes a changé pendant son ouverture. Réessaie.');
    return await handle.readFile('utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally { await handle?.close(); }
}

// Multiple conversations may append at the same time. Serialize by absolute
// destination, so one note cannot overwrite another inside this server.
const queues = new Map();
async function serial(file, action) {
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const previous = queues.get(key) || Promise.resolve();
  let release; const next = new Promise(resolve => { release = resolve; });
  queues.set(key, next);
  await previous;
  try { return await action(); }
  finally { release(); if (queues.get(key) === next) queues.delete(key); }
}

export async function appendNote(folder, text, { fileName = 'AGENTS.md' } = {}) {
  assertFileName(fileName);
  const note = cleanNote(text);
  const filePath = path.resolve(folder, fileName);
  return serial(filePath, async () => {

  const existing = await readIfExists(filePath);
  const current = existing ?? '';

  const wanted = note.toLowerCase();
  const duplicate = current
    .split(/\r?\n/)
    .some((line) => line.trim().replace(/^-\s*/, '').toLowerCase() === wanted);
  if (duplicate) return { added: false };

  const needsBreak = current.length > 0 && !current.endsWith('\n');
  const before = current + (needsBreak ? '\n' : '') + (existing === null ? HEADER : '');
  const next = `${before}- ${note}\n`;

  if (Buffer.byteLength(next, 'utf8') > MAX_FILE_BYTES) {
    throw new Error(`Le fichier ${fileName} dépasserait 100 000 octets.`);
  }

  // Publish a new file atomically, without following a destination link. An
  // external change during preparation is refused rather than overwritten.
  const temporary = path.join(path.dirname(filePath), `.oppy-note-${randomUUID()}`);
  try {
    const mode = existing === null ? 0o666 : (await lstat(filePath)).mode & 0o777;
    await writeFile(temporary, next, { encoding: 'utf8', flag: 'wx', mode });
    if (await readIfExists(filePath) !== existing) throw new Error('Le fichier de notes a changé pendant son enregistrement. Réessaie.');
    if (existing === null) {
      try { await link(temporary, filePath); }
      catch (error) {
        if (['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP'].includes(error.code)) await copyFile(temporary, filePath, constants.COPYFILE_EXCL);
        else throw error;
      }
    } else await rename(temporary, filePath);
  } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  const line = (before.match(/\n/g) || []).length + 1;
  return { added: true, path: filePath, line };
  });
}

export async function readNotes(folder, { fileName = 'AGENTS.md', limit = 20_000 } = {}) {
  assertFileName(fileName);
  const filePath = path.join(folder, fileName);
  const content = await readIfExists(filePath);
  if (content === null) return { exists: false, path: filePath, text: '' };
  return { exists: true, path: filePath, text: content.slice(0, limit) };
}
