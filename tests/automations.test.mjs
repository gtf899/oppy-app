import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';
import { Connections } from '../src/connections.mjs';
import { Store } from '../src/store.mjs';
import { Automations, nextRun, normalizeSchedule, describeSchedule } from '../src/automations.mjs';

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();

test('horaires : toutes les N minutes, chaque jour, certains jours', () => {
  assert.equal(nextRun({ kind: 'every', minutes: 90 }, at(2026, 11, 6, 10, 0)), at(2026, 11, 6, 11, 30));
  const daily = normalizeSchedule({ kind: 'daily', time: '09:00', days: [] });
  assert.equal(nextRun(daily, at(2026, 11, 6, 8, 59)), at(2026, 11, 6, 9, 0));
  assert.equal(nextRun(daily, at(2026, 11, 6, 9, 0)), at(2026, 11, 7, 9, 0), 'strictly after: not twice the same minute');
  // 6/11/2026 is a Friday: the next working day at 08:30 is Monday the 9th.
  const week = normalizeSchedule({ kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] });
  assert.equal(nextRun(week, at(2026, 11, 6, 9, 0)), at(2026, 11, 9, 8, 30));
  assert.deepEqual(normalizeSchedule({ kind: 'daily', time: '07:05', days: [0, 1, 2, 3, 4, 5, 6] }).days, [], 'every day');
  for (const bad of [{ kind: 'every', minutes: 5 }, { kind: 'every', minutes: 1.5 }, { kind: 'daily', time: '9h' }, { kind: 'daily', time: '24:00' }, { kind: 'cron' }, null])
    assert.throws(() => normalizeSchedule(bad), /Fréquence|Heure/);
});

test('descriptions lisibles', () => {
  assert.equal(describeSchedule({ kind: 'every', minutes: 30 }), 'Toutes les 30 minutes');
  assert.equal(describeSchedule({ kind: 'every', minutes: 60 }), 'Toutes les heures');
  assert.equal(describeSchedule({ kind: 'every', minutes: 120 }), 'Toutes les 2 heures');
  assert.equal(describeSchedule({ kind: 'daily', time: '09:00', days: [] }), 'Chaque jour à 09 h');
  assert.equal(describeSchedule({ kind: 'daily', time: '08:30', days: [1, 2, 3, 4, 5] }), 'Du lundi au vendredi à 08 h 30');
  assert.equal(describeSchedule({ kind: 'daily', time: '18:00', days: [0, 3] }), 'Le mercredi et dimanche à 18 h');
});

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-auto-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  return { root, store: new Store(path.join(root, 'data')) };
}
// A stand-in engine: records the turns, ends them as told.
function engine({ outcome = 'done', text = 'Résumé prêt.' } = {}) {
  const runs = [];
  return { runs, active: new Map(), async run(s, opts, emit) {
    runs.push({ session: s, opts });
    if (outcome === 'done') { s.messages.push({ role: 'user', content: opts.text }, { role: 'assistant', content: text }); s.status = 'done'; emit('done', {}); }
    else { s.status = 'error'; emit('error', { text: outcome }); }
  } };
}

test('un passage dû crée une conversation non lue, à son nom, avec sa permission, puis replanifie', async t => {
  const { root, store } = await fixture(t); let now = at(2026, 11, 6, 8, 0);
  const harness = engine();
  const autos = new Automations({ file: path.join(root, 'a.json'), store, harness, pickModel: async () => 'm', now: () => now });
  const a = autos.create({ name: 'Point du matin', prompt: 'Fais le point.', permission: 'plan', schedule: { kind: 'daily', time: '09:00' } });
  assert.equal(a.describe, 'Chaque jour à 09 h'); assert.equal(a.nextRun, at(2026, 11, 6, 9, 0));
  await autos.tick(); assert.equal(harness.runs.length, 0, 'not yet');
  now = at(2026, 11, 6, 9, 0, 20); await autos.tick();
  assert.equal(harness.runs.length, 1);
  const s = harness.runs[0].session;
  assert.deepEqual([s.title, s.mode, s.permission, s.unread, s.automation.name, harness.runs[0].opts.text], ['Point du matin', 'chat', 'plan', true, 'Point du matin', 'Fais le point.']);
  const after = autos.list()[0];
  assert.deepEqual([after.lastStatus, after.lastSession, after.nextRun], ['ok', s.id, at(2026, 11, 7, 9, 0)]);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'a.json'), 'utf8'))[0].lastStatus, 'ok', 'kept on disk');
});

test('pendant une autre réponse : réessai 2 minutes plus tard ; un PC éteint ne rattrape pas en rafale', async t => {
  const { root, store } = await fixture(t); let now = at(2026, 11, 6, 10, 0);
  const harness = engine();
  const autos = new Automations({ file: path.join(root, 'a.json'), store, harness, pickModel: async () => 'm', now: () => now });
  autos.create({ name: 'Veille', prompt: 'Regarde.', schedule: { kind: 'every', minutes: 30 } });
  harness.active.set('autre', {}); now = at(2026, 11, 6, 10, 31); await autos.tick();
  assert.equal(harness.runs.length, 0); assert.equal(autos.list()[0].nextRun, at(2026, 11, 6, 10, 33));
  harness.active.clear(); now = at(2026, 11, 6, 14, 0); await autos.tick();
  assert.equal(harness.runs.length, 1, 'four missed runs make one');
  assert.equal(autos.list()[0].nextRun, at(2026, 11, 6, 14, 30));
});

