import test from 'node:test';
import assert from 'node:assert/strict';
import { startFakeModel } from './e2e-ui/fake-model.mjs';
import { parseSSE } from '../src/protocol.mjs';

async function answer(t, messages) {
  const fake = await startFakeModel(); t.after(() => fake.close()); fake.state.chunkMs = 0;
  const response = await fetch(fake.url + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, stream: true }) });
  const choices = [];
  for await (const chunk of parseSSE(response.body)) choices.push(...chunk.choices || []);
  return { choices, calls: fake.calls };
}

test('verification reminders cannot turn the model fixture into another command request', async t => {
  const { choices, calls } = await answer(t, [
    { role: 'user', content: 'Crée un fichier' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'write', function: { name: 'write_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'write', content: '{"saved":true}' },
    { role: 'assistant', content: 'Fait.' },
    { role: 'user', content: '[Rappel d’OPPY — pas un message de l’utilisateur.] Choisis une commande de contrôle.\n\n[Bilan du code conservé par OPPY] Fichier long.' },
  ]);
  assert.ok(!choices.some(choice => choice.delta?.tool_calls));
  assert.equal(calls[0], 'Crée un fichier');
  assert.ok(choices.some(choice => choice.finish_reason === 'stop'));
});

test('deterministic code context does not select a different model fixture script', async t => {
  const { choices, calls } = await answer(t, [{ role: 'user', content: 'Bonjour\n\n[Bilan du code conservé par OPPY] commande question fichier long réflexion' }]);
  assert.ok(!choices.some(choice => choice.delta?.tool_calls)); assert.equal(calls[0], 'Bonjour');
  assert.ok(choices.map(choice => choice.delta?.content || '').join('').includes('Réponse : Bonjour'));
});

test('a new genuine user request still launches its own scripted tool after older results', async t => {
  const { choices } = await answer(t, [
    { role: 'user', content: 'Crée un fichier' }, { role: 'tool', content: '{"saved":true}' },
    { role: 'user', content: 'Exécute une commande\n\n[Consignes locales conservées par OPPY] exemple' },
  ]);
  assert.equal(choices.find(choice => choice.delta?.tool_calls)?.delta.tool_calls[0].function.name, 'run_command');
});
