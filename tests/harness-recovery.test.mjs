import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness, compact } from '../src/harness.mjs';
import { annotateCoverage } from '../src/result-coverage.mjs';

const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n');
const answer = (text, finish = 'stop') => stream([{ choices: [{ delta: { content: text }, finish_reason: finish }] }]);
const calls = (...list) => stream([{ choices: [{ delta: { tool_calls: list.map(([name, args], index) => ({ index, id: `c${index}`, function: { name, arguments: JSON.stringify(args) } })) }, finish_reason: 'tool_calls' }] }]);
async function fixture(t, script, options = {}) {
  const root = await fs.mkdtemp(path.resolve('output/tests/harness-recovery-'));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const seen = [], events = [];
  const h = new Harness({ store, workspace, maxSteps: 30, connections: { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [],
    complete: async body => { seen.push(structuredClone(body)); return script(body, seen.length); } }, ...options });
  t.after(async () => { h.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  const session = store.create('work'); session.permission = 'auto';
  return { h, session, seen, events, run: (extra = {}) => h.run(session, { text: 'Examine le projet et réponds.', model: 'test', ...extra }, (type, data) => events.push({ type, ...data })) };
}
await fs.mkdir(path.resolve('output/tests'), { recursive: true });

test('une réponse longue reprend automatiquement sans refaire les outils déjà exécutés', async t => {
  const f = await fixture(t, (_, i) => i === 1 ? calls(['list_files', { path: '.' }]) : i === 2 ? answer('Première partie.', 'length') : answer('Suite et fin.'));
  let executed = 0; f.h.execute = async () => { executed++; return { files: [] }; };
  await f.run();
  assert.equal(f.session.status, 'done'); assert.equal(executed, 1);
  assert.ok(f.seen[2].messages.some(m => m.role === 'assistant' && m.content === 'Première partie.'));
  assert.match(f.seen[2].messages.at(-1).content, /continu|suite/i);
  assert.equal(f.session.messages.at(-1).content, 'Suite et fin.');
});

test('un appel d’outil tronqué n’est jamais exécuté ; le modèle peut le reformuler', async t => {
  const f = await fixture(t, (_, i) => i === 1 ? stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'broken', function: { name: 'run_command', arguments: '{"command":"' } }] }, finish_reason: 'length' }] }])
    : i === 2 ? calls(['list_files', { path: '.' }]) : answer('Fini.'));
  const executed = []; f.h.execute = async (_, c) => { executed.push(c.function.name); return { files: [] }; };
  await f.run();
  assert.equal(f.session.status, 'done'); assert.deepEqual(executed, ['list_files']);
  assert.match(f.seen[1].messages.at(-1).content, /aucune action/i);
  assert.ok(!JSON.stringify(f.session.messages).includes('broken'));
});

test('une coupure réseau au milieu du flux ne rejoue pas l’action du tour précédent', async t => {
  const f = await fixture(t, (_, i) => i === 1 ? calls(['run_command', { command: 'echo observe' }]) : i === 2
    ? new Response(new ReadableStream({ start(c) { c.error(new TypeError('fetch failed')); } })) : answer('Résultat retrouvé.'));
  let executed = 0; f.h.execute = async () => { executed++; return { output: 'observe', exit_code: 0 }; };
  await f.run();
  assert.equal(f.session.status, 'done'); assert.equal(executed, 1);
  assert.equal(f.session.messages.at(-1).content, 'Résultat retrouvé.');
});

test('une réponse vide est réparée une fois ; les réponses toujours vides restent bornées', async t => {
  const f = await fixture(t, (_, i) => answer(i === 1 ? '' : 'Je suis là.'));
  await f.run(); assert.equal(f.session.status, 'done'); assert.equal(f.seen.length, 2);
  const empty = await fixture(t, () => answer(''));
  await empty.run(); assert.equal(empty.session.status, 'error'); assert.ok(empty.seen.length <= 3);
});

test('les cycles alternant deux outils identiques sont interrompus sans attente infinie', async t => {
  const f = await fixture(t, (body, i) => !body.tools ? answer('Je ne progresse plus.') : calls([i % 2 ? 'list_files' : 'inspect_project', { path: '.' }]));
  f.h.execute = async () => ({ files: ['index.js'] });
  await f.run();
  assert.equal(f.session.status, 'done'); assert.ok(f.seen.length < 15);
  assert.ok(f.events.some(e => e.type === 'notice' && /cycle|altern/i.test(e.text)));
});

test('les arguments identiques avec des clés réordonnées ne contournent pas la protection', async t => {
  const f = await fixture(t, (body, i) => !body.tools ? answer('Je conclus.') : calls(['read_file', i % 2 ? { path: 'x.js', start: 1 } : { start: 1, path: 'x.js' }]));
  let executed = 0; f.h.execute = async () => { executed++; return { path: 'x.js', content: 'x' }; };
  await f.run();
  assert.equal(f.session.status, 'done'); assert.ok(executed <= 2);
});