test('un jeu tient la carte : nouvel essai dans 15 minutes', async t => {
  const { root, store } = await fixture(t); let now = at(2026, 11, 6, 20, 0);
  const harness = engine({ outcome: 'Le modèle est en pause : VALORANT occupe la carte graphique. Ferme-le, puis renvoie ton message.' });
  const autos = new Automations({ file: path.join(root, 'a.json'), store, harness, pickModel: async () => 'm', now: () => now });
  autos.create({ name: 'Soir', prompt: 'Résume ma journée.', schedule: { kind: 'daily', time: '21:00' } });
  now = at(2026, 11, 6, 21, 1); await autos.tick();
  const a = autos.list()[0];
  assert.equal(a.lastStatus, 'paused'); assert.match(a.lastMessage, /VALORANT/); assert.equal(a.nextRun, at(2026, 11, 6, 21, 16));
});

test('validation, désactivation, lancement manuel', async t => {
  const { root, store } = await fixture(t); const now = at(2026, 11, 6, 12, 0);
  const harness = engine();
  const autos = new Automations({ file: path.join(root, 'a.json'), store, harness, pickModel: async () => 'm', now: () => now, folder: v => { if (!String(v).startsWith('D:')) throw new Error('Dossier introuvable.'); return v; } });
  assert.throws(() => autos.create({ name: '', prompt: 'x', schedule: { kind: 'every', minutes: 30 } }), /Nom/);
  assert.throws(() => autos.create({ name: 'a', prompt: 'x', mode: 'work', schedule: { kind: 'every', minutes: 30 } }), /dossier/);
  assert.throws(() => autos.create({ name: 'a', prompt: 'x', mode: 'work', folder: 'Q:\\x', schedule: { kind: 'every', minutes: 30 } }), /Dossier introuvable/);
  const a = autos.create({ name: 'Tests', prompt: 'Lance npm test.', mode: 'work', folder: 'D:\\projet', schedule: { kind: 'every', minutes: 60 } });
  autos.update(a.id, { enabled: false });
  const { session, done } = await autos.runNow(a.id); await done;
  assert.equal(store.get(session).folder, 'D:\\projet');
  assert.equal(autos.list()[0].nextRun, a.nextRun, 'a run by hand leaves the planned time alone');
  harness.active.set('x', {});
  await assert.rejects(autos.runNow(a.id), /autre réponse/);
  autos.remove(a.id); assert.equal(autos.list().length, 0);
});

test('serveur : routes des automatisations, mode automatique réservé à ce PC', async t => {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-auto-srv-'));
  const connections = new Connections({ router: 'http://127.0.0.1:9', fetchImpl: async () => new Response(JSON.stringify({ data: [] })) });
  const app = await createApp({ root, connections, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'), config: { ...loadConfig(root, {}), privateFolders: [] } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  const call = async (method, route, b) => { const r = await fetch(url + route, { method, headers: method === 'GET' ? {} : H, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, data: await r.json() }; };
  const made = await call('POST', '/api/automations', { name: 'Point', prompt: 'Fais le point.', permission: 'auto', schedule: { kind: 'every', minutes: 120 } });
  assert.equal(made.status, 201); assert.equal(made.data.describe, 'Toutes les 2 heures');
  assert.equal((await call('GET', '/api/automations')).data.length, 1);
  assert.equal((await call('PATCH', `/api/automations/${made.data.id}`, { enabled: false })).data.enabled, false);
  assert.equal((await call('POST', '/api/automations', { name: 'x', prompt: 'y', schedule: { kind: 'every', minutes: 1 } })).status, 400);
  const run = await call('POST', `/api/automations/${made.data.id}/run`);
  assert.equal(run.status, 202, JSON.stringify(run.data));
  assert.equal((await call('DELETE', `/api/automations/${made.data.id}`)).status, 200);
});

test('avec le vrai moteur : la conversation garde le nom de l’automatisation et sa réponse', async t => {
  const { Harness } = await import('../src/harness.mjs');
  const { Workspace } = await import('../src/workspace.mjs');
  const { root, store } = await fixture(t);
  const workspace = await new Workspace(path.join(root, 'w')).initialize();
  const sse = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  const harness = new Harness({ store, workspace, connections: { name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete: async () => sse('Trois projets, rien de bloquant.'), status: async () => ({ router: { ok: true }, models: [] }) } });
  const autos = new Automations({ file: path.join(root, 'a.json'), store, harness, pickModel: async () => 'm' });
  const a = autos.create({ name: 'Point du matin', prompt: 'Regarde les nouveautés de mes projets et fais-moi un résumé court.', schedule: { kind: 'every', minutes: 60 } });
  const { session, done } = await autos.runNow(a.id); await done;
  const s = store.get(session);
  assert.equal(s.title, 'Point du matin');
  assert.equal(s.messages.at(-1).content, 'Trois projets, rien de bloquant.');
  assert.equal(autos.list()[0].lastStatus, 'ok');
});
