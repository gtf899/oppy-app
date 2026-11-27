// Real browser, disposable data and no calls to a production model.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';
import { LANGUAGES, t } from '../../public/i18n.js';

const server = await startUiServer(0);
const browser = await launch();
assert.ok(browser, 'Chrome ou Edge nécessaire');
const out = path.resolve('output/language-journeys'); await fs.mkdir(out, { recursive: true });
const wait = async expression => {
  for (let i = 0; i < 150; i++) { if (await browser.eval(expression)) return; await browser.wait(70); }
  throw new Error(`État absent : ${expression}`);
};
const ready = () => wait(`document.querySelector('#settings-body')?.dataset.section === 'general' && !document.querySelector('#settings-body')?.hasAttribute('aria-busy') && !!document.querySelector('select[data-setting-label="Langue"]')`);
const reload = async () => { await browser.goto(`${server.url}/?languages=${Date.now()}#reglages/general`); await ready(); };
const choose = async code => {
  await browser.eval(`(()=>{const s=document.querySelector('select[data-setting-label="Langue"]');s.value=${JSON.stringify(code)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`!document.querySelector('#settings-body').hasAttribute('aria-busy') && document.documentElement.lang === ${JSON.stringify(code)} && document.querySelector('#settings-title')?.textContent === ${JSON.stringify(t('Général', code))} && document.querySelector('select[data-setting-label="Langue"]')?.value === ${JSON.stringify(code)}`);
};
try {
  await browser.viewport(1440, 900);
  await reload();
  assert.equal(await browser.eval(`document.querySelector('select[data-setting-label="Langue"]').options.length`), 10);
  await browser.eval(`document.querySelector('#prompt').value='Brouillon privé : Réglages, Langue, Español <test>';`);
  const conversations = JSON.stringify(server.app.store.list());
  for (const [code] of LANGUAGES) {
    await choose(code);
    assert.equal(await browser.eval(`document.querySelector('#mode-chat').textContent`), t('Discuter', code));
    assert.equal(await browser.eval(`document.querySelector('#prompt').value`), 'Brouillon privé : Réglages, Langue, Español <test>');
    assert.equal(await browser.eval('document.documentElement.scrollWidth <= innerWidth'), true, code);
  }
  await choose('en');
  assert.equal(await browser.eval(`document.activeElement?.dataset.settingLabel`), 'Langue', 'focus preserved after language change');
  assert.equal(await browser.eval(`document.querySelector('#session-label').textContent`), 'Chats', 'dynamic sidebar caption preserved');
  await browser.shot(path.join(out, 'english-desktop.png'));
  await reload();
  assert.equal(await browser.eval('document.documentElement.lang'), 'en', 'language survives reload');
  assert.equal(await browser.eval(`document.querySelector('#settings-nav input').placeholder`), 'Search settings');
  await browser.eval(`(()=>{const q=document.querySelector('#settings-nav input');q.value='language';q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(`[...document.querySelectorAll('.settings-result')].some(e=>e.textContent.includes('Language'))`);
  await browser.eval(`document.querySelector('#settings-nav input').value='';document.querySelector('#settings-nav input').dispatchEvent(new Event('input',{bubbles:true}));`);
  await browser.viewport(390, 844, true); await choose('es');
  assert.equal(await browser.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'Spanish mobile fits');
  assert.equal(await browser.eval(`document.querySelector('select[data-setting-label="Langue"]').getAttribute('aria-label')`), 'Idioma');
  await browser.shot(path.join(out, 'spanish-mobile.png'));
  await choose('ja');
  assert.equal(await browser.eval('document.documentElement.scrollWidth <= innerWidth'), true, 'Japanese mobile fits');
  await browser.shot(path.join(out, 'japanese-mobile.png'));
  // Simulate another tab updating localStorage, as the browser storage event does.
  await browser.eval(`localStorage.setItem('noeud.appearance',JSON.stringify({...JSON.parse(localStorage.getItem('noeud.appearance')),language:'de'}));dispatchEvent(new StorageEvent('storage',{key:'noeud.appearance'}));`);
  assert.equal(await browser.eval('document.documentElement.lang'), 'de');
  assert.equal(await browser.eval(`document.querySelector('#mode-work').textContent`), 'Arbeiten');
  // Reopening settings refreshes the selector after a change in another tab.
  await reload();
  await browser.eval(`document.querySelector('select[data-setting-label="Langue"]').closest('.srow').querySelector('.srow-reset').click()`);
  await wait(`document.documentElement.lang === 'fr' && document.querySelector('select[data-setting-label="Langue"]')?.value === 'fr'`);
  await browser.eval(`localStorage.setItem('noeud.appearance','{"language":"invalid"}');`);
  await reload();
  assert.equal(await browser.eval('document.documentElement.lang'), 'fr', 'invalid stored language falls back safely');
  // Storage refusal is reported and does not apply an unsaved preference.
  await browser.eval(`Storage.prototype.setItem=function(){throw new DOMException('blocked','SecurityError')}`);
  await browser.eval(`(()=>{const s=document.querySelector('select[data-setting-label="Langue"]');s.value='en';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`document.querySelector('.toast')?.textContent.includes('n’autorise pas')`);
  assert.equal(await browser.eval('document.documentElement.lang'), 'fr');
  assert.equal(JSON.stringify(server.app.store.list()), conversations, 'conversations unchanged');
  console.log('Langues : 10 choix, application immédiate, brouillon, persistance, recherche, mobile, onglets, rétablissement et erreurs vérifiés.');
} finally { await browser.close(); await server.close(); }
