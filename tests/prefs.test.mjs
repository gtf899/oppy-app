import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Prefs, DEFAULTS } from '../src/prefs.mjs';

let dir;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-prefs-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const file = () => path.join(dir, 'prefs.json');
const writeRaw = (text) => fs.writeFileSync(file(), text, 'utf8');

describe('Prefs', () => {
  it('renvoie les défauts sans fichier', () => {
    assert.deepEqual(new Prefs(dir).get(), DEFAULTS);
  });

  it('get renvoie une copie indépendante', () => {
    const p = new Prefs(dir);
    p.get().allow.push('x');
    assert.deepEqual(p.get().allow, []);
  });

  it('crée le dossier s il est absent', () => {
    const nested = path.join(dir, 'a', 'b');
    new Prefs(nested);
    assert.ok(fs.statSync(nested).isDirectory());
  });

  it('persiste les préférences après rechargement', () => {
    new Prefs(dir).patch({ parallel: 3, allow: ['npm test'] });
    const reloaded = new Prefs(dir).get();
    assert.equal(reloaded.parallel, 3);
    assert.deepEqual(reloaded.allow, ['npm test']);
  });

  it('ignore un fichier corrompu sans planter', () => {
    writeRaw('{pas du json');
    assert.deepEqual(new Prefs(dir).get(), DEFAULTS);
  });

  it('ignore un fichier qui n est pas un objet', () => {
    writeRaw('[1, 2]');
    assert.deepEqual(new Prefs(dir).get(), DEFAULTS);
  });

  it('ignore les clés inconnues au chargement', () => {
    writeRaw(JSON.stringify({ inconnue: 1, notify: false }));
    const prefs = new Prefs(dir).get();
    assert.equal(prefs.notify, false);
    assert.equal('inconnue' in prefs, false);
  });

  it('remplace par le défaut une valeur invalide au chargement', () => {
    writeRaw(JSON.stringify({ parallel: 9, permission: 'turbo', allow: 'texte', notify: false }));
    const prefs = new Prefs(dir).get();
    assert.equal(prefs.parallel, 2);
    assert.equal(prefs.permission, 'ask');
    assert.deepEqual(prefs.allow, []);
    assert.equal(prefs.notify, false);
  });

  it('accepte un fichier précédé d un BOM', () => {
    writeRaw('﻿' + JSON.stringify({ parallel: 3 }));
    assert.equal(new Prefs(dir).get().parallel, 3);
  });

  it('rejette une clé inconnue dans patch sans rien modifier', () => {
    const p = new Prefs(dir);
    assert.throws(() => p.patch({ notify: false, foo: 1 }), /« foo »/);
    assert.equal(p.get().notify, true);
  });

  it('rejette les valeurs hors bornes ou de mauvais type', () => {
    const p = new Prefs(dir);
    const cases = [
      ['parallel', 0],
      ['parallel', 5],
      ['parallel', 1.5],
      ['parallel', '2'],
      ['autoCompact', 49],
      ['autoCompact', 96],
      ['permission', 'turbo'],
      ['notify', 'oui'],
      ['sound', 1],
    ];
    for (const [key, value] of cases) {
      assert.throws(() => p.patch({ [key]: value }), new RegExp(`« ${key} »`), `${key}=${value}`);
    }
  });

  it('applique tout ou rien : une clé invalide annule toute la modification', () => {
    const p = new Prefs(dir);
    p.patch({ notify: false });
    const before = fs.readFileSync(file(), 'utf8');
    assert.throws(() => p.patch({ sound: true, parallel: 9 }), /« parallel »/);
    assert.equal(p.get().sound, false);
    assert.equal(fs.readFileSync(file(), 'utf8'), before);
  });

  it('nettoie allow et deny : trim, vides et doublons retirés', () => {
    const p = new Prefs(dir).patch({
      allow: ['  npm test  ', '', 'npm test', 'git status'],
      deny: ['rm -rf', ' rm -rf '],
    });
    assert.deepEqual(p.allow, ['npm test', 'git status']);
    assert.deepEqual(p.deny, ['rm -rf']);
  });

  it('refuse plus de 50 entrées dans une liste', () => {
    const p = new Prefs(dir);
    const fifty = Array.from({ length: 50 }, (_, i) => `c${i}`);
    assert.equal(p.patch({ allow: fifty }).allow.length, 50);
    assert.throws(() => p.patch({ allow: [...fifty, 'c50'] }), /« allow »/);
  });

  it('refuse une entrée de plus de 200 caractères', () => {
    const p = new Prefs(dir);
    assert.equal(p.patch({ deny: ['a'.repeat(200)] }).deny[0].length, 200);
    assert.throws(() => p.patch({ deny: ['a'.repeat(201)] }), /« deny »/);
  });

  it('refuse un élément qui n est pas une chaîne', () => {
    assert.throws(() => new Prefs(dir).patch({ allow: [1] }), /« allow »/);
  });

  it('addAllow et removeAllow ne créent pas de doublon', () => {
    const p = new Prefs(dir);
    p.addAllow('npm test');
    p.addAllow('npm test');
    assert.deepEqual(p.get().allow, ['npm test']);
    p.removeAllow('npm test');
    assert.deepEqual(p.get().allow, []);
    assert.doesNotThrow(() => p.removeAllow('absent'));
  });

  it('ne laisse pas de fichier .tmp après écriture', () => {
    new Prefs(dir).patch({ queue: false });
    assert.equal(fs.existsSync(`${file()}.tmp`), false);
    assert.equal(new Prefs(dir).get().queue, false);
  });

  it('écrit le fichier en mode 0o600 (mode ignoré sous Windows)', () => {
    new Prefs(dir).patch({ parallel: 3 });
    assert.ok(fs.existsSync(file()));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
    }
  });
});
