import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';
import { RunHub } from '../src/runs.mjs';

// Un travail lancé ne dépend plus de la page qui l'a lancé (src/runs.mjs).

const gate = () => { let open; const promise = new Promise(r => { open = r; }); return { promise, open }; };

test('registre : une génération abandonnée disparaît du direct et de sa reprise', async () => {
  const hub = new RunHub(); const g = gate();
  const run = hub.start('retry', async send => {
    send('delta', { text: 'Fragment abandonné' }); send('reasoning', { text: 'Ancienne réflexion' });
    send('generation_reset', {}); send('delta', { text: 'Réponse reprise' });
    await g.promise;
  });
  assert.equal(hub.live('retry').text, 'Réponse reprise');
  assert.equal(hub.live('retry').thought, '');
  const replay = []; hub.subscribe('retry', 0, e => { if (e) replay.push(e.type); });
  assert.deepEqual(replay, ['delta', 'reasoning', 'generation_reset', 'delta']);
  g.open(); await run.done; hub.close();
});

test('registre : journal numéroté, rattrapage après N, phrase en cours, fin', async () => {
  const hub = new RunHub({ keepMs: 50 });
  const g = gate();
  hub.start('s1', async send => {
    send('start', { text: 'go' }); send('delta', { text: 'Bon' }); send('reasoning', { text: 'hmm' });
    await g.promise;
    send('delta', { text: 'jour' }); send('done', { text: 'Terminé.' });
  });
  assert.deepEqual({ ...hub.live('s1'), startedAt: 0 }, { seq: 3, text: 'Bon', thought: 'hmm', startedAt: 0 });
  const seen = [];
  const sub = hub.subscribe('s1', 1, e => seen.push(e ? e.id + ':' + e.type : 'fin'));
  assert.deepEqual(seen, ['2:delta', '3:reasoning'], 'ce qui a été manqué arrive d’abord');
  g.open(); await hub.runs.get('s1').done;
  assert.deepEqual(seen, ['2:delta', '3:reasoning', '4:delta', '5:done', 'fin']);
  assert.equal(hub.live('s1'), null, 'un travail fini n’a plus de direct');
  assert.equal(hub.running('s1'), false);
  sub.unsubscribe();
  // Une page qui revient juste après la fin reçoit encore la fin.
  const late = []; hub.subscribe('s1', 4, e => late.push(e ? e.type : 'fin'));
  assert.deepEqual(late, ['done', 'fin']);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(hub.subscribe('s1', 0, () => {}), null, 'oublié après le délai de garde');
});

test('registre : une erreur du moteur devient un événement, les vieux événements laissent un trou signalé', async () => {
  const hub = new RunHub({ maxEvents: 3 });
  hub.start('s2', send => { for (let i = 0; i < 5; i++) send('delta', { text: String(i) }); throw new Error('Panne du moteur.'); });
  await hub.runs.get('s2').done;
  const last = hub.runs.get('s2').events.at(-1);
  assert.equal(last.type, 'error'); assert.match(last.data.text, /Panne du moteur/);
  assert.equal(hub.subscribe('s2', 0, () => {}).gap, true, 'les premiers événements ne sont plus gardés');
  const got = []; hub.subscribe('s2', 4, e => got.push(e?.type ?? 'fin'));
  assert.deepEqual(got, ['delta', 'error', 'fin']);
  hub.close();
});

// Lit un flux SSE jusqu'à la fin ou jusqu'à ce que `until` réponde vrai.
async function readSSE(response, until = () => false) {
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; const events = [];
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    buffer += decoder.decode(value, { stream: true }); let i;
    while ((i = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, i); buffer = buffer.slice(i + 2);
      const type = frame.match(/^event: (.+)$/m)?.[1]; if (!type) continue;
      const event = { id: Number(frame.match(/^id: (\d+)$/m)?.[1] || 0), type, data: JSON.parse(frame.match(/^data: (.+)$/m)?.[1] || '{}') };
      events.push(event);
      if (until(event)) { await reader.cancel().catch(() => {}); return events; }
    }
  }
  return events;
}

