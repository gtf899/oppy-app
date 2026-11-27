import fs from 'node:fs';
import path from 'node:path';
import { searchDirs, findAddons, findProfiles, expandAddons } from './modules.mjs';

// OPPY must work for anyone: the code only knows generic defaults (any
// OpenAI-compatible server on this machine, a neutral assistant). Everything
// specific to one installation lives in a JSON profile:
//   1. OPPY_CONFIG (path to a JSON file)
//   2. oppy.config.json next to server.mjs (personal, not versioned; noeud.config.json and atelier.config.json,
//      the names of earlier versions, are still read)
//   3. config/suite-mia.json when the file named by its `requires` exists (one private installation;
//      never shipped, see scripts/build-release.mjs)
//   4. the defaults below
// A config file may name a profile (profiles/<id>/profile.json, see src/modules.mjs and docs/modules.md).
// Relative paths in a profile are resolved from the profile's own folder.
export const DEFAULTS = {
  port: 4318,
  // addendumFile: text added to the persona; reminderFile: short text added to each message the person sends (the model only, never stored).
  // timeNotes: in chat, each message the person sends tells the model the day, the hour and how long since the last word.
  // callLines: lines of the call screen declared by the profile (src/call.mjs) : [{ name, description, instructionsFile,
  // reminderFile, ephemeral, color }]; the person adds their own in Réglages › Voix.
  assistant: { name: 'OPPY', personaFile: null, lifeFile: null, addendumFile: null, reminderFile: null, callLines: [], timeNotes: false,
    systemPrompt: '', promptMode: 'append', chatInstructions: '', workInstructions: '' },
  model: { url: 'http://127.0.0.1:8080', apiKey: null, allowRemote: false, forbiddenUrls: [], default: null, sampling: {}, workSampling: {} },
  memory: { sqlite: null },
  // Page « Images » (src/images.mjs) : serveur d'images local (protocole décrit dans src/images.mjs), générateur de secours
  // (python + generator), adresse qui libère la carte graphique (gpu), modèles de secours, Ollama pour améliorer un prompt.
  images: { url: null, python: null, generator: null, gpu: null, models: [], ollama: null, enhanceModel: null, describeModel: null },
  search: { searxng: null },
  // context: local URL answering POST { dernier } with { texte } added to the person's last message (mood, machine, news…).
  // emotions: local URL answering GET with the assistant's mood ({ humeur, raison, emotions: [{ nom, valeur, normale }] }),
  // shown in the context window of the composer.
  presence: { health: null, activity: null, context: null, emotions: null },
  companion: { directory: null, python: null },
  // Messages the assistant writes first, queued by another program (src/inbox.mjs): delivered as unread conversations.
  inbox: { file: null, quietHours: [23, 8], staleHours: 12 },
  privateFolders: [],
  mediaDirs: [],
  // Noms (sans préfixe de serveur) des outils longs : la conversation y affiche un chronomètre.
  longTools: [],
  folderPicker: null,
  // Racines où le sélecteur tactile (téléphone, onglet sans sélecteur natif) parcourt les dossiers ; le bac à sable
  // s'y ajoute toujours. Vide : le dossier personnel. On n'en sort jamais en remontant (voir browseFolders).
  folderRoots: [],
  // true : l'explorateur montre aussi tous les disques du PC (« Ce PC » : C:, D:, clés USB…), Windows seulement.
  folderDrives: false,
  // Outils externes (Model Context Protocol). Chaque entrée :
  //   { command, args, env, cwd } (stdio) ou { url, headers } (HTTP),
  //   label, description, modes: ['chat','work'], approval: true (accord avant chaque appel), timeout (ms)
  mcpServers: {},
  // Accès à distance (téléphone) par un réseau privé type Tailscale, en HTTPS seulement :
  //   hosts : ['machine.tailnet.ts.net'], file : un JSON { actif, hote } tenu par un autre outil.
  remote: { hosts: [], file: null },
  // Ce que l'utilisateur a déjà écrit pour un assistant (formats Claude Code / OpenCode) :
  //   instructions : fichiers d'instructions personnels (ex. ~/.claude/CLAUDE.md), ajoutés à chaque travail
  //   skillDirs    : dossiers de skills (<dossier>/<nom>/SKILL.md), en plus de ceux du projet
  //   commandDirs  : dossiers de commandes `/nom` (<dossier>/<nom>.md), en plus de ceux du projet
  // Oreille et voix locales (API compatible OpenAI : /v1/audio/transcriptions et /v1/audio/speech), HTTP local seulement.
  voice: { url: null, voice: 'ff_siwis', language: 'fr' },
  // Liens YouTube donnés à web_fetch (src/youtube.mjs) : yt-dlp et ffmpeg (nom dans le PATH ou chemin complet ; yt-dlp
  // false pour s'en passer), listen : écouter l'audio par le service de voix quand la vidéo n'a pas de sous-titres
  // (jusqu'à maxListenMinutes), clients : clients yt-dlp essayés pour télécharger l'audio (null = celui par défaut).
  youtube: { ytDlp: 'yt-dlp', ffmpeg: 'ffmpeg', listen: true, maxListenMinutes: 90, clients: [null, 'android'] },
  // Vue en direct de l'écran du PC de l'assistant (page servie en local) : un petit bouton à côté du micro l'ouvre.
  // startScript : script PowerShell facultatif, appelé avec « demarrer » si l’agent (/sante) ne répond pas.
  pcView: { url: null, startScript: null },
  // Service local des travaux en arrière-plan (voir src/board.mjs) : la bulle au-dessus de la saisie le suit.
  board: { url: null },
  // Service local de vie autonome (src/autonomy.mjs) : ce que l'assistant vit et fait seul, vue « Vie de … ».
  autonomy: { url: null },
  // Pages où l'on regarde l'assistant travailler seul (suivi en direct, son écran…), ouvertes depuis
  // Réglages > Son travail : [{ label, url (http/https), desc }].
  workPages: [],
  instructions: [],
  skillDirs: [],
  commandDirs: [],
  // Hooks (même forme que Claude Code, simplifiée) : { PreToolUse: [{ match, command }], PostToolUse, UserPromptSubmit, Stop }.
  // Les entrées mal formées sont ignorées ; voir src/hooks.mjs.
  hooks: {},
  // Banc des modèles (docs/choisir-modele.md) : llamaServer = chemin de llama-server, modelsDir = dossier des téléchargements,
  // serverArgs / device / env / mtpArgs = options et variables de llama-server (mtpArgs : modèles à couches MTP), unloadUrl = routeur llama.cpp à décharger avant un essai,
  // server = serveur compatible OpenAI déjà lancé dont on essaie les modèles, criteria = critères par défaut.
  modelBench: { llamaServer: null, modelsDir: null, serverArgs: null, device: null, env: {}, mtpArgs: null, gpu: null, unloadUrl: null, server: null, criteria: {} },
};

