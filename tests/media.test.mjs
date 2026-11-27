import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { resolveMedia, serveMedia } from '../src/media.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-media-'));
const root = path.join(tmp, 'sorties'); const outside = path.join(tmp, 'dehors');
fs.mkdirSync(path.join(root, 'videos'), { recursive: true }); fs.mkdirSync(outside);
const video = path.join(root, 'videos', 'a.mp4'); fs.writeFileSync(video, Buffer.from('0123456789'));
fs.writeFileSync(path.join(outside, 'secret.mp4'), 'secret'); fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
let link = null;
try { link = path.join(root, 'lien'); fs.symlinkSync(outside, link, 'junction'); } catch { link = null; }

const server = http.createServer((req, res) => serveMedia([root], req, res, new URL(req.url, 'http://x')));
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/api/media?path=`;
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const get = (p, headers = {}) => fetch(base + encodeURIComponent(p), { headers });

test('un média du dossier autorisé est servi avec son type', async () => {
  const r = await get(video);
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.equal(r.headers.get('accept-ranges'), 'bytes'); assert.equal(await r.text(), '0123456789');
});

test('plage d’octets : début, intervalle, fin, hors limites', async () => {
  let r = await get(video, { Range: 'bytes=2-4' }); assert.equal(r.status, 206); assert.equal(r.headers.get('content-range'), 'bytes 2-4/10'); assert.equal(await r.text(), '234');
  r = await get(video, { Range: 'bytes=7-' }); assert.equal(await r.text(), '789');
  r = await get(video, { Range: 'bytes=-3' }); assert.equal(await r.text(), '789');
  r = await get(video, { Range: 'bytes=50-60' }); assert.equal(r.status, 416);
});

test('refus : hors dossier, traversée, type non média, relatif, absent', async () => {
  assert.equal((await get(path.join(outside, 'secret.mp4'))).status, 403);
  assert.equal((await get(path.join(root, 'videos', '..', '..', 'dehors', 'secret.mp4'))).status, 403);
  assert.equal((await get(path.join(root, 'notes.txt'))).status, 415);
  assert.equal((await get('videos/a.mp4')).status, 400);
  assert.equal((await get(path.join(root, 'videos', 'absent.mp4'))).status, 404);
  assert.equal((await fetch(base)).status, 400);
});

test('une jonction qui sort du dossier est refusée', { skip: !link }, async () => {
  assert.equal((await get(path.join(link, 'secret.mp4'))).status, 403);
});

test('resolveMedia : aucun dossier configuré = tout refusé', () => {
  assert.equal(resolveMedia([], video).status, 403);
  assert.equal(resolveMedia([path.join(tmp, 'inexistant')], video).status, 403);
});