async function boot(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-runs-'));
  const connections = { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete: async () => new Response('data: [DONE]\n\n'), status: async () => ({ router: { ok: true }, models: [] }) };
  const app = await createApp({ root, connections, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), config: { ...loadConfig(root, {}), privateFolders: [] } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  return { app, url, H: { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token } };
}

test('serveur : fermer la page ne coupe plus le travail, une autre page reprend le direct au bon endroit', async t => {
  const { app, url, H } = await boot(t);
  const s = app.store.create('chat');
  const g = gate(); let cancelled = false; let finished = false;
  app.harness.run = async (session, options, emit) => {
    const controller = new AbortController(); app.harness.active.set(session.id, controller);
    controller.signal.addEventListener('abort', () => { cancelled = true; });
    try {
      emit('start', { text: 'go' }); emit('delta', { text: 'Bon' });
      await g.promise;
      emit('delta', { text: 'jour' }); emit('done', { text: 'Terminé.' }); finished = true;
    } finally { app.harness.active.delete(session.id); }
  };
  const page = new AbortController();
  const first = await fetch(`${url}/api/sessions/${s.id}/run`, { method: 'POST', headers: H, body: JSON.stringify({ text: 'Salut', model: 'm' }), signal: page.signal });
  assert.equal(first.status, 200);
  const before = await readSSE(first, e => e.type === 'delta');
  assert.deepEqual(before.map(e => e.id + ':' + e.type), ['1:start', '2:delta']);
  page.abort(); await new Promise(r => setTimeout(r, 100));
  assert.equal(cancelled, false, 'la page fermée n’arrête plus le travail');
  assert.ok(app.harness.active.has(s.id));

  // Une autre page ouvre la conversation : elle voit où en est le direct, phrase en cours comprise.
  const opened = await (await fetch(`${url}/api/sessions/${s.id}`)).json();
  assert.equal(opened.live.seq, 2); assert.equal(opened.live.text, 'Bon');
  const follow = fetch(`${url}/api/sessions/${s.id}/stream?after=${opened.live.seq}`);
  const reading = follow.then(r => readSSE(r));
  await new Promise(r => setTimeout(r, 50)); g.open();
  const after = await reading;
  assert.deepEqual(after.map(e => e.type), ['delta', 'done', 'end']);
  assert.equal(after[0].data.text, 'jour'); assert.equal(after[0].id, 3, 'ni trou ni doublon');
  assert.equal(finished, true);
  const done = await (await fetch(`${url}/api/sessions/${s.id}`)).json();
  assert.equal(done.live, undefined, 'plus de direct une fois fini');
});

test('serveur : se rebrancher sans travail répond « idle », un numéro invalide est refusé, l’arrêt reste possible', async t => {
  const { app, url, H } = await boot(t);
  const s = app.store.create('chat');
  const idle = await readSSE(await fetch(`${url}/api/sessions/${s.id}/stream?after=0`));
  assert.deepEqual(idle.map(e => e.type), ['idle']);
  assert.equal((await fetch(`${url}/api/sessions/${s.id}/stream?after=-2`)).status, 400);
  // Le bouton Arrêter interrompt toujours le travail, même sans aucune page abonnée.
  app.harness.run = (session, options, emit) => new Promise((resolve) => {
    const controller = new AbortController(); app.harness.active.set(session.id, controller);
    emit('start', { text: 'go' });
    controller.signal.addEventListener('abort', () => { app.harness.active.delete(session.id); emit('interrupted', { text: 'Arrêt demandé.' }); resolve(); });
  });
  const page = new AbortController();
  const r = await fetch(`${url}/api/sessions/${s.id}/run`, { method: 'POST', headers: H, body: JSON.stringify({ text: 'Salut', model: 'm' }), signal: page.signal });
  await readSSE(r, e => e.type === 'start'); page.abort();
  await new Promise(r => setTimeout(r, 50));
  assert.ok(app.harness.active.has(s.id));
  const stop = await fetch(`${url}/api/sessions/${s.id}/cancel`, { method: 'POST', headers: H });
  assert.equal((await stop.json()).cancelled, true);
  const rest = await readSSE(await fetch(`${url}/api/sessions/${s.id}/stream?after=1`));
  assert.deepEqual(rest.map(e => e.type), ['interrupted', 'end']);
});