const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'SessionStart', 'SessionEnd', 'PreCompact', 'Notification',
  'BeforeTool', 'AfterTool', 'BeforeAgent', 'AfterAgent', 'PreCompress',
  'beforeShellExecution', 'beforeMCPExecution', 'beforeReadFile', 'afterFileEdit', 'beforeSubmitPrompt', 'stop'];
const okCommand = c => typeof c === 'string' && c.trim() && c.length <= 4000;
// Tolerant read of the hooks key (src/hooks.mjs): OPPY's first format ({ match, command }) and the standard one
// ({ matcher, hooks: [{ type: 'command', command, timeout }] }); a whole settings block { hooks: {…} } is accepted too.
// Anything else is dropped.
export function cleanHooks(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const block = value.hooks && typeof value.hooks === 'object' && !Array.isArray(value.hooks) ? value.hooks : value;
  for (const event of HOOK_EVENTS) {
    if (!Array.isArray(block[event])) continue;
    const list = [];
    for (const h of block[event]) {
      if (!h || typeof h !== 'object' || Array.isArray(h)) continue;
      if (Array.isArray(h.hooks)) {
        const inner = h.hooks.filter(x => x && typeof x === 'object' && (!x.type || x.type === 'command') && okCommand(x.command))
          .map(x => ({ type: 'command', command: x.command, ...(Number.isFinite(x.timeout) && x.timeout > 0 ? { timeout: x.timeout } : {}) }));
        if (inner.length && (h.matcher === undefined || h.matcher === null || typeof h.matcher === 'string')) {
          list.push({ ...(typeof h.matcher === 'string' && h.matcher ? { matcher: h.matcher } : {}), hooks: inner.slice(0, 20) });
        }
        continue;
      }
      if (!okCommand(h.command) || !(h.match === undefined || h.match === null || typeof h.match === 'string')) continue;
      if (h.matcher !== undefined && h.matcher !== null && typeof h.matcher !== 'string') continue;
      list.push({ command: h.command, ...(typeof h.match === 'string' && h.match ? { match: h.match } : {}),
        ...(typeof h.matcher === 'string' ? { matcher: h.matcher } : {}), ...(Number.isFinite(h.timeout) && h.timeout > 0 ? { timeout: h.timeout } : {}) });
    }
    if (list.length) out[event] = list.slice(0, 20);
  }
  return out;
}

