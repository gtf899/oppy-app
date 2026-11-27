// Tests for src/notes.mjs. Each test uses its own temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, symlink, link } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appendNote, readNotes } from '../src/notes.mjs';

const HEADER = "# Notes pour l'assistant\n\n";

async function withTmp(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-notes-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('crée AGENTS.md avec l\'en-tête quand le fichier n\'existe pas', () => withTmp(async (dir) => {
  const result = await appendNote(dir, 'Toujours utiliser pnpm');
  assert.equal(result.added, true);
  assert.equal(result.line, 3);
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), `${HEADER}- Toujours utiliser pnpm\n`);
}));

test('les notes simultanées de plusieurs conversations sont toutes conservées', () => withTmp(async dir => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => appendNote(dir, `Note ${i}`)));
  const lines = (await readFile(path.join(dir, 'AGENTS.md'), 'utf8')).split('\n');
  for (let i = 0; i < 20; i++) assert.equal(lines.filter(line => line === `- Note ${i}`).length, 1);
}));

test('refuse un fichier de notes lié à une cible extérieure', async t => withTmp(async dir => {
  const target = path.join(dir, 'outside.txt'); await writeFile(target, 'secret intact');
  try { await symlink(target, path.join(dir, 'AGENTS.md'), 'file'); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip('Liens de fichiers indisponibles sur ce système.'); throw error; }
  await assert.rejects(appendNote(dir, 'Nouvelle note'), /liens/i);
  await assert.rejects(readNotes(dir), /liens/i);
  assert.equal(await readFile(target, 'utf8'), 'secret intact');
}));

test('un lien physique de fichier ne modifie pas sa source lors de l’ajout', async t => withTmp(async dir => {
  const target = path.join(dir, 'outside.txt'); await writeFile(target, 'contenu original\n');
  try { await link(target, path.join(dir, 'AGENTS.md')); }
  catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) return t.skip('Liens physiques indisponibles sur ce système.'); throw error; }
  await appendNote(dir, 'Nouvelle note');
  assert.equal(await readFile(target, 'utf8'), 'contenu original\n');
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), 'contenu original\n- Nouvelle note\n');
}));

test('ajoute une note à la suite d\'un fichier existant', () => withTmp(async (dir) => {
  await writeFile(path.join(dir, 'AGENTS.md'), `${HEADER}- Première\n`, 'utf8');
  const result = await appendNote(dir, 'Deuxième');
  assert.equal(result.added, true);
  assert.equal(result.line, 4);
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), `${HEADER}- Première\n- Deuxième\n`);
}));

test('ne duplique pas une note déjà présente, sans tenir compte de la casse', () => withTmp(async (dir) => {
  const file = path.join(dir, 'AGENTS.md');
  await writeFile(file, `${HEADER}- Utiliser pnpm\n`, 'utf8');
  const result = await appendNote(dir, '  utiliser PNPM ');
  assert.deepEqual(result, { added: false });
  assert.equal(await readFile(file, 'utf8'), `${HEADER}- Utiliser pnpm\n`);
}));

test('retire le # initial et les espaces qui le suivent', () => withTmp(async (dir) => {
  await appendNote(dir, '#   Garder les tests verts');
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), `${HEADER}- Garder les tests verts\n`);
}));

test('nettoie les espaces multiples et les retours à la ligne', () => withTmp(async (dir) => {
  await appendNote(dir, '  Une   note\n\tcoupée  ');
  assert.equal(await readFile(path.join(dir, 'AGENTS.md'), 'utf8'), `${HEADER}- Une note coupée\n`);
}));

test('refuse une note vide ou ne contenant que #', () => withTmp(async (dir) => {
  await assert.rejects(() => appendNote(dir, '   '), /vide/);
  await assert.rejects(() => appendNote(dir, '#'), /vide/);
  await assert.rejects(() => appendNote(dir, undefined), /vide/);
}));

test('refuse une note de plus de 500 caractères', () => withTmp(async (dir) => {
  await assert.rejects(() => appendNote(dir, 'a'.repeat(501)), /500 caractères/);
  const ok = await appendNote(dir, 'a'.repeat(500));
  assert.equal(ok.added, true);
}));

test('refuse un fileName contenant un séparateur ou ..', () => withTmp(async (dir) => {
  await assert.rejects(() => appendNote(dir, 'x', { fileName: '../AGENTS.md' }), /refusé/);
  await assert.rejects(() => appendNote(dir, 'x', { fileName: 'sous/AGENTS.md' }), /refusé/);
  await assert.rejects(() => appendNote(dir, 'x', { fileName: 'sous\\AGENTS.md' }), /refusé/);
  await assert.rejects(() => appendNote(dir, 'x', { fileName: '..' }), /refusé/);
}));

test('ajoute un saut de ligne quand le fichier ne se termine pas par un retour à la ligne', () => withTmp(async (dir) => {
  const file = path.join(dir, 'AGENTS.md');
  await writeFile(file, `${HEADER}- Ancienne`, 'utf8');
  const result = await appendNote(dir, 'Nouvelle');
  assert.equal(result.line, 4);
  assert.equal(await readFile(file, 'utf8'), `${HEADER}- Ancienne\n- Nouvelle\n`);
}));

test('refuse un ajout qui dépasserait 100 000 octets sans modifier le fichier', () => withTmp(async (dir) => {
  const file = path.join(dir, 'AGENTS.md');
  const big = 'x'.repeat(99_990) + '\n';
  await writeFile(file, big, 'utf8');
  await assert.rejects(() => appendNote(dir, 'une note qui fait dépasser la limite'), /100 000 octets/);
  assert.equal(await readFile(file, 'utf8'), big);
}));

test('écrit correctement les caractères accentués en UTF-8', () => withTmp(async (dir) => {
  await appendNote(dir, 'Préférer les réponses en français, même courtes');
  const text = await readFile(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.ok(text.includes('- Préférer les réponses en français, même courtes\n'));
}));

test('readNotes renvoie exists false quand le fichier est absent', () => withTmp(async (dir) => {
  const result = await readNotes(dir);
  assert.deepEqual(result, { exists: false, path: path.join(dir, 'AGENTS.md'), text: '' });
}));

test('readNotes renvoie le texte complet quand le fichier existe', () => withTmp(async (dir) => {
  await appendNote(dir, 'Une note');
  const result = await readNotes(dir);
  assert.equal(result.exists, true);
  assert.equal(result.text, `${HEADER}- Une note\n`);
}));

test('readNotes tronque le texte à limit', () => withTmp(async (dir) => {
  await writeFile(path.join(dir, 'AGENTS.md'), '0123456789', 'utf8');
  const result = await readNotes(dir, { limit: 4 });
  assert.equal(result.text, '0123');
}));

test('readNotes refuse un fileName piégé', () => withTmp(async (dir) => {
  await assert.rejects(() => readNotes(dir, { fileName: '../secret.txt' }), /refusé/);
}));
