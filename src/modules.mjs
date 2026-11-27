import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Three layers, from the inside out:
//   1. the harness core (src/, server.mjs): built in, never replaced by anything below;
//   2. add-ons (addons/<id>/addon.json): optional tools, each one a folder that can be added or removed;
//   3. profiles (profiles/<id>/profile.json): who the assistant is (persona) and which add-ons it uses.
// Add-ons and profiles are looked up in folders outside the core too (see searchDirs), so anyone can
// plug their own without touching this repository.

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VAR = /\$\{([A-Za-z_][\w.-]*)\}/g;

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const home = () => process.env.USERPROFILE || process.env.HOME || os.homedir();

/** Folders searched for add-ons or profiles, most specific first, without duplicates. */
export function searchDirs(kind, { root, extra = [], env = process.env } = {}) {
  const variable = kind === 'addons' ? env.OPPY_ADDONS ?? env.NOEUD_ADDONS ?? env.ATELIER_ADDONS : env.OPPY_PROFILES ?? env.NOEUD_PROFILES ?? env.ATELIER_PROFILES;
  const list = [
    ...extra,
    ...(variable ? variable.split(path.delimiter).filter(Boolean) : []),
    path.join(home(), '.oppy', kind),
    path.join(home(), '.noeud', kind),
    path.join(home(), '.atelier', kind),
    root && path.join(root, kind),
  ].filter(Boolean).map(d => path.resolve(d));
  return [...new Set(list)];
}

/** Reads <dir>/<id>/<file> for every sub-folder; the first folder in the list wins for a given id. */
function scan(dirs, file) {
  const found = new Map();
  for (const dir of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.startsWith('.') || found.has(entry.name)) continue;
      const manifest = path.join(dir, entry.name, file);
      if (fs.existsSync(manifest)) found.set(entry.name, { id: entry.name, dir: path.join(dir, entry.name), manifest });
    }
  }
  return found;
}

export const findAddons = dirs => scan(dirs, 'addon.json');
export const findProfiles = dirs => scan(dirs, 'profile.json');

/** Validates an add-on manifest. Returns the list of problems (empty when valid). */
export function checkAddon(manifest, id) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return ['le manifeste doit être un objet JSON'];
  if (manifest.id !== undefined && manifest.id !== id) problems.push(`id « ${manifest.id} » différent du nom du dossier « ${id} »`);
  if (!ID.test(id)) problems.push(`nom de dossier invalide « ${id} » (minuscules, chiffres, tirets)`);
  if (typeof manifest.label !== 'string' || !manifest.label.trim()) problems.push('label manquant');
  if (typeof manifest.description !== 'string' || !manifest.description.trim()) problems.push('description manquante');
  const mcp = manifest.mcp;
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) problems.push('mcp manquant (un add-on apporte un serveur d\'outils)');
  else if (!mcp.command && !mcp.url) problems.push('mcp.command ou mcp.url manquant');
  for (const key of ['needs', 'platforms']) {
    if (manifest[key] !== undefined && !(Array.isArray(manifest[key]) && manifest[key].every(v => typeof v === 'string'))) problems.push(`${key} doit être une liste de textes`);
  }
  if (manifest.settings !== undefined && (typeof manifest.settings !== 'object' || Array.isArray(manifest.settings) || !manifest.settings)) problems.push('settings doit être un objet');
  return problems;
}

/** Replaces ${name} in every string of a value. Unknown names are collected in `missing`. */
function fill(value, vars, missing) {
  if (typeof value === 'string') return value.replace(VAR, (whole, name) => {
    if (name in vars && vars[name] !== null && vars[name] !== undefined) return String(vars[name]);
    missing.add(name); return whole;
  });
  if (Array.isArray(value)) return value.map(v => fill(v, vars, missing));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars, missing)]));
  return value;
}

/** `./x` and `../x` inside an add-on manifest are relative to the add-on's folder. */
function relativeTo(dir, server) {
  const rel = v => (typeof v === 'string' && /^\.\.?[\\/]/.test(v) ? path.resolve(dir, v) : v);
  const out = { ...server, command: rel(server.command) };
  if (Array.isArray(server.args)) out.args = server.args.map(rel);
  if (server.cwd) out.cwd = rel(server.cwd);
  if (server.env) out.env = Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, rel(v)]));
  return out;
}

