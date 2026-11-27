import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseSSE, ToolCalls, resultJSON, boundedResult } from '../src/protocol.mjs';
import { validateTool } from '../src/tool-guard.mjs';
import { completeWithRetry, retryDelay } from '../src/resilience.mjs';
import { Harness, TOOLS } from '../src/harness.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { cleanTitle } from '../src/summaries.mjs';
import { createVad } from '../public/voice.js';

let number = 0;
function improvement(title, fn) { test(`H${String(++number).padStart(3, '0')}: ${title}`, fn); }
const defs = Object.fromEntries(TOOLS.map(t => [t.function.name, t]));
const validate = (name, args) => validateTool(name, args, defs[name]);
const parse = async (text, opts) => { const out = []; for await (const event of parseSSE(new Response(text).body, opts)) out.push(event); return out; };
const rejects = [
  ['Lecture : chemin numérique refusé', 'read_file', { path: 12 }],
  ['Lecture : première ligne entière obligatoire', 'read_file', { path: 'x', start: 1.5 }],
  ['Lecture : dernière ligne entière obligatoire', 'read_file', { path: 'x', end: 2.5 }],
  ['Lecture : première ligne positive obligatoire', 'read_file', { path: 'x', start: 0 }],
  ['Lecture : dernière ligne positive obligatoire', 'read_file', { path: 'x', end: -1 }],
  ['Lecture : plage inversée signalée', 'read_file', { path: 'x', start: 3, end: 2 }],
  ['Lecture : bornes excessives refusées', 'read_file', { path: 'x', end: 10_000_001 }],
  ['Lecture : ligne sous forme de texte refusée', 'read_file', { path: 'x', start: '3' }],
  ['Lecture : chemin vide signalé', 'read_file', { path: ' ' }],
  ['Lecture : chemin trop long signalé', 'read_file', { path: 'x'.repeat(4097) }],
  ['Liste : champs inconnus signalés', 'list_files', { recursive: true }],
  ['Liste : chemin booléen refusé', 'list_files', { path: true }],
  ['Recherche de fichiers : motif requis', 'find_files', {}],
  ['Recherche de fichiers : motif vide signalé', 'find_files', { pattern: ' ' }],
  ['Recherche de fichiers : motif excessif refusé', 'find_files', { pattern: '*'.repeat(1001) }],
  ['Recherche de fichiers : motif objet refusé', 'find_files', { pattern: {} }],
  ['Recherche texte : requête vide signalée', 'search_text', { query: ' ' }],
  ['Recherche texte : requête excessive refusée', 'search_text', { query: 'x'.repeat(4001) }],
  ['Recherche texte : option regex strictement booléenne', 'search_text', { query: 'x', regex: 'false' }],
  ['Recherche texte : filtre glob strictement textuel', 'search_text', { query: 'x', glob: [] }],
  ['Recherche texte : filtre glob borné', 'search_text', { query: 'x', glob: '*'.repeat(1001) }],
  ['Écriture : contenu requis avant accès disque', 'write_file', { path: 'x' }],
  ['Écriture : champs superflus refusés', 'write_file', { path: 'x', content: 'ok', append: true }],
  ['Écriture : contenu excessif refusé avant outil', 'write_file', { path: 'x', content: 'x'.repeat(400_001) }],
  ['Écriture : contenu objet refusé avant hook', 'write_file', { path: 'x', content: {} }],
  ['Édition : ancien passage requis avant hook', 'edit_file', { path: 'x', new_text: 'y' }],
  ['Édition : ancien passage vide refusé avant hook', 'edit_file', { path: 'x', old_text: '', new_text: 'y' }],
  ['Édition : option all strictement booléenne', 'edit_file', { path: 'x', old_text: 'x', new_text: 'y', all: 'true' }],
  ['Édition : nouveau passage requis avant hook', 'edit_file', { path: 'x', old_text: 'x' }],
  ['Édition : ancien passage excessif refusé', 'edit_file', { path: 'x', old_text: 'x'.repeat(400_001), new_text: '' }],
  ['Édition : remplacement identique signalé avant hook', 'edit_file', { path: 'x', old_text: 'x', new_text: 'x' }],
  ['Commande : délai textuel refusé', 'run_command', { command: 'echo x', timeout_s: '60' }],
  ['Commande : délai fractionnaire refusé', 'run_command', { command: 'echo x', timeout_s: 5.5 }],
  ['Commande : délai trop court explicite', 'run_command', { command: 'echo x', timeout_s: 1 }],
  ['Commande : délai trop long explicite', 'run_command', { command: 'echo x', timeout_s: 601 }],
  ['Commande : longueur bornée avant approbation', 'run_command', { command: 'x'.repeat(24_001) }],
  ['Commande : caractère NUL refusé', 'run_command', { command: 'echo\0x' }],
  ['Fond : commande excessive refusée', 'start_background', { command: 'x'.repeat(24_001) }],
  ['Fond : identifiant de lecture textuel obligatoire', 'read_background', { id: 1 }],
  ['Fond : identifiant d’arrêt vide refusé', 'stop_background', { id: ' ' }],
  ['Fond : identifiant excessif refusé', 'read_background', { id: 'x'.repeat(201) }],
  ['Web : recherche vide signalée avant réseau', 'web_search', { query: ' ' }],
  ['Web : recherche excessive refusée', 'web_search', { query: 'x'.repeat(4001) }],
  ['Web : adresse non textuelle refusée avant hook', 'web_fetch', { url: 1 }],
  ['Web : adresse excessive refusée avant hook', 'web_fetch', { url: 'https://example.org/' + 'x'.repeat(8193) }],
  ['Mémoire : requête non textuelle refusée', 'search_memory', { query: {} }],
  ['Mémoire : requête excessive bornée', 'search_memory', { query: 'x'.repeat(4001) }],
  ['Skills : nom non textuel refusé', 'load_skill', { name: [] }],
  ['Skills : nom excessif refusé', 'load_skill', { name: 'x'.repeat(201) }],
  ['Skills : chemin annexe non textuel refusé', 'load_skill', { name: 'x', file: 4 }],
  ['Skills : chemin annexe excessif refusé', 'load_skill', { name: 'x', file: 'x'.repeat(4097) }],
  ['Sous-agent : tâche objet refusée sans coercition', 'delegate_task', { task: {} }],
  ['Sous-agent : caractère NUL refusé', 'delegate_task', { task: 'x\0y' }],
  ['Plan : liste vide signalée', 'update_plan', { items: [] }],
  ['Plan : étapes excédentaires signalées sans perte silencieuse', 'update_plan', { items: Array.from({ length: 31 }, (_, i) => ({ text: `${i}`, status: 'todo' })) }],
  ['Plan : étape non objet signalée', 'update_plan', { items: ['x'] }],
  ['Plan : texte blanc refusé', 'update_plan', { items: [{ text: ' ', status: 'todo' }] }],
  ['Plan : intitulé excessif signalé sans troncature', 'update_plan', { items: [{ text: 'x'.repeat(201), status: 'todo' }] }],
  ['Plan : statut inconnu signalé sans réécriture', 'update_plan', { items: [{ text: 'x', status: 'pending' }] }],
  ['Plan : une seule étape active imposée', 'update_plan', { items: [{ text: 'x', status: 'doing' }, { text: 'y', status: 'doing' }] }],
  ['Plan : doublons d’étapes signalés', 'update_plan', { items: [{ text: 'x', status: 'todo' }, { text: ' x ', status: 'done' }] }],
  ['Plan : champs d’étape inconnus signalés', 'update_plan', { items: [{ text: 'x', status: 'todo', execute: true }] }],
  ['Arguments : clé __proto__ interdite', 'list_files', JSON.parse('{"__proto__":{}}')],
  ['Arguments : clé constructor interdite', 'list_files', { constructor: {} }],
  ['Arguments : clé prototype interdite', 'list_files', { prototype: {} }],
  ['Arguments : objets à prototype personnalisé refusés', 'list_files', Object.create({ path: 'x' })],
];
for (const [title, name, args] of rejects) improvement(title, () => assert.throws(() => validate(name, args)));