const merge = (base, extra) => {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra || {})) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])
      ? merge(base[key], value) : value;
  }
  return out;
};
const PATH_KEYS = [['assistant', 'personaFile'], ['assistant', 'lifeFile'], ['assistant', 'addendumFile'], ['assistant', 'reminderFile'], ['memory', 'sqlite'], ['images', 'python'], ['images', 'generator'], ['folderPicker'], ['remote', 'file'], ['companion', 'directory'], ['companion', 'python'], ['pcView', 'startScript'], ['inbox', 'file'], ['modelBench', 'llamaServer'], ['modelBench', 'modelsDir']];

// Works on a partial profile too: only the keys that are present are touched, so a layer never
// overrides another layer with an empty default.
function resolvePaths(config, dir) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const at = p => (typeof p === 'string' && /^~([\\/]|$)/.test(p) && home ? path.join(home, p.slice(2)) : p && !path.isAbsolute(p) ? path.resolve(dir, p) : p);
  for (const key of ['instructions', 'skillDirs', 'commandDirs', 'privateFolders', 'mediaDirs', 'addonDirs', 'profileDirs']) {
    if (Array.isArray(config[key])) config[key] = config[key].filter(p => typeof p === 'string').map(at);
  }
  // Racines du sélecteur tactile : un chemin, ou { path, label } pour le nom affiché.
  if (Array.isArray(config.folderRoots)) config.folderRoots = config.folderRoots
    .map(r => (typeof r === 'string' ? { path: r } : r && typeof r.path === 'string' ? { path: r.path, ...(typeof r.label === 'string' && r.label ? { label: r.label.slice(0, 60) } : {}) } : null))
    .filter(Boolean).map(r => ({ ...r, path: at(r.path) }));
  for (const [a, b] of PATH_KEYS) {
    if (b) { if (config[a] && typeof config[a] === 'object' && b in config[a]) config[a][b] = at(config[a][b]); } else if (a in config) config[a] = at(config[a]);
  }
  // Files of the call lines a profile declares.
  if (Array.isArray(config.assistant?.callLines)) config.assistant.callLines = config.assistant.callLines.filter(l => l && typeof l === 'object')
    .map(l => ({ ...l, ...(typeof l.instructionsFile === 'string' ? { instructionsFile: at(l.instructionsFile) } : {}), ...(typeof l.reminderFile === 'string' ? { reminderFile: at(l.reminderFile) } : {}) }));
  if (Array.isArray(config.modelBench?.criteria?.locaux)) config.modelBench.criteria.locaux = config.modelBench.criteria.locaux.filter(p => typeof p === 'string').map(at);
  // MCP commands and arguments written as ./ or ../ are relative to the profile too.
  const rel = v => (typeof v === 'string' && /^\.\.?[\\/]/.test(v) ? path.resolve(dir, v) : v);
  for (const server of Object.values(config.mcpServers || {})) {
    if (!server || typeof server !== 'object') continue;
    server.command = rel(server.command);
    if (Array.isArray(server.args)) server.args = server.args.map(rel);
    if (server.cwd) server.cwd = at(server.cwd);
    if (server.env) for (const k of Object.keys(server.env)) server.env[k] = rel(server.env[k]);
  }
  return config;
}

