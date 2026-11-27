// File index for the "@fichier" completion in the prompt input.
import { readdir } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_IGNORE = Object.freeze([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next', '.cache',
  '__pycache__', '.venv', 'venv', 'target', '.idea', '.atelier-versions', 'coverage',
]);

const MAX_MENTIONS = 8;
// "@path" or '@"path with spaces"', preceded by start of text or whitespace.
const MENTION_RE = /(?<!\S)@(?:"([^"\r\n]+)"|([^\s"]*[^\s".,;:!?)\]}]))/g;

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Lowercase and strip accents for case- and accent-insensitive matching.
function normalize(s) {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

// Breadth-first listing; symbolic links and junctions are never followed.
export async function listProjectFiles(root, { limit = 5000, maxDepth = 8, ignore = DEFAULT_IGNORE } = {}) {
  const skip = new Set(ignore);
  const out = [];
  let level = [{ abs: root, rel: '', depth: 0 }];
  while (level.length > 0 && out.length < limit) {
    const next = [];
    for (const dir of level) {
      if (out.length >= limit) break;
      let entries;
      try {
        entries = await readdir(dir.abs, { withFileTypes: true });
      } catch {
        continue; // unreadable folder: skip it
      }
      entries.sort((a, b) => cmp(a.name, b.name));
      for (const ent of entries) {
        if (out.length >= limit) break;
        if (ent.isSymbolicLink()) continue;
        if (skip.has(ent.name) || ent.name.startsWith('.atelier-')) continue;
        const rel = dir.rel ? `${dir.rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          out.push({ path: rel, dir: true });
          if (dir.depth + 1 < maxDepth) {
            next.push({ abs: path.join(dir.abs, ent.name), rel, depth: dir.depth + 1 });
          }
        } else if (ent.isFile()) {
          out.push({ path: rel, dir: false });
        }
      }
    }
    level = next;
  }
  return out;
}

// Match tier for a normalized path: higher is better, 0 means no match.
function matchTier(p, q) {
  const name = p.slice(p.lastIndexOf('/') + 1);
  if (name === q) return 5;
  if (name.startsWith(q)) return 4;
  if (name.includes(q)) return 3;
  if (p.includes(q)) return 2;
  let i = 0;
  for (const ch of p) {
    if (ch === q[i]) i++;
    if (i === q.length) return 1;
  }
  return 0;
}

export function searchFiles(entries, query, n = 12) {
  const q = normalize(String(query ?? '').trim());
  if (!q) {
    return entries
      .filter((e) => !e.dir)
      .map((e) => ({ path: e.path, depth: e.path.split('/').length }))
      .sort((a, b) => a.depth - b.depth || cmp(a.path, b.path))
      .slice(0, n)
      .map((e) => ({ path: e.path, dir: false }));
  }
  const scored = [];
  for (const e of entries) {
    const tier = matchTier(normalize(e.path), q);
    if (tier > 0) scored.push({ e, tier });
  }
  scored.sort((a, b) =>
    b.tier - a.tier || a.e.path.length - b.e.path.length || cmp(a.e.path, b.e.path));
  return scored.slice(0, n).map(({ e }) => ({ path: e.path, dir: !!e.dir }));
}

export { parseMention, applyMention } from '../public/mentions.js';

// Lists the distinct paths mentioned in text (8 at most).
export function extractMentions(text) {
  const seen = new Set();
  for (const m of String(text).matchAll(MENTION_RE)) {
    seen.add(m[1] ?? m[2]);
    if (seen.size >= MAX_MENTIONS) break;
  }
  return [...seen];
}
