import test from 'node:test';
import assert from 'node:assert/strict';
import { createGenerationSpeed } from '../src/generation-speed.mjs';

const content = text => ({ choices: [{ delta: { content: text } }] });

test('le direct exclut la lecture du prompt et ne confond pas fragments et tokens', () => {
  let now = 12000; const speed = createGenerationSpeed(() => now);
  assert.equal(speed(content('Début')), null);
  now += 100; assert.equal(speed(content('a'.repeat(7))), null);
  now += 900; assert.deepEqual(speed(content('a'.repeat(28))), { tps: 10, estimated: true });
  now += 2000;
  assert.deepEqual(speed({ usage: { completion_tokens: 21 } }), { tps: 20, estimated: false });
});

test('la mesure du modèle remplace l’estimation, même sans usage', () => {
  let now = 0; const speed = createGenerationSpeed(() => now);
  speed(content('a')); now = 1000;
  assert.equal(speed(content('b'.repeat(35))).estimated, true);
  assert.deepEqual(speed({ timings: { predicted_per_second: 42.5 } }), { tps: 42.5, estimated: false });
  now = 2000;
  assert.deepEqual(speed({ usage: { completion_tokens: 900 } }), { tps: 42.5, estimated: false });
});

test('réflexion et arguments d’outils participent au débit', () => {
  let now = 0; const speed = createGenerationSpeed(() => now);
  speed({ choices: [{ delta: { reasoning_content: 'Réflexion' } }] });
  now = 1000;
  assert.deepEqual(speed({ choices: [{ delta: { tool_calls: [{ function: { arguments: 'a'.repeat(35) } }] } }] }), { tps: 10, estimated: true });
});

test('les mesures absentes ou invalides ne produisent pas de faux débit', () => {
  const speed = createGenerationSpeed(() => 0);
  for (const value of [undefined, null, 0, -2, NaN, Infinity, '42']) {
    assert.equal(speed({ timings: { predicted_per_second: value }, usage: { completion_tokens: value } }), null);
  }
  assert.equal(speed(content('Une réponse reçue en un seul fragment')), null);
  assert.equal(speed({ usage: { completion_tokens: 20 } }), null);
  assert.deepEqual(speed({ timings: { predicted_per_second: 0.8 } }), { tps: 0.8, estimated: false });
});