improvement('SSE : fins de ligne CR seules acceptées', async () => assert.deepEqual(await parse('data: {"x":1}\r\r'), [{ x: 1 }]));
improvement('SSE : fins de ligne mixtes acceptées', async () => assert.deepEqual(await parse('data: {"x":1}\r\rdata: {"x":2}\n\n'), [{ x: 1 }, { x: 2 }]));
improvement('SSE : dernier événement multiligne sans séparateur final', async () => assert.deepEqual(await parse('data: {\ndata: "x":1}'), [{ x: 1 }]));
improvement('SSE : champs de métadonnées dans le dernier événement', async () => assert.deepEqual(await parse('id: 7\ndata: {"x":1}\nevent: message'), [{ x: 1 }]));
improvement('SSE : JSON malformé reçoit un diagnostic précis', async () => assert.rejects(parse('data: broken\n\n'), /JSON du modèle invalide/));
improvement('SSE : événements null refusés à la frontière', async () => assert.rejects(parse('data: null\n\n'), /objet JSON/));
improvement('SSE : événements tableau refusés à la frontière', async () => assert.rejects(parse('data: []\n\n'), /objet JSON/));
improvement('SSE : événements primitifs refusés à la frontière', async () => assert.rejects(parse('data: 4\n\n'), /objet JSON/));
improvement('SSE : lignes démesurées bornées', async () => assert.rejects(parse('data: ' + 'x'.repeat(30), { maxFrame: 20 }), /volumineuse/));
improvement('SSE : cumul des lignes d’un événement borné', async () => assert.rejects(parse('data: 1234567890\ndata: 1234567890\ndata: 1234567890\n\n', { maxFrame: 20 }), /volumineux/));
improvement('SSE : encodage UTF-8 invalide signalé', async () => assert.rejects(parse(new Uint8Array([0xff, 10, 10])), /encoded data|encoding/i));
improvement('SSE : flux absent reçoit un diagnostic lisible', async () => { await assert.rejects(async () => { for await (const _ of parseSSE(null)) {} }, /absent/); });
improvement('SSE : annulation vérifiée même à la fin du flux', async () => assert.rejects(parse('', { signal: AbortSignal.abort(new Error('stop')) }), /stop/));

