import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { PcView } from '../src/pc-view.mjs';
import { loadConfig } from '../src/config.mjs';

const config = { url: 'http://127.0.0.1:6090/', startScript: 'C:\\un dossier\\pc-ia.ps1' };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('PC éteint : attend le lanceur et l’écran ; les ouvertures partagent un démarrage', async () => {
  let ready = false, finish;
  const calls = [];
  const pc = new PcView(config, { platform: 'win32', fetchImpl: async url => { assert.equal(url, 'http://127.0.0.1:6090/sante'); return { ok: ready }; },
    run: (...args) => { calls.push(args); return new Promise(resolve => { finish = () => { ready = true; resolve(); }; }); } });
  let navigable = false;
  const first = pc.open(); first.then(() => { navigable = true; });
  const second = pc.open();
  assert.equal(first, second);
  await tick();
  assert.equal(calls.length, 1); assert.equal(navigable, false);
  assert.deepEqual(calls[0], ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', config.startScript, 'demarrer'],
    { windowsHide: true, timeout: 150_000, maxBuffer: 128 * 1024 }]);
  finish();
  assert.deepEqual(await first, { url: config.url }); await second;
  await pc.open();
  assert.equal(calls.length, 1, 'un PC déjà allumé n’est pas relancé');
});

test('un échec du lanceur permet de réessayer ; un écran absent interdit la redirection', async () => {
  let fail = true, calls = 0;
  const pc = new PcView(config, { platform: 'win32', fetchImpl: async () => ({ ok: false }),
    run: async () => { calls++; if (fail) throw new Error('WSL absent'); } });
  await assert.rejects(pc.open(), { status: 502, message: /n’a pas pu démarrer/ });
  fail = false;
  await assert.rejects(pc.open(), { status: 502, message: /écran ne répond pas/ });
  assert.equal(calls, 2);
});

test('sans PC, sans lanceur ou sans Windows : aucune commande exécutée', async () => {
  const run = async () => { assert.fail('ne doit rien lancer'); };
  const fetchImpl = async () => { throw new Error('éteint'); };
  await assert.rejects(new PcView({}, { run }).open(), { status: 404 });
  await assert.rejects(new PcView({ url: config.url }, { run, fetchImpl }).open(), /Aucun démarrage/);
  await assert.rejects(new PcView(config, { run, fetchImpl, platform: 'linux' }).open(), { status: 501 });
  assert.throws(() => new PcView({ url: 'http://exemple.com' }), /locales/);
});

test('le chemin du lanceur est relatif au profil, pas au terminal du serveur', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oppy-pc-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'profiles', 'test'), { recursive: true });
  fs.writeFileSync(path.join(root, 'oppy.config.json'), JSON.stringify({ profile: 'test' }));
  fs.writeFileSync(path.join(root, 'profiles', 'test', 'profile.json'), JSON.stringify({ pcView: { ...config, startScript: '../../../runtime/pc-ia.ps1' } }));
  assert.equal(loadConfig(root, {}).pcView.startScript, path.resolve(root, '../runtime/pc-ia.ps1'));
});

test('page d’attente : attend la réponse, affiche une erreur puis réessaie dans le même onglet', async () => {
  const elements = Object.fromEntries(['pc-title', 'pc-message', 'pc-retry'].map(id => [id, { hidden: true, textContent: '', focus() {}, addEventListener(_, fn) { this.click = fn; } }]));
  const requests = [], navigations = [];
  let finish;
  vm.runInNewContext(fs.readFileSync(new URL('../public/pc-view.js', import.meta.url), 'utf8'), {
    document: { getElementById: id => elements[id] }, AbortSignal,
    location: { replace: url => navigations.push(url) },
    fetch: async (url, opts) => {
      requests.push({ url, opts });
      if (url === '/api/bootstrap') return { ok: true, json: async () => ({ token: 'secret' }) };
      return new Promise(resolve => { finish = (ok, data) => resolve({ ok, json: async () => data }); });
    },
  });
  await tick();
  assert.equal(requests[1].opts.method, 'POST');
  assert.equal(requests[1].opts.headers['X-Atelier-Token'], 'secret');
  assert.deepEqual(navigations, []);
  finish(false, { error: 'Son PC est indisponible.' }); await tick();
  assert.equal(elements['pc-retry'].hidden, false);
  assert.equal(elements['pc-message'].textContent, 'Son PC est indisponible.');
  const retry = elements['pc-retry'].click();
  elements['pc-retry'].click();
  await tick();
  assert.equal(requests.length, 4, 'un double clic ne lance qu’une requête');
  finish(true, { url: config.url }); await retry;
  assert.deepEqual(navigations, [config.url]);
});
