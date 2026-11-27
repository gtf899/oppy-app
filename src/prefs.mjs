// OPPY behaviour preferences, persisted in <directory>/prefs.json.
import fs from 'node:fs';
import path from 'node:path';

const FILE_NAME = 'prefs.json';
const MAX_LIST_ITEMS = 50;
const MAX_ITEM_LENGTH = 200;
const PERMISSIONS = ['ask', 'plan', 'auto'];

// Default value for each preference key.
export const DEFAULTS = Object.freeze({
  permission: 'ask',
  parallel: 2,
  autoCompact: 80,
  notify: true,
  sound: false,
  autoTitle: true,
  allow: Object.freeze([]),
  deny: Object.freeze([]),
  queue: true,
  // The model and the thinking switch for every conversation, chat and work alike. An empty model means automatic.
  model: '',
  think: false,
  // Most tokens the model may spend thinking in one step before it is told to act (0 = automatic). The answer and tool calls are not counted.
  thinkTokens: 0,
  // Most steps (model calls) of one message, chat and work, before it must conclude; « continue » resumes.
  // 0 = no limit (default since 28/10: the user wants the model to go as far as the task needs).
  workSteps: 0,
  // Ténacité (src/challenges.mjs): when a work turn ends with a check still failing. « proposer »: a button offers to go on
  // alone until it passes; « toujours »: the défi starts by itself (only in automatic permission); « jamais »: nothing.
  tenacity: 'toujours',
  // Tools switched off per part: « chat:web_search », « work:run_command », « chat:mcp:<server> ».
  toolsOff: Object.freeze([]),
  // Also read the person's own files of other harnesses in the home folder (~/.claude, ~/.codex, ~/.gemini,
  // ~/.config/opencode, ~/.cursor): instructions, skills, commands, agents, settings and MCP servers. Off by default:
  // they were written for another tool.
  userToolFiles: false,
});

const isIntIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isBool = (value) => (typeof value === 'boolean' ? value : undefined);

// Cleans a list of strings: trim, drop empty items, drop duplicates.
// Returns undefined when the value is not a valid list.
function normalizeList(value) {
  if (!Array.isArray(value)) return undefined;
  const items = new Set();
  for (const item of value) {
    if (typeof item !== 'string') return undefined;
    const trimmed = item.trim();
    if (trimmed.length > MAX_ITEM_LENGTH) return undefined;
    if (trimmed) items.add(trimmed);
  }
  if (items.size > MAX_LIST_ITEMS) return undefined;
  return [...items];
}

// Validation rules: normalize() returns the cleaned value, or undefined when invalid.
export const SCHEMA = Object.freeze({
  permission: {
    describe: "'ask', 'plan' ou 'auto' (ou default, acceptEdits, plan, bypassPermissions)",
    normalize: (v) => (PERMISSIONS.includes(v) ? v : ({ default: 'ask', acceptEdits: 'ask', dontAsk: 'ask', bypassPermissions: 'auto' })[v]),
  },
  userToolFiles: { describe: 'un booléen', normalize: isBool },
  parallel: {
    describe: 'un entier entre 1 et 4',
    normalize: (v) => (isIntIn(v, 1, 4) ? v : undefined),
  },
  autoCompact: {
    describe: 'un entier entre 50 et 95',
    normalize: (v) => (isIntIn(v, 50, 95) ? v : undefined),
  },
  notify: { describe: 'un booléen', normalize: isBool },
  sound: { describe: 'un booléen', normalize: isBool },
  autoTitle: { describe: 'un booléen', normalize: isBool },
  tenacity: { describe: '« toujours », « partout », « proposer » ou « jamais »', normalize: (v) => (['toujours', 'partout', 'proposer', 'jamais'].includes(v) ? v : undefined) },
  allow: {
    describe: `un tableau de ${MAX_LIST_ITEMS} chaînes au plus (${MAX_ITEM_LENGTH} caractères max chacune)`,
    normalize: normalizeList,
  },
  deny: {
    describe: `un tableau de ${MAX_LIST_ITEMS} chaînes au plus (${MAX_ITEM_LENGTH} caractères max chacune)`,
    normalize: normalizeList,
  },
  queue: { describe: 'un booléen', normalize: isBool },
  model: {
    describe: 'un identifiant de modèle de 200 caractères au plus (vide pour le choix automatique)',
    normalize: (v) => (typeof v === 'string' && v.trim().length <= MAX_ITEM_LENGTH && !/[\r\n]/.test(v) ? v.trim() : undefined),
  },
  think: { describe: 'un booléen', normalize: isBool },
  thinkTokens: { describe: 'un entier entre 0 (automatique) et 32768', normalize: (v) => (isIntIn(v, 0, 32_768) ? v : undefined) },
  workSteps: { describe: '0 (sans limite) ou un entier entre 10 et 500', normalize: (v) => (v === 0 || isIntIn(v, 10, 500) ? v : undefined) },
  toolsOff: {
    describe: 'une liste de « chat:outil », « work:outil » ou « chat:mcp:serveur »',
    normalize: (v) => { const l = normalizeList(v); return l && l.every((x) => /^(chat|work):(mcp:)?[\w.-]{1,80}$/.test(x)) ? l : undefined; },
  },
});