const collect = fragment => { const calls = new ToolCalls(); calls.add([fragment]); return calls; };
const badFragments = [
  ['index négatif', { index: -1 }], ['index fractionnaire', { index: 0.5 }], ['index textuel', { index: '0' }],
  ['index dépassant le budget', { index: 12 }], ['type non fonction', { type: 'custom' }],
  ['identifiant non textuel', { id: 4 }], ['identifiant vide', { id: '' }], ['identifiant excessif', { id: 'x'.repeat(201) }],
  ['fonction nulle', { function: null }], ['fonction tableau', { function: [] }],
  ['nom non textuel', { function: { name: 1 } }], ['arguments non textuels', { function: { arguments: {} } }],
  ['nom excessif', { function: { name: 'x'.repeat(201) } }], ['arguments excessifs', { function: { arguments: 'x'.repeat(500_001) } }],
];
for (const [title, fragment] of badFragments) improvement(`Flux outils : ${title} refusé`, () => assert.throws(() => collect(fragment)));
improvement('Flux outils : identifiant immuable entre fragments', () => { const c = collect({ id: 'a' }); assert.throws(() => c.add([{ id: 'b' }])); });
improvement('Flux outils : identifiants dupliqués refusés', () => { const c = collect({ id: 'a', function: { name: 'read_file' } }); c.add([{ index: 1, id: 'a', function: { name: 'read_file' } }]); assert.throws(() => c.values()); });
improvement('Flux outils : nom absent signalé avant exécution', () => assert.throws(() => collect({}).values()));
improvement('Flux outils : nom contenant des espaces refusé', () => assert.throws(() => collect({ function: { name: 'read file' } }).values()));
improvement('Flux outils : ordre des index restauré', () => { const c = collect({ index: 1, function: { name: 'second' } }); c.add([{ index: 0, function: { name: 'first' } }]); assert.deepEqual(c.values().map(c => c.function.name), ['first', 'second']); });
improvement('Flux outils : liste de fragments non tableau signalée', () => assert.throws(() => new ToolCalls().add({})));
improvement('Flux outils : fragment nul signalé', () => assert.throws(() => collect(null)));

