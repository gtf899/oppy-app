import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createBoard } from '../src/board.mjs';

// Un faux service de travaux : il note ce qu'on lui envoie et renvoie des données inventées.
async function fakeService(t, { jobs = [], fail = false } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null });
      res.setHeader('Content-Type', 'application/json');
      if (fail) { res.statusCode = 500; return res.end('{"error":"panne"}'); }
      if (req.url === '/vitesse') return res.end(JSON.stringify({ tps: 47.84, busy: true, model: 'x' }));
      res.end(JSON.stringify(req.method === 'GET' ? { chantiers: jobs, dossierMia: 'C:\\x', chantierActif: true } : { ok: true }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, calls };
}

test('tableau des travaux : la liste vient du service', async t => {
  const svc = await fakeService(t, { jobs: [{ session: 's1', statut: 'travaille', objectif: 'un snake' }] });
  const board = createBoard(svc.url);
  const data = await board.list();
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].session, 's1');
  assert.equal(data.folder, 'C:\\x');
  assert.equal(data.enabled, true);
});

test('tableau des travaux : accord et arrêt sont relayés tels quels', async t => {
  const svc = await fakeService(t);
  const board = createBoard(svc.url);
  await board.answer('s1', 'p1', 'once');
  await board.stop('s1');
  assert.deepEqual(svc.calls.map(c => [c.method, c.url, c.body]), [
    ['POST', '/chantiers/accord', { session: 's1', demande: 'p1', reponse: 'once' }],
    ['POST', '/chantiers/arreter', { session: 's1' }],
  ]);
});

test('tableau des travaux : « finis maintenant » et l’interrupteur vont au service', async t => {
  const svc = await fakeService(t);
  const board = createBoard(svc.url);
  await board.rush('s1');
  await board.enable(false);
  await board.enable(true);
  assert.deepEqual(svc.calls.map(c => [c.url, c.body]), [
    ['/chantiers/presser', { session: 's1' }], ['/dossier-mia', { chantier: false }], ['/dossier-mia', { chantier: true }],
  ]);
  await assert.rejects(board.rush(''), { status: 400 });
});

test('tableau des travaux : la vitesse est arrondie et reste un nombre', async t => {
  const svc = await fakeService(t);
  assert.deepEqual(await createBoard(svc.url).speed(), { tps: 47.8, busy: true });
  assert.deepEqual(svc.calls.at(-1), { method: 'GET', url: '/vitesse', body: null });
});

test('tableau des travaux : une réponse inconnue ou un identifiant vide n’atteint jamais le service', async t => {
  const svc = await fakeService(t);
  const board = createBoard(svc.url);
  await assert.rejects(board.answer('s1', 'p1', 'toujours-oui'), { status: 400 });
  await assert.rejects(board.answer('', 'p1', 'once'), { status: 400 });
  await assert.rejects(board.answer('s1', 'a\nb', 'once'), { status: 400 });
  await assert.rejects(board.stop('x'.repeat(300)), { status: 400 });
  assert.equal(svc.calls.length, 0);
});

test('tableau des travaux : un service en panne ou éteint donne une erreur claire', async t => {
  const svc = await fakeService(t, { fail: true });
  await assert.rejects(createBoard(svc.url).list(), { status: 502, message: 'panne' });
  await assert.rejects(createBoard('http://127.0.0.1:9').list(), { status: 502, message: /ne répond pas/ });
});

test('tableau des travaux : seules les adresses locales sont admises', () => {
  assert.throws(() => createBoard('http://exemple.com:4095'));
  assert.throws(() => createBoard('https://127.0.0.1:4095'));
});
