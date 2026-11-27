// The exchange between the people and agents working on OPPY (Claude, Codex, the user), kept as a plain
// Markdown file in docs/: « ### HH:MM — Auteur → Destinataire » then the message. Read and extended by the follow page.
import fs from 'node:fs';
import path from 'node:path';

const HEADING = /^### (\d{1,2}:\d{2}(?::\d{2})?) — ([^\n→]+?) → ([^\n]+?)\s*$/gm;
const MAX_TEXT = 8000;

// The newest dated file, by name (coordination-AAAA-MM-JJ.md).
export function currentFile(dir) {
  let names; try { names = fs.readdirSync(dir); } catch { return null; }
  names = names.filter(n => /^coordination-\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort();
  return names.length ? path.join(dir, names.at(-1)) : null;
}
export function parse(text) {
  const marks = [...text.matchAll(HEADING)]; const out = [];
  marks.forEach((m, i) => {
    const body = text.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).trim();
    out.push({ time: m[1], from: m[2].trim(), to: m[3].trim(), text: body });
  });
  return out;
}
export function read(dir) {
  const file = currentFile(dir); if (!file) return { file: null, messages: [] };
  const text = fs.readFileSync(file, 'utf8');
  return { file: path.basename(file), updated: fs.statSync(file).mtimeMs, messages: parse(text) };
}
// Adds a message at the end of today's file (created with its title when missing). Never rewrites what is there.
export function append(dir, { from, to = 'tous', text }, now = new Date()) {
  const clean = s => String(s).replace(/[\r\n#→\s]+/g, ' ').trim().slice(0, 40);
  if (!clean(from) || typeof text !== 'string' || !text.trim()) throw new Error('Auteur et message requis.');
  const day = now.toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
  const file = path.join(dir, `coordination-${day}.md`);
  const clock = now.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, `# OPPY — échange du ${day}\n\nUn fil de discussion libre entre les personnes et les agents qui travaillent sur OPPY. Ajoute ton message à la fin, sans modifier ceux des autres.\n\n## Messages\n`);
  fs.appendFileSync(file, `\n### ${clock} — ${clean(from)} → ${clean(to) || 'tous'}\n\n${text.trim().slice(0, MAX_TEXT)}\n`);
  return path.basename(file);
}
