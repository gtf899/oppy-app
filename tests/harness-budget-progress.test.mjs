import test from 'node:test';
import assert from 'node:assert/strict';
import { contextBudget, contextOverflow, reducedToolResult } from '../src/context-budget.mjs';
import { ProgressGuard, toolKey } from '../src/progress-guard.mjs';

test('le budget réserve la sortie, les schémas et une marge ; les fenêtres croissent sans dépasser leur taille', () => {
  let previous = 0;
  for (const windowTokens of [8192, 16384, 32768, 65536, 131072, 188416]) {
    const result = contextBudget({ windowTokens, tools: [{ description: 'x'.repeat(2000) }], desiredOutput: 16_384 });
    assert.ok(result.characters > previous); previous = result.characters;
    assert.ok(result.characters / result.ratio + 2000 / result.ratio + result.maxTokens < windowTokens);
  }
  assert.equal(contextBudget().characters, 240_000);
  assert.equal(contextBudget({ desiredOutput: 8192 }).maxTokens, 8192);
  assert.equal(contextBudget({ windowTokens: 65536, desiredOutput: 40 }).maxTokens, 40, 'les titres courts conservent leur budget');
});

test('les mesures réelles réduisent le budget pour un texte dense ; la marge ne grandit jamais sur une estimation optimiste', () => {
  const initial = contextBudget({ windowTokens: 65536 });
  const dense = contextBudget({ windowTokens: 65536, observed: { tokens: 5000, system: 1000, messages: 6000 } });
  const sparse = contextBudget({ windowTokens: 65536, observed: { tokens: 100, messages: 10000 } });
  assert.ok(dense.characters < initial.characters);
  assert.equal(sparse.characters, initial.characters);
  const retry = contextBudget({ windowTokens: 65536, scale: 0.65 });
  assert.ok(retry.characters < initial.characters); assert.ok(retry.maxTokens < initial.maxTokens);
});

test('seules les erreurs de taille du contexte déclenchent une réduction', () => {
  for (const text of ['maximum context length exceeded', 'the prompt is too long', 'too many tokens', 'requested tokens exceed the context size']) assert.equal(contextOverflow(400, text), true, text);
  assert.equal(contextOverflow(401, 'context length exceeded'), false);
  assert.equal(contextOverflow(500, 'out of memory'), false);
  assert.equal(contextOverflow(400, 'unknown model'), false);
});

test('les reçus réduits gardent les échecs, refus et références sans copier une sortie gigantesque', () => {
  const receipt = JSON.parse(reducedToolResult(JSON.stringify({ exit_code: 1, error: 'échec', refused: true, result_id: 'r', output: 'x'.repeat(100_000) })));
  assert.equal(receipt.exit_code, 1); assert.equal(receipt.error, 'échec'); assert.equal(receipt.refused, true);
  assert.equal(receipt.result_id, 'r'); assert.ok(JSON.stringify(receipt).length < 1000);
});

const entry = (name, args, result = {}) => ({ name, args, result });
test('la clé des outils trie récursivement les objets et respecte l’ordre des listes', () => {
  assert.equal(toolKey('x', { b: 1, a: { d: 2, c: 3 } }), toolKey('x', { a: { c: 3, d: 2 }, b: 1 }));
  assert.notEqual(toolKey('x', { a: [1, 2] }), toolKey('x', { a: [2, 1] }));
});

test('un lot répété est signalé puis arrêté, les vrais résultats différents continuent', () => {
  const guard = new ProgressGuard(); const batch = [entry('list_files', { path: '.' }), entry('read_file', { path: 'a' })];
  assert.equal(guard.observe(batch), null); assert.equal(guard.observe(batch), null);
  assert.deepEqual(guard.observe(batch), { period: 1, repeats: 3, stop: false });
  assert.equal(guard.observe(batch).stop, true);
  guard.reset();
  for (let i = 0; i < 20; i++) assert.equal(guard.observe([entry('read_file', { path: 'a' }, { revision: String(i) })]), null);
});

test('un fichier réécrit à l’identique ne compte pas comme du progrès ; de nouvelles révisions oui', () => {
  const guard = new ProgressGuard();
  for (let i = 0; i < 8; i++) assert.equal(guard.observe([entry('write_file', { path: 'a', content: String(i) }, { saved: true, path: 'a', revision: String(i) })]), null);
  guard.reset(); let cycle;
  for (let i = 0; i < 4; i++) cycle = guard.observe([entry('write_file', { path: 'a', content: 'x' }, { saved: true, path: 'a', revision: 'same', version: String(i) })]);
  assert.equal(cycle.stop, true);
});

test('les alternances de révisions sans progrès finissent par être détectées', () => {
  const guard = new ProgressGuard(); let cycle;
  for (let i = 0; i < 8; i++) cycle = guard.observe([entry('write_file', { path: 'a', content: String(i % 2) }, { saved: true, path: 'a', revision: String(i % 2) })]);
  assert.equal(cycle.period, 2); assert.equal(cycle.stop, true);
});

test('l’attente d’un processus et une réponse utilisateur ne deviennent pas un faux cycle', () => {
  const guard = new ProgressGuard();
  for (let i = 0; i < 20; i++) assert.equal(guard.observe([entry('read_background', { id: 'job' }, { running: true })]), null);
  for (let i = 0; i < 20; i++) assert.equal(guard.observe([entry('ask_user', { question: 'Choix ?' })]), null);
});
