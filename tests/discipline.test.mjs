// A small model can loop on searches or burn every step without answering: the engine bounds both.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { Connections, searchWords } from '../src/connections.mjs';

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-discipline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  return { root, store, workspace };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id) => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const toolsOf = body => (body.tools || []).map(t => t.function.name);
const results = s => s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));

// The model answers `steps[i]` for its i-th request; `memory` records what the memory tool was asked.
function setup(t, steps, { memory = () => [{ id: 1, sujet: 's', texte: 'fait' }], maxSteps = null } = {}) {
  const seen = []; let i = 0; const asked = [];
  const complete = async body => { seen.push(structuredClone(body)); return steps[Math.min(i++, steps.length - 1)](seen.length); };
  const connections = { name: 'Ava', persona: () => 'Tu es Ava.', memory: (q, o) => { asked.push([q, o]); return memory(q, o); }, complete, status: async () => ({ router: { ok: true }, models: [] }) };
  return fixture(t).then(({ store, workspace }) => ({ seen, asked, store, h: new Harness({ store, workspace, connections, maxSteps }) }));
}

test('une même recherche refaite dans le tour n’est pas relancée', async t => {
  const { h, store, asked } = await setup(t, [n => call('search_memory', { query: 'stage' }, `a${n}`), n => call('search_memory', { query: 'stage' }, `a${n}`), () => content('Compris.')]);
  const s = store.create('chat'); const events = [];
  await h.run(s, { text: 'yo', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done'); assert.equal(asked.length, 1, 'the second identical lookup never reached the memory');
  assert.match(results(s)[1].already_done, /déjà fait/i);
  assert.ok(events.some(e => e.type === 'tool_end' && e.text === 'Déjà fait.'));
});

test('trois étapes de recherche de suite : le résultat rappelle d’arrêter de chercher', async t => {
  const queries = ['alpha', 'beta', 'gamma', 'delta'];
  const { h, store } = await setup(t, [...queries.map(q => n => call('search_memory', { query: q }, `c${n}`)), () => content('Voilà.')]);
  const s = store.create('chat');
  await h.run(s, { text: 'yo', model: 'm' });
  const r = results(s);
  assert.ok(Array.isArray(r[0]) && Array.isArray(r[1]), 'the first two come back as they are');
  assert.match(r[2].note, /3 étapes de suite/); assert.ok(Array.isArray(r[2].results), 'the facts are still there');
  assert.match(r[3].note, /4 étapes de suite/);
});

test('une étape sans recherche remet le compteur à zéro', async t => {
  const { h, store } = await setup(t, [n => call('search_memory', { query: 'a' }, `d${n}`), n => call('search_memory', { query: 'b' }, `d${n}`), n => call('read_tool_result', { id: 'x' }, `d${n}`),
    n => call('search_memory', { query: 'c' }, `d${n}`), () => content('Fin.')]);
  const s = store.create('chat'); await h.run(s, { text: 'yo', model: 'm' });
  assert.ok(results(s).filter((x, i) => i !== 2).every(x => Array.isArray(x) || !x.note), 'never three searches in a row');
});

test('dernière étape : plus d’outils, le tour finit par une réponse et pas par une erreur', async t => {
  const { h, store, seen } = await setup(t, [n => call('search_memory', { query: `q${n}` }, `e${n}`), n => call('search_memory', { query: `q${n}` }, `e${n}`), () => content('Je n’ai rien trouvé, tu peux me le redire ?')], { maxSteps: 3 });
  const s = store.create('chat'); const events = [];
  await h.run(s, { text: 'yo', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done'); assert.match(s.messages.at(-1).content, /rien trouvé/);
  assert.ok(toolsOf(seen[0]).includes('search_memory') && toolsOf(seen[1]).includes('search_memory'));
  assert.deepEqual(toolsOf(seen[2]), [], 'the last request offers no tool');
  assert.equal(seen[2].messages.at(-1).role, 'user'); assert.match(seen[2].messages.at(-1).content, /limite d’étapes/);
  assert.ok(events.some(e => e.type === 'notice' && /Dernière étape/.test(e.text)));
  assert.ok(!s.messages.some(m => /limite d’étapes/.test(String(m.content))), 'the reminder is not kept in the conversation');
});

test('un modèle qui appelle encore un outil à la dernière étape : erreur de limite, rien n’est exécuté', async t => {
  const { h, store, asked } = await setup(t, [n => call('search_memory', { query: `q${n}` }, `f${n}`)], { maxSteps: 2 });
  const s = store.create('chat'); await h.run(s, { text: 'yo', model: 'm' });
  assert.equal(s.status, 'error'); assert.match(s.events.at(-1).text, /2 étapes/); assert.equal(asked.length, 1);
});

test('« reprendre » en discussion demande de répondre, pas de relancer une tâche', async t => {
  const { h, store, seen } = await setup(t, [() => content('Ok'), () => content('Re-ok')]);
  const s = store.create('chat'); await h.run(s, { text: 'yo', model: 'm' }); await h.run(s, { text: '/resume', model: 'm' });
  assert.match(seen[1].messages.at(-1).content, /Réponds maintenant à mon dernier message/);
  assert.doesNotMatch(seen[1].messages.at(-1).content, /Reprends le travail/);
});

test('les règles interdisent de présenter une supposition comme un fait sur l’utilisateur', async t => {
  const { h, store, seen } = await setup(t, [() => content('Ok')]);
  await h.run(store.create('chat'), { text: 'yo', model: 'm' });
  assert.match(seen[0].messages[0].content, /sa version fait foi/); assert.match(seen[0].messages[0].content, /sans répéter inutilement/);
});

test('une demande à double lecture (faute de frappe) se demande, une demande répétée se relit autrement', async t => {
  const { h, store, seen } = await setup(t, [() => content('Ok'), () => content('Ok')]);
  await h.run(store.create('chat'), { text: 'yo', model: 'm' }); await h.run(store.create('work'), { text: 'yo', model: 'm' });
  for (const request of seen) {
    assert.match(request.messages[0].content, /plusieurs interprétations plausibles changent sensiblement l’action/);
    assert.match(request.messages[0].content, /réévalue ton interprétation et ajuste ton travail/);
  }
});

test('mémoire : les faits qui contiennent le plus de mots viennent en premier, les longs sont coupés, les mots creux ignorés', async t => {
  const { root } = await fixture(t); const dir = path.join(root, 'memoire-commune'); await fs.mkdir(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'memoire.db'));
  db.exec("CREATE TABLE fait(id INTEGER, rubrique TEXT, sujet TEXT, texte TEXT, source TEXT, maj INTEGER, statut TEXT)");
  const add = db.prepare('INSERT INTO fait VALUES(?,?,?,?,?,?,?)');
  add.run(1, 'profil', 'ordi', 'stage ' + 'x'.repeat(3000), 'moi', 900, 'actif');   // recent, matches one word, very long
  add.run(2, 'profil', 'travail', 'le stage chez Acme dure trois semaines', 'moi', 100, 'actif');       // old, matches two words
  add.run(3, 'profil', 'autre', 'rien à voir', 'moi', 950, 'actif');
  add.run(4, 'profil', 'ancien', 'stage Acme annulé', 'moi', 800, 'inactif');
  db.close();
  const c = new Connections({ router: 'http://127.0.0.1:9', memoryDb: path.join(dir, 'memoire.db') });
  const hits = c.memory('le stage Acme de');
  assert.deepEqual(hits.map(h => h.id), [2, 1], 'two words beat one, even when older; inactive and unrelated facts are left out');
  assert.equal(c.memory('stage', { limit: 1 }).length, 1);
  const cut = c.memory('stage Acme', { limit: 8, maxChars: 700 }).find(h => h.id === 1);
  assert.ok(cut.texte.length < 800 && /fait n° 1 coupé : 3006 caractères/.test(cut.texte));
  assert.equal(c.memory('stage').find(h => h.id === 1).texte.length, 3006, 'without maxChars the text is whole (the interface keeps its full view)');
  assert.deepEqual(searchWords('Le  stage stage de Acme !'), ['stage', 'acme']);
  assert.deepEqual(searchWords('de la'), ['de', 'la'], 'a query of filler words alone is still searched');
});

test('parité avec Home : addendum de persona, rappel collé à chaque message (modèle seulement) et échantillonnage du profil', async t => {
  const { root, store, workspace } = await fixture(t);
  await fs.writeFile(path.join(root, 'add.txt'), 'ADDENDUM-PROFIL'); await fs.writeFile(path.join(root, 'rap.txt'), 'RAPPEL-PROFIL');
  const real = new Connections({ router: 'http://127.0.0.1:9', addendumFile: path.join(root, 'add.txt'), reminderFile: path.join(root, 'rap.txt'), sampling: { min_p: 0.05, presence_penalty: 0, evil: 'x', 'bad key': 1 } });
  assert.match(real.persona(false), /ADDENDUM-PROFIL$/); assert.equal(real.reminder(), 'RAPPEL-PROFIL'); assert.deepEqual(real.sampling, { min_p: 0.05, presence_penalty: 0 });
  const seen = [];
  const connections = { name: 'Ava', persona: () => real.persona(false), reminder: () => real.reminder(), sampling: real.sampling, memory: () => [], status: async () => ({}),
    complete: async body => { seen.push(structuredClone(body)); return content('Ok'); } };
  const h = new Harness({ store, workspace, connections }); const s = store.create('chat');
  await h.run(s, { text: 'un', model: 'm' }); await h.run(s, { text: 'deux', model: 'm' });
  const users = seen[1].messages.filter(m => m.role === 'user').map(m => m.content);
  assert.deepEqual(users, ['un\n\nRAPPEL-PROFIL', 'deux\n\nRAPPEL-PROFIL']);
  assert.match(seen[0].messages[0].content, /ADDENDUM-PROFIL/); assert.equal(seen[0].min_p, 0.05);
  assert.deepEqual(s.messages.filter(m => m.role === 'user').map(m => m.content), ['un', 'deux'], 'the stored conversation stays clean');
  const w = store.create('work'); seen.length = 0; await h.run(w, { text: 'code', model: 'm' });
  assert.equal(seen[0].min_p, 0, 'work uses its own sampling, not the profile one'); assert.doesNotMatch(JSON.stringify(seen[0].messages.at(-1)), /RAPPEL/, 'work mode is left alone');
  // The profile may lay its own values over the work sampling, per kind of step (a low-bit model needs a min_p floor).
  const tuned = new Connections({ router: 'http://127.0.0.1:9', workSampling: { direct: { min_p: 0.1, presence_penalty: 0, evil: 'x' }, thinking: { min_p: 0.1 }, other: { min_p: 1 } } });
  assert.deepEqual(tuned.workSampling, { thinking: { min_p: 0.1 }, direct: { min_p: 0.1, presence_penalty: 0 } });
  const h2 = new Harness({ store, workspace, connections: { ...connections, workSampling: tuned.workSampling } });
  const w2 = store.create('work'); seen.length = 0; await h2.run(w2, { text: 'code', model: 'm' });
  assert.equal(seen[0].min_p, 0.1); assert.equal(seen[0].presence_penalty, 0); assert.equal(seen[0].temperature, 0.7, 'the rest of the work sampling stays');
});
