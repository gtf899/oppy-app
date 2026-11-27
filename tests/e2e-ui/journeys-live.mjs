// Browser journeys against the fake model server (streams, tools, errors, cuts, slow answers). No GPU.
// Run: node tests/e2e-ui/journeys-live.mjs   (about 2 minutes)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setup } from './live-helpers.mjs';

const checks = [];
const h = await setup();
const { fake, server, b, ev, click, type, value, wait, text, press, send, idle } = h;
const notice = () => text('#chat-notice');
const ids = server.ids;
const settled = async () => { await idle(); for (let i = 0; i < 100 && server.app.harness.active.size; i++) await b.wait(50); };
const mode = async m => { await click('#mode-' + m); await wait(`document.querySelector('#mode-seg').dataset.mode==='${m}' && document.querySelector('#mode-${m}').getAttribute('aria-pressed')==='true'`); await b.wait(150); };
const run = async (name, fn) => { await fn(); checks.push(name); };
try {
  await run('premier lancement : accueil, envoi grisé sans texte', async () => {
    await click('#new-chat');
    assert.equal(await ev(`!document.querySelector('#welcome').hidden`), true);
    assert.equal(await ev(`document.querySelector('#send').disabled`), true);
    await type('x'); assert.equal(await ev(`document.querySelector('#send').disabled`), false); await type('');
  });

  await run('erreurs du modèle : messages en français, sans code ni JSON bruts', async () => {
    await send('erreur503 essai'); await wait(`document.querySelector('#stop').hidden && !document.querySelector('#chat-notice').hidden`);
    assert.match(await notice(), /pas prêt/); assert.doesNotMatch(await notice(), /HTTP|\{|"error"/);
    await send('erreur500 essai'); await wait(`document.querySelector('#stop').hidden && /interne/.test(document.querySelector('#chat-notice').textContent)`);
    assert.doesNotMatch(await notice(), /HTTP|\{|"error"/);
    await send('coupure essai'); await wait(`document.querySelector('#stop').hidden && /connexion/i.test(document.querySelector('#chat-notice').textContent)`);
    assert.doesNotMatch(await notice(), /terminated/);
    assert.match(await text('#resume-text'), /connexion/i);
  });

  await run('modèle coupé puis revenu : brouillon intact, avertissement levé au retour', async () => {
    await click('#new-chat'); await type('brouillon important');
    fake.down = true; await click('#refresh-status'); await wait(`!document.querySelector('#chat-notice').hidden && /ne répond pas/.test(document.querySelector('#chat-notice').textContent)`);
    assert.equal(await value(), 'brouillon important');
    fake.down = false; await b.wait(3200); await ev(`dispatchEvent(new Event('focus'))`);
    await wait(`document.querySelector('#chat-notice').hidden`); assert.equal(await value(), 'brouillon important'); await type('');
  });

  await run('serveur d’OPPY redémarré : message clair, saisie conservée, reprise sans rechargement', async () => {
    const port = server.app.server.address().port;
    await type('message pendant la panne');
    await new Promise(r => { server.app.server.close(r); server.app.server.closeAllConnections(); });
    await press('Enter'); await wait(`!document.querySelector('#chat-notice').hidden || document.querySelector('#toasts').textContent.length>0`);
    await b.wait(300);
    const shown = (await notice()) + (await text('#toasts'));
    assert.match(shown, /OPPY ne répond plus/); assert.doesNotMatch(shown, /Failed to fetch/);
    assert.equal(await value(), 'message pendant la panne');
    await new Promise(r => server.app.server.listen(port, '127.0.0.1', r));
    await press('Enter'); await wait(`document.querySelector('#thread').textContent.includes('Réponse : message pendant la panne')`); await idle();
  });

  await run('flux : le fil ne remonte pas, « Revenir en bas », sélection conservée', async () => {
    await send('long texte'); await wait(`document.querySelectorAll('#thread .message.assistant').length>0 && document.querySelector('#thread').textContent.includes('Ligne 3 ')`);
    await wait(`document.querySelector('#transcript').scrollHeight>document.querySelector('#transcript').clientHeight+500`);
    await wait(`document.querySelector('#transcript').scrollHeight-document.querySelector('#transcript').scrollTop-document.querySelector('#transcript').clientHeight<200`, 40);
    assert.equal(await ev(`document.querySelector('#jump-end').hidden`), true);
    // A real wheel gesture: since 28/10 only the reader's gestures leave the end (a position set by code does not).
    const r = await ev(`(() => { const t = document.querySelector('#transcript').getBoundingClientRect(); return { x: Math.round(t.left + t.width / 2), y: Math.round(t.top + t.height / 2) }; })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: -300 }); // the gesture that leaves the end
    await b.wait(100);
    await ev(`document.querySelector('#transcript').scrollTop=0`); // then straight to the top, while the stream still runs
    await wait(`!document.querySelector('#jump-end').hidden && document.querySelector('#transcript').scrollTop<50`);
    await ev(`(()=>{const body=[...document.querySelectorAll('#thread .message.assistant .message-body')].at(-1);const r=document.createRange();r.setStart(body.firstChild.firstChild||body,0);r.setEnd(body.firstChild.firstChild||body,Math.min(5,(body.firstChild.firstChild||body).length||0));const s=getSelection();s.removeAllRanges();s.addRange(r);window.__sel=s.toString();})()`);
    await b.wait(600);
    assert.equal(await ev(`getSelection().toString()===window.__sel && window.__sel.length>0`), true, 'sélection perdue pendant le flux');
    assert.equal(await ev(`document.querySelector('#transcript').scrollTop<50`), true, 'le fil a été ramené en bas malgré la lecture');
    await ev(`getSelection().removeAllRanges()`);
    await click('#jump-end'); await wait(`document.querySelector('#transcript').scrollHeight-document.querySelector('#transcript').scrollTop-document.querySelector('#transcript').clientHeight<60`);
    assert.equal(await ev(`document.querySelector('#jump-end').hidden`), true, 'bouton encore visible');
    await idle();
  });

  await run('annulation par Échap puis reprise ; régénérer ; modifier le dernier message', async () => {
    await click('#new-chat'); await send('lent un'); await wait(`document.querySelector('#prompt').value===''`);
    await press('Escape'); await wait(`document.querySelector('#stop').hidden && !document.querySelector('#resume-bar').hidden`);
    await click('#resume-btn'); await wait(`document.querySelector('#resume-bar').hidden && document.querySelector('#stop').hidden`);
    assert.equal(await ev(`[...document.querySelectorAll('#thread .message.user')].some(m => m.textContent.includes('/resume'))`), false, '« /resume » ne s’affiche pas dans le fil');
    const before = fake.calls.length;
    await ev(`document.querySelector('.message-actions [aria-label="Régénérer la réponse"]').click()`);
    for (let i = 0; i < 100 && fake.calls.length <= before; i++) await b.wait(50);
    assert.ok(fake.calls.length > before, 'régénération sans appel au modèle'); await idle();
    await ev(`document.querySelector('.user-actions [aria-label="Modifier le dernier message"]').click()`);
    await wait(`document.querySelector('#prompt').value.length>0`); assert.match(await value(), /resume/); await type('');
  });

  await run('approbation d’une commande au clavier, titre d’onglet, annonce vocale', async () => {
    await mode('work'); await h.open(ids.work);
    await send('lance une commande'); await wait(`!!document.querySelector('.approval')`);
    assert.match(await ev('document.title'), /^Accord demandé/);
    assert.equal(await ev(`document.activeElement.classList.contains('btn-primary')`), true);
    await wait(`/accord/.test(document.querySelector('#sr-live').textContent)`);
    await press('Enter'); await idle();
    assert.equal(await ev('document.title'), 'OPPY');
    assert.equal(await ev(`document.querySelector('#thread').textContent.includes('bonjour')`), true);
  });

  await run('refus d’une commande : le travail continue sans la lancer', async () => {
    await send('lance une commande encore'); await wait(`!!document.querySelector('.approval')`);
    await ev(`[...document.querySelectorAll('.approval button')].find(x=>x.textContent==='Refuser').click()`); await idle();
    assert.equal(await ev(`!document.querySelector('.approval')`), true);
  });

  await run('écriture de fichier : panneau Modifications puis annulation', async () => {
    await send('crée un fichier'); await wait(`document.querySelector('#stop').hidden===false`).catch(() => {});
    await b.wait(300);
    if (await ev(`!!document.querySelector('.approval')`)) await ev(`document.querySelector('.approval .btn-primary').click()`);
    await idle(); await wait(`!document.querySelector('#changes-block').hidden`);
    assert.match(await text('#changes-list'), /note-test\.txt/);
    await ev(`window.confirm=()=>true`); await click('#revert-all'); await wait(`!/note-test/.test(document.querySelector('#changes-list').textContent)`);
    await assert.rejects(fs.stat(path.join(server.app.store.get(ids.work).folder, 'note-test.txt')));
  });

  await run('réflexion : bloc repliable ; plan et jobs vides ne gênent pas', async () => {
    await mode('chat'); await click('#new-chat'); await send('réflexion demandée'); await idle();
    assert.equal(await ev(`!!document.querySelector('.thinking summary')`), true);
    assert.match(await ev(`document.querySelector('.thinking-body').textContent`), /deux angles/);
  });

  await run('barre latérale : épingler, archiver, dupliquer, supprimer avec annulation', async () => {
    const row = title => `[...document.querySelectorAll('.session-row')].find(r=>r.querySelector('.session-item').title.startsWith(${JSON.stringify(title)}))`;
    const menu = async (title, label) => {
      await ev(`${row(title)}.querySelector('.row-more').click()`);
      await wait(`!!document.querySelector('.ctxmenu')`);
      await ev(`[...document.querySelectorAll('.ctxmenu-item')].find(x=>x.textContent===${JSON.stringify(label)}).click()`);
    };
    await menu('Autre idée', 'Épingler'); await wait(`/Épinglées/.test(document.querySelector('#session-list').textContent)`);
    await menu('Autre idée', 'Archiver'); await wait(`/Afficher les archivées \\(1\\)/.test(document.querySelector('#session-list').textContent)`);
    await menu('Discussion avec un titre', 'Dupliquer'); await wait(`[...document.querySelectorAll('.session-item')].filter(x=>x.title.startsWith('Discussion avec un titre')).length>=2`);
    const count = () => server.app.store.state.sessions.filter(x => x.title.startsWith('Discussion avec un titre')).length;
    assert.equal(count(), 2);
    // delete + undo
    await menu('Discussion avec un titre', 'Supprimer');
    await wait(`/supprimée/.test(document.querySelector('#toasts').textContent)`);
    await ev(`[...document.querySelectorAll('#toasts button')].find(x=>x.textContent==='Annuler').click()`);
    await wait(`/Suppression annulée/.test(document.querySelector('#toasts').textContent)`);
    assert.equal(count(), 2, 'supprimée malgré l’annulation');
    // delete for real
    await menu('Discussion avec un titre', 'Supprimer'); await b.wait(7600);
    assert.equal(count(), 1, 'la suppression n’a pas eu lieu');
  });

  await run('dossier : récents proposés, chemin inexistant refusé en français', async () => {
    await mode('work'); await click('#folder-chip'); await wait(`document.querySelector('#folder-dialog').open && document.querySelectorAll('#folder-recent .folder-row').length>0`).catch(() => {});
    await ev(`(()=>{const i=document.querySelector('#folder-path');i.value='Z:\\\\dossier\\\\inexistant';document.querySelector('#folder-form').requestSubmit();})()`);
    await wait(`!document.querySelector('#folder-error').hidden`);
    assert.doesNotMatch(await text('#folder-error'), /ENOENT|Error:/); await click('#close-folder');
  });

  await run('commandes / et pièces jointes : menu, refus groupé, retrait', async () => {
    await type('/'); await wait(`!document.querySelector('#slash-menu').hidden`);
    await press('Escape'); assert.equal(await ev(`document.querySelector('#slash-menu').hidden`), true); await type('');
    await ev(`(()=>{const dt=new DataTransfer();[new File(['x'],'a.exe',{type:'application/x-msdownload'}),new File(['%PDF'],'b.pdf',{type:'application/pdf'}),new File(['ok'],'ok.txt',{type:'text/plain'})].forEach(f=>dt.items.add(f));window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));})()`);
    await wait(`/Non joint/.test(document.querySelector('#toasts').textContent)`);
    assert.equal(await ev(`document.querySelectorAll('#toasts .toast').length`) >= 1, true);
    assert.match(await text('#attach-tray'), /ok\.txt/);
    await ev(`document.querySelector('#attach-tray .icon-btn').click()`); assert.equal(await ev(`document.querySelector('#attach-tray').hidden`), true);
  });

  await run('conversation de 500 messages : ouverture rapide, DOM raisonnable, flux fluide', async () => {
    const s = server.app.store.create('chat'); s.title = 'Longue conversation'; const now = Date.now();
    for (let i = 0; i < 250; i++) s.messages.push({ role: 'user', content: `Question ${i}`, at: now - (500 - 2 * i) * 1000 }, { role: 'assistant', content: `## Réponse ${i}\n\n- un\n- **deux**\n\n\`\`\`js\nconst a = ${i};\n\`\`\``, at: now - (499 - 2 * i) * 1000 });
    server.app.store.save(); await b.goto(server.url); await mode('chat');
    const t0 = Date.now(); await h.open(s.id); await wait(`document.querySelectorAll('#thread .message').length>=500`);
    const ms = Date.now() - t0; const nodes = await ev(`document.getElementsByTagName('*').length`);
    assert.ok(ms < 2000, `ouverture ${ms} ms`); assert.ok(nodes < 20000, `${nodes} nœuds`);
    await send('long encore');
    const gap = await ev(`(async()=>{let max=0,last=performance.now();const end=performance.now()+2000;while(performance.now()<end){await new Promise(r=>requestAnimationFrame(r));const n=performance.now();max=Math.max(max,n-last);last=n;}return max})()`);
    assert.ok(gap < 400, `image bloquée ${Math.round(gap)} ms`); await idle();
    const after = await ev(`document.getElementsByTagName('*').length`); assert.ok(after < nodes + 400, `fuite DOM : ${nodes} -> ${after}`);
    console.log(`  (500 messages : ouverture ${ms} ms, ${nodes} nœuds, pire image ${Math.round(gap)} ms)`);
  });

  await run('clavier seul : tout contrôle visible a un nom, le focus est visible', async () => {
    await b.goto(server.url);
    const unnamed = await ev(`[...document.querySelectorAll('button,a[href],input,select,textarea,summary,[role=button]')].filter(e=>e.offsetParent!==null||e.getClientRects().length).filter(e=>!(e.getAttribute('aria-label')||e.getAttribute('aria-labelledby')||e.title||e.textContent.trim()||e.placeholder||(e.labels&&e.labels.length)||e.type==='hidden')).map(e=>e.id||e.className)`);
    assert.deepEqual(unnamed, [], 'contrôles sans nom accessible : ' + unnamed.join(', '));
    const trail = []; const hidden = [];
    for (let i = 0; i < 24; i++) {
      await press('Tab');
      const r = await ev(`(()=>{const e=document.activeElement;const c=getComputedStyle(e);return{tag:e.tagName,id:e.id||e.className.toString().slice(0,30)||(e.tagName.toLowerCase()+'['+(e.getAttribute('aria-label')||e.textContent.trim().slice(0,20))+']'),ring:(c.outlineStyle!=='none'&&parseFloat(c.outlineWidth)>0)||c.boxShadow!=='none'||!!e.closest('.side-search,.search,.composer,.settings-search'),visible:!!e.getClientRects().length}})()`);
      if (r.tag === 'BODY') break;  // the cycle ended: focus left the page
      trail.push(r.id); if (!r.ring) hidden.push(r.id);
    }
    assert.deepEqual(hidden, [], 'focus sans anneau visible : ' + hidden.join(', '));
    assert.ok(trail.filter(x => x.includes('session-item')).length <= 1, 'la liste des conversations coûte plusieurs tabulations : ' + trail.join(' > '));
    assert.ok(trail.includes('prompt'), 'la saisie n’est pas atteinte en 24 tabulations : ' + trail.join(' > '));
    await ev(`document.querySelector('#session-search').focus()`); await press('ArrowDown');
    assert.equal(await ev(`document.activeElement.classList.contains('session-item')`), true); await press('ArrowDown');
    assert.equal(await ev(`document.querySelectorAll('.session-item[tabindex="0"]').length`), 1, 'plus d’un arrêt de tabulation dans la liste');
  });

  await run('tablette et mobile : pas de débordement, saisie visible', async () => {
    for (const [w, hgt] of [[768, 1024], [375, 812]]) {
      await b.viewport(w, hgt, w < 720); await b.wait(300);
      assert.equal(await ev(`document.documentElement.scrollWidth<=innerWidth`), true, `débordement à ${w}`);
      const r = await ev(`(()=>{const r=document.querySelector('#prompt').getBoundingClientRect();return r.bottom<=innerHeight&&r.right<=innerWidth&&r.width>100})()`);
      assert.equal(r, true, `saisie hors écran à ${w}`);
    }
    await b.viewport(1440, 900);
  });

  await run('plan affiché, détail d’outil gardé ouvert, F2 renomme, collage et image trop lourde', async () => {
    await mode('work'); await h.open(ids.work); await wait(`document.querySelector('#model-chip').title.includes('fake-local-64k')`);
    await send('lance une commande'); await wait(`!!document.querySelector('.approval')`); await click('.approval .btn-primary'); await settled();
    await ev(`document.querySelector('.tool[data-name="run_command"] .tool-detail').open=true`);
    await send('fais un plan'); await settled();
    assert.match(await text('#plan-list'), /Écrire/); assert.equal(await text('#plan-count'), '1/3');
    assert.equal(await ev(`document.querySelector('.tool[data-name="run_command"] .tool-detail').open`), true, 'détail refermé au re-rendu');
    await ev(`document.querySelector('.session-item[aria-current="page"]').focus()`); await press('F2');
    await wait(`document.querySelector('#rename-dialog').open`);
    await ev(`(()=>{document.querySelector('#rename-input').value='Titre par F2';document.querySelector('#rename-form').requestSubmit();})()`);
    await wait(`document.querySelector('#conversation-title').textContent==='Titre par F2'`);
    await ev(`(()=>{const dt=new DataTransfer();dt.items.add(new File(['x'],'p.png',{type:'image/png'}));document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));})()`);
    await wait(`/Image/.test(document.querySelector('#attach-tray').textContent)`);
    await ev(`document.querySelector('#attach-tray .icon-btn').click()`);
    await ev(`(()=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(9*1024*1024)],'lourde.png',{type:'image/png'}));window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));})()`);
    await wait(`document.querySelector('#toasts').textContent.includes('lourde.png (image de plus de 8 Mo)')`);
  });

  await run('réglages : navigation sans perte de saisie, panneau d’activité masqué', async () => {
    await b.goto(server.url); await click('#connections-button'); await b.wait(500);
    assert.equal(await ev(`document.querySelector('#app').classList.contains('inspector-closed')`), true);
    await ev(`document.querySelector('.settings-item[data-section="permissions"]').click()`); await wait(`!!document.querySelector('#settings-body .slist input')`);
    await ev(`(()=>{const i=document.querySelector('#settings-body .slist input');i.value='npm test *';})()`);
    await ev(`document.querySelector('.settings-item[data-section="shortcuts"]').click()`); await b.wait(300);
    await ev(`document.querySelector('.settings-item[data-section="permissions"]').click()`); await wait(`!!document.querySelector('#settings-body .slist input')`);
    assert.equal(await ev(`document.querySelector('#settings-body .slist input').value`), 'npm test *');
    await click('[data-view="chat"]').catch(() => {});
  });

  await run('états vides : aucune conversation', async () => {
    for (const x of [...server.app.store.state.sessions]) server.app.store.remove(x.id);
    await b.goto(server.url); await mode('chat');
    assert.match(await text('#session-list'), /discussions viendront ici/);
    assert.equal(await ev(`!document.querySelector('#welcome').hidden`), true);
    await mode('work'); assert.match(await text('#session-list'), /Aucune session|Ajoute un dossier de projet/);
    // The memory lives in Réglages › Personnalisation › Mémoire commune: its page answers, configured or not.
    await b.goto(server.url + '#reglages/memory'); await wait(`/./.test(document.querySelector('#settings-body').textContent)`);
  });

  await run('textes : aucun résidu technique visible', async () => {
    const body = await ev(`document.body.innerText`);
    assert.doesNotMatch(body, /undefined|\[object|NaN|Failed to fetch|ENOENT/);
  });

  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ checks, error: error.message, at: String(error.stack).split('\n').find(l => l.includes('journeys-live')), ui: await ev(`({notice:document.querySelector('#chat-notice').textContent,toasts:document.querySelector('#toasts').textContent,thread:document.querySelector('#thread').textContent.slice(-300)})`).catch(() => null) }, null, 2));
  process.exitCode = 1;
} finally { await h.close(); }