for (const status of [408, 429, 500, 502, 503, 504]) improvement(`Réseau : reprise automatique HTTP ${status}`, async () => {
  let count = 0; const response = await completeWithRetry(async () => new Response('', { status: ++count === 1 ? status : 200 }), {}, undefined, { sleep: async () => {} });
  assert.equal(response.status, 200); assert.equal(count, 2);
});
improvement('Réseau : reprise après rupture de connexion', async () => { let count = 0; await completeWithRetry(async () => { if (!count++) throw new TypeError('fetch failed'); return new Response(''); }, {}, undefined, { sleep: async () => {} }); assert.equal(count, 2); });
improvement('Réseau : budget de tentatives limité', async () => { let count = 0; const response = await completeWithRetry(async () => { count++; return new Response('', { status: 503 }); }, {}, undefined, { sleep: async () => {} }); assert.equal(count, 3); assert.equal(response.status, 503); });
improvement('Réseau : Retry-After en secondes respecté', () => assert.equal(retryDelay(new Response('', { headers: { 'retry-after': '2' } }), 0), 2000));
improvement('Réseau : Retry-After en date respecté', () => assert.equal(retryDelay(new Response('', { headers: { 'retry-after': 'Fri, 16 Oct 2026 12:00:02 GMT' } }), 0, Date.parse('2026-10-16T12:00:00Z')), 2000));
improvement('Réseau : délai fournisseur plafonné', () => assert.equal(retryDelay(new Response('', { headers: { 'retry-after': '99999' } }), 0), 10_000));
improvement('Réseau : attente exponentielle entre essais', () => assert.equal(retryDelay(null, 1), 1000));
improvement('Réseau : arrêt pendant la temporisation', async () => {
  const c = new AbortController(); let count = 0;
  await assert.rejects(completeWithRetry(async () => { count++; return new Response('', { status: 503 }); }, {}, c.signal,
    { onRetry: () => c.abort(new Error('arrêt')) }), /abort/i); assert.equal(count, 1);
});
improvement('Réseau : progression des reprises observable', async () => {
  const events = []; await completeWithRetry(async () => new Response('', { status: 503 }), {}, undefined, { sleep: async () => {}, onRetry: e => events.push(e) });
  assert.deepEqual(events.map(e => e.attempt), [1, 2]); assert.equal(events[0].status, 503);
});
improvement('Réseau : corps des réponses abandonnées libéré', async () => {
  let canceled = 0, count = 0;
  await completeWithRetry(async () => ++count === 1 ? { status: 503, body: { cancel: async () => { canceled++; } } } : new Response(''), {}, undefined, { sleep: async () => {} });
  assert.equal(canceled, 1);
});

