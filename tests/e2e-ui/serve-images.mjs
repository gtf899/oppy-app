// Vue « Images » sur une instance jetable : un faux serveur au protocole du serveur d’images local qui renvoie
// des dégradés synthétiques (aucune vraie image, aucun modèle chargé) et une instance OPPY de test.
// Usage : node tests/e2e-ui/serve-images.mjs [port]  (défaut 4351 ; le faux Studio prend port + 1).
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { startUiServer } from './serve-ui.mjs';

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
// Un dégradé de deux couleurs tirées de la graine, à la taille demandée divisée par 4.
export function gradientPng(width, height, seed) {
  const w = Math.max(8, Math.round(width / 4)); const h = Math.max(8, Math.round(height / 4));
  const hue = n => [(n * 97) % 256, (n * 57 + 80) % 256, (n * 23 + 160) % 256];
  const [a, b] = [hue(seed), hue(seed + 3)];
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) { const t = (x / w + y / h) / 2; for (let k = 0; k < 3; k++) raw[y * (w * 3 + 1) + 1 + x * 3 + k] = Math.round(a[k] * (1 - t) + b[k] * t); }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const MODELS = {
  'flux2-klein': { label: 'FLUX.2 Klein', best: 'Le plus rapide', tag: 'Brouillons, idées rapides', speed: '~3 s' },
  realvis: { label: 'RealVisXL V5', best: 'Meilleur photo réaliste', tag: 'Portraits, scènes réelles', speed: 'rapide ~7 s' },
  wai: { label: 'WAI Illustrious', best: 'Meilleur anime / manga', tag: 'Personnages anime', speed: 'rapide ~7 s' },
  chroma: { label: 'Chroma1-HD', best: 'Meilleure qualité', tag: 'Tout style · détails max', speed: 'lent ~1 min 30' },
  'qwen-image': { label: 'Qwen-Image 2.1', best: 'Meilleur pour le texte', tag: 'Affiches, logos', speed: 'lent' },
  'qwen-edit': { label: 'Qwen Edit Rapid', best: 'Meilleur pour retoucher', tag: 'Retoucher une image', speed: 'rapide', edit_only: true },
};

export async function startFakeStudio(port, { steps = 8, stepMs = 250 } = {}) {
  const progress = { phase: '', step: 0, total: 0 }; let cancelled = false;
  const read = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => r(b ? JSON.parse(b) : {})); });
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/models') return send(200, { models: MODELS, loaded: null, gpu: 'Carte de test' });
    if (req.url === '/progress') return send(200, progress);
    if (req.url === '/cancel') { cancelled = true; return send(200, { ok: true }); }
    if (req.url === '/enhance') { const b = await read(req); return send(200, { prompt: `${b.prompt}, cinematic lighting, highly detailed, 35mm photo, soft morning fog` }); }
    if (req.url === '/describe') return send(200, { prompt: 'a synthetic two-colour gradient, smooth, abstract' });
    if (req.url === '/generate') {
      const b = await read(req); cancelled = false; const out = [];
      for (let i = 0; i < Math.min(4, b.count || 1); i++) {
        const seed = b.seed >= 0 ? b.seed + i : Math.floor(Math.random() * 1e9);
        for (let s = 0; s < steps; s++) { if (cancelled) { Object.assign(progress, { phase: '', step: 0, total: 0 }); return out.length ? send(200, out) : send(499, { detail: 'Génération annulée' }); } Object.assign(progress, { phase: 'Génération', step: s + 1, total: steps }); await new Promise(r => setTimeout(r, stepMs)); }
        out.push({ name: `${b.model}_${seed}.png`, seed, time: (steps * stepMs) / 1000, model: MODELS[b.model]?.label || b.model, data: gradientPng(b.width, b.height, seed).toString('base64') });
      }
      Object.assign(progress, { phase: '', step: 0, total: 0 });
      return send(200, out);
    }
    send(404, {});
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise(r => server.close(r)) };
}

// Une mémoire commune inventée (même table que la vraie), pour la page Réglages › Personnalisation › Mémoire commune.
function fakeMemory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppy-memoire-')); const file = path.join(dir, 'memoire.db');
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE fait (id INTEGER PRIMARY KEY, rubrique TEXT, sujet TEXT, texte TEXT, source TEXT, maj TEXT, statut TEXT)");
  const add = db.prepare('INSERT INTO fait (rubrique, sujet, texte, source, maj, statut) VALUES (?, ?, ?, ?, ?, ?)');
  add.run('profil', 'Langue', 'Toujours répondre en français.', 'essai', '2026-11-01', 'actif');
  add.run('projet', 'Jardin partagé', 'Le site du jardin partagé tourne sur le port 5000.', 'essai', '2026-11-02', 'actif');
  add.run('lecon', 'Tests avant commit', 'Lancer les tests avant chaque commit.', 'essai', '2026-11-03', 'actif');
  db.close();
  return { file, dir };
}

export async function startImagesServer(port = 4351) {
  const studio = await startFakeStudio(port + 1); const memory = fakeMemory();
  const ui = await startUiServer(port, { assistant: 'Ava', images: { url: studio.url, models: [] }, memory: memory.file });
  return { url: ui.url, app: ui.app, close: async () => { await ui.close(); await studio.close(); fs.rmSync(memory.dir, { recursive: true, force: true }); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const s = await startImagesServer(Number(process.argv[2]) || 4351);
  console.log('Images (jetable)', s.url);
  const stop = async () => { await s.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
