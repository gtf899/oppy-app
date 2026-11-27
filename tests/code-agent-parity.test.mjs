// 06/11 : « la meilleure agent pour traiter du code, que ce soit dans Discuter et dans Travailler : ça doit être la même chose ».
// The code agent of a conversation (Discuter) is the work one: same tools, same method, same sampling, same checks before concluding.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness, TOOL_SETS, asksForCode } from '../src/harness.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'parite-code-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data'));
  const workspace = new Workspace(path.join(root, 'workspace')); await workspace.initialize();
  return { store, workspace };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args) => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `c_${name}_${Math.random()}`, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
// Answers in order; the last one repeats. Every request body is kept.
function script(...answers) {
  const seen = []; let i = 0;
  return { seen, complete: async body => { seen.push(body); const next = answers[Math.min(i++, answers.length - 1)]; return next(); } };
}
const connections = complete => ({ persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [{ id: 'm' }] }),
  sampling: { temperature: 0.65, min_p: 0.15, presence_penalty: 0 }, workSampling: { direct: { min_p: 0.1, presence_penalty: 0 }, thinking: { min_p: 0.1, presence_penalty: 0.5 } } });

test('Discuter a tous les outils de code de Travailler', () => {
  const chat = new Set(TOOL_SETS.chat);
  const code = TOOL_SETS.work.filter(n => !['web_search', 'web_fetch', 'search_memory', 'read_tool_result', 'load_skill'].includes(n));
  assert.deepEqual(code.filter(n => !chat.has(n)), [], 'outils de code absents de la discussion');
});

test('la même méthode de code est donnée au modèle dans les deux modes', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(() => content('Voilà.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  await h.run(store.create('chat'), { text: 'Corrige le bug de main.py', model: 'm' });
  await h.run(store.create('work'), { text: 'Corrige le bug de main.py', model: 'm' });
  const [chatSystem, workSystem] = m.seen.map(b => b.messages[0].content);
  const method = workSystem.slice(workSystem.indexOf('Comprends la demande'), workSystem.indexOf('Ne répète pas une action'));
  assert.ok(method.length > 500, 'méthode du mode Travail trouvée');
  assert.ok(chatSystem.includes(method), 'la discussion reçoit la méthode mot pour mot');
  for (const name of ['update_plan', 'ask_user', 'inspect_project', 'delegate_task'])
    assert.ok(m.seen[0].tools.some(x => x.function.name === name), `${name} offert en discussion`);
  assert.match(chatSystem, /developpeur-expert/, 'le skill de méthode est proposé en discussion aussi');
  assert.match(chatSystem, /sous-dossier/, 'le bac à sable garde un sous-dossier par travail');
});

test('une demande de code en discussion prend l’échantillonnage du travail, une conversation garde le sien', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(() => content('Réponse.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  await h.run(store.create('chat'), { text: 'Salut, ça va ?', model: 'm' });
  await h.run(store.create('chat'), { text: 'Écris-moi un script Python qui trie mes photos', model: 'm' });
  await h.run(store.create('work'), { text: 'Écris-moi un script Python qui trie mes photos', model: 'm' });
  const [talk, chatCode, workCode] = m.seen;
  assert.equal(talk.temperature, 0.65); assert.equal(talk.min_p, 0.15); assert.equal(talk.max_tokens, 4096);
  for (const key of ['temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty', 'max_tokens']) assert.equal(chatCode[key], workCode[key], key);
});

test('une discussion passe en mode code dès son premier outil de code', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(() => call('list_files', { path: '.' }), () => content('Il y a ça.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  await h.run(store.create('chat'), { text: 'Tu peux regarder ce qu’il y a chez toi ?', model: 'm' });
  assert.equal(m.seen[0].temperature, 0.65);
  assert.equal(m.seen[1].temperature, 0.7); assert.equal(m.seen[1].top_k, 20); assert.equal(m.seen[1].max_tokens, 8192);
});

test('en discussion aussi, un code écrit sans contrôle est renvoyé à la vérification', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(() => call('write_file', { path: 'tri/main.py', content: 'print(1)\n' }), () => content('C’est fait, ça marche.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('chat'); const events = [];
  await h.run(s, { text: 'Écris un script Python', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done');
  assert.ok(m.seen[2].messages.some(x => /Vérification incomplète/.test(String(x.content))), 'rappel de vérification envoyé');
  assert.equal(s.verification?.status, 'unverified');
  assert.ok(events.some(e => e.type === 'notice' && /sans avoir testé/.test(e.text)));
});

test('un contrôle réussi en discussion vaut vérification', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(() => call('write_file', { path: 'tri/main.py', content: 'print(1)\n' }),
    () => call('run_command', { command: 'Set-Location .\\tri; python main.py' }), () => content('Testé : il affiche 1.'));
  const system = { runCommand: async () => ({ output: '1\n', exit_code: 0 }) };
  const h = new Harness({ store, workspace, connections: connections(m.complete), system, prefs: () => ({ permission: 'auto' }) });
  const s = store.create('chat');
  await h.run(s, { text: 'Écris un script Python', model: 'm' });
  assert.equal(s.status, 'done');
  assert.ok(!m.seen.some(b => b.messages.some(x => /Vérification incomplète/.test(String(x.content)))), 'pas de rappel');
  assert.equal(s.verification?.status, 'verified');
});

test('une conversation ordinaire ne laisse ni bilan de vérification ni avertissement', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(() => content('J’ai écrit un petit poème pour toi.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('chat'); const events = [];
  await h.run(s, { text: 'Tu m’écris un poème ?', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.verification, null);
  assert.ok(!events.some(e => e.type === 'notice'));
});

test('reconnaître une demande de code sans prendre une conversation pour du code', () => {
  for (const text of ['corrige le bug dans main.py', 'fais moi un script python', 'mon C++ plante', 'Traceback (most recent call last)', 'regarde index.html', 'écris un jeu en Godot'])
    assert.ok(asksForCode(text), text);
  for (const text of ['Salut ma belle', 'tu as vu la vue ?', 'On regarde un film ce soir ?', 'Tu fais quoi ce week-end ?', 'Raconte-moi ta journée'])
    assert.ok(!asksForCode(text), text);
});
