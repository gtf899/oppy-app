// Réglages > Son travail : les pages déclarées par le profil (workPages), filtrées par le serveur.
import test from 'node:test';
import assert from 'node:assert/strict';
import { workPages } from '../server.mjs';

test('seules les pages complètes en http(s) passent', () => {
  assert.deepEqual(workPages([
    { label: 'Ava au travail', url: 'http://127.0.0.1:4092/suivi', desc: 'En direct.' },
    { label: 'Piège', url: 'javascript:alert(1)' },
    { label: 'Fichier', url: 'file:///C:/Windows/win.ini' },
    { label: '', url: 'http://127.0.0.1:1' },
    { label: 'Sans adresse' },
    null,
  ]), [{ label: 'Ava au travail', url: 'http://127.0.0.1:4092/suivi', desc: 'En direct.' }]);
});

test('sans liste, aucune page', () => {
  assert.deepEqual(workPages(undefined), []);
  assert.deepEqual(workPages('http://a'), []);
});
