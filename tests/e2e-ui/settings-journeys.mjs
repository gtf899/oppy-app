// Settings journeys use real HTTP and browser controls with synthetic data only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const out = path.resolve('output', 'settings-journeys'); await fs.mkdir(out, { recursive: true });
const connections = {
  name: 'OPPY', hasMemory: false, persona: () => 'Assistant de test.',
  status: async () => ({ router: { ok: true, url: 'modèle simulé' }, models: [{ id: 'test-local-64k', loaded: true, window: 65536 },
    { id: 'modele-b-27b-iq2-64k', loaded: false, window: 65536 }, { id: 'modele-b-27b-iq2-96k', loaded: false, window: 98304 }],
  defaultModel: 'test-local-64k', selectedModel: 'test-local-64k', mcp: [] }),
  pickModel: async () => 'test-local-64k',
};
const server = await startUiServer(0, { connections });
const b = await launch(); assert.ok(b, 'Chrome ou Edge nécessaire');
const checks = [];
const wait = async expression => {
  for (let i = 0; i < 100; i++) { if (await b.eval(expression)) return; await b.wait(50); }
  throw new Error(`État absent : ${expression}`);
};
const click = selector => b.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
// The categories of the list (picker on a narrow screen), and the detail pages opened from a row of their category.
const CATEGORIES = ['general', 'appearance', 'notifications', 'mia', 'model', 'voice', 'agent', 'connectors', 'automations', 'challenges', 'permissions', 'shortcuts', 'data', 'advanced', 'about'];
const DETAILS = { companion: ['mia', 'Compagnon de bureau'], work: ['mia', 'Son travail en direct'], 'mia-tools': ['connectors', 'Outils en discussion'], 'code-tools': ['connectors', 'Outils en travail'],
  skills: ['agent', 'Skills et commandes'], hooks: ['agent', 'Hooks'], devices: ['permissions', 'Appareils autorisés'], users: ['permissions', 'Profils sur ce PC'], journal: ['advanced', 'Journal'] };