// Returns the cleaned value for key, or throws a French error naming the key.
function coerce(key, value) {
  const normalized = SCHEMA[key].normalize(value);
  if (normalized === undefined) {
    throw new Error(`Valeur invalide pour « ${key} » : attendu ${SCHEMA[key].describe}.`);
  }
  return normalized;
}

// Deep copy so callers cannot mutate the stored arrays.
function copyPrefs(prefs) {
  return { ...prefs, allow: [...prefs.allow], deny: [...prefs.deny], toolsOff: [...prefs.toolsOff] };
}

// Reads the file; any problem falls back to defaults for the affected keys.
function readFile(file) {
  const result = copyPrefs(DEFAULTS);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return result;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const key of Object.keys(DEFAULTS)) {
    if (!Object.hasOwn(raw, key)) continue;
    try {
      result[key] = coerce(key, raw[key]);
    } catch {
      // Invalid value: keep the default for this key.
    }
  }
  return result;
}

// Atomic write: write a temporary file with mode 0o600, then rename it over prefs.json.
function save(file, data) {
  const tmp = `${file}.tmp`;
  try {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    throw new Error(`Impossible d'enregistrer les préférences : ${error.message}`);
  }
}

export class Prefs {
  #file;
  #data;

  constructor(directory) {
    if (typeof directory !== 'string' || directory === '') {
      throw new Error('Dossier des préférences manquant.');
    }
    fs.mkdirSync(directory, { recursive: true });
    this.#file = path.join(directory, FILE_NAME);
    this.#data = readFile(this.#file);
  }

  // Returns a copy of all preferences.
  get() {
    return copyPrefs(this.#data);
  }

  // Validates every key first; saves and returns the full preferences only if all are valid.
  patch(partial) {
    if (partial === null || typeof partial !== 'object' || Array.isArray(partial)) {
      throw new Error('Les préférences à modifier doivent être un objet.');
    }
    const changes = {};
    for (const key of Object.keys(partial)) {
      if (!Object.hasOwn(DEFAULTS, key)) {
        throw new Error(`Clé de préférence inconnue : « ${key} ».`);
      }
      changes[key] = coerce(key, partial[key]);
    }
    const next = copyPrefs({ ...this.#data, ...changes });
    save(this.#file, next);
    this.#data = next;
    return this.get();
  }

  addAllow(pattern) {
    return this.patch({ allow: [...this.#data.allow, pattern] });
  }

  removeAllow(pattern) {
    const target = typeof pattern === 'string' ? pattern.trim() : pattern;
    return this.patch({ allow: this.#data.allow.filter((item) => item !== target) });
  }
}
