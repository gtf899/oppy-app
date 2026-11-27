// A fresh installation, a real browser and a local simulated model. No personal data or external service.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';
import { launch } from './cdp.mjs';

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-new-user-'));
const output = path.resolve('output/new-user'); await fs.mkdir(output, { recursive: true });
let calls = 0;
const model = http.createServer(async (req, res) => {
  if (req.url === '/v1/models') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'modele-test-64k' }] })); }
  if (req.url === '/v1/chat/completions') {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw); if (request.max_tokens !== 40) calls++;
    res.setHeader('Content-Type', 'text/event-stream');
    return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Voici une explication simple.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }
  res.writeHead(404); res.end();
});
await new Promise(r => model.listen(0, '127.0.0.1', r));
const config = structuredClone(DEFAULTS); config.source = path.join(base, 'oppy.config.json');
config.model.url = `http://127.0.0.1:${model.address().port}`;
const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace'),
  setupFetch: async () => { throw new Error('Serveur absent dans ce test'); } });
await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${app.server.address().port}`;
const b = await launch(); assert.ok(b, 'Chrome ou Edge est nécessaire');
// Ordinary journey tests suppress the automatic first-run dialog. This one exercises it as a new visitor.
await b.send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator,'webdriver',{get:()=>false});localStorage.setItem('noeud.appearance',JSON.stringify({boot:false,reduceMotion:true,homeTyping:false,screenEffect:false}));" });
const checks = [];
const ev = expression => b.eval(expression);
const click = selector => ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
const textButton = label => ev(`[...document.querySelectorAll('#setup-dialog button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`);
const wait = expression => ev(`(async()=>{for(let i=0;i<160;i++){if(${expression})return;await new Promise(r=>setTimeout(r,50));}throw new Error('Attente depassee: '+${JSON.stringify(expression)});})()`);
const type = text => ev(`(()=>{const p=document.querySelector('#prompt');p.value=${JSON.stringify(text)};p.dispatchEvent(new Event('input',{bubbles:true}));})()`);
try {
  await b.viewport(1365, 900); await b.goto(url);
  await wait(`document.querySelector('#setup-dialog')?.open && document.querySelector('#setup-title').textContent==='Bienvenue dans OPPY'`);
  await textButton('Commencer'); await wait(`document.querySelector('#setup-title').textContent==='Comment veux-tu te connecter ?'`);
  await ev(`[...document.querySelectorAll('#setup-dialog button')].find(b=>b.textContent.includes('Garder le modèle actuel')).click()`);
  await wait(`document.querySelector('#setup-title').textContent==='Tu peux commencer'`);
  assert.equal(await ev(`document.querySelectorAll('.setup-steps li').length`), 2);
  await b.shot(path.join(output, 'connexion-prete-bureau.png'));
  await textButton('Personnaliser d’abord'); await wait(`document.querySelector('#setup-title').textContent==='Comment veux-tu l’appeler ?'`);
  assert.equal(await ev(`document.querySelectorAll('.setup-steps li').length`), 7, 'le parcours personnalisé reste accessible');
  await textButton('Retour');
  await ev(`[...document.querySelectorAll('#setup-dialog button')].find(b=>b.textContent.includes('Garder le modèle actuel')).click()`);
  await textButton('Commencer à discuter'); await wait(`!document.querySelector('#setup-dialog').open`);
  const marker = JSON.parse(await fs.readFile(path.join(base, 'data/onboarding.json'), 'utf8'));
  assert.equal(marker.assistant.name, 'OPPY'); assert.equal(marker.user.name, null); assert.equal(marker.life, false);
  assert.equal(calls, 0, 'aucun message envoyé par le guide');
  checks.push('connexion existante vers la saisie en trois choix, identité facultative, fonctions en arrière-plan désactivées');

  await click('[data-term="help"]'); await wait(`document.querySelector('#help-dialog').open`);
  assert.equal(await ev(`document.querySelector('.help-shortcuts').open`), false);
  await b.shot(path.join(output, 'aide-bureau.png'));
  await ev(`[...document.querySelectorAll('#help-body button')].find(b=>b.textContent==='Comprendre un sujet').click()`);
  await wait(`document.querySelector('#prompt').value.includes('Explique-moi un sujet simplement')`);
  assert.equal(calls, 0, 'un exemple est un brouillon, pas un envoi');
  await click('[data-term="help"]');
  await ev(`[...document.querySelectorAll('#help-body button')].find(b=>b.textContent==='Rédiger un message').click()`);
  assert.equal(await ev(`document.querySelector('#prompt').value.startsWith('Explique-moi')`), true, 'le brouillon ne peut pas être écrasé');
  await type('Explique-moi simplement les saisons.'); await click('#send');
  await wait(`document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('Voici une explication simple.')`);
  assert.equal(calls, 1); checks.push('exemple modifiable, brouillon préservé, première réponse sans commande ni raccourci');
  await b.goto(url); await wait(`document.querySelector('#model-chip').title.includes('modele-test-64k')`);
  assert.equal(await ev(`Boolean(document.querySelector('#setup-dialog')?.open)`), false, 'le premier démarrage ne revient pas');

  await b.viewport(390, 844, true); await b.wait(300); await click('#menu-toggle');
  await click('#sidebar [data-term="help"]'); await wait(`document.querySelector('#help-dialog').open`); await b.wait(300);
  assert.equal(await ev(`document.querySelector('#sidebar').classList.contains('open')`), false);
  assert.equal(await ev(`document.documentElement.scrollWidth<=innerWidth`), true);
  await b.shot(path.join(output, 'aide-mobile.png'));
  await ev(`[...document.querySelectorAll('#help-body button')].find(b=>b.textContent==='Choisir un dossier').click()`);
  await wait(`document.querySelector('#folder-dialog').open`); await click('#use-sandbox');
  await wait(`!document.querySelector('#folder-dialog').open && document.querySelector('#folder-name').textContent==='Espace d’essai'`);
  await click('#perm-chip'); await wait(`document.querySelector('#permission-dialog').open`);
  await b.shot(path.join(output, 'autorisations-mobile.png'));
  assert.equal(await ev(`document.querySelector('#perm-chip').dataset.perm`), 'ask');
  await click('#permission-dialog [data-mode="plan"]'); await wait(`!document.querySelector('#permission-dialog').open`);
  assert.equal(await ev(`document.querySelector('#perm-chip').dataset.perm`), 'plan');
  checks.push('aide tactile, dossier d’essai et autorisations explicites accessibles sans clavier');
  await click('#menu-toggle'); await click('#sidebar [data-term="help"]');
  await ev(`[...document.querySelectorAll('#help-body button')].find(b=>b.textContent==='Vérifier la connexion').click()`);
  await wait(`!document.querySelector('#connections-view').hidden && document.querySelector('#settings-title').textContent.includes('Mod')`);
  checks.push('récupération : accès direct aux réglages de connexion');
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ checks }, null, 2));
} finally {
  await b.close();
  app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await app.release();
  model.closeAllConnections(); await new Promise(r => model.close(r));
  assert.ok(base.startsWith(path.join(os.tmpdir(), 'oppy-new-user-')));
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
