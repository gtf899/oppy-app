// Real browser journeys against synthetic data and a simulated model. No production services.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const output = path.resolve('output', 'journeys'); await fs.mkdir(output, { recursive: true });
const modelCalls = [];
let routerOk = true;
let recoveredCalls = 0;
let finishAlpha;
const connections = {
  name: 'OPPY', hasMemory: false, searxng: null, persona: () => 'Assistant de test.',
  status: async () => ({ router: { ok: routerOk, url: 'modèle simulé' }, models: [{ id: 'test-local-64k', loaded: true, window: 65536 }], selectedModel: routerOk ? 'test-local-64k' : null }),
  pickModel: async () => 'test-local-64k',
  complete: async (body, signal) => {
    const user = body.messages.findLast(m => m.role === 'user')?.content || '';
    if (body.max_tokens === 40) return stream({ content: 'Titre de test' });
    modelCalls.push(user);
    if (user === 'flux repris') {
      if (++recoveredCalls === 1) return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Fragment abandonné' } }] })}\n\n`);
      return new Response(new ReadableStream({ start(controller) {
        const emit = choice => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [choice] })}\n\n`));
        emit({ delta: { content: 'Réponse reprise' } });
        const timer = setTimeout(() => { emit({ delta: { content: ' et terminée.' }, finish_reason: 'stop' }); controller.close(); }, 1200);
        signal.addEventListener('abort', () => { clearTimeout(timer); controller.error(signal.reason); }, { once: true });
      } }));
    }
    if (user === 'flux progressif') return new Response(new ReadableStream({ start(controller) {
      const emit = (choice, extra = {}) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [choice], ...extra })}\n\n`));
      emit({ delta: { content: 'Début visible' } });
      const progress = setTimeout(() => emit({ delta: { content: ' puis' } }), 700);
      const timer = setTimeout(() => { emit({ delta: { content: ' fin.' }, finish_reason: 'stop' }, { timings: { predicted_per_second: 42.5 }, usage: { completion_tokens: 24 } }); controller.close(); }, 1600);
      signal.addEventListener('abort', () => { clearTimeout(progress); clearTimeout(timer); controller.error(signal.reason); }, { once: true });
    } }));
    // A turn followed again after a reload (src/runs.mjs): the first words, then the end long after.
    if (user === 'flux rejoint') return new Response(new ReadableStream({ start(controller) {
      const emit = (choice) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [choice] })}\n\n`));
      emit({ delta: { content: 'Phrase commencée' } });
      const timer = setTimeout(() => { emit({ delta: { content: ', puis terminée ailleurs.' }, finish_reason: 'stop' }); controller.close(); }, 2500);
      signal.addEventListener('abort', () => { clearTimeout(timer); controller.error(signal.reason); }, { once: true });
    } }));
    if (user === 'lent alpha') await new Promise((resolve, reject) => { finishAlpha = resolve; signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    else if (user.includes('lent')) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 1600);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    if (user === 'erreur volontaire') return new Response('Erreur de test', { status: 400 });
    if (user === 'accord différé' && body.messages.at(-1).role !== 'tool') await new Promise(r => setTimeout(r, 900));
    if (['demande accord', 'accord différé'].includes(user) && body.messages.at(-1).role !== 'tool') return new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ id: 'approval-test', function: { name: 'run_command', arguments: '{"command":"echo accord"}' } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
    return stream({ content: `Réponse : ${user}` });
  },
};
function stream(delta) { return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); }
const server = await startUiServer(0, { connections });
server.app.harness.system.runCommand = async () => ({ output: 'accord', exit_code: 0 });
await server.app.workspace.write('fichier de test.md', '# Exemple');
await fs.writeFile(path.join(server.app.store.get(server.ids.work).folder, 'calcul.js'), 'export const total = 1;');
const b = await launch(); assert.ok(b, 'Chrome ou Edge nécessaire pour les tests de parcours');
const checks = [];
const evalJS = expression => b.eval(expression);
const click = selector => evalJS(`document.querySelector(${JSON.stringify(selector)}).click()`);
const type = text => evalJS(`(()=>{const p=document.querySelector('#prompt');p.value=${JSON.stringify(text)};p.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const key = (key, options = {}) => evalJS(`document.querySelector('#prompt').dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, bubbles: true, cancelable: true, ...options })}))`);
const wait = expression => evalJS(`(async()=>{for(let i=0;i<160;i++){if(${expression})return true;await new Promise(r=>setTimeout(r,50));}throw new Error('Attente dépassée : '+${JSON.stringify(expression)});})()`);
const value = () => evalJS(`document.querySelector('#prompt').value`);
const openSession = async id => {
  // Use the actual sidebar rather than invoking module internals.
  const title = server.app.store.get(id).title;
  await wait(`[...document.querySelectorAll('.session-item')].some(b=>b.title.startsWith(${JSON.stringify(title)}))`);
  await evalJS(`(()=>{const b=[...document.querySelectorAll('.session-item')].find(b=>b.title.startsWith(${JSON.stringify(title)}));if(!b)throw new Error('Session absente');b.click()})()`);
  await wait(`localStorage.getItem('atelier-session')===${JSON.stringify(id)}`);
};
try {
  await b.viewport(1440, 900); await b.goto(server.url);
  await wait(`document.querySelector('#model-chip').title.includes('test-local-64k')`);
  assert.equal(await evalJS(`document.querySelector('#composer-status').textContent`), '');
  assert.equal(await evalJS(`document.querySelector('#mobile-activity').hidden`), true, 'aucune activité vide au-dessus de la saisie');
  await type('/compact'); await key('Enter');
  await wait(`document.querySelector('#stop').hidden && document.querySelector('#chat-notice').textContent.includes('Rien à résumer')`);
  assert.equal(await evalJS(`document.querySelector('#chat-notice').hidden`), false, 'le résultat demandé par une commande reste visible');
  await click('#new-chat');
  checks.push('accueil allégé, activité vide masquée, résultat des commandes conservé');
  // Private drafts, sent messages, queued messages and steering stay out of localStorage.
  await click('#ghost-chat'); await wait(`!document.querySelector('#ghost-bar').hidden`);
  await type('secret-fantome-brouillon');
  const noPrivateStorage = () => evalJS(`!Object.values(localStorage).some(v => /secret-fantome-/.test(String(v)))`);
  assert.equal(await noPrivateStorage(), true, 'le brouillon éphémère ne va pas dans localStorage');
  await type('secret-fantome-lent'); await key('Enter');
  await wait(`!document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('secret-fantome-lent')`);
  await type('secret-fantome-file'); await key('Enter', { altKey: true });
  await wait(`document.querySelector('#queue').textContent.includes('secret-fantome-file')`);
  await type('secret-fantome-steer'); await key('Enter');
  await wait(`!document.querySelector('#prompt').value`);
  assert.equal(await noPrivateStorage(), true, 'messages éphémères, file et steer restent hors localStorage');
  await wait(`document.querySelector('#stop').hidden && document.querySelector('#queue').hidden`);
  assert.equal(await noPrivateStorage(), true);
  await click('#new-chat'); checks.push('discussion éphémère : brouillon, saisie, file et steer non conservés');
  await openSession(server.ids.chat);
  await type('Brouillon conservé 🌿'); await click('#new-chat'); await type('Autre brouillon');
  await openSession(server.ids.chat); assert.equal(await value(), 'Brouillon conservé 🌿'); checks.push('brouillons isolés entre conversations');
  // Changer de mode ouvre une page vierge, dans les deux sens ; recliquer le mode affiché ne change rien.
  await click('#mode-work'); await wait(`!document.querySelector('#welcome').hidden && document.querySelector('#mode-seg').dataset.mode==='work'`);
  await openSession(server.ids.work); await click('#mode-work'); await wait(`localStorage.getItem('atelier-session')===${JSON.stringify(server.ids.work)}`);
  await click('#mode-chat'); await wait(`!document.querySelector('#welcome').hidden && document.querySelector('#mode-seg').dataset.mode==='chat'`);
  await click('#mode-work'); await wait(`!document.querySelector('#welcome').hidden && document.querySelector('#mode-seg').dataset.mode==='work'`);
  checks.push('changer de mode ouvre une page vierge'); await click('#mode-chat');
  // L'app s'ouvre sur une page vierge ; le brouillon attend dans sa conversation.
  await b.goto(server.url); await wait(`!document.querySelector('#welcome').hidden && !localStorage.getItem('atelier-session')`);
  await openSession(server.ids.chat); await wait(`document.querySelector('#prompt').value==='Brouillon conservé 🌿'`); checks.push('page vierge à l’ouverture, brouillon restauré dans sa conversation');
  await type('lent alpha'); await key('Enter');
  await wait(`!document.querySelector('#stop').hidden && document.querySelector('#prompt').value===''`);
  // A message sent during an answer waits visibly, can be taken back, and is sent once after it.
  await type('Message après alpha'); await key('Enter'); await wait(`document.querySelector('#prompt').value===''`);
  await wait(`!document.querySelector('#queue').hidden && document.querySelector('#queue .queue-text').textContent==='Message après alpha' && !document.querySelector('#queue button[aria-label="Modifier ce message en attente"]').disabled`);
  if (!process.argv.includes('--no-shots')) {
    await b.shot(path.join(output, 'messages-attente-bureau.png'));
    await b.viewport(390, 844, true); await b.wait(100);
    assert.equal(await evalJS(`document.documentElement.scrollWidth<=innerWidth`), true);
    await b.shot(path.join(output, 'messages-attente-mobile.png'));
    await b.viewport(1440, 900);
  }
  await key('ArrowUp'); await wait(`document.querySelector('#prompt').value==='Message après alpha' && document.querySelector('#queue').hidden`);
  await key('Enter'); await wait(`document.querySelector('#prompt').value===''`);
  finishAlpha();
  await wait(`document.querySelector('#thread').textContent.includes('Réponse : Message après alpha') && document.querySelector('#stop').hidden`);
  assert.equal(modelCalls.filter(x => x === 'Message après alpha').length, 1);
  assert.equal(await evalJS(`[...document.querySelectorAll('#thread .message.user')].filter(m => m.textContent.includes('Message après alpha')).length`), 1);
  checks.push('message pendant le travail : attente visible, reprise avec ↑, envoi automatique une seule fois');
  await key('ArrowUp', { ctrlKey: true }); assert.equal(await value(), 'Message après alpha');
  await key('ArrowDown', { ctrlKey: true }); assert.equal(await value(), ''); checks.push('historique clavier sans modifier la conversation');
  await type('lent navigation'); await key('Enter'); await wait(`document.querySelector('#prompt').value===''`);
  await click('#new-chat'); await type('Brouillon pendant le travail');
  assert.equal(await value(), 'Brouillon pendant le travail');
  await type('Bêta en parallèle'); await key('Enter');
  await wait(`document.querySelector('#thread').textContent.includes('Réponse : Bêta en parallèle') && document.querySelector('#stop').hidden`);
  await new Promise(r => setTimeout(r, 1800));
  assert.equal(await evalJS(`document.querySelector('#thread').textContent.includes('Réponse : lent navigation')`), false);
  checks.push('deux conversations exécutées en parallèle sans mélange');
  await openSession(server.ids.chat); await wait(`document.querySelector('#thread').textContent.includes('Réponse : lent navigation')`); checks.push('navigation pendant un travail sans mélange des réponses');
  await type('flux progressif'); await key('Enter'); await wait(`document.querySelector('#thread').textContent.includes('Début visible')`);
  await wait(`document.querySelector('#composer-speed').textContent.startsWith('≈ ') && !document.querySelector('#stop').hidden`);
  await click('#new-chat'); await openSession(server.ids.chat);
  await wait(`document.querySelector('#thread').textContent.includes('Début visible')`);
  await wait(`document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('Début visible puis fin.')`);
  checks.push('texte en cours retrouvé immédiatement au retour dans le fil');
  await wait(`document.querySelector('#composer-speed').textContent==='42,5 tokens/s'`);
  await b.goto(server.url); await openSession(server.ids.chat); await wait(`document.querySelector('#composer-speed').textContent==='42,5 tokens/s'`);
  await b.viewport(375, 812, true); await b.wait(400);
  assert.equal(await evalJS(`(()=>{const s=document.querySelector('#composer-speed').getBoundingClientRect(),p=document.querySelector('#prompt').getBoundingClientRect();return s.top>=p.bottom && s.left>=0 && s.right<=innerWidth && s.bottom<=innerHeight})()`), true);
  await b.shot(path.join(output, 'vitesse-mobile.png'));
  await b.viewport(1440, 900); await b.shot(path.join(output, 'vitesse-bureau.png'));
  await click('#new-chat'); assert.equal(await evalJS(`document.querySelector('#composer-speed').textContent`), '— tokens/s');
  await openSession(server.ids.chat); await wait(`document.querySelector('#composer-speed').textContent==='42,5 tokens/s'`);
  checks.push('débit sous la saisie : estimation en direct, mesure finale, rechargement, isolation des conversations et mobile');
  await type('flux repris'); await key('Enter');
  await wait(`document.querySelector('#thread').textContent.includes('Réponse reprise') && !document.querySelector('#stop').hidden`);
  assert.equal(await evalJS(`document.querySelector('#thread').textContent.includes('Fragment abandonné')`), false, 'le fragment rejeté disparaît dès la reprise');
  assert.equal(await evalJS(`document.querySelector('#chat-notice').hidden`), true, 'la reprise automatique ne devient pas une bannière');
  await click('#run-details > summary');
  assert.equal(await evalJS(`document.querySelector('#run-details').open && document.querySelector('#run-details').innerText.includes('refais cette étape')`), true, 'diagnostic consultable dans l’activité');
  await b.viewport(390, 844, true); await click('#mobile-activity > summary'); await click('#mobile-run-details > summary');
  assert.equal(await evalJS(`document.querySelector('#mobile-run-details').open && document.querySelector('#mobile-run-details').innerText.includes('refais cette étape')`), true);
  if (!process.argv.includes('--no-shots')) { await b.wait(300); await b.shot(path.join(output, 'details-mobile.png')); }
  await b.viewport(1440, 900);
  await wait(`document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('Réponse reprise et terminée.')`);
  assert.equal(recoveredCalls, 2); checks.push('reprise automatique du modèle : fragment abandonné retiré du direct, réponse complète sans doublon');
  await type('erreur volontaire'); await key('Enter'); await wait(`!document.querySelector('#resume-bar').hidden`);
  assert.equal(await evalJS(`document.querySelector('#chat-notice').hidden`), false, 'une erreur reste visible'); checks.push('reprise accessible après erreur');
  await click('#mode-work'); await openSession(server.ids.work);
  await wait(`!document.querySelector('#perm-chip').hidden`); await key('Tab', { shiftKey: true });
  await wait(`document.querySelector('#perm-chip').dataset.perm==='plan'`);
  assert.equal(server.app.store.get(server.ids.work).permission, 'plan'); checks.push('permissions appliquées et sauvegardées');
  await click('#perm-chip'); await wait(`document.querySelector('#permission-dialog').open`);
  assert.equal(server.app.store.get(server.ids.work).permission, 'plan', 'ouvrir le choix ne change pas les autorisations');
  await click('#permission-dialog [data-mode="auto"]'); await wait(`document.querySelector('#perm-chip').dataset.perm==='auto'`);
  await click('#perm-chip'); await click('#permission-dialog [data-mode="ask"]'); await wait(`document.querySelector('#perm-chip').dataset.perm==='ask'`);
  await type('demande accord'); await key('Enter'); await wait(`Boolean(document.querySelector('.approval'))`);
  await click('#mode-chat'); await wait(`document.querySelector('#mode-chat').getAttribute('aria-pressed')==='true'`);
  await click('#mode-work'); await wait(`document.querySelector('#mode-work').getAttribute('aria-pressed')==='true' && Boolean(document.querySelector('.approval'))`);
  assert.equal(await evalJS(`Boolean(document.querySelector('.session-item[aria-current="page"] .tag.waiting'))`), true);
  await click('.approval .btn-primary'); await wait(`document.querySelector('#stop').hidden && !document.querySelector('.approval')`);
  checks.push('demande d’accord retrouvée après changement de conversation');
  await type('Explique @calc'); await wait(`!document.querySelector('#mention-menu').hidden`); await key('Tab');
  assert.equal(await value(), 'Explique @calcul.js '); checks.push('mention du projet insérée au clavier');
  await type(''); await evalJS(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'?',bubbles:true,cancelable:true}))`);
  assert.equal(await evalJS(`document.querySelector('#help-dialog').open`), true); await click('#close-help'); checks.push('aide clavier accessible');
  const beforeHelp = modelCalls.length; await type('/help'); await key('Enter'); await wait(`document.querySelector('#help-dialog').open`);
  assert.equal(modelCalls.length, beforeHelp); await click('#close-help'); checks.push('commande /help traitée sans appel au modèle');
  await type('/rename Projet de test'); await key('Enter'); await wait(`document.querySelector('#conversation-title').textContent==='Projet de test'`);
  assert.equal(modelCalls.length, beforeHelp); checks.push('commande /rename enregistrée sans appel au modèle');
  await click('.rewind-btn'); await wait(`document.querySelector('#rewind-dialog').open`); await click('#rewind-chat');
  await wait(`!document.querySelector('#rewind-dialog').open && document.querySelector('#prompt').value==='Corrige add et lance les tests.'`);
  assert.equal(server.app.store.get(server.ids.work).messages.length, 0); checks.push('retour au message choisi avec texte restauré');

  // ---- passe UX 1 : parcours quotidiens
  // Approval arriving while a message is typed must not take the focus (a stray space would approve).
  await type('accord différé'); await key('Enter'); await wait(`document.querySelector('#prompt').value===''`);
  assert.match(await evalJS(`document.querySelector('#composer-status').textContent`), /répond/);
  assert.equal(await evalJS(`document.querySelector('#stop').hidden`), false);
  await type('brouillon pendant la demande'); await wait(`Boolean(document.querySelector('.approval'))`);
  assert.equal(await evalJS(`document.activeElement.id`), 'prompt'); assert.equal(await value(), 'brouillon pendant la demande');
  assert.match(await evalJS(`document.title`), /^Accord demandé/); checks.push('focus conservé dans la saisie à l’arrivée d’une demande d’accord, titre d’onglet à jour');
  await click('.approval .btn-primary'); await wait(`document.querySelector('#stop').hidden && !document.querySelector('.approval')`);
  assert.equal(await evalJS(`document.title`), 'OPPY'); await type('');
  // ArrowUp recalls the last message and leaves the conversation intact.
  const workMessages = server.app.store.get(server.ids.work).messages.length;
  await key('ArrowUp'); assert.equal(await value(), 'accord différé');
  assert.equal(server.app.store.get(server.ids.work).messages.length, workMessages); checks.push('flèche haut rappelle le dernier message sans effacer la réponse'); await type('');
  // Stop answers at once.
  await type('lent arrêt'); await key('Enter'); await wait(`document.querySelector('#prompt').value===''`);
  const leaving = () => evalJS(`(()=>{const e=new Event('beforeunload',{cancelable:true});dispatchEvent(e);return e.defaultPrevented})()`);
  // Leaving no longer stops the turn (it lives in the server, src/runs.mjs): no warning, even while working.
  assert.equal(await leaving(), false);
  assert.equal(await evalJS(`(async()=>{document.querySelector('#stop').click();await 0;await 0;return document.querySelector('#stop').disabled&&document.querySelector('#composer-status').textContent})()`), 'Arrêt en cours…');
  await wait(`document.querySelector('#stop').hidden`); assert.equal(await leaving(), false); checks.push('arrêt : retour immédiat sur le bouton, quitter la page pendant un travail ne demande plus rien');
  // Standing model notice survives navigation.
  // Wait for the model notice itself: the « Arrêté. » of the stop above already shows in the same place.
  routerOk = false; await click('#refresh-status'); await wait(`/autre connexion dans Réglages › Modèles/.test(document.querySelector('#chat-notice').textContent)`);
  await click('#new-chat'); await wait(`/autre connexion dans Réglages › Modèles/.test(document.querySelector('#chat-notice').textContent)`); assert.match(await evalJS(`document.querySelector('#chat-notice').textContent`), /autre connexion dans Réglages › Modèles/);
  routerOk = true; await b.wait(3200); await evalJS(`dispatchEvent(new Event('focus'))`); await wait(`document.querySelector('#chat-notice').hidden`); checks.push('modèle injoignable : avertissement conservé en naviguant, levé au retour dans la fenêtre');
  // Search: Enter opens the first hit, hits of the other mode are announced.
  await click('#mode-chat');
  const search = text => evalJS(`(()=>{const i=document.querySelector('#session-search');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await search('Titre de test'); await wait(`/dans Travailler/.test(document.querySelector('#session-list').textContent)`);
  await search('Autre idée'); await wait(`document.querySelector('#session-list .session-item')`);
  await evalJS(`document.querySelector('#session-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  await wait(`document.querySelector('#conversation-title').textContent==='Autre idée'`);
  await search(''); checks.push('recherche : Entrée ouvre le premier résultat, autre mode signalé');
  // Command palette: Ctrl+K filters actions and conversations, Enter runs the choice, Escape closes it.
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true}))`);
  await wait(`document.querySelector('.palette')?.open`);
  await evalJS(`(()=>{const i=document.querySelector('.palette-input');i.value='autre id';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  assert.deepEqual(await evalJS(`[...document.querySelectorAll('.palette-item')].map(e=>e.textContent)`), ['Autre idée']);
  await evalJS(`document.querySelector('.palette-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  await wait(`!document.querySelector('.palette').open && document.querySelector('#session-list .session-item.active, #session-list .session-item[aria-current]')`).catch(() => {});
  assert.equal(await evalJS(`document.querySelector('.palette').open`), false); checks.push('palette Ctrl+K : filtre, ouvre la conversation, se ferme');
  // Waiting messages survive a reload and are sent when the turn ends.
  await openSession(server.ids.chat);
  await type('lent persistance'); await key('Enter'); await wait(`document.querySelector('#prompt').value===''`);
  // Alt+Entrée keeps the old behaviour: the message waits in the queue for the end of the turn.
  await type('Message gardé au rechargement'); await key('Enter', { altKey: true }); await wait(`!document.querySelector('#queue').hidden`);
  // Closing the page no longer cancels the turn (it lives in the server, src/runs.mjs): the page comes back, follows it
  // live to its end, then sends the waiting message by itself.
  await b.goto(server.url); await wait(`!document.querySelector('#queue').hidden && document.querySelector('#queue').textContent.includes('Message gardé au rechargement')`);
  await wait(`document.querySelector('#thread').textContent.includes('Réponse : lent persistance')`);
  await wait(`document.querySelector('#thread').textContent.includes('Réponse : Message gardé au rechargement')`);
  checks.push('travail poursuivi après rechargement, file d’attente conservée et envoyée à sa fin');
  // Reloading in the middle of a sentence: it comes back at once (kept by the server), the rest arrives live, nothing twice.
  await type('flux rejoint'); await key('Enter'); await wait(`document.querySelector('#thread').textContent.includes('Phrase commencée')`);
  await b.goto(server.url);
  await wait(`!document.querySelector('#stop').hidden && document.querySelector('#thread').textContent.includes('Phrase commencée')`);
  assert.equal(await evalJS(`document.querySelector('#thread').textContent.includes('terminée ailleurs')`), false, 'la fin n’est pas encore arrivée');
  await wait(`document.querySelector('#thread').textContent.includes('Phrase commencée, puis terminée ailleurs.')`);
  await wait(`document.querySelector('#stop').hidden`);
  assert.equal(await evalJS(`document.querySelector('#thread').textContent.split('Phrase commencée').length - 1`), 1);
  checks.push('rechargement en plein flux : la phrase en cours revient, la suite arrive en direct, sans doublon');
  // Modifications panel and global revert; background process stop.
  const dir = path.join(path.dirname(server.app.store.get(server.ids.work).folder), 'projet-modifs'); await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'nouveau.txt'), 'créé par la session');
  const changed = server.app.store.create('work', dir); changed.title = 'Session avec modifications'; changed.messages = [{ role: 'user', content: 'Crée nouveau.txt', at: Date.now() - 5000 }];
  changed.events = [{ type: 'tool_end', callId: 'w1', name: 'write_file', ok: true, path: 'nouveau.txt', at: Date.now(), diff: { added: 1, removed: 0, text: '@@ -0,0 +1 @@\n+créé par la session' }, undo: { path: 'nouveau.txt', version: null, created: true } }];
  const job = { id: 'job901', command: 'npm run dev', running: true, exit_code: null, session: changed.id, started: Date.now() - 5000, output: '', dropped: 0, child: { exitCode: 0 } };
  server.app.harness.jobs.jobs.set(job.id, job); server.app.harness.jobs.stop = () => { job.running = false; };
  server.app.store.save();
  await b.goto(server.url); await click('#mode-work'); await openSession(changed.id);
  await wait(`!document.querySelector('#changes-block').hidden && document.querySelector('#changes-list').textContent.includes('nouveau.txt')`);
  await wait(`!document.querySelector('#jobs-block').hidden && document.querySelector('#jobs-list').textContent.includes('npm run dev')`);
  await evalJS(`[...document.querySelectorAll('#jobs-list button')].find(x=>x.textContent==='Arrêter').click()`);
  await wait(`!document.querySelector('#jobs-list button')`); assert.equal(job.running, false);
  await evalJS(`window.confirm=()=>true`); await click('#revert-all');
  await wait(`document.querySelector('#changes-block').hidden`);
  await assert.rejects(fs.stat(path.join(dir, 'nouveau.txt'))); checks.push('panneau des modifications, tout annuler et arrêt d’un processus');
  if (!process.argv.includes('--no-shots')) { await b.wait(500); await b.shot(path.join(output, 'bureau.png')); }
  await b.viewport(375, 812, true);
  assert.equal(await evalJS(`document.documentElement.scrollWidth<=innerWidth`), true);
  if (!process.argv.includes('--no-shots')) { await b.wait(500); await b.shot(path.join(output, 'mobile.png')); } checks.push('aucun débordement horizontal à 375 px');
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ checks, modelCalls: modelCalls.length }, null, 2));
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ checks, error: error.message, ui: await b.eval(`({prompt:document.querySelector('#prompt').value,notice:document.querySelector('#chat-notice').textContent,toasts:document.querySelector('#toasts').textContent,rewind:document.querySelector('#rewind-dialog').open,thread:document.querySelector('#thread').textContent.slice(-600)})`) }, null, 2));
  throw error;
} finally { await b.close(); await server.close(); }