// OPPY_* variables; the NOEUD_* and ATELIER_* names of earlier versions still work.
export const envVar = (env, name) => env[`OPPY_${name}`] ?? env[`NOEUD_${name}`] ?? env[`ATELIER_${name}`];
// The personal config file a first start (src/setup.mjs) writes, and the older names still read.
export const CONFIG_NAMES = ['oppy.config.json', 'noeud.config.json', 'atelier.config.json'];

export function loadConfig(root, env = process.env) {
  const candidates = [envVar(env, 'CONFIG'), ...CONFIG_NAMES.map(n => path.join(root, n))].filter(Boolean);
  const suite = path.join(root, 'config', 'suite-mia.json');
  let file = candidates.find(f => fs.existsSync(f));
  if (!file && fs.existsSync(suite)) {
    const profile = JSON.parse(fs.readFileSync(suite, 'utf8'));
    if (profile.requires && fs.existsSync(path.resolve(path.dirname(suite), profile.requires))) file = suite;
  }
  let config = structuredClone(DEFAULTS);
  const modules = { profile: null, addons: [], addonDirs: [], profileDirs: [] };
  const data = envVar(env, 'DATA') ? path.resolve(envVar(env, 'DATA')) : path.join(root, 'data');
  const available = new Map();

  // Reads one layer (a config file or a profile), makes its paths absolute and turns its `addons` into MCP servers.
  // Explicit `mcpServers` of the layer win over the ones an add-on brings.
  const readLayer = (layerFile, depth = 0) => {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(layerFile, 'utf8').replace(/^﻿/, '')); }
    catch (e) { throw new Error(`Configuration illisible (${layerFile}) : ${e.message}`); }
    delete raw.requires; delete raw.$comment;
    const dir = path.dirname(layerFile);
    const wantsProfile = depth === 0 && typeof raw.profile === 'string' ? raw.profile : null;
    delete raw.profile;
    resolvePaths(raw, dir);
    const addons = raw.addons; delete raw.addons;
    const dirs = searchDirs('addons', { root, extra: raw.addonDirs, env });
    modules.addonDirs = [...new Set([...modules.addonDirs, ...dirs])];
    for (const [id, found] of findAddons(dirs)) if (!available.has(id)) available.set(id, found);
    let layer = raw;
    if (addons) {
      const { servers, report } = expandAddons(addons, { available, profileDir: dir, data });
      raw.mcpServers = { ...servers, ...(raw.mcpServers || {}) };
      modules.addons.push(...report);
    }
    if (wantsProfile) {
      const profileFile = findProfileFile(wantsProfile, searchDirs('profiles', { root, extra: raw.profileDirs, env }), dir);
      if (!profileFile) throw new Error(`Profil « ${wantsProfile} » introuvable (cherché dans ${searchDirs('profiles', { root, extra: raw.profileDirs, env }).join(', ')}).`);
      modules.profile = { id: wantsProfile, file: profileFile };
      layer = merge(readLayer(profileFile, 1), raw);
    }
    return layer;
  };

  if (file) config = merge(config, readLayer(file));
  // Environment overrides, handy for tests and one-off launches.
  if (envVar(env, 'PORT')) config.port = Number(envVar(env, 'PORT'));
  if (envVar(env, 'ROUTER')) config.model.url = envVar(env, 'ROUTER');
  if (envVar(env, 'API_KEY')) config.model.apiKey = envVar(env, 'API_KEY');
  // `parallel` is a preference now (src/prefs.mjs), not a profile key; hooks are read tolerantly.
  delete config.parallel;
  config.hooks = cleanHooks(config.hooks);
  config.source = file || 'défauts intégrés';
  // What was found and what was left out, for the settings page and for diagnosing a missing tool.
  config.modules = { profile: modules.profile, addons: modules.addons, addonDirs: modules.addonDirs };
  return config;
}

// A profile is named (looked up in the profile folders) or given as a path to its folder or its profile.json.
function findProfileFile(name, dirs, baseDir) {
  if (/[\\/]/.test(name) || name.endsWith('.json')) {
    const given = path.resolve(baseDir, name);
    const file = fs.existsSync(given) && fs.statSync(given).isDirectory() ? path.join(given, 'profile.json') : given;
    return fs.existsSync(file) ? file : null;
  }
  return findProfiles(dirs).get(name)?.manifest || null;
}