test('la compression préserve la preuve d’une action et ne demande jamais de la rejouer', () => {
  const result = { saved: true, path: 'src/x.js', revision: 'r1', result_id: 'result-1', output: 'x'.repeat(8000) };
  const r = compact([{ role: 'system', content: 'Règles' }, { role: 'tool', tool_call_id: 'action-1', content: JSON.stringify(result) }, { role: 'user', content: 'Continue.' }], 3000, 1);
  const reduced = JSON.parse(r.messages[1].content);
  assert.equal(r.fits, true); assert.equal(reduced.saved, true); assert.equal(reduced.path, 'src/x.js');
  assert.equal(reduced.result_id, 'result-1'); assert.doesNotMatch(reduced.note, /Relance l’outil/);
});

test('une petite fenêtre limite la sortie et réduit les gros résultats récents sans perdre la demande', async t => {
  const f = await fixture(t, (_, i) => i === 1 ? calls(['list_files', { path: '.' }]) : answer('Résultat lu.'));
  f.h.execute = async () => ({ content: 'x'.repeat(15_000) });
  await f.run({ window: 8192 });
  assert.equal(f.session.status, 'done', JSON.stringify(f.events.filter(e => e.type === 'error')));
  assert.ok(f.seen.every(b => b.max_tokens <= 8192 / 3));
  assert.ok(f.seen[1].messages.some(m => m.role === 'user' && /Examine le projet/.test(m.content)));
});

test('un refus pour contexte trop long est repris avec un budget réduit', async t => {
  const f = await fixture(t, (_, i) => i === 1 ? new Response('maximum context length exceeded', { status: 400 }) : answer('Repris.'));
  await f.run({ window: 32768 });
  assert.equal(f.session.status, 'done'); assert.equal(f.seen.length, 2);
  assert.ok(f.seen[1].max_tokens < f.seen[0].max_tokens);
});

test('les reprises de flux se réarment après une étape réussie, jamais après une coupure seule', async t => {
  const f = await fixture(t, (_, i) => [1, 3, 5].includes(i) ? stream([{ choices: [{ delta: {} }] }]) : i < 6 ? calls(['read_file', { path: `f${i}` }]) : answer('Repris trois fois.'));
  let executed = 0; f.h.execute = async () => { executed++; return { content: 'lu' }; };
  await f.run(); assert.equal(f.session.status, 'done'); assert.equal(executed, 2); assert.equal(f.seen.length, 6);
});

test('des appels toujours trop longs et des continuations infinies sont bornés', async t => {
  const long = await fixture(t, () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'write_file', arguments: '{' } }] }, finish_reason: 'length' }] }]));
  let executed = 0; long.h.execute = async () => { executed++; return {}; };
  await long.run(); assert.equal(long.session.status, 'error'); assert.equal(long.seen.length, 3); assert.equal(executed, 0);
  const content = await fixture(t, () => answer('Un fragment.', 'length'));
  await content.run(); assert.equal(content.session.status, 'error'); assert.equal(content.seen.length, 4);
});

test('une recherche limitée reste partielle jusque dans la dernière page de sa sortie conservée', async t => {
  const f = await fixture(t, () => answer('Fini.'));
  f.h.dataDir = path.join(f.h.workspace.root, 'retained');
  const source = annotateCoverage('search_text', { matches: Array.from({ length: 200 }, (_, i) => ({ line: i + 1, text: 'x'.repeat(200) })), truncated: true });
  const envelope = JSON.parse(await f.h.resultContent(f.session, source));
  assert.equal(envelope.source_incomplete, true); assert.equal(envelope.retained, true);
  assert.match(envelope.source_note, /source est partielle/);
  const last = await f.h.readResult(f.session, { id: envelope.result_id, offset: envelope.characters - 100, limit: 1000 });
  assert.equal(last.next, null); assert.equal(last.source_incomplete, true);
  assert.match(last.source_note, /ne rend pas la source exhaustive/);
});

test('un agrégat sur une recherche partielle est renvoyé vers la source avant de conclure', async t => {
  const f = await fixture(t, (_, i) => i === 1 ? calls(['search_text', { query: 'duration' }]) : i === 2 ? answer('Le maximum est 42.') : i === 3 ? calls(['run_command', { command: 'node analyse.mjs' }]) : answer('Le maximum réel est 9341.'));
  f.h.execute = async (_, c) => c.function.name === 'search_text' ? { matches: [{ path: 'access.log', line: 1, text: '42' }], truncated: true } : { exit_code: 0, output: '9341' };
  await f.run({ text: 'Quelle est la durée maximum dans access.log ?' });
  assert.equal(f.session.status, 'done'); assert.equal(f.seen.length, 4);
  assert.match(f.seen[2].messages.at(-1).content, /ne rend pas la source exhaustive/);
  assert.equal(f.session.messages.at(-1).content, 'Le maximum réel est 9341.');
});

test('une lecture de lignes partielles est signalée, une source entière ne provoque pas de rappel', async t => {
  assert.equal(annotateCoverage('read_file', { content: 'fin', from: 8, to: 10, lines: 10 }).source_incomplete, true);
  assert.equal(annotateCoverage('read_file', { content: 'tout', from: 1, to: 10, lines: 10 }).source_incomplete, undefined);
  const f = await fixture(t, (_, i) => i === 1 ? calls(['search_text', { query: 'duration' }]) : answer('Le maximum est 42.'));
  f.h.execute = async () => ({ matches: [{ text: '42' }], truncated: false });
  await f.run({ text: 'Quelle est la durée maximum ?' });
  assert.equal(f.seen.length, 2); assert.equal(f.session.status, 'done');
});
