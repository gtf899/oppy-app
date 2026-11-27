// La vie autonome de l'assistant (src/autonomy.mjs) et ses routes /api/autonomy : OPPY relaie un service
// local (Anima pour Ava) sans rien garder. Un faux service note ce qu'on lui envoie.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAutonomy } from '../src/autonomy.mjs';
import { loadConfig } from '../src/config.mjs';
import { createApp } from '../server.mjs';

async function fakeService(t) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null });
      if (req.url.startsWith('/missions/m-abcd1234/fichier')) {
        res.setHeader('Content-Type', 'image/svg+xml');
        return res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/missions/m-00000000') { res.statusCode = 404; return res.end('{"erreur":"mission introuvable"}'); }
      if (req.url === '/objectifs' && raw.includes('"court"')) { res.statusCode = 400; return res.end('{"erreur":"objectif trop court"}'); }
      const bodies = {
        '/autonomie': { phase: 'travaille', accords: [{ id: 'a-1234ab', commande: 'nmap x' }], objectifs: [] },
        '/autonomie/flux': { actif: true, texte: 'Je ', tokens: 1 },
        '/vie': { journal: [{ genre: 'experience', texte: 'Résultat' }] },
        '/missions/m-abcd1234': { id: 'm-abcd1234', fichiers: [{ chemin: 'a.svg', taille: 70 }] },
      };
      res.end(JSON.stringify(req.method === 'GET' ? bodies[req.url] ?? {} : { ok: true }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, calls };
}

test('vie autonome : lectures et commandes relayées telles quelles', async t => {
  const svc = await fakeService(t);
  const a = createAutonomy(svc.url);
  assert.equal((await a.status()).phase, 'travaille');
  assert.equal((await a.flux()).texte, 'Je ');
  assert.equal((await a.life()).journal[0].genre, 'experience');
  await a.addGoal('Finir mon mod Minecraft');
  await a.removeGoal('o-12ab34');
  await a.approve('m-abcd1234', 'a-1234ab', true);
  await a.approve('m-abcd1234', 'a-1234ab', 'oui');  // seul « true » autorise
  await a.cancel('m-abcd1234');
  await a.openFolder('m-abcd1234');
  await a.answerProposal('p-1a2b3c', true);
  await a.answerProposal('p-1a2b3c', 'oui');  // seul « true » accepte
  await assert.rejects(a.answerProposal('x', true), { status: 400 });
  assert.deepEqual(svc.calls.filter(c => c.method === 'POST').map(c => [c.url, c.body]), [
    ['/objectifs', { texte: 'Finir mon mod Minecraft' }], ['/objectifs/retirer', { id: 'o-12ab34' }],
    ['/missions/accord', { id: 'm-abcd1234', accord: 'a-1234ab', oui: true }],
    ['/missions/accord', { id: 'm-abcd1234', accord: 'a-1234ab', oui: false }],
    ['/missions/annuler', { id: 'm-abcd1234' }], ['/missions/ouvrir', { id: 'm-abcd1234' }],
    ['/propositions/repondre', { id: 'p-1a2b3c', oui: true }], ['/propositions/repondre', { id: 'p-1a2b3c', oui: false }],
  ]);
});

test('vie autonome : identifiants et chemins contrôlés avant tout appel', async t => {
  const svc = await fakeService(t);
  const a = createAutonomy(svc.url);
  for (const bad of ['', '../x', 'm-zz', 'm-abcd1234/../../etc', 'm-abcd1234\n'])
    await assert.rejects(a.mission(bad), { status: 400 });
  await assert.rejects(a.file('m-abcd1234', ''), { status: 400 });
  await assert.rejects(a.approve('m-abcd1234', 'x', true), { status: 400 });
  assert.equal(svc.calls.length, 0);
  await assert.rejects(a.mission('m-00000000'), { status: 404, message: 'mission introuvable' });
  await assert.rejects(a.addGoal('court'), { status: 400, message: 'objectif trop court' });
  assert.throws(() => createAutonomy('http://exemple.org:4092'), /locales/);
});

test('HTTP : /api/autonomy relaie, et un fichier de mission ne s’exécute jamais dans OPPY', async t => {
  const svc = await fakeService(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-autonomie-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  await fs.writeFile(file, JSON.stringify({ autonomy: { url: svc.url }, model: { url: 'http://127.0.0.1:9' } }));
  const config = loadConfig(path.resolve('.'), { NOEUD_CONFIG: file });
  const app = await createApp({ root: path.resolve('.'), config, dataDir: path.join(dir, 'd'), workspaceDir: path.join(dir, 'w') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'Content-Type': 'application/json', 'X-Atelier-Token': token };

  assert.equal((await (await fetch(base + '/api/autonomy')).json()).accords[0].commande, 'nmap x');
  assert.equal((await (await fetch(base + '/api/autonomy/missions/m-abcd1234')).json()).fichiers[0].chemin, 'a.svg');
  const svg = await fetch(base + '/api/autonomy/missions/m-abcd1234/file?path=a.svg');
  assert.equal(svg.status, 200);
  assert.match(svg.headers.get('content-security-policy'), /sandbox/);
  assert.equal(svg.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(svc.calls.at(-1).url, '/missions/m-abcd1234/fichier?chemin=a.svg');

  // Les commandes demandent le jeton de la page ; l'accord part tel quel au service.
  assert.equal((await fetch(base + '/api/autonomy/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  const ok = await fetch(base + '/api/autonomy/approve', { method: 'POST', headers, body: JSON.stringify({ mission: 'm-abcd1234', request: 'a-1234ab', yes: true }) });
  assert.equal(ok.status, 200);
  assert.deepEqual(svc.calls.at(-1).body, { id: 'm-abcd1234', accord: 'a-1234ab', oui: true });
  assert.equal((await fetch(base + '/api/autonomy/nimporte', { method: 'POST', headers, body: '{}' })).status, 404);
});

test('La page Vie en une vue : carrés par jour et période relayés, période absurde refusée sans appeler le service', async t => {
  const svc = await fakeService(t);
  const a = createAutonomy(svc.url);
  await a.days('9999');
  await a.period('1762300800', '1762387200');
  assert.deepEqual(svc.calls.map(c => c.url), ['/vie/jours?n=400', '/vie/periode?debut=1762300800&fin=1762387200']);
  for (const [from, to] of [['x', '10'], ['100', '50'], ['0', String(500 * 86400)]])
    await assert.rejects(a.period(from, to), e => e.status === 400);
  assert.equal(svc.calls.length, 2);
});

test('Vue en direct (15/11) : /direct relayé avec son curseur, actions contrôlées avant tout appel', async t => {
  const svc = await fakeService(t);
  const a = createAutonomy(svc.url);
  await a.direct('12');
  await a.direct('nimporte');
  await a.startMission('  Un comparateur   de filaments PETG ');
  await a.liveNow('lire');
  await a.liveNow('');
  await a.setDirection('les pulsars, cette semaine');
  await a.freeTime(true, '3600');
  await a.freeTime('oui', 999999);
  assert.deepEqual(svc.calls.map(c => [c.method, c.url, c.body]), [
    ['GET', '/direct?apres=12', null], ['GET', '/direct?apres=0', null],
    ['POST', '/missions', { objectif: 'Un comparateur de filaments PETG' }],
    ['POST', '/vivre', { quoi: 'lire' }], ['POST', '/vivre', {}],
    ['POST', '/pilotage', { direction: 'les pulsars, cette semaine' }],
    ['POST', '/pilotage', { moment_libre: { actif: true, duree_s: 3600 } }],
    ['POST', '/pilotage', { moment_libre: { actif: false, duree_s: 86400 } }],
  ]);
  const before = svc.calls.length;
  await assert.rejects(a.startMission('ab'), { status: 400 });
  await assert.rejects(a.startMission('x'.repeat(401)), { status: 400 });
  await assert.rejects(a.liveNow('miner-du-bitcoin'), { status: 400 });
  await assert.rejects(a.setDirection('x'.repeat(601)), { status: 400 });
  assert.equal(svc.calls.length, before);
});

test('HTTP : les actions de la vue en direct passent par /api/autonomy avec le jeton', async t => {
  const svc = await fakeService(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-autonomie-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  await fs.writeFile(file, JSON.stringify({ autonomy: { url: svc.url }, model: { url: 'http://127.0.0.1:9' } }));
  const config = loadConfig(path.resolve('.'), { NOEUD_CONFIG: file });
  const app = await createApp({ root: path.resolve('.'), config, dataDir: path.join(dir, 'd'), workspaceDir: path.join(dir, 'w') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'Content-Type': 'application/json', 'X-Atelier-Token': token };
  assert.equal((await fetch(base + '/api/autonomy/direct?after=3')).status, 200);
  assert.equal(svc.calls.at(-1).url, '/direct?apres=3');
  assert.equal((await fetch(base + '/api/autonomy/mission', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"Un truc utile"}' })).status, 403);
  for (const [route, body, url] of [['mission', { text: 'Un truc utile' }, '/missions'], ['live', { what: 'rever' }, '/vivre'],
    ['direction', { text: 'ton mod Minecraft' }, '/pilotage'], ['free-time', { on: true, seconds: 1800 }, '/pilotage']]) {
    assert.equal((await fetch(base + `/api/autonomy/${route}`, { method: 'POST', headers, body: JSON.stringify(body) })).status, 200, route);
    assert.equal(svc.calls.at(-1).url, url);
  }
  assert.equal((await fetch(base + '/api/autonomy/mission', { method: 'POST', headers, body: '{"text":"ab"}' })).status, 400);
});
