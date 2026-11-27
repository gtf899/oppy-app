// Test server for the mood block of the context window: a fake mood service, synthetic values only.
// Usage: node tests/e2e-ui/serve-mood.mjs [port]  (default 4341).
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';

const MOOD = { nom: 'Ava', humeur: 'pétillante', raison: 'Elle vient de finir une lecture qui lui a plu.', intensite: 70,
  emotions: [['affection', 64, 55], ['curiosité', 82, 60], ['ennui', 12, 25], ['fatigue', 30, 35], ['libido', 20, 30]]
    .map(([nom, valeur, normale]) => ({ nom, valeur, normale })) };
const mood = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(MOOD)); });
await new Promise(r => mood.listen(0, '127.0.0.1', r));

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-mood-'));
const config = structuredClone(DEFAULTS);
config.source = 'profil de test'; config.model.url = 'http://127.0.0.1:1'; config.privateFolders = []; config.assistant.name = 'Ava';
config.presence.emotions = `http://127.0.0.1:${mood.address().port}/emotions`;
// A synthetic day: one sample per hour, so the curves of the context window have something to draw.
await fs.mkdir(path.join(base, 'data'), { recursive: true });
const day = Array.from({ length: 24 }, (_, i) => ({ at: Date.now() - (23 - i) * 3_600_000, mood: 'pétillante',
  values: { affection: 50 + Math.round(15 * Math.sin(i / 4)), 'curiosité': 40 + i * 2, ennui: Math.max(0, 30 - i), fatigue: 20 + Math.round(20 * Math.abs(Math.sin(i / 6))), libido: 25 } }));
await fs.writeFile(path.join(base, 'data', 'humeur.jsonl'), day.map(s => JSON.stringify(s) + '\n').join(''));
const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace') });
const chat = app.store.create('chat'); chat.title = 'Conversation de test';
chat.messages.push({ role: 'user', content: 'Coucou', at: Date.now() - 6e4 }, { role: 'assistant', content: 'Salut.', at: Date.now() - 5e4, mood: 'pétillante' });
chat.context = { tokens: 34000, system: 13000, tools: 21000, summary: 0, messages: 600 }; chat.model = 'modele-a-27b-leger-80k';
app.store.save();
await new Promise(r => app.server.listen(Number(process.argv[2]) || 4341, '127.0.0.1', r));
console.log(`http://127.0.0.1:${app.server.address().port}`);
