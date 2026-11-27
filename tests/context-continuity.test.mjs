import test from 'node:test';
import assert from 'node:assert/strict';
import { Harness } from '../src/harness.mjs';

const messages = () => Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message ${i}` }));
const harness = () => new Harness({ store: { touch() {} }, connections: {} });

test('the current work plan survives a lossy model summary verbatim', () => {
  const h = harness();
  const session = { messages: messages(), summary: { upto: 10, text: 'Résumé qui omet le plan.' }, plan: [
    { text: 'Corriger src/calcul.py', status: 'done' },
    { text: 'Vérifier les tests de régression', status: 'doing' },
    { text: 'Préparer le compte rendu', status: 'todo' },
  ] };
  const stored = structuredClone(session.messages);
  const view = h.view(session);
  assert.match(view[0].content, /\[done\] Corriger src\/calcul.py/);
  assert.match(view[0].content, /\[doing\] Vérifier les tests de régression/);
  assert.match(view[0].content, /\[todo\] Préparer le compte rendu/);
  assert.deepEqual(session.messages, stored);
  session.plan[1].status = 'done';
  assert.match(h.view(session)[0].content, /\[done\] Vérifier les tests de régression/);
});

for (const summary of [
  { upto: -1, text: 'invalide' }, { upto: 1.5, text: 'invalide' },
  { upto: '10', text: 'invalide' }, { upto: 0, text: 'invalide' },
  { upto: 30, text: 'invalide' }, { upto: 10, text: null },
  { upto: 10, text: {} }, { upto: 10, text: '' }, { upto: 10, text: '   ' },
]) test(`invalid summary is discarded without dropping history: ${JSON.stringify(summary)}`, () => {
  const h = harness(); const session = { messages: messages(), summary };
  assert.equal(h.view(session), session.messages);
  assert.equal(session.summary, undefined);
});

test('a summary cannot split an assistant tool call from its result', () => {
  const h = harness();
  const session = { messages: [
    { role: 'user', content: 'Lis.' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_files', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '{}' },
    { role: 'assistant', content: 'Lu.' },
  ], summary: { upto: 2, text: 'Une lecture a été demandée.' } };
  assert.equal(h.view(session), session.messages);
  assert.equal(session.summary, undefined);
});

test('rewinding invalidates a summary immediately and clears state from the removed turn', () => {
  const h = harness();
  const session = { messages: messages(), summary: { upto: 19, text: 'Inclut le tour supprimé.' },
    plan: [{ text: 'Étape supprimée', status: 'done' }], context: { tokens: 9000 },
    verification: { status: 'verified' }, generationSpeed: { tps: 42, estimated: false } };
  const result = h.rewind(session);
  assert.equal(result.text, 'message 18');
  assert.equal(session.messages.length, 18);
  assert.equal(session.summary, undefined);
  assert.equal(session.plan, undefined);
  assert.equal(session.context, undefined);
  assert.equal(session.verification, undefined);
  assert.equal(session.generationSpeed, undefined);
});

test('rewinding preserves a summary that only describes retained history', () => {
  const h = harness();
  const session = { messages: messages(), summary: { upto: 10, text: 'Historique conservé.' } };
  h.rewind(session);
  assert.equal(session.summary.text, 'Historique conservé.');
});

test('summarization discards an invalid previous cutoff before building its transcript', async () => {
  const h = harness(); let request;
  h.streamStep = async input => { request = input; return { content: 'Résumé valide.' }; };
  const session = { messages: messages(), summary: { upto: -8, text: 'Résumé périmé.' } };
  assert.equal(await h.summarize(session, { model: 'synthetic' }), true);
  assert.match(request.messages[1].content, /message 0/);
  assert.doesNotMatch(request.messages[1].content, /Résumé périmé/);
  assert.equal(session.summary.upto, 10);
});

test('the actual model request receives the retained plan after compaction', async () => {
  const session = { id: 'synthetic-context', mode: 'work', events: [], messages: messages(),
    summary: { upto: 10, text: 'Un résumé sans les prochaines étapes.' },
    plan: [{ text: 'Exécuter les tests restants', status: 'doing' }] };
  let request;
  const h = new Harness({ store: { touch() {} }, workspace: { root: 'synthetic-workspace' }, connections: {
    persona: () => 'Assistant de test.',
    complete: async body => {
      request = body;
      return new Response('data: {"choices":[{"delta":{"content":"Je reprends les tests."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    },
  } });
  await h.run(session, { text: 'Continue.', model: 'synthetic' });
  assert.equal(session.status, 'done');
  assert.match(request.messages[1].content, /\[doing\] Exécuter les tests restants/);
  assert.equal(session.messages[0].content, 'message 0');
  assert.ok(!session.messages.some(m => m.content?.includes('Plan de travail actuel conservé')));
});

test('malformed imported plans cannot break the summarized context', () => {
  const h = harness();
  for (const plan of ['incorrect', [null], [{ text: { unexpected: true }, status: 'doing' }]]) {
    const session = { messages: messages(), summary: { upto: 10, text: 'Résumé valide.' }, plan };
    assert.equal(h.view(session)[0].content, '[Résumé de la conversation jusqu’ici, écrit pour économiser du contexte]\nRésumé valide.');
  }
});
