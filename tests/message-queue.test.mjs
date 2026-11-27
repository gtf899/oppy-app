import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { MessageQueue } from '../src/message-queue.mjs';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';

const gate = () => { let open; const promise = new Promise(r => { open = r; }); return { promise, open }; };
const stream = (content, finish = 'stop') => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
const toolBatch = () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: ['list_files', 'inspect_project'].map((name, index) => ({ index, id: `tool-${index}`, function: { name, arguments: '{"path":"."}' } })) }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
async function rootFor(t) {
  const base = path.resolve('output/tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'message-queue-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return root;
}

test('la file est persistée, idempotente, limitée et absente des copies et résumés de sessions', async t => {
  const root = await rootFor(t); const store = new Store(root); const q = new MessageQueue(store); const s = store.create('chat');
  const id = randomUUID();
  q.add(s, { id, text: 'Un message', attachments: [{ kind: 'text', name: 'a.txt', text: 'texte joint' }] });
  assert.equal(q.add(s, { id, text: 'Un message' }).duplicate, true);
  assert.throws(() => q.add(s, { id, text: 'Un autre' }), { status: 409 });
  assert.equal(new Store(root).get(s.id).pending[0].attachments[0].text, 'texte joint');
  assert.equal(store.list()[0].pending, undefined); assert.equal(store.list()[0].pendingCount, 1);
  assert.equal(store.duplicate(s.id).pending, undefined);
  for (let i = 1; i < 10; i++) q.add(s, { text: `Message ${i}` });
  assert.throws(() => q.add(s, { text: 'En trop' }), { status: 409 });
  assert.equal(q.list(s).length, 10);
});

test('la reprise est atomique et les messages explicitement différés gardent l’ordre', async t => {
  const store = new Store(await rootFor(t)); const q = new MessageQueue(store); const s = store.create();
  const ids = ['premier', 'différé', 'dernier'].map((text, i) => q.add(s, { text, later: i === 1 }).id);
  assert.deepEqual(q.betweenTools(s).map(item => item.id), [ids[0]]);
  assert.throws(() => q.remove(s, [ids[0], randomUUID()]), { status: 409 });
  assert.equal(q.list(s).length, 3, 'aucun retrait partiel en cas de course');
  const version = q.version(s); const taken = q.remove(s, ids.slice(0, 2));
  assert.deepEqual(taken.map(item => item.text), ['premier', 'différé']); assert.ok(q.version(s) > version);
  assert.deepEqual(q.list(s).map(item => item.text), ['dernier']);
});

test('une file éphémère reste en mémoire et ne laisse pas son texte sur disque', async t => {
  const root = await rootFor(t); const store = new Store(root); const q = new MessageQueue(store); const s = store.create('chat', null, { ephemeral: true });
  q.add(s, { text: 'SECRET-EN-ATTENTE' });
  assert.equal(q.list(s).length, 1);
  assert.doesNotMatch(await fs.readFile(store.file, 'utf8'), /SECRET-EN-ATTENTE/);
});

async function boot(t, complete) {
  const root = await rootFor(t);
  const seen = [];
  const connections = { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], pickModel: async () => 'test',
    status: async () => ({ router: { ok: true }, models: [{ id: 'test', loaded: true }] }),
    complete: async (body, signal) => { seen.push(structuredClone(body)); return complete(body, signal, seen.length); } };
  const app = await createApp({ connections, config: { ...loadConfig(root, {}), privateFolders: [] }, dataDir: path.join(root, 'data'), workspaceDir: path.join(root, 'work') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const headers = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  assert.equal((await fetch(url + '/api/prefs', { method: 'PATCH', headers, body: JSON.stringify({ autoTitle: false }) })).status, 200);
  const s = app.store.create('work'); s.permission = 'auto';
  const call = (method, action, body) => fetch(`${url}/api/sessions/${s.id}${action ? '/' + action : ''}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  t.after(async () => { app.harness.close(); app.server.close(); app.server.closeAllConnections(); await app.release(); });
  return { app, s, call, seen };
}

test('une entrée pendant la réponse survit à la déconnexion et part une seule fois au tour suivant', async t => {
  const entered = gate(), finish = gate(); let starts = 0;
  const f = await boot(t, async (_, signal) => {
    if (++starts === 1) { entered.open(); await finish.promise; signal.throwIfAborted(); return stream('Première réponse terminée.'); }
    return stream('Deuxième réponse.');
  });
  const first = await f.call('POST', 'run', { text: 'Premier message' }); await entered.promise;
  await first.body.cancel();
  const id = randomUUID(); const message = { id, text: 'Deuxième message', attachments: [{ kind: 'text', name: 'note.txt', text: 'Contenu figé' }] };
  const queued = await (await f.call('POST', 'steer', message)).json();
  assert.equal(queued.accepted, true); assert.equal(queued.pending.length, 1);
  const snapshot = await (await f.call('GET', '')).json(); assert.equal(snapshot.pending[0].attachments[0].text, 'Contenu figé');
  await f.call('POST', 'steer', message); assert.equal(f.s.pending.length, 1);
  assert.equal(f.s.messages.length, 1, 'la réponse en cours continue sans insertion prématurée');
  finish.open(); await f.app.runs.runs.get(f.s.id).done;
  assert.equal(starts, 2); assert.equal(f.s.pending.length, 0);
  assert.deepEqual(f.s.messages.filter(m => !m.synthetic).map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.match(JSON.stringify(f.seen[1].messages), /Contenu figé/);
  assert.ok(f.seen.every(body => body.messages.every(m => !Object.hasOwn(m, 'queued_id'))));
  const repeated = await (await f.call('POST', 'steer', message)).json(); assert.equal(repeated.duplicate, true);
  assert.equal(starts, 2, 'réessayer un accusé perdu ne crée pas un troisième tour');
});

test('les messages attendent la fin de tout le lot d’outils, sans arrêter son action', async t => {
  const entered = gate(), finish = gate(); let count = 0; let cancelled = false;
  const f = await boot(t, async (_, __, index) => index === 1 ? toolBatch() : stream('Le lot et le message sont traités.'));
  f.app.harness.execute = async (_, __, ___, { signal }) => {
    count++; signal.addEventListener('abort', () => { cancelled = true; }, { once: true });
    if (count === 1) { entered.open(); await finish.promise; }
    else assert.equal(f.s.messages.some(m => m.queued_id), false, 'pas de message entre deux outils du lot');
    return { content: 'lu' };
  };
  const response = await f.call('POST', 'run', { text: 'Inspecte le projet' }); await entered.promise;
  await f.call('POST', 'steer', { text: 'Ajoute ce critère' });
  finish.open(); await response.text();
  assert.equal(cancelled, false); assert.equal(count, 2); assert.equal(f.seen.length, 2);
  assert.ok(f.seen[1].messages.some(m => m.role === 'user' && m.content.includes('Ajoute ce critère')));
  assert.equal(f.s.pending.length, 0);
});

test('retirer une entrée avant lecture empêche sa prise en compte, les autres restent en ordre', async t => {
  const entered = gate(), finish = gate();
  const f = await boot(t, async (_, __, i) => { if (i === 1) { entered.open(); await finish.promise; } return stream('Réponse.'); });
  const response = await f.call('POST', 'run', { text: 'Premier' }); await entered.promise;
  const first = await (await f.call('POST', 'steer', { text: 'À reprendre' })).json();
  await f.call('POST', 'steer', { text: 'À conserver' });
  const removed = await (await f.call('DELETE', 'steer', { ids: [first.id] })).json();
  assert.equal(removed.items[0].text, 'À reprendre'); assert.equal(removed.pending.length, 1);
  finish.open(); await response.text();
  assert.ok(!f.s.messages.some(m => m.content === 'À reprendre'));
  assert.doesNotMatch(JSON.stringify(f.s.events), /À reprendre/, 'une entrée retirée ne reste pas dans les événements enregistrés');
  assert.ok(f.s.messages.some(m => m.content === 'À conserver'));
});

test('une erreur garde les messages non lus pour un nouvel essai explicite', async t => {
  const entered = gate(), finish = gate(); let count = 0;
  const f = await boot(t, async () => { if (++count === 1) { entered.open(); await finish.promise; return new Response('modèle absent', { status: 400 }); } return stream('Reprise.'); });
  const response = await f.call('POST', 'run', { text: 'Premier' }); await entered.promise;
  const queued = await (await f.call('POST', 'steer', { text: 'Suivant' })).json();
  finish.open(); await response.text(); assert.equal(f.s.status, 'error'); assert.equal(f.s.pending.length, 1);
  await f.call('POST', 'steer', { id: queued.id, text: 'Suivant' });
  await f.app.runs.runs.get(f.s.id).done;
  assert.equal(f.s.status, 'done'); assert.equal(f.s.pending.length, 0); assert.equal(count, 2);
});

test('Alt+Entrée conserve le message jusqu’au tour suivant même après un lot d’outils', async t => {
  const entered = gate(), finish = gate();
  const f = await boot(t, async (_, __, i) => i === 1 ? toolBatch() : stream(i === 2 ? 'Première conclusion.' : 'Suite différée.'));
  f.app.harness.execute = async () => { entered.open(); await finish.promise; return { content: 'lu' }; };
  const response = await f.call('POST', 'run', { text: 'Premier' }); await entered.promise;
  await f.call('POST', 'steer', { text: 'Après seulement', later: true });
  finish.open(); await response.text();
  assert.equal(f.seen.length, 3);
  assert.ok(!f.seen[1].messages.some(m => m.content?.includes('Après seulement')));
  assert.ok(f.seen[2].messages.some(m => m.content?.includes('Après seulement')));
});

test('arrêter le tour garde les effets connus et envoie le message déjà en attente', async t => {
  const entered = gate();
  const f = await boot(t, async (_, __, i) => i === 1 ? toolBatch() : stream('Je traite le message suivant.'));
  f.app.harness.execute = async (_, __, ___, { signal }) => { entered.open(); await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); };
  const response = await f.call('POST', 'run', { text: 'Premier' }); await entered.promise;
  await f.call('POST', 'steer', { text: 'Change de direction' });
  assert.equal((await (await f.call('POST', 'cancel', {})).json()).cancelled, true);
  await response.text();
  assert.equal(f.s.status, 'done'); assert.equal(f.seen.length, 2); assert.equal(f.s.pending.length, 0);
  assert.ok(f.s.messages.some(m => m.role === 'tool' && /résultat inconnu/.test(m.content)));
});
