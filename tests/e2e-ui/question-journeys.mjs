// Browser journey for ask_user: the question card shows its answers, waits, and the chosen answer reaches the model. No GPU.
// Run: node tests/e2e-ui/question-journeys.mjs [dossier-pour-les-captures]
import assert from 'node:assert/strict';
import path from 'node:path';
import { setup } from './live-helpers.mjs';

const shots = process.argv[2] || null;
const h = await setup();
const { server, b, ev, click, wait, send, idle } = h;
const checks = [];
try {
  await click('#mode-work'); await wait(`document.querySelector('#mode-work').getAttribute('aria-pressed')==='true'`);
  await h.open(server.ids.work);

  await send('pose une question');
  await wait(`!!document.querySelector('.approval.question')`);
  assert.match(await ev(`document.querySelector('.question-text').textContent`), /jeu Snake ou une notification/);
  assert.deepEqual(await ev(`[...document.querySelectorAll('.approval.question .approval-actions button')].map(x => x.textContent)`), ['Un jeu Snake', 'Une notification']);
  assert.equal(await ev(`!!document.querySelector('.question-input')`), true);
  assert.equal(await ev(`document.querySelector('.question-input').getAttribute('aria-label')`), 'Ta réponse');
  assert.equal(await ev(`document.querySelector('.question-own button').disabled`), true);
  assert.equal(await ev(`document.querySelector('#stop').hidden`), false); // the run is waiting, not finished
  assert.doesNotMatch(await ev(`document.querySelector('#thread').textContent + document.querySelector('#event-list').textContent + document.querySelector('#statusbar').textContent`), /ask_user|entre deux étapes/i);
  checks.push('la carte affiche la question, deux réponses proposées et un champ libre');
  if (shots) await b.shot(path.join(shots, 'question-carte.png'));

  await b.goto(server.url);
  await wait(`!!document.querySelector('.approval.question')`);
  assert.doesNotMatch(await ev(`document.querySelector('#thread').textContent + document.querySelector('#event-list').textContent`), /ask_user/);
  checks.push('la question reste disponible après rechargement sans ligne technique');

  await b.viewport(390, 844);
  await wait(`innerWidth === 390`);
  await ev(`new Promise(resolve => setTimeout(resolve, 300))`); // laisser finir la transition de navigation
  assert.equal(await ev(`(()=>{const card=document.querySelector('.approval.question');const r=card.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && card.scrollWidth<=card.clientWidth})()`), true);
  if (shots) await b.shot(path.join(shots, 'question-mobile.png'));
  assert.equal(await ev(`(()=>{const card=document.querySelector('.approval.question'), text=card.querySelector('.question-text'), choice=card.querySelector('.approval-actions button'); const oldText=text.textContent, oldChoice=choice.textContent; text.textContent='Question très longue '.repeat(20); choice.textContent='option'.repeat(100); const fits=card.scrollWidth<=card.clientWidth && choice.scrollWidth<=choice.clientWidth; text.textContent=oldText; choice.textContent=oldChoice; return fits})()`), true);
  checks.push('la question et ses commandes tiennent sur mobile');
  await b.viewport(1440, 900);

  await click('.approval.question .btn-primary');
  await wait(`!document.querySelector('.approval.question')`);
  await idle();
  const thread = await ev(`document.querySelector('#thread').textContent`);
  assert.match(thread, /Réponse reçue/); assert.match(thread, /Un jeu Snake/);
  assert.doesNotMatch(thread, /ask_user/);
  checks.push('la réponse choisie arrive au modèle et la carte disparaît');

  await send('pose une question encore');
  await wait(`!!document.querySelector('.approval.question')`);
  await ev(`(()=>{window.questionTestFetch=window.fetch;window.fetch=(url,...args)=>String(url).endsWith('/answer')?Promise.reject(new Error('Connexion interrompue')):window.questionTestFetch(url,...args)})()`);
  await click('.approval.question .btn-primary');
  await wait(`!!document.querySelector('#toasts .toast') && !document.querySelector('.approval.question .btn-primary').disabled`);
  assert.equal(await ev(`document.querySelector('.question-own button').disabled`), true);
  await ev(`window.fetch=window.questionTestFetch`);
  checks.push('une erreur de connexion laisse la question disponible pour réessayer');
  await ev(`(()=>{const i=document.querySelector('.question-input');i.value='Plutôt un Pong';i.dispatchEvent(new Event('input',{bubbles:true}));i.focus();})()`);
  assert.equal(await ev(`document.querySelector('.question-own button').disabled`), false);
  await h.press('Enter');
  await wait(`!document.querySelector('.approval.question')`); await idle();
  assert.match(await ev(`document.querySelector('#thread').textContent`), /Plutôt un Pong/);
  await h.open(server.ids.work);
  assert.doesNotMatch(await ev(`document.querySelector('#thread').textContent`), /ask_user/);
  checks.push('une réponse écrite à la main (Entrée) fonctionne aussi');
  console.log(JSON.stringify({ ok: true, checks }, null, 2));
} catch (error) {
  if (shots) await b.shot(path.join(shots, 'question-echec.png')).catch(() => {});
  console.error(JSON.stringify({ checks, error: error.message, ui: await ev(`document.querySelector('#thread').textContent.slice(-300)`).catch(() => null) }, null, 2));
  process.exitCode = 1;
} finally { await h.close(); }