const shownPage = id => `document.querySelector('#settings-body').dataset.section===${JSON.stringify(id)} && !document.querySelector('#settings-body').hasAttribute('aria-busy')`;
const section = async id => {
  if (DETAILS[id]) {
    const [parent, label] = DETAILS[id]; await section(parent);
    await b.eval(`[...document.querySelectorAll('#settings-body .srow.clickable')].find(r => r.querySelector('strong')?.textContent === ${JSON.stringify(label)}).click()`);
    await wait(shownPage(id)); return;
  }
  await b.eval(`{ const picker=document.querySelector('.settings-section-picker'); if(getComputedStyle(picker).display!=='none') { const s=picker.querySelector('select'); s.value=${JSON.stringify(id)}; s.dispatchEvent(new Event('change')); } else document.querySelector(${JSON.stringify(`[data-section="${id}"]`)}).click(); }`);
  await wait(`document.querySelector('[data-section="${id}"]').getAttribute('aria-current')==='page' && ${shownPage(id)}`);
};
try {
  await b.viewport(1440, 900); await b.goto(server.url);
  await wait(`document.querySelector('#connection-summary').textContent.includes('modèle')`);
  assert.equal(await b.eval(`document.querySelector('#app').classList.contains('inspector-closed')`), true);
  checks.push('accueil discussion sans panneau activité vide');
  await click('#connections-button'); await wait(`!document.querySelector('#settings-body').hasAttribute('aria-busy')`);
  // The list reads like the usual settings apps, in their order.
  assert.deepEqual(await b.eval(`[...document.querySelectorAll('.settings-item')].map(e => e.dataset.section)`), CATEGORIES);
  assert.deepEqual(await b.eval(`[...document.querySelectorAll('.settings-item span:nth-child(2)')].map(e => e.textContent)`), ['Général', 'Apparence', 'Notifications', 'Personnalisation', 'Modèles', 'Voix', 'Agent de code',
    'Outils et connecteurs', 'Automatisations', 'Défis', 'Confidentialité et sécurité', 'Raccourcis clavier', 'Données', 'Avancé', 'À propos']);
  assert.equal(await b.eval(`document.querySelector('#settings-body').dataset.section`), 'general', 'les Réglages s’ouvrent sur Général');
  for (const id of [...CATEGORIES, ...Object.keys(DETAILS)]) {
    await section(id);
    const text = await b.eval(`document.querySelector('#settings-body').textContent`);
    assert.ok(text.trim(), `${id} vide`);
    assert.ok(!/Cette section n’a pas pu|undefined|\[object Object\]/.test(text), `${id}: ${text}`);
  }
  checks.push('quinze catégories, neuf sous-pages ouvertes depuis leur ligne, sans erreur ni contenu technique parasite');
  // A detail page: its category stays lit in the list, the way back above the title returns to it, an old name still opens the right page.
  await section('hooks');
  assert.equal(await b.eval(`document.querySelector('[data-section="agent"]').getAttribute('aria-current')`), 'page');
  assert.equal(await b.eval(`!document.querySelector('#settings-up').hidden && document.querySelector('#settings-up').textContent`), 'Agent de code');
  await click('#settings-up'); await wait(shownPage('agent'));
  await b.eval(`location.hash = '#reglages/behavior'`); await wait(shownPage('agent'));
  await b.eval(`location.hash = '#reglages/overview'`); await wait(shownPage('general'));
  checks.push('sous-page : catégorie gardée en surbrillance, retour au-dessus du titre, anciens noms de pages compris');
  // Search reaches a setting, not only a page: the result opens its page, lights the row, and the address follows.
  const search = async text => { await b.eval(`{ const q=document.querySelector('.settings-search input'); q.value=${JSON.stringify(text)}; q.dispatchEvent(new Event('input')); }`); };
  await search('réfl');
  assert.deepEqual(await b.eval(`[...document.querySelectorAll('.settings-result strong')].map(e=>e.textContent).slice(0,2)`), ['Réflexion', 'Limite de la réflexion']);
  await search('son');
  assert.equal(await b.eval(`[...document.querySelectorAll('.settings-result strong')].some(e=>/personnalit/i.test(e.textContent))`), false, '« son » ne trouve pas « personnalité »');
  await search('réfl'); await click('.settings-result');
  await wait(`location.hash==='#reglages/model' && document.querySelector('#settings-body .is-found strong')?.textContent==='Réflexion'`);
  await search('');
  checks.push('recherche au niveau du réglage (début de mot), ligne trouvée éclairée, adresse #reglages/model');
  // A changed setting is marked and « Rétablir » brings back the default, checked on the server.
  const rowOf = t => `[...document.querySelectorAll('#settings-body .srow')].find(r => r.querySelector('strong')?.textContent === ${JSON.stringify(t)})`;
  await b.eval(`${rowOf('Limite de la réflexion')}.querySelector('input').value='1024'; ${rowOf('Limite de la réflexion')}.querySelector('input').dispatchEvent(new Event('change'))`);
  await wait(`${rowOf('Limite de la réflexion')}.classList.contains('is-modified') && !${rowOf('Limite de la réflexion')}.querySelector('.srow-reset').hidden`);
  assert.equal(server.app.harness.prefs().thinkTokens, 1024);
  await search('@modifiés');
  assert.equal(await b.eval(`[...document.querySelectorAll('.settings-result')].some(e=>e.textContent.includes('Limite de la réflexion') && e.textContent.includes('1024 tokens'))`), true);
  await search('');
  await b.eval(`${rowOf('Limite de la réflexion')}.querySelector('.srow-reset').click()`);
  for (let i = 0; i < 60 && server.app.harness.prefs().thinkTokens !== 0; i++) await b.wait(50);
  assert.equal(server.app.harness.prefs().thinkTokens, 0);
  await wait(`${rowOf('Limite de la réflexion')} && !${rowOf('Limite de la réflexion')}.classList.contains('is-modified') && ${rowOf('Limite de la réflexion')}.querySelector('input').value==='0'`);
  checks.push('réglage modifié marqué, listé par « @modifiés », « Rétablir » remet la valeur par défaut côté serveur');
  // Appearance: kept on this device, applied at once, survives a reload; the deep link opens the page.
  await section('appearance');
  await b.eval(`{ const s=document.querySelector('select[aria-label="Taille du texte"]'); s.value='110'; s.dispatchEvent(new Event('change')); }`);
  await wait(`document.documentElement.dataset.textSize==='110'`);
  assert.equal(await b.eval(`document.documentElement.dataset.theme`), 'dark', 'sombre par défaut');
  await b.eval(`{ const s=document.querySelector('select[aria-label="Thème"]'); s.value='light'; s.dispatchEvent(new Event('change')); }`);
  await wait(`document.documentElement.dataset.theme==='light' && getComputedStyle(document.body).backgroundColor==='rgb(246, 244, 238)'`);
  assert.equal(await b.eval(`document.documentElement.scrollHeight<=innerHeight+1`), true, 'le zoom ne fait pas défiler la page');
  // Effet VHS : un morceau, puis tout ; la couleur d'accent suit.
  await b.eval(`${rowOf('Lignes de balayage')}.querySelector('input').click()`);
  await wait(`document.documentElement.dataset.scanlines==='off' && getComputedStyle(document.body,'::before').backgroundImage.startsWith('radial-gradient')`);
  await b.eval(`${rowOf('Effet VHS du fond')}.querySelector('input').click()`);
  await wait(`document.documentElement.dataset.screen==='off' && getComputedStyle(document.body,'::before').content==='none' && !${rowOf('Bande qui descend')}`);
  await b.eval(`{ const s=document.querySelector('select[aria-label="Couleur d’accent"]'); s.value='slate'; s.dispatchEvent(new Event('change')); }`);
  await wait(`document.documentElement.dataset.accent==='slate' && getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()==='#1f5f8b'`);
  checks.push('page Apparence : effet VHS coupé morceau par morceau puis en entier, couleur d’accent appliquée en thème clair');
  await section('general');
  await b.eval(`{ const s=document.querySelector('select[aria-label="Touche d’envoi"]'); s.value='ctrl'; s.dispatchEvent(new Event('change')); }`);
  await wait(`JSON.parse(localStorage.getItem('noeud.appearance')).sendKey==='ctrl'`);
  await b.goto(server.url + '/?lien=1#reglages/shortcuts');  // a new address: a full load, not a hash change
  await wait(`!document.querySelector('#connections-view').hidden && document.querySelector('[data-section="shortcuts"]').getAttribute('aria-current')==='page' && !document.querySelector('#settings-body').hasAttribute('aria-busy')`);
  assert.equal(await b.eval(`document.documentElement.dataset.textSize`), '110');
  assert.equal(await b.eval(`document.documentElement.dataset.theme`), 'light', 'thème clair posé dès le chargement');
  assert.equal(await b.eval(`document.documentElement.dataset.screen`), 'off', 'effet VHS coupé dès le chargement');
  assert.equal(await b.eval(`document.documentElement.dataset.accent`), 'slate', 'accent gardé après rechargement');
  assert.match(await b.eval(`${rowOf('Envoyer le message')}.textContent`), /Ctrl.*Entrée/);
  checks.push('thème clair choisi et gardé dès le chargement, apparence gardée sur l’appareil après rechargement, lien direct #reglages/shortcuts, raccourcis suivant la touche d’envoi');
  // Reset everything, after a confirmation dialog (not the browser's confirm()).
  await section('data');
  await b.eval(`${rowOf('Rétablir les réglages par défaut')}.querySelector('button').click()`);
  await wait(`document.querySelector('.confirm-dialog')?.open`);
  await b.eval(`[...document.querySelectorAll('.confirm-dialog button')].find(x=>x.textContent==='Rétablir').click()`);
  await wait(`!document.querySelector('.confirm-dialog') && !document.documentElement.dataset.textSize && document.documentElement.dataset.theme==='dark' && ${rowOf('Rétablir les réglages par défaut')}?.textContent.includes('déjà à sa valeur')`);
  assert.equal(await b.eval(`JSON.parse(localStorage.getItem('noeud.appearance') || '{}').sendKey`), undefined);
  checks.push('« Rétablir les réglages par défaut » confirmé dans une fenêtre, appareil et serveur remis à zéro');
  await section('mia');
  assert.equal(await b.eval(`document.querySelector('#settings-body').textContent.includes('Personnalité')`), true);
  checks.push('personnalité accessible sans instantané de vie');
  await section('model');
  assert.equal(await b.eval(`document.querySelector('#ghost-chat').hidden`), true, 'le fantôme n’existe que sur la page Discuter');
  // The model and the thinking switch are chosen here and nowhere else: not in the composer, shared by chat and work.
  assert.equal(await b.eval(`!document.querySelector('#model-btn, #model-menu, #model-select, #think') && !!document.querySelector('#model-chip')`), true);
  assert.equal(await b.eval(`[...document.querySelectorAll('select[aria-label="Version du modèle"] option')].map(o => o.textContent).includes('Automatique')`), true);
  assert.equal(server.app.harness.prefs().model, '');
  await b.eval(`{ const s=document.querySelector('select[aria-label="Version du modèle"]'); s.value='test-local|q4'; s.dispatchEvent(new Event('change')); }`);
  for (let i = 0; i < 60 && !server.app.harness.prefs().model; i++) await b.wait(50);
  assert.equal(server.app.harness.prefs().model, 'test-local-64k');
  await b.eval(`[...document.querySelectorAll('#settings-body .srow')].find(r => r.querySelector('strong')?.textContent === 'Réflexion').querySelector('input[type=checkbox]').click()`);
  for (let i = 0; i < 60 && !server.app.harness.prefs().think; i++) await b.wait(50);
  assert.equal(server.app.harness.prefs().think, true);
  assert.equal(await b.eval(`!document.querySelector('#composer-badges') && document.querySelector('#model-chip').hidden`), true, 'ni modèle ni « Réfléchit » sous la saisie');
  await wait(`!!document.querySelector('select[aria-label="Contexte"]')`);
  assert.match(await b.eval(`document.querySelector('select[aria-label="Version du modèle"]').selectedOptions[0].textContent`), /^Q4$/);
  checks.push('modèle (famille puis contexte) et réflexion réglés seulement dans les Réglages, gardés par le serveur, rien à choisir dans la saisie');
  // A second model in the router: chosen in « Modèle », it keeps the 64k context and shows its own version.
  const modelSelect = 'select[aria-label="Modèle"]';
  assert.deepEqual(await b.eval(`[...document.querySelectorAll('${modelSelect} option')].map(o => o.textContent)`), ['Automatique', 'modele b 27b', 'test local']);
  await b.eval(`{ const s=document.querySelector('${modelSelect}'); s.value='modele-b-27b'; s.dispatchEvent(new Event('change')); }`);
  for (let i = 0; i < 60 && server.app.harness.prefs().model === 'test-local-64k'; i++) await b.wait(50);
  assert.equal(server.app.harness.prefs().model, 'modele-b-27b-iq2-64k');
  await wait(`document.querySelector('select[aria-label="Version du modèle"]')?.selectedOptions[0]?.textContent === 'IQ2 + MTP'`);
  await b.eval(`{ const s=document.querySelector('select[aria-label="Contexte"]'); s.value='96k'; s.dispatchEvent(new Event('change')); }`);
  for (let i = 0; i < 60 && !server.app.harness.prefs().model.endsWith('96k'); i++) await b.wait(50);
  assert.equal(server.app.harness.prefs().model, 'modele-b-27b-iq2-96k');
  await wait(`document.querySelector('${modelSelect}').selectedOptions[0].textContent === 'modele b 27b'`);
  checks.push('modèle choisi à part (modele-b), version et contexte suivent, gardés par le serveur');
  await section('agent');
  const number = 'input[aria-label="Seuil de résumé automatique"]';
  await b.eval(`{ const i=document.querySelector(${JSON.stringify(number)}); i.value=''; i.dispatchEvent(new Event('change')); }`);
  await wait(`document.querySelector(${JSON.stringify(number)}).getAttribute('aria-invalid')==='true'`);
  assert.equal(server.app.harness.prefs().autoCompact, 80);
  assert.match(await b.eval(`document.querySelector(${JSON.stringify(number)}).closest('.srow').textContent`), /entre 50 et 95/);
  await b.eval(`{ const i=document.querySelector(${JSON.stringify(number)}); i.value='75'; i.dispatchEvent(new Event('change')); }`);
  await wait(`document.querySelector(${JSON.stringify(number)}).closest('.srow').textContent.includes('Enregistré')`);
  assert.equal(server.app.harness.prefs().autoCompact, 75);
  checks.push('champ numérique vide refusé, correction enregistrée et vérifiée côté serveur');
  await section('permissions');
  const draft = 'git status *';
  await b.eval(`document.querySelector('input[aria-label="Nouveau motif : toujours autorisées"]').value=${JSON.stringify(draft)}`);
  await section('shortcuts'); await section('permissions');
  assert.equal(await b.eval(`document.querySelector('input[aria-label="Nouveau motif : toujours autorisées"]').value`), draft);
  await click('#refresh-status');
  await wait(`!document.querySelector('#refresh-status').disabled && !document.querySelector('#settings-body').hasAttribute('aria-busy')`);
  assert.equal(await b.eval(`document.querySelector('input[aria-label="Nouveau motif : toujours autorisées"]').value`), draft);
  checks.push('motif non envoyé conservé après navigation et actualisation');
  assert.equal(await b.eval(`document.querySelectorAll('.settings-item[tabindex="0"]').length`), 1);
  checks.push('section active accessible par Tab');
  await section('users');
  assert.match(await b.eval(`document.querySelector('#settings-body').textContent`), /ne limitent pas encore les accès/);
  checks.push('profils locaux sans promesse de contrôle d’accès');
  await b.eval(`document.querySelector('input[aria-label="Nom du nouvel utilisateur"]').closest('form').requestSubmit()`);
  await wait(`document.querySelector('#settings-body .sform-err[role="alert"]').textContent.includes('Écris un prénom')`);
  assert.equal(server.app.store.state.users.length, 0);
  await b.eval(`document.querySelector('input[aria-label="Nom du nouvel utilisateur"]').value='Camille'; document.querySelector('input[aria-label="Nom du nouvel utilisateur"]').closest('form').requestSubmit()`);
  await wait(`document.querySelector('#settings-body').textContent.includes('Camille') && !document.querySelector('#settings-body').hasAttribute('aria-busy')`);
  assert.equal(server.app.store.state.users.length, 1);
  assert.equal(await b.eval(`document.querySelector('input[aria-label="Nom du nouvel utilisateur"]').value`), '');
  checks.push('création de profil validée dans la page, puis formulaire vidé après succès');
  await section('data');
  const dataText = await b.eval(`document.querySelector('#settings-body').textContent`);
  assert.ok(!dataText.includes('Sauvegarde complète') || dataText.includes('restaur'));
  checks.push('portée de la sauvegarde expliquée');
  const backup = await (await fetch(server.url + '/api/backup')).json();
  const importedId = randomUUID();
  backup.data.sessions = [{ ...structuredClone(server.app.store.get(server.ids.chat)), id: importedId, title: 'Conversation importée de test' }];
  backup.data.users = []; backup.data.folders = [];
  await b.eval(`{ const file=new File([${JSON.stringify(JSON.stringify(backup))}], 'atelier-test.json', {type:'application/json'}); const dt=new DataTransfer(); dt.items.add(file); const input=document.querySelector('input[aria-label="Fichier de sauvegarde JSON"]'); input.files=dt.files; input.dispatchEvent(new Event('change')); }`);
  await wait(`document.querySelector('.restore-feedback').textContent.includes('1 conversation à ajouter')`);
  assert.equal(server.app.store.get(importedId), undefined, 'l’aperçu ne doit rien importer');
  await b.eval(`[...document.querySelectorAll('#settings-body button')].find(b=>b.textContent==='Ajouter ce qui manque').click()`);
  await wait(`document.querySelector('.restore-feedback').textContent.includes('Historique restauré')`);
  assert.equal(server.app.store.get(importedId).title, 'Conversation importée de test');
  await wait(`document.querySelector('#session-list').textContent.includes('Conversation importée de test')`);
  assert.equal(server.app.store.state.sessions.filter(s=>s.id===importedId).length, 1);
  checks.push('restauration avec aperçu sans écriture, ajout explicite et historique actualisé');
  await b.eval(`{ const file=new File(['pas du JSON'], 'invalide.json', {type:'application/json'}); const dt=new DataTransfer(); dt.items.add(file); const input=document.querySelector('input[aria-label="Fichier de sauvegarde JSON"]'); input.files=dt.files; input.dispatchEvent(new Event('change')); }`);
  await wait(`document.querySelector('.restore-feedback').textContent.includes('n’est pas un JSON valide')`);
  assert.equal(await b.eval(`[...document.querySelectorAll('#settings-body button')].find(b=>b.textContent==='Ajouter ce qui manque').hidden`), true);
  checks.push('fichier de restauration invalide refusé avec une erreur compréhensible');
  await section('agent');
  if (!process.argv.includes('--no-shots')) await b.shot(path.join(out, 'reglages-bureau.png'));
  for (const width of [768, 375, 320]) {
    await b.viewport(width, 812, width < 721);
    for (const id of ['general', 'model', 'agent', 'notifications', 'connectors', 'permissions', 'users', 'data', 'about', 'companion']) {
      await section(id);
      assert.equal(await b.eval(`document.documentElement.scrollWidth<=innerWidth`), true, `${id} déborde à ${width}`);
      assert.equal(await b.eval(`document.querySelector('#settings-body').scrollWidth<=document.querySelector('#settings-body').clientWidth+1`), true, `${id} déborde dans le panneau à ${width}`);
    }
  }
  checks.push('réglages utilisables sans débordement à 768, 375 et 320 px');
  if (!process.argv.includes('--no-shots')) { await b.viewport(375, 812, true); await section('agent'); await b.shot(path.join(out, 'reglages-mobile.png')); }
  await fs.writeFile(path.join(out, 'results.json'), JSON.stringify({ checks }, null, 2));
  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
} catch (e) {
  console.error(e);
  await b.shot(path.join(out, 'echec.png'));
  throw e;
} finally { await b.close(); await server.close(); }
