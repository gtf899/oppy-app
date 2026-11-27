// Real browser and HTTP, synthetic companion only. Never starts the desktop renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';
import { launch } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'output', 'companion-journeys'); await fs.mkdir(out, { recursive: true });
const temp = await fs.mkdtemp(path.join(out, 'data-'));
const actions = [];
const state = { configured: true, available: true, supported: true, running: false, visible: false, paused: false, state: 'stopped', asset_mode: 'static_preview', missing_clips: ['walking'], x: .82, y: 1 };
const companion = {
  configured: true, status: async () => ({ ...state }), close() {},
  async control(action) {
    actions.push(action);
    if (action === 'start') Object.assign(state, { running: true, visible: true, state: 'idle' });
    if (action === 'quit') Object.assign(state, { running: false, visible: false, state: 'stopped' });
    if (action === 'hide') state.visible = false; if (action === 'show') state.visible = true;
    if (action === 'pause') state.paused = true; if (action === 'resume') state.paused = false;
    return { accepted: true };
  },
  act: async args => { actions.push(args.action); return { accepted: state.running, reason: 'Arrêté' }; },
  verify: async () => ({ prepared: true, desktop_started: false }),
};
const config = structuredClone(DEFAULTS);
config.assistant.name = 'Ava'; // the settings show the profile's name
config.companion = { directory: path.resolve(root, '../compagnon-mia'), python: process.execPath };
const connections = { name: 'Ava', hasMemory: false, searxng: null,
  status: async () => ({ router: { ok: true }, models: [], mcp: [] }), persona: () => '', memory: () => [] };
const app = await createApp({ config, companion, connections, dataDir: path.join(temp, 'data'), workspaceDir: path.join(temp, 'workspace'), gpu: async () => [] });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const browser = await launch(); assert.ok(browser, 'Chrome ou Edge nécessaire pour ce test');
const checks = [];
async function wait(expression) {
  for (let i = 0; i < 100; i++) { if (await browser.eval(expression)) return; await browser.wait(50); }
  throw new Error('État absent : ' + expression);
}
async function clickText(text) {
  await browser.eval(`[...document.querySelectorAll('#settings-body button')].find(b => b.textContent === ${JSON.stringify(text)}).click()`);
  await wait(`!document.querySelector('#settings-body').hasAttribute('aria-busy')`);
  await browser.wait(700);
}
try {
  await browser.viewport(1440, 1000);
  await browser.goto(`http://127.0.0.1:${app.server.address().port}`);
  await wait(`!!document.querySelector('#connections-button')`);
  await browser.eval(`document.querySelector('#connections-button').click()`);
  await browser.eval(`location.hash = '#reglages/companion'`);
  await wait(`document.querySelector('#settings-body').textContent.includes('Ava sur ton bureau')`);
  assert.equal(actions.length, 0, 'ouvrir les réglages ne démarre pas le compagnon'); checks.push('ouverture sans activation');
  await clickText('Vérifier'); assert.equal(actions.length, 0); checks.push('vérification sans démarrage');
  await browser.shot(path.join(out, 'desktop-stopped.png'));
  await clickText('Afficher sur mon bureau'); assert.ok(actions.includes('start'));
  await clickText('Tester le geste'); await clickText('Déplacer Ava'); await clickText('Afficher une bulle');
  assert.ok(actions.includes('express') && actions.includes('move_to') && actions.includes('bubble')); checks.push('trois tests transmettent les intentions');
  await clickText('Mettre en pause'); assert.equal(state.paused, true);
  assert.equal(await browser.eval(`[...document.querySelectorAll('#settings-body button')].find(b => b.textContent === 'Déplacer Ava').disabled`), true);
  await clickText('Reprendre'); await clickText('Masquer'); assert.equal(state.visible, false);
  await clickText('Afficher'); assert.equal(state.visible, true); checks.push('pause reprise masquage et affichage');
  await browser.shot(path.join(out, 'desktop-running.png'));
  await browser.viewport(390, 844, true);
  await browser.shot(path.join(out, 'mobile-running.png'));
  assert.equal(await browser.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), true, 'aucun débordement horizontal');
  checks.push('écran étroit sans débordement');
  await clickText('Arrêter'); assert.equal(state.running, false); checks.push('arrêt manuel');
  await fs.writeFile(path.join(out, 'results.json'), JSON.stringify({ checks, actions }, null, 2));
  console.log(JSON.stringify({ checks, screenshots: out }, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => { app.server.close(resolve); app.server.closeAllConnections(); });
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
