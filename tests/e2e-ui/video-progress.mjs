// Progression et captures d'un appel vidéo fictif, sans toucher aux conversations réelles.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const connections = { name: 'OPPY', hasMemory: false, persona: () => 'Test.', status: async () => ({ router: { ok: true }, models: [{ id: 'test', loaded: true }], selectedModel: 'test', mcp: [] }), pickModel: async () => 'test' };
const server = await startUiServer(0, { connections });
const session = server.app.store.create('chat'); session.title = 'Vidéo en cours'; session.status = 'running';
session.messages = [{ role: 'user', content: 'Prépare une vidéo.' }, { role: 'assistant', content: '', tool_calls: [{ id: 'video', type: 'function', function: { name: 'mcp__mia__creer_video', arguments: '{"titre":"Présentation"}' } }] }];
session.events = [{ type: 'tool_start', name: 'mcp__mia__creer_video', callId: 'video', at: Date.now() },
  { type: 'tool_progress', callId: 'video', text: 'Préparation du plan 1/2.' },
  { type: 'tool_progress', callId: 'video', text: 'Plan 1/2 prêt à examiner.', images: ['12345678-1234-1234-1234-123456789abc.png'] }];
const dataDir = path.dirname(server.app.store.file);
await fs.mkdir(path.join(dataDir, 'attachments'), { recursive: true });
await fs.writeFile(path.join(dataDir, 'attachments', '12345678-1234-1234-1234-123456789abc.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a0wAAAAASUVORK5CYII=', 'base64'));
server.app.store.save();
const b = await launch(); assert.ok(b, 'Navigateur requis');
const wait = async expression => { for (let i = 0; i < 100; i++) { if (await b.eval(expression)) return; await b.wait(50); } throw new Error(expression); };
try {
  await b.viewport(1440, 900); await b.goto(server.url);
  await wait(`[...document.querySelectorAll('.session-item')].some(x => x.title.startsWith('Vidéo en cours'))`);
  await b.eval(`[...document.querySelectorAll('.session-item')].find(x => x.title.startsWith('Vidéo en cours')).click()`);
  await wait(`document.querySelectorAll('.tool-progress-row').length === 2`);
  await wait(`document.querySelector('.tool-progress img').naturalWidth > 0`);
  await b.shot(path.resolve('../output/video-progress-desktop.png'));
  await b.viewport(375, 812, true);
  await b.eval(`document.querySelector('#sidebar-close').click()`);
  await b.wait(400);
  assert.equal(await b.eval(`document.documentElement.scrollWidth <= innerWidth`), true);
  await b.shot(path.resolve('../output/video-progress-mobile.png'));
  console.log('Progression et capture visibles après rechargement, sur ordinateur et téléphone.');
} finally { await b.close(); await server.close(); }
