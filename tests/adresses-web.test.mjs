import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { webFetch, pinnedFetch, webSearch } from '../src/system.mjs';

// web_fetch must not reach this PC or the LAN, whatever form the address takes. The URL parser rewrites
// IPv4-mapped IPv6 literals into hexadecimal (http://[::ffff:127.0.0.1] becomes [::ffff:7f00:1]); the text
// check that used to guard them let those through.

const refused = [
  'http://[::ffff:127.0.0.1]:4318/api/bootstrap', 'http://[::ffff:7f00:1]:8085/', 'http://[::ffff:c0a8:101]/', 'http://[::ffff:a9fe:a9fe]/',
  'http://[::ffff:ac10:1]/', 'http://[::ffff:100.64.0.1]/', 'http://[::127.0.0.1]/', 'http://[::7f00:1]/', 'http://[::1]/',
  'http://[2002:7f00:1::]/', 'http://[64:ff9b::7f00:1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[::]/',
  'http://0x7f.1/', 'http://2130706433/', 'http://127.1/', 'http://127.0.0.1:8081/', 'http://localhost:4318/',
];

test('web_fetch : toutes les formes d’adresse locales ou privées sont refusées avant toute requête', async () => {
  const never = async () => { throw new Error('must not fetch'); };
  for (const url of refused) {
    await assert.rejects(webFetch(url, { fetchImpl: never, lookup: async () => [] }), /locales ou privées|locales sont refusées|privées/, url);
  }
});

test('web_fetch : une adresse publique sous forme IPv4-mappée reste lisible', async () => {
  for (const url of ['http://[::ffff:8.8.8.8]/', 'http://[2606:4700::1111]/']) {
    const page = await webFetch(url, { lookup: async () => [], fetchImpl: async () => new Response('bonjour', { headers: { 'content-type': 'text/plain' } }) });
    assert.equal(page.content, 'bonjour', url);
  }
});

test('pinnedFetch : se connecte à l’adresse vérifiée, sans nouvelle résolution du nom', async t => {
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/plain'); res.end(`pong ${req.headers.host}`); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const port = server.address().port;
  const r = await pinnedFetch(new URL(`http://epingle.invalid:${port}/x`), { pin: { address: '127.0.0.1' } });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), `pong epingle.invalid:${port}`);
});

test('web_fetch transmet à la lecture l’adresse qui a été vérifiée', async () => {
  let seen = null;
  const page = await webFetch('https://example.com/', { lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: async (url, init) => { seen = init.pin; return new Response('ok', { headers: { 'content-type': 'text/plain' } }); } });
  assert.deepEqual(seen, { address: '93.184.216.34' });
  assert.equal(page.content, 'ok');
});

test('web_fetch arrête un flux trop volumineux avant de le charger en mémoire', async () => {
  let cancelled = false, count = 0;
  const source = new ReadableStream({
    pull(controller) { count++; controller.enqueue(new Uint8Array(32_768).fill(65)); },
    cancel() { cancelled = true; },
  });
  const page = await webFetch('https://example.com/', { lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: async () => new Response(source, { headers: { 'content-type': 'text/plain' } }) });
  assert.equal(page.truncated, true); assert.equal(page.content.length, 20_000);
  assert.ok(count < 70, 'le téléchargement est interrompu autour de la limite de 2 Mo');
  assert.equal(cancelled, true);
});

test('web_fetch interrompt une source silencieuse même si sa fermeture ne répond pas', async () => {
  let cancelled = false;
  const source = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; return new Promise(() => {}); } });
  const controller = new AbortController();
  const pending = webFetch('https://example.com/', { signal: controller.signal, lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: async () => new Response(source, { headers: { 'content-type': 'text/plain' } }) });
  setTimeout(() => controller.abort(new Error('arrêt demandé')), 20);
  await assert.rejects(pending, /arrêt demandé/); assert.equal(cancelled, true);
});

test('web_fetch nettoie les pages HTML malformées sans parcourir les balises en boucle', async () => {
  const html = '<title>Page</title><p>Bonjour &amp; bienvenue</p>' + '<script>'.repeat(50_000) + 'secret non affichable';
  const page = await webFetch('https://example.com/', { lookup: async () => [{ address: '93.184.216.34' }],
    fetchImpl: async () => new Response(html, { headers: { 'content-type': 'TEXT/HTML; charset=utf-8' } }) });
  assert.equal(page.title, 'Page'); assert.match(page.content, /Bonjour & bienvenue/); assert.doesNotMatch(page.content, /secret non affichable/);
});

test('la recherche web refuse une réponse JSON démesurée', async () => {
  const response = new Response(JSON.stringify({ results: [{ content: 'x'.repeat(2_100_000) }] }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(webSearch('test', { fetchImpl: async () => response }), /trop volumineux/);
});