improvement('Résultats : undefined devient un JSON valide', () => assert.equal(resultJSON(undefined), 'null'));
improvement('Résultats : BigInt conservé sous forme décimale', () => assert.deepEqual(JSON.parse(resultJSON({ n: 123n })), { n: '123' }));
improvement('Résultats : références circulaires signalées', () => { const a = {}; a.self = a; assert.match(resultJSON(a), /circulaire/); });
improvement('Résultats : profondeur excessive bornée', () => { let a = {}; for (let i = 0; i < 40; i++) a = { a }; assert.match(resultJSON(a), /profondeur/); });
improvement('Résultats : méthodes toJSON externes ignorées', () => { let ran = false; resultJSON({ toJSON() { ran = true; } }); assert.equal(ran, false); });
improvement('Résultats : troncature sous enveloppe JSON valide', () => { const r = JSON.parse(boundedResult({ text: 'x'.repeat(20_000) })); assert.equal(r.truncated, true); assert.equal(r.characters, 20_011); });
improvement('Résultats : budget respecté après échappement JSON', () => { const text = boundedResult('\0'.repeat(30_000)); assert.ok(text.length <= 16_000); assert.equal(JSON.parse(text).truncated, true); });
improvement('Résultats : métadonnées de récupération conservées', () => assert.equal(JSON.parse(boundedResult('x'.repeat(20_000), 16_000, { result_id: 'a' })).result_id, 'a'));

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'hardening-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dataDir = path.join(root, 'data'); const store = new Store(dataDir);
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const connections = { persona: () => 'Assistant.', complete: async () => { throw new Error('Appel non prévu.'); } };
  const h = new Harness({ store, workspace, dataDir, connections });
  return { root, dataDir, store, workspace, h, connections };
}
improvement('Résultats : conservation intégrale sur disque', async t => {
  const { h, store } = await fixture(t); const session = store.create('work'); const data = { text: 'été'.repeat(10_000) };
  const result = JSON.parse(await h.resultContent(session, data)); const page = await h.readResult(session, { id: result.result_id, limit: 12_000 });
  assert.equal(result.retained, true); assert.equal(page.total, resultJSON(data).length); assert.ok(page.content.startsWith('{"text":'));
});
improvement('Résultats : pagination jusqu’au dernier caractère', async t => {
  const { h, store } = await fixture(t); const s = store.create(); const data = 'abc'.repeat(12_000);
  const r = JSON.parse(await h.resultContent(s, data)); let offset = 0, full = '';
  do { const page = await h.readResult(s, { id: r.result_id, offset, limit: 777 }); full += page.content; offset = page.next; } while (offset !== null);
  assert.equal(full, resultJSON(data));
});
improvement('Résultats : isolation entre conversations', async t => {
  const { h, store } = await fixture(t); const s = store.create(); const other = store.create();
  const r = JSON.parse(await h.resultContent(s, 'x'.repeat(20_000)));
  await assert.rejects(h.readResult(other, { id: r.result_id }));
});
improvement('Résultats : traversée de répertoire interdite', async t => { const { h, store } = await fixture(t); await assert.rejects(h.readResult(store.create(), { id: '../atelier' })); });
improvement('Résultats : offset négatif signalé', async t => { const { h, store } = await fixture(t); await assert.rejects(h.readResult(store.create(), { id: 'a', offset: -1 })); });
improvement('Résultats : taille de page maximale imposée', async t => { const { h, store } = await fixture(t); await assert.rejects(h.readResult(store.create(), { id: 'a', limit: 12_001 })); });
improvement('Résultats : récupération après redémarrage', async t => {
  const { h, store, dataDir, workspace, connections } = await fixture(t); const s = store.create();
  const r = JSON.parse(await h.resultContent(s, 'x'.repeat(20_000))); const restarted = new Harness({ store, dataDir, workspace, connections });
  assert.equal((await restarted.readResult(s, { id: r.result_id })).total, 20_002);
});
improvement('Résultats : repli explicite sans stockage', async t => {
  const { h, store } = await fixture(t); h.dataDir = null;
  const r = JSON.parse(await h.resultContent(store.create(), 'x'.repeat(20_000))); assert.equal(r.retained, false); assert.equal(r.result_id, undefined);
});
improvement('Résultats : stockage individuel borné à 10 Mio', async t => {
  const { h, store } = await fixture(t); const r = JSON.parse(await h.resultContent(store.create(), 'x'.repeat(10 * 1024 * 1024 + 1))); assert.equal(r.retained, false);
});
improvement('Résultats : pagination des caractères de contrôle sans retroncature', async t => {
  const { h, store } = await fixture(t); const s = store.create(); const r = JSON.parse(await h.resultContent(s, '\0'.repeat(10_000)));
  const page = await h.readResult(s, { id: r.result_id, limit: 12_000 }); assert.ok(resultJSON(page).length < 16_000); assert.ok(page.next > 0);
});

