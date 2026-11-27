// La bulle des travaux au-dessus de la saisie, dans un vrai navigateur, contre un faux service de travaux.
// Données inventées uniquement : aucun service ni aucune conversation de production.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const output = path.resolve('output', 'board'); await fs.mkdir(output, { recursive: true });
const now = Date.now();
const jobs = [{ session: 's1', objectif: 'Un jeu de snake en Python avec score', dossier: 'D:\\essai\\snake', nom_dossier: 'snake', cree: now - 60_000,
  statut: 'attend_accord', activite: null, accord: { id: 'p1', type: 'bash', quoi: 'python snake.py --test', toujours: ['python *'] },
  question: null, fichiers: [{ fichier: 'snake.py', ajouts: 42, retraits: 0 }], resume: '', erreur: '' }];
const calls = []; let enabled = true;
const service = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => { raw += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/vitesse') return res.end(JSON.stringify({ tps: 52.3, busy: true, model: 'test' }));
    if (req.method === 'GET') return res.end(JSON.stringify({ chantiers: jobs, dossierMia: 'D:\\essai', chantierActif: enabled }));
    const body = JSON.parse(raw || '{}'); calls.push({ url: req.url, body });
    if (req.url === '/dossier-mia') enabled = body.chantier !== false;
    if (req.url === '/chantiers/accord') Object.assign(jobs[0], { statut: 'travaille', accord: null, activite: { verbe: 'modifie', cible: 'snake.py', outil: 'edit', en_cours: true } });
    res.end('{"ok":true}');
  });
});
await new Promise(r => service.listen(0, '127.0.0.1', r));
const server = await startUiServer(0, { boardUrl: `http://127.0.0.1:${service.address().port}` });
const b = await launch(); assert.ok(b, 'Chrome ou Edge nécessaire pour les tests de parcours');
const evalJS = expression => b.eval(expression);
const wait = expression => evalJS(`(async()=>{for(let i=0;i<120;i++){if(${expression})return true;await new Promise(r=>setTimeout(r,50));}throw new Error('Attente dépassée : '+${JSON.stringify(expression)});})()`);
const checks = [];
try {
  await b.viewport(1440, 900); await b.goto(server.url);
  await wait(`!document.querySelector('#board').hidden`);
  assert.match(await evalJS(`document.querySelector('#board .board-pill').textContent`), /Chantier · snake/);
  assert.equal(await evalJS(`document.querySelector('#board').nextElementSibling.id`), 'composer', 'la bulle est juste au-dessus de la saisie');
  checks.push('la bulle apparaît au-dessus de la saisie avec le nom du dossier');
  assert.match(await evalJS(`document.querySelector('#board .board-ask-cmd').textContent`), /python snake\.py --test/);
  await wait(`document.title.startsWith('⚠ 1 à valider')`);
  checks.push('la commande demandée et le titre d’onglet « à valider » sont visibles sans ouvrir le détail');
  if (!process.argv.includes('--no-shots')) { await b.wait(300); await b.shot(path.join(output, 'accord.png')); }
  await evalJS(`[...document.querySelectorAll('#board button')].find(x=>x.textContent==='Autoriser').click()`);
  await wait(`document.querySelector('#board .board-pill.travaille')`);
  assert.deepEqual(calls, [{ url: '/chantiers/accord', body: { session: 's1', demande: 'p1', reponse: 'once' } }]);
  assert.match(await evalJS(`document.querySelector('#board .board-state').textContent`), /modifie snake\.py/);
  assert.equal(await evalJS(`!document.querySelector('#board .board-ask')`), true);
  checks.push('« Autoriser » répond au service et la bulle passe à « modifie snake.py »');
  await wait(`document.querySelector('#board .board-speed').textContent==='52 tok/s'`);
  checks.push('la vitesse en direct s’affiche dans la pastille (52 tok/s)');
  if (!process.argv.includes('--no-shots')) { await b.wait(300); await b.shot(path.join(output, 'en-cours.png')); }
  // « Finis maintenant » : un message à l'agent, une seule fois, sans couper le travail
  await evalJS(`[...document.querySelectorAll('#board button')].find(x=>x.textContent==='Finis maintenant').click()`);
  await wait(`[...document.querySelectorAll('#board button')].some(x=>x.textContent==='Envoyé ✓')`);
  await b.wait(500);
  assert.deepEqual(calls.at(-1), { url: '/chantiers/presser', body: { session: 's1' } });
  checks.push('« Finis maintenant » envoie le message à l’agent qui code, une seule fois');
  // L'interrupteur « je veux un chantier »
  assert.equal(await evalJS(`document.querySelector('#board .board-switch').getAttribute('aria-checked')`), 'true');
  await evalJS(`document.querySelector('#board .board-switch').click()`);
  await wait(`document.querySelector('#board .board-switch').getAttribute('aria-checked')==='false'`);
  await b.wait(400);
  assert.deepEqual(calls.at(-1), { url: '/dossier-mia', body: { chantier: false } });
  await evalJS(`document.querySelector('#board .board-switch').click()`);
  await b.wait(500);
  assert.deepEqual(calls.at(-1), { url: '/dossier-mia', body: { chantier: true } });
  checks.push('l’interrupteur coupe puis rétablit les chantiers');
  await evalJS(`document.querySelector('#board .board-pill').click()`);
  await wait(`document.querySelector('#board .board-panel')`);
  assert.match(await evalJS(`document.querySelector('#board .board-panel').textContent`), /Un jeu de snake en Python/);
  await evalJS(`[...document.querySelectorAll('#board .board-panel button')].find(x=>x.textContent==='Arrêter').click()`);
  const avant = calls.length;
  await b.wait(300);
  assert.equal(calls.length, avant, 'le premier clic sur Arrêter ne fait que demander confirmation');
  await evalJS(`[...document.querySelectorAll('#board .board-panel button')].find(x=>x.textContent==='Confirmer l’arrêt').click()`);
  await wait(`true`); await b.wait(400);
  assert.deepEqual(calls.at(-1), { url: '/chantiers/arreter', body: { session: 's1' } });
  checks.push('l’arrêt demande une confirmation puis arrête le travail');
  await b.viewport(375, 812, true);
  assert.equal(await evalJS(`document.documentElement.scrollWidth<=innerWidth`), true);
  checks.push('aucun débordement horizontal à 375 px');
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} finally { await b.close(); await server.close(); service.close(); }
