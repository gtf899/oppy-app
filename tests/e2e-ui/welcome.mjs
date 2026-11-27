// Les accès de l’accueil utilisent les mêmes modes et conservent les sessions.
import assert from 'node:assert/strict';
import { startUiServer } from './serve-ui.mjs';
import { launch } from './cdp.mjs';
const server = await startUiServer(0); const browser = await launch();
assert.ok(browser, 'Chrome ou Edge nécessaire');
try {
  await browser.viewport(1440, 900); await browser.goto(server.url);
  await browser.eval("document.querySelector('#new-chat').click()"); await browser.wait(300);
  assert.equal(await browser.eval("document.querySelector('#welcome-chat').getAttribute('aria-pressed')"), 'true');
  await browser.eval("document.querySelector('#welcome-work').click()");
  await browser.eval("(async()=>{for(let i=0;i<100;i++){if(document.querySelector('#mode-work').getAttribute('aria-pressed')==='true')return;await new Promise(r=>setTimeout(r,50))}throw Error('Mode travail non ouvert')})()");
  assert.equal(await browser.eval("document.querySelector('#welcome-work').getAttribute('aria-pressed')"), 'true');
  assert.equal(await browser.eval("document.activeElement.id"), 'prompt');
  await browser.eval("document.querySelector('#welcome-chat').click()");
  await browser.eval("(async()=>{for(let i=0;i<100;i++){if(document.querySelector('#mode-chat').getAttribute('aria-pressed')==='true')return;await new Promise(r=>setTimeout(r,50))}throw Error('Mode discussion non ouvert')})()");
  assert.equal(await browser.eval("document.querySelector('#welcome-chat').getAttribute('aria-pressed')"), 'true');
  await browser.viewport(375, 812, true); await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true }); await browser.goto(server.url);
  await browser.eval("document.querySelector('#menu-toggle').click(); document.querySelector('#new-chat').click()"); await browser.wait(300);
  await browser.eval("document.querySelector('#welcome-work').click()");
  await browser.eval("(async()=>{for(let i=0;i<100;i++){if(document.querySelector('#mode-work').getAttribute('aria-pressed')==='true')return;await new Promise(r=>setTimeout(r,50))}throw Error('Mode travail mobile non ouvert')})()");
  assert.notEqual(await browser.eval("document.activeElement.id"), 'prompt', 'le clavier tactile ne doit pas s’ouvrir automatiquement');
  console.log('Accès directs vérifiés sur ordinateur et mobile.');
} finally { await browser.close(); await server.close(); }

