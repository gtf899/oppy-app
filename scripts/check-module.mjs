// Vérifie un add-on ou un profil avant de le partager :
//   node scripts/check-module.mjs addons/mon-addon
//   node scripts/check-module.mjs profiles/mon-profil
// Sans argument, vérifie tout ce qui est livré avec OPPY. Code de sortie 1 s'il y a un problème.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAddon } from '../src/modules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
// A path written for one machine does not work for anyone else: ask for ${DATA}, ${HOME} or ./relative instead.
const ABSOLUTE = /(^|[\s"'=])([A-Za-z]:[\\/]|\/(Users|home)\/)/;

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(v => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(v => strings(v, out));
  return out;
}

export function checkFolder(dir) {
  const id = path.basename(dir);
  const problems = [];
  const addon = path.join(dir, 'addon.json');
  const profile = path.join(dir, 'profile.json');
  const file = fs.existsSync(addon) ? addon : fs.existsSync(profile) ? profile : null;
  if (!file) return { id, kind: '?', problems: ['ni addon.json ni profile.json dans ce dossier'] };
  let manifest;
  try { manifest = readJson(file); } catch (e) { return { id, kind: path.basename(file), problems: [`JSON illisible : ${e.message}`] }; }
  const isAddon = file === addon;
  if (isAddon) problems.push(...checkAddon(manifest, id.replace(/^_/, '')));
  else if (!manifest.assistant || typeof manifest.assistant.name !== 'string') problems.push('assistant.name manquant');
  // Only add-ons are portable by design; a profile may describe one installation but must not hold secrets.
  if (isAddon) for (const s of strings(manifest)) if (ABSOLUTE.test(s)) problems.push(`chemin propre à une machine : « ${s} » (utiliser \${DATA}, \${HOME} ou ./relatif)`);
  for (const s of strings(manifest)) if (/(api[_-]?key|token|secret|password)\s*["':=]\s*["']?[A-Za-z0-9_\-]{12,}/i.test(s)) problems.push('ressemble à un secret : à sortir du fichier');
  return { id, kind: isAddon ? 'add-on' : 'profil', problems };
}

function targets(args) {
  if (args.length) return args.map(a => path.resolve(a));
  const all = [];
  for (const kind of ['addons', 'profiles']) {
    const base = path.join(ROOT, kind);
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { withFileTypes: true })) if (e.isDirectory()) all.push(path.join(base, e.name));
  }
  return all;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let bad = 0;
  for (const dir of targets(process.argv.slice(2))) {
    const { id, kind, problems } = checkFolder(dir);
    console.log(`${problems.length ? '✗' : '✓'} ${kind} ${id}`);
    for (const p of problems) { console.log(`    - ${p}`); bad++; }
  }
  process.exit(bad ? 1 : 0);
}