const SERVER_KEYS = ['command', 'label', 'description', 'default', 'modes', 'approval', 'timeout', 'callTimeout', 'env', 'cwd'];

/**
 * Turns the `addons` section of a profile into MCP servers.
 *   addons: { "<id>": { enabled?: false, settings?: {...}, server?: {...overrides}, instances?: { "<name>": { settings, server } } } }
 * An add-on that cannot be used (missing, wrong platform, missing dependency, unfilled setting) is
 * reported with its reason and left out: it never stops the harness from starting.
 * `core` lists names that add-ons can never take (the built-in tools).
 */
export function expandAddons(addons, { available, profileDir = null, data, platform = process.platform, core = [] } = {}) {
  const servers = {};
  const report = [];
  const wanted = Object.entries(addons && typeof addons === 'object' ? addons : {});
  const enabled = new Set(wanted.filter(([, v]) => !(v && v.enabled === false)).map(([id]) => id));

  for (const [id, entry] of wanted) {
    const state = (status, reason, extra = {}) => report.push({ id, status, ...(reason ? { reason } : {}), ...extra });
    if (entry && entry.enabled === false) { state('désactivé'); continue; }
    const found = available.get(id);
    if (!found) { state('introuvable', 'aucun dossier addons/' + id + '/addon.json dans les dossiers de recherche'); continue; }
    let manifest;
    try { manifest = readJson(found.manifest); } catch (e) { state('invalide', `manifeste illisible : ${e.message}`); continue; }
    const problems = checkAddon(manifest, id);
    if (problems.length) { state('invalide', problems.join(' ; ')); continue; }
    if (manifest.platforms?.length && !manifest.platforms.includes(platform)) { state('ignoré', `plateformes prises en charge : ${manifest.platforms.join(', ')}`); continue; }
    const lacking = (manifest.needs || []).filter(n => !enabled.has(n));
    if (lacking.length) { state('ignoré', `dépend de : ${lacking.join(', ')} (non activé)`); continue; }

    const instances = entry && entry.instances && typeof entry.instances === 'object' ? entry.instances : { [manifest.server || id]: {} };
    const made = [];
    for (const [name, instance] of Object.entries(instances)) {
      if (core.includes(name)) { state('refusé', `« ${name} » est le nom d'un outil intégré`); continue; }
      const defaults = Object.fromEntries(Object.entries(manifest.settings || {}).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? v.default : v]));
      const missing = new Set();
      const vars = { ADDON: found.dir, PROFILE: profileDir, DATA: data, HOME: home() };
      // A path written ./ or ../ in a profile is relative to that profile's folder.
      const own = Object.fromEntries(Object.entries({ ...(entry?.settings || {}), ...(instance?.settings || {}) })
        .map(([k, v]) => [k, typeof v === 'string' && profileDir && /^\.\.?[\\/]/.test(v) ? path.resolve(profileDir, v) : v]));
      const chosen = { ...defaults, ...own };
      // Settings may refer to ${DATA} and friends, never to each other.
      for (const [k, v] of Object.entries(chosen)) vars['settings.' + k] = typeof v === 'string' ? fill(v, vars, missing) : v;
      const base = relativeTo(found.dir, { ...manifest.mcp, ...(manifest.mcp.label ? {} : { label: manifest.label }), ...(manifest.mcp.description ? {} : { description: manifest.description }) });
      const overrides = { ...(entry?.server || {}), ...(instance?.server || {}) };
      const merged = { ...base };
      for (const key of SERVER_KEYS) if (overrides[key] !== undefined) merged[key] = key === 'env' ? { ...base.env, ...overrides.env } : overrides[key];
      const server = fill(merged, vars, missing);
      if (missing.size) { state('incomplet', `réglage manquant : ${[...missing].join(', ')}`, { instance: name }); continue; }
      servers[name] = server;
      made.push(name);
    }
    if (made.length) state('actif', null, { servers: made });
  }
  return { servers, report };
}