const response = (delta, finish = 'stop') => new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
improvement('Boucle : appel tronqué non exécuté malgré JSON valide', async t => {
  const { h, store, workspace, connections } = await fixture(t);
  connections.complete = async () => response({ tool_calls: [{ function: { name: 'write_file', arguments: '{"path":"x","content":"bad"}' } }] }, 'length');
  const s = store.create('work'); await h.run(s, { text: 'Écris', model: 'm' });
  assert.equal(s.status, 'error'); await assert.rejects(workspace.read('x')); assert.equal(h.active.size, 0);
});
improvement('Boucle : fin content_filter signalée comme erreur', async t => {
  const { h, store, connections } = await fixture(t); connections.complete = async () => response({ content: 'partiel' }, 'content_filter');
  const s = store.create(); await h.run(s, { text: 'Bonjour', model: 'm' }); assert.equal(s.status, 'error'); assert.equal(s.messages.at(-1).interrupted, true);
});
improvement('Boucle : fin tool_calls sans appel signalée comme erreur', async t => {
  const { h, store, connections } = await fixture(t); connections.complete = async () => response({ content: 'partiel' }, 'tool_calls');
  const s = store.create(); await h.run(s, { text: 'Bonjour', model: 'm' }); assert.equal(s.status, 'error');
});
improvement('Boucle : résumé tronqué ne remplace pas la mémoire', async t => {
  const { h, connections } = await fixture(t); connections.complete = async () => response({ content: 'résumé partiel' }, 'length');
  await assert.rejects(h.streamStep({ model: 'm', messages: [] }), /non exploitable/);
});
improvement('Boucle : close annule les requêtes actives', async t => {
  const { h, store, connections } = await fixture(t); let started;
  const ready = new Promise(resolve => { started = resolve; });
  connections.complete = async (_, signal) => { started(); return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); };
  const s = store.create(); const running = h.run(s, { text: 'Attends', model: 'm' }); await ready; h.close(); await running;
  assert.equal(s.status, 'interrupted'); assert.equal(h.active.size, 0);
});
improvement('Boucle : annulation vérifiée avant exécution directe', async t => {
  const { h, store, workspace } = await fixture(t);
  await assert.rejects(h.execute(store.create('work'), { function: { name: 'write_file' } }, { path: 'x', content: 'x' }, { ws: workspace, signal: AbortSignal.abort(new Error('stop')), emit() {} }), /stop/);
  await assert.rejects(workspace.read('x'));
});
improvement('Boucle : arguments invalides ne déclenchent pas PreToolUse', async t => {
  const { h, store, connections } = await fixture(t); let called = 0, step = 0;
  h.hooks = { has: event => event === 'PreToolUse', run: async () => { called++; return {}; } };
  connections.complete = async () => step++ ? response({ content: 'Corrigé.' }) : response({ tool_calls: [{ function: { name: 'update_plan', arguments: '{"items":{}}' } }] }, 'tool_calls');
  const s = store.create('work'); await h.run(s, { text: 'Planifie', model: 'm' });
  assert.equal(s.status, 'done'); assert.equal(called, 0); assert.match(s.messages.find(m => m.role === 'tool').content, /error/);
});
improvement('Boucle : contraintes internes retirées du schéma fournisseur', async t => {
  const { h, connections } = await fixture(t); let tools;
  connections.complete = async body => { tools = body.tools; return response({ content: 'ok' }); };
  await h.streamStep({ model: 'm', messages: [], tools: [defs.read_file] });
  assert.equal(tools[0].function.parameters.properties.path.nonblank, undefined); assert.equal(tools[0].function.parameters.properties.path.maxLength, 4096);
});
improvement('Historique : identifiants fournisseur réutilisés rendus uniques entre tours', async t => {
  const { h, store, workspace, connections } = await fixture(t); let step = 0; h.finishGate = false;
  connections.complete = async () => step++ % 2 ? response({ content: 'Fait.' }) : response({ tool_calls: [{ id: 'constant', function: { name: 'write_file', arguments: JSON.stringify({ path: step === 1 ? 'a' : 'b', content: 'ok' }) } }] }, 'tool_calls');
  const s = store.create('work'); await h.run(s, { text: 'Premier', model: 'm' });
  await h.run(s, { text: 'Second', model: 'm' });
  const ids = s.messages.flatMap(m => (m.tool_calls || []).map(c => c.id)); assert.equal(new Set(ids).size, 2);
  const back = await h.rewindTo(s, s.messages.findIndex(m => m.content === 'Second'), { revertFiles: true });
  assert.equal(back.reverted, 1); await assert.rejects(workspace.read('b')); assert.equal((await workspace.read('a')).content, 'ok');
});
improvement('Titres : préfixe Titre suivi de guillemets nettoyé', () => assert.equal(cleanTitle('Titre « Réglage du lecteur ».'), 'Réglage du lecteur'));
improvement('Voix : absence de parole signalée une seule fois', () => {
  const vad = createVad({ noSpeechMs: 500 }); const events = [];
  for (let t = 0; t < 1000; t += 50) { const event = vad.feed(0.01, t); if (event) events.push(event); }
  assert.deepEqual(events, ['nospeech']);
});
improvement('Voix : fin de silence signalée une seule fois', () => {
  const vad = createVad({ silenceMs: 500 }); const events = [];
  for (let t = 0; t < 2000; t += 50) { const event = vad.feed(t >= 400 && t < 800 ? 0.8 : 0.01, t); if (event) events.push(event); }
  assert.deepEqual(events, ['speech', 'silence']);
});
improvement('Boucle : sortie longue récupérable avec les outils offerts au modèle', async t => {
  const { h, store, connections } = await fixture(t); let step = 0;
  const data = 'preuve '.repeat(5000);
  h.system.webSearch = async () => ({ content: data });
  connections.complete = async body => {
    const toolResult = body.messages.findLast(m => m.role === 'tool');
    if (step++ === 0) return response({ tool_calls: [{ id: 'search', function: { name: 'web_search', arguments: '{"query":"preuve"}' } }] }, 'tool_calls');
    if (step === 2) {
      assert.ok(body.tools.some(t => t.function.name === 'read_tool_result'));
      const r = JSON.parse(toolResult.content); assert.equal(r.retained, true);
      return response({ tool_calls: [{ id: 'read', function: { name: 'read_tool_result', arguments: JSON.stringify({ id: r.result_id, offset: 20_000, limit: 2000 }) } }] }, 'tool_calls');
    }
    const page = JSON.parse(toolResult.content); assert.equal(page.content, resultJSON({ content: data }).slice(20_000, 22_000));
    return response({ content: 'Preuve relue.' });
  };
  const s = store.create(); await h.run(s, { text: 'Cherche puis vérifie', model: 'm' }); assert.equal(s.status, 'done'); assert.equal(step, 3);
});
improvement('Boucle : reprise fournisseur sans réexécuter les modifications précédentes', async t => {
  const { h, store, workspace, connections } = await fixture(t); let step = 0, writes = 0;
  const write = workspace.write.bind(workspace); workspace.write = async (...args) => { writes++; return write(...args); };
  connections.complete = async () => {
    if (step++ === 0) return response({ tool_calls: [{ function: { name: 'write_file', arguments: '{"path":"x","content":"ok"}' } }] }, 'tool_calls');
    if (step === 2) return new Response('', { status: 503, headers: { 'retry-after': '0' } });
    return response({ content: 'Terminé.' });
  };
  const s = store.create('work'); await h.run(s, { text: 'Crée x', model: 'm' });
  assert.equal(s.status, 'done'); assert.equal(writes, 1); assert.ok(s.events.some(e => e.retry?.status === 503));
});
improvement('MCP : propriétés ressemblant aux raffinements internes préservées', async t => {
  const { h, connections } = await fixture(t); const external = { type: 'function', function: { name: 'mcp__test__echo', parameters: { type: 'object', properties: { noNul: { type: 'boolean' }, nonblank: { type: 'string' } } } } };
  connections.complete = async body => { assert.deepEqual(body.tools[0], external); return response({ content: 'ok' }); };
  await h.streamStep({ model: 'm', messages: [], tools: [external] });
});
improvement('Sous-agent : identifiants fournisseur réutilisés rendus uniques', async t => {
  const { h, store, workspace, connections } = await fixture(t); let step = 0;
  connections.complete = async body => {
    if (step++ < 2) return response({ tool_calls: [{ id: 'constant', function: { name: 'list_files', arguments: '{}' } }] }, 'tool_calls');
    const ids = body.messages.flatMap(m => (m.tool_calls || []).map(c => c.id)); assert.equal(new Set(ids).size, 2);
    return response({ content: 'Dossier relu.' });
  };
  const s = store.create('work'); s.model = 'm';
  const r = await h.subagent(s, { task: 'Lis deux fois le dossier.' }, { emit() {}, signal: new AbortController().signal, ws: workspace });
  assert.equal(r.report, 'Dossier relu.');
});

// Preservation checks are deliberately outside the improvement count.
test('hardening preserves valid boundary values and avoids retries on permanent failures', async () => {
  for (const [name, args] of [ ['read_file', { path: 'x', start: 1, end: 1 }], ['write_file', { path: 'x', content: '' }],
    ['edit_file', { path: 'x', old_text: 'x', new_text: '' }], ['run_command', { command: 'echo x', timeout_s: 600 }],
    ['list_files', {}], ['update_plan', { items: [{ text: 'Étape', status: 'doing' }] }] ]) validate(name, args);
  for (const status of [400, 401, 403, 404, 422]) {
    let count = 0; await completeWithRetry(async () => { count++; return new Response('', { status }); }, {}); assert.equal(count, 1);
  }
  const c = collect({ function: { name: 'read_', arguments: '{"path":' } }); c.add([{ function: { name: 'file', arguments: '"x"}' } }]);
  assert.deepEqual(c.values()[0].function, { name: 'read_file', arguments: '{"path":"x"}' });
  assert.deepEqual(await parse(': heartbeat\n\ndata: {"text":"été 🌿"}\r\n\r\ndata: [DONE]\n\n'), [{ text: 'été 🌿' }]);
});
