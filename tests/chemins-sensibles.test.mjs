import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { loadConfig } from '../src/config.mjs';

// Plan phase 5.1: the routes that touch the disk or the system (/api/open, /api/media) and the
// request checks in front of every route (Host, Origin, Sec-Fetch-Site, session token) refuse
// each attack in this list, and nothing refused reaches the system opener.

const conn = { name: 'OPPY', persona: () => 'Tu es OPPY.', memory: () => [], complete: async () => new Response('data: [DONE]\n\n'), status: async () => ({ router: { ok: true }, models: [] }) };

async function boot(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-chemins-'));
  const project = path.join(root, 'projet'); await fs.mkdir(path.join(project, 'src'), { recursive: true });
  await fs.writeFile(path.join(project, 'src', 'a.js'), 'x');
  const opened = [];
  const app = await createApp({ root, connections: conn, dataDir: path.join(root, 'd'), workspaceDir: path.join(root, 'w'),
    config: { ...loadConfig(root, {}), privateFolders: [], mediaDirs: [] },
    opener: async (kind, target) => { opened.push([kind, target]); return { ok: true }; } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  t.after(async () => { app.server.close(); app.server.closeAllConnections(); await app.release(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
  // Raw request, so that Host and Origin can be set exactly as an attacker would.
  const request = (method, route, body, headers = H) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...headers, ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) }) } }, res => {
      let text = ''; res.on('data', d => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    r.on('error', reject); r.end(payload);
  });
  return { app, project, opened, request, H, port };
}

test('en-têtes : Host inconnu, Origin étranger et Sec-Fetch-Site cross-site sont refusés, même avec le jeton', async t => {
  const { request, H } = await boot(t);
  assert.equal((await request('GET', '/api/bootstrap', undefined, { Host: 'evil.test:4318' })).status, 403, 'DNS rebinding');
  assert.equal((await request('GET', '/api/bootstrap', undefined, { Host: '127.0.0.1.evil.test:4318' })).status, 403);
  assert.equal((await request('POST', '/api/open', { kind: 'folder' }, { ...H, Origin: 'http://evil.example' })).status, 403);
  assert.equal((await request('POST', '/api/open', { kind: 'folder' }, { ...H, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await request('GET', '/api/media?path=x', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
});

test('jeton : une écriture sans jeton ou avec un mauvais jeton ne touche à rien', async t => {
  const { request, project, opened, H } = await boot(t);
  const attempts = [
    request('POST', '/api/open', { kind: 'folder', folder: project }, { 'Content-Type': 'application/json' }),
    request('POST', '/api/open', { kind: 'folder', folder: project }, { ...H, 'X-Atelier-Token': 'faux' }),
    request('PATCH', '/api/prefs', { parallel: 3 }, { 'Content-Type': 'application/json' }),
  ];
  for (const r of await Promise.all(attempts)) assert.equal(r.status, 403);
  assert.equal(opened.length, 0, 'rien n’a été ouvert');
});

test('/api/open : noms réservés, points ou espaces finaux, fichier hors projet, lien : refusés avant l’ouverture', async t => {
  const { request, project, opened, H } = await boot(t);
  const attacks = ['CON', 'src/NUL.txt', 'src/aux.js', 'src/a.js.', 'src/a.js ', 'src/COM1', '../projet-voisin/a.js', '..', 'C:/Windows/system.ini', '\\\\serveur\\partage\\x.txt', 'src/a.js\0'];
  for (const p of attacks) {
    const r = await request('POST', '/api/open', { kind: 'file', folder: project, path: p }, H);
    assert.ok(r.status >= 400, `${JSON.stringify(p)} refusé (${r.status})`);
  }
  assert.equal(opened.length, 0, 'aucune de ces cibles n’a atteint l’ouverture');
});

test('/api/open : un lien dans le projet qui sort du projet est refusé', async t => {
  const { request, project, opened, H } = await boot(t);
  const outside = path.join(path.dirname(project), 'dehors'); await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(outside, 'secret.txt'), 's');
  try { await fs.symlink(outside, path.join(project, 'lien'), 'junction'); } catch { return t.skip('lien non créable sur ce système'); }
  const r = await request('POST', '/api/open', { kind: 'file', folder: project, path: 'lien/secret.txt' }, H);
  assert.equal(r.status, 400); assert.match(r.text, /lien/);
  assert.equal(opened.length, 0);
});

test('/api/media : traversée encodée et chemins relatifs refusés', async t => {
  const { request } = await boot(t);
  const enc = encodeURIComponent;
  assert.equal((await request('GET', `/api/media?path=${enc('relatif/clip.mp4')}`)).status, 400);
  assert.equal((await request('GET', `/api/media?path=${enc('../../secret.mp4')}`)).status, 400);
  assert.equal((await request('GET', `/api/media?path=${enc('../../etc/passwd')}`)).status, 415, 'un type non média est refusé avant tout');
  assert.equal((await request('GET', `/api/media?path=${enc('/etc/passwd')}`)).status, 415, 'un type non média est refusé d’abord');
  assert.equal((await request('GET', `/api/media`)).status, 400, 'paramètre absent');
});
