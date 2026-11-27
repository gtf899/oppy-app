// Page « Images » (src/images.mjs) : un faux serveur au protocole du serveur d’images local, un faux générateur
// de secours (un petit script Node), un faux verrou de carte graphique. Aucune vraie image : des octets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Images, refusal, IMAGE_FORMATS } from '../src/images.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oppy-images-test-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const PNG = Buffer.from('89504e470d0a1a0a-faux', 'utf8').toString('base64');

function listen(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}
const readJson = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => r(b ? JSON.parse(b) : {})); });

// Faux Studio : /models, /generate (lent si demandé), /progress, /cancel, /enhance.
async function fakeStudio({ delay = 0 } = {}) {
  const seen = { generate: [], cancel: 0, enhance: [] };
  let release = null;
  const s = await listen(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/models') return send(200, { models: { 'flux2-klein': { label: 'FLUX.2 Klein', best: 'Le plus rapide', speed: '~3 s' }, 'qwen-edit': { label: 'Qwen Edit', edit_only: true }, 'bad id!': { label: 'x' } }, gpu: 'Carte de test' });
    if (req.url === '/progress') return send(200, { phase: 'Génération', step: 2, total: 4 });
    if (req.url === '/cancel') { seen.cancel++; release?.(499); return send(200, { ok: true }); }
    if (req.url === '/enhance') { const b = await readJson(req); seen.enhance.push(b); return send(200, { prompt: `detailed: ${b.prompt}` }); }
    if (req.url === '/generate') {
      const b = await readJson(req); seen.generate.push(b);
      const code = delay ? await new Promise(r => { release = r; setTimeout(() => r(200), delay); }) : 200;
      if (code === 499) return send(499, { detail: 'Génération annulée' });
      return send(200, Array.from({ length: b.count }, (_, i) => ({ name: `img_${i}.png`, seed: 42 + i, time: 1.5, model: 'FLUX.2 Klein', data: PNG })));
    }
    send(404, {});
  });
  return { ...s, seen };
}
async function fakeGpu() {
  const calls = [];
  const s = await listen(async (req, res) => { calls.push((await readJson(req)).actif); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"actif":true}'); });
  return { ...s, calls };
}

test('rien de configuré : la page est coupée', async () => {
  const images = new Images({});
  assert.equal(images.configured, false);
  assert.deepEqual(await images.status(), { configured: false });
  await assert.rejects(images.generate({ prompt: 'x', model: 'flux2-klein' }), /Aucun serveur/);
});

test('une adresse non locale est refusée dès la configuration', () => {
  assert.throws(() => new Images({ url: 'http://exemple.com:7860' }), /locales/);
  assert.throws(() => new Images({ url: 'http://127.0.0.1:7860', gpu: 'https://ailleurs.net/gpu' }), /locales/);
});

test('statut : la liste du serveur ouvert fait foi, nettoyée', async () => {
  const studio = await fakeStudio();
  try {
    const st = await new Images({ url: studio.url, models: [{ id: 'autre', label: 'Autre' }] }).status();
    assert.equal(st.server, true); assert.equal(st.gpu, 'Carte de test');
    assert.deepEqual(st.models.map(m => m.id), ['flux2-klein', 'qwen-edit']);
    assert.equal(st.models[1].edit_only, true);
    assert.deepEqual(st.formats, IMAGE_FORMATS);
  } finally { studio.server.close(); }
});

test('statut : serveur fermé, la liste de secours et le générateur', async () => {
  const st = await new Images({ url: 'http://127.0.0.1:9', python: process.execPath, generator: 'x.mjs', models: [{ id: 'flux2-klein', label: 'FLUX' }, { id: '../x' }] }).status();
  assert.equal(st.server, false); assert.equal(st.runner, true);
  assert.deepEqual(st.models.map(m => m.id), ['flux2-klein']);
});

test('vérification de la demande : format, nombre, graine, image de départ', () => {
  const images = new Images({ url: 'http://127.0.0.1:9' });
  const r = images.request({ prompt: '  un renard  ', model: 'realvis', format: '16:9', count: 9, seed: 7 });
  assert.deepEqual(r, { prompt: 'un renard', negative: '', model: 'realvis', width: 1344, height: 768, count: 4, seed: 7 });
  assert.equal(images.request({ prompt: 'a', model: 'wai', format: 'n’importe', seed: -5 }).width, 1024);
  assert.equal(images.request({ prompt: 'a', model: 'wai', seed: -5 }).seed, -1);
  assert.throws(() => images.request({ prompt: '', model: 'wai' }), /Décris/);
  assert.throws(() => images.request({ prompt: 'a', model: '../../x' }), /invalide/);
  assert.throws(() => images.request({ prompt: 'a', model: 'wai', image: 'data:text/html;base64,AAAA' }), /illisible/);
  const withSource = images.request({ prompt: 'a', model: 'wai', image: 'data:image/png;base64,AAAA', strength: 4 });
  assert.equal(withSource.strength, 1);
});

test('la limite dure : rien de sexuel avec un mineur ; « à éviter » ne compte pas', () => {
  assert.match(refusal('a nude teen'), /Refusé/);
  assert.match(refusal('une scène érotique, fillette'), /Refusé/);
  assert.equal(refusal('a nude statue, marble'), null);
  assert.equal(refusal('a teen reading in a library'), null);
  assert.equal(refusal('class of children, glasses'), null);  // « ass » dans « class » ou « glasses » n'est pas un mot
  const images = new Images({ url: 'http://127.0.0.1:9' });
  assert.throws(() => images.request({ prompt: 'sexy portrait of a 15 year old', model: 'wai' }), e => e.status === 422);
  assert.equal(images.request({ prompt: 'portrait of a 15 year old student', negative: 'nsfw, nude', model: 'wai' }).negative, 'nsfw, nude');
});

test('génération par le serveur ouvert : la carte est libérée avant, rendue après', async () => {
  const studio = await fakeStudio(); const gpu = await fakeGpu();
  try {
    const images = new Images({ url: studio.url, gpu: gpu.url + '/owui/gpu-image' });
    const r = await images.generate({ prompt: 'un renard', model: 'flux2-klein', count: 2, format: '3:4' });
    assert.equal(r.via, 'server'); assert.equal(r.images.length, 2);
    assert.deepEqual(r.images.map(i => i.seed), [42, 43]); assert.equal(r.images[0].data, PNG);
    assert.deepEqual(gpu.calls, [true, false]);
    assert.equal(studio.seen.generate[0].width, 864); assert.equal(studio.seen.generate[0].count, 2);
    assert.equal(images.busy, false);
  } finally { studio.server.close(); gpu.server.close(); }
});

test('une seule image à la fois, l’avancement suit le serveur, l’arrêt est transmis', async () => {
  const studio = await fakeStudio({ delay: 5000 });
  try {
    const images = new Images({ url: studio.url });
    const first = images.generate({ prompt: 'lent', model: 'flux2-klein' });
    // Listened to at once: on a loaded machine the cancelled generation may fail before the test gets to await it,
    // and an unhandled rejection fails the test (seen on GitHub's Windows runners).
    const firstFails = assert.rejects(first, /annulée/);
    // The progress comes from the server's own polling: wait for it rather than for a fixed delay.
    for (const until = Date.now() + 15_000; Date.now() < until && !(images.progress().via === 'server' && images.progress().total === 4);) await new Promise(r => setTimeout(r, 50));
    assert.equal(images.busy, true);
    await assert.rejects(images.generate({ prompt: 'autre', model: 'flux2-klein' }), e => e.status === 409);
    const p = images.progress(); assert.equal(p.busy, true); assert.equal(p.via, 'server'); assert.equal(p.total, 4);
    assert.deepEqual(await images.cancel(), { cancelled: true });
    await firstFails;
    assert.equal(studio.seen.cancel, 1); assert.equal(images.busy, false);
  } finally { studio.server.close(); }
});

test('serveur fermé : le générateur de secours fait l’image, son dossier est effacé', async () => {
  const gen = path.join(tmp, 'gen.mjs');
  fs.writeFileSync(gen, `import fs from 'node:fs'; import path from 'node:path';
const [demande, sortie] = process.argv.slice(2); const d = JSON.parse(fs.readFileSync(demande, 'utf8'));
fs.mkdirSync(sortie, { recursive: true });
console.log('PROGRES ' + JSON.stringify({ phase: 'Chargement', step: 0, total: 0 }));
const out = [];
for (let i = 0; i < d.count; i++) { const f = path.join(sortie, 'r' + i + '.png'); fs.writeFileSync(f, 'png' + i); out.push({ fichier: f, graine: 9 + i, temps: 2, modele: d.model }); }
out.push({ fichier: path.join(sortie, '..', 'demande.json'), graine: 0, temps: 0, modele: 'hors du dossier' });
console.log('RESULTAT ' + JSON.stringify(out));`);
  const work = path.join(tmp, 'travail'); fs.mkdirSync(work);
  const images = new Images({ url: 'http://127.0.0.1:9', python: process.execPath, generator: gen }, { tmpDir: work });
  const r = await images.generate({ prompt: 'secours', model: 'flux2-klein', count: 2 });
  assert.equal(r.via, 'runner');
  assert.deepEqual(r.images.map(i => Buffer.from(i.data, 'base64').toString()), ['png0', 'png1']);  // pas le fichier hors de sortie/
  assert.deepEqual(fs.readdirSync(work), []);
});

test('générateur en échec : l’erreur dit pourquoi, la page peut relancer', async () => {
  const gen = path.join(tmp, 'casse.mjs');
  fs.writeFileSync(gen, `console.error('CUDA out of memory'); process.exit(3);`);
  const images = new Images({ url: 'http://127.0.0.1:9', python: process.execPath, generator: gen }, { tmpDir: tmp });
  await assert.rejects(images.generate({ prompt: 'x', model: 'flux2-klein' }), /CUDA out of memory/);
  assert.equal(images.busy, false);
});

test('améliorer la description : par le serveur ouvert, ou refusé sans aide', async () => {
  const studio = await fakeStudio();
  try {
    const r = await new Images({ url: studio.url }).enhance({ prompt: 'un chat', model: 'wai' });
    assert.equal(r.prompt, 'detailed: un chat'); assert.equal(studio.seen.enhance[0].model, 'wai');
  } finally { studio.server.close(); }
  await assert.rejects(new Images({ url: 'http://127.0.0.1:9' }).enhance({ prompt: 'un chat' }), e => e.status === 503);
});

test('améliorer sans Studio : Ollama sur le processeur, sans réflexion', async () => {
  let sent = null;
  const ollama = await listen(async (req, res) => { sent = await readJson(req); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: { content: '<think>x</think>"a vivid fox"' } })); });
  try {
    const r = await new Images({ url: 'http://127.0.0.1:9', ollama: ollama.url, enhanceModel: 'petit' }).enhance({ prompt: 'renard' });
    assert.equal(r.prompt, 'a vivid fox');
    assert.equal(sent.options.num_gpu, 0); assert.equal(sent.think, false); assert.equal(sent.model, 'petit');
  } finally { ollama.server.close(); }
});
