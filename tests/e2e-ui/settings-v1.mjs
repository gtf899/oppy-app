// Real browser against disposable data: exercise the settings forms end to end.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const server = await startUiServer(0);
const browser = await launch();
assert.ok(browser, 'Chrome ou Edge nécessaire');
const wait = async expression => browser.eval(`(async()=>{for(let i=0;i<100;i++){if(${expression})return true;await new Promise(r=>setTimeout(r,100));}throw new Error('Attente dépassée : '+${JSON.stringify(expression)});})()`);
const go = async page => { await browser.goto(`${server.url}/?page=${page}&time=${Date.now()}#reglages/${page}`); await wait(`document.querySelector('#settings-body')?.dataset.section === ${JSON.stringify(page)}`); };
const clickText = async text => browser.eval(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);
const fill = async (label, value) => browser.eval(`(()=>{const el=document.querySelector('[aria-label='+JSON.stringify(${JSON.stringify(label)})+']');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const savePrompt = async () => {
  await browser.eval(`document.querySelectorAll('.toast').forEach(t=>t.remove())`);
  await clickText('Enregistrer le comportement');
  await wait(`[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('Comportement enregistré.')) && !!document.querySelector('[aria-label="Prompt système"]')`);
};
try {
  await browser.viewport(1440, 900); await go('system-prompt');
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Prompt système"]').value`), server.app.customization.view().basePrompt, 'le prompt actif est chargé dans le champ');
  await fill('Nom de l’assistant', 'Test OPPY'); await fill('Prompt système', 'Réponds avec précision.');
  await fill('Instructions en discussion', 'Discussion uniquement.'); await fill('Instructions en travail', 'Travail uniquement.');
  assert.equal(await browser.eval(`document.querySelector('[data-prompt-preview="chat"]').textContent`), 'Réponds avec précision.\n\nDiscussion uniquement.', 'l’aperçu suit le brouillon');
  assert.equal(server.app.customization.assistant().systemPrompt, '', 'le brouillon ne modifie pas le serveur');
  await savePrompt();
  assert.equal(server.app.customization.assistant().systemPrompt, 'Réponds avec précision.');
  assert.equal(server.app.customization.assistant().promptMode, 'replace');
  await go('system-prompt');
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Prompt système"]').value`), 'Réponds avec précision.', 'le prompt enregistré survit au rechargement');
  await clickText('Charger la base recommandée');
  assert.equal(server.app.customization.assistant().systemPrompt, 'Réponds avec précision.', 'charger une base ne l’enregistre pas');
  await savePrompt();
  assert.equal(server.app.customization.assistant().systemPrompt, server.app.customization.view().recommended.systemPrompt);
  await fs.mkdir(path.resolve('output', 'v1-ui'), { recursive: true });
  await browser.shot(path.resolve('output', 'v1-ui', 'system-prompt.png'));
  await browser.viewport(390, 844, true);
  assert.equal(await browser.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'éditeur sans débordement mobile');
  await browser.shot(path.resolve('output', 'v1-ui', 'system-prompt-mobile.png'));
  await browser.viewport(1440, 900);
  await clickText('Rétablir le profil');
  await wait(`!!document.querySelector('.confirm-dialog')`);
  await browser.eval(`[...document.querySelectorAll('.confirm-dialog button')].find(b=>b.textContent.trim()==='Rétablir').click()`);
  await wait(`!document.querySelector('.confirm-dialog') && document.querySelector('[aria-label="Prompt système"]')?.value.startsWith('Tu es OPPY,') && document.querySelector('[aria-label="Nom de l’assistant"]')?.value === 'OPPY'`);
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Prompt système"]').value`), server.app.customization.view().basePrompt);
  assert.equal(server.app.customization.assistant().systemPrompt, '', 'le formulaire reflète le profil rétabli');
  await go('connections'); await clickText('Ajouter une connexion');
  await fill('Nom de la connexion', 'Local test'); await fill('Adresse de l’API', 'http://127.0.0.1:8888');
  await clickText('Enregistrer et utiliser'); await wait(`document.querySelector('#settings-body')?.textContent.includes('Local test')`);
  assert.equal(server.app.setup.listConnections().connections[0].url, 'http://127.0.0.1:8888');
  await go('mcp-servers'); await clickText('Ajouter un serveur MCP');
  await fill('Identifiant du serveur', 'test'); await fill('Commande', 'node');
  await clickText('Enregistrer le serveur'); await wait(`[...document.querySelectorAll('#settings-body button')].some(b => b.textContent.trim() === 'Modifier') && !document.querySelector('[aria-label="Identifiant du serveur"]')`);
  assert.equal(server.app.customization.servers().test.command, 'node');
  assert.equal(Object.hasOwn(server.app.customization.servers().test, 'timeout'), false, 'sans délai saisi les valeurs par défaut sont conservées');
  await server.app.customization.saveServer('legacy', { type: 'sse', url: 'http://127.0.0.1:1/events', label: 'Serveur historique',
    headers: { Authorization: 'Bearer private-token' }, modes: [], default: ['chat'], timeout: 500, callTimeout: 1234, startTimeout: 2500,
    maxResult: 2000, dropArgs: { search: ['unused'] }, reconnect: false, maxReconnect: 4, retryBase: 200, reconnectBase: 300 });
  await go('mcp-servers');
  await browser.eval(`[...document.querySelectorAll('#settings-body .srow')].find(row=>row.querySelector('strong')?.textContent==='Serveur historique').querySelector('button').click()`);
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Transport"]').value`), 'sse', 'le transport historique est affiché');
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Disponible dans"]').value`), 'none', 'aucun mode ne reste aucun mode');
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Délai commun (ms)"]').value`), '500', 'les délais valides restent modifiables');
  await browser.eval(`document.querySelector('[aria-label="Transport"]').scrollIntoView({block:'center'})`);
  await browser.shot(path.resolve('output', 'v1-ui', 'mcp-edit-desktop.png'));
  await browser.viewport(390, 844, true);
  await browser.eval(`document.querySelector('[aria-label="Transport"]').scrollIntoView({block:'start'})`);
  assert.equal(await browser.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'formulaire MCP sans débordement sur mobile');
  await browser.shot(path.resolve('output', 'v1-ui', 'mcp-edit-mobile.png'));
  await fill('Nom affiché', 'Serveur historique modifié'); await clickText('Enregistrer le serveur');
  await wait(`!document.querySelector('[aria-label="Identifiant du serveur"]') && document.querySelector('#settings-body')?.textContent.includes('Serveur historique modifié')`);
  const legacy = server.app.customization.servers().legacy;
  assert.deepEqual({ type: legacy.type, modes: legacy.modes, default: legacy.default, timeout: legacy.timeout,
    callTimeout: legacy.callTimeout, startTimeout: legacy.startTimeout, maxResult: legacy.maxResult, dropArgs: legacy.dropArgs,
    reconnect: legacy.reconnect, maxReconnect: legacy.maxReconnect, retryBase: legacy.retryBase, reconnectBase: legacy.reconnectBase, headers: legacy.headers },
  { type: 'sse', modes: [], default: ['chat'], timeout: 500, callTimeout: 1234, startTimeout: 2500, maxResult: 2000,
    dropArgs: { search: ['unused'] }, reconnect: false, maxReconnect: 4, retryBase: 200, reconnectBase: 300, headers: { Authorization: 'Bearer private-token' } },
  'modifier un serveur conserve son transport, ses paramètres avancés et ses secrets');
  server.app.customization.patchTool('read_file', { modes: [] });
  await go('tool-definitions');
  await browser.eval(`document.querySelector('[aria-label="Description de read_file"]').closest('details').open=true`);
  assert.equal(await browser.eval(`document.querySelector('[aria-label="Modes de read_file"]').value`), 'none');
  await browser.eval(`document.querySelector('[aria-label="Description de read_file"]').closest('form').requestSubmit()`);
  await wait(`document.querySelector('[aria-label="Description de read_file"]').closest('form').querySelector('.integration-feedback')?.textContent.includes('Enregistré')`);
  assert.deepEqual(server.app.customization.view().tools.find(t => t.name === 'read_file').modes, [], 'aucun mode reste désactivé après enregistrement');
  await browser.viewport(390, 844, true); await go('mcp-servers');
  assert.equal(await browser.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'pas de débordement mobile');
  await browser.shot(path.resolve('output', 'v1-ui', 'mcp-mobile.png'));
  const oldStatus = server.app.harness.connections.status.bind(server.app.harness.connections);
  server.app.harness.connections.status = async (...args) => ({ ...(await oldStatus(...args)), router: { ok: true, url: 'https://example.com' },
    models: [{ id: 'vendor/alpha', loaded: false }, { id: 'vendor/beta', loaded: false }], selectedModel: 'vendor/alpha' });
  await go('model');
  await wait(`!!document.querySelector('select[aria-label="Modèle"] option[value="vendor/beta"]')`);
  assert.equal(await browser.eval(`document.querySelector('#settings-body').textContent.includes('IQ3 compact')`), false, 'les modèles distants ne présentent pas les réglages du routeur local');
  await browser.goto(`${server.url}/?invalid=1#reglages/%E0%A4%A`);
  await wait(`document.querySelector('#settings-body')?.dataset.section && !document.querySelector('#settings-body')?.hasAttribute('aria-busy')`);
  assert.equal(await browser.eval(`document.querySelector('#connections-view').hidden`), false, 'un lien tronqué laisse les réglages accessibles');
  console.log('Parcours V1 : prompt, connexion, serveur MCP, modèle distant et mobile vérifiés.');
} finally { await browser.close(); await server.close(); }
