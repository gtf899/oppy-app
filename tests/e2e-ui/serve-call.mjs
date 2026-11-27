// Test server for the call screen (public/call.js): a fake model and a fake voice service, synthetic only.
// Usage: node tests/e2e-ui/serve-call.mjs [port]  (default 4342).
//   GET <voice>/debug : the last system prompt and user message the fake model received (to check the line's text).
// The fake voice answers each sentence with silence whose length follows the text, and hears « bonjour ».
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';

const seen = { system: '', user: '', calls: 0 };
const ANSWERS = ['Allô… c’est moi. Je suis contente que tu appelles.', 'Je t’entends très bien. Raconte-moi ta journée.', 'D’accord. Et toi, comment tu te sens ce soir ?'];
const model = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'modele-test' }] })); }
  if (url.pathname === '/debug') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(seen)); }
  if (url.pathname !== '/v1/chat/completions') { res.writeHead(404); return res.end(); }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw); seen.calls += 1;
  seen.system = body.messages[0]?.content || ''; seen.user = body.messages.at(-1)?.content || ''; seen.tools = (body.tools || []).length; seen.think = body.chat_template_kwargs?.enable_thinking;
  const text = ANSWERS[(seen.calls - 1) % ANSWERS.length];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  await new Promise(r => setTimeout(r, 2200)); // the model « prepares »: the ringback covers it
  for (const word of text.split(/(?<= )/)) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`); await new Promise(r => setTimeout(r, 40)); }
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 12 } })}\n\n`);
  res.end('data: [DONE]\n\n');
});

// A silent WAV (the browser decodes it whatever the announced type), 0.05 s per character: the test plays no sound at all
// (retirés le 25/11). OPPY_CALL_TEST_TONE=1 makes it an audible tone again.
function wav(seconds) {
  const rate = 16000; const n = Math.round(rate * seconds); const data = Buffer.alloc(n * 2);
  if (process.env.OPPY_CALL_TEST_TONE === '1') for (let i = 0; i < n; i++) { const t = i / rate; const env = Math.min(1, t * 20, (seconds - t) * 20); data.writeInt16LE(Math.round(9000 * env * (0.6 + 0.4 * Math.sin(t * 18)) * Math.sin(2 * Math.PI * 330 * t)), i * 2); }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const voice = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let raw = ''; for await (const chunk of req) raw += chunk.toString('latin1');
  if (url.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}'); }
  if (url.pathname === '/v1/audio/speech') { const input = JSON.parse(raw).input || ''; const bytes = wav(Math.min(6, 0.3 + input.length * 0.05)); res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': bytes.length }); return res.end(bytes); }
  if (url.pathname === '/v1/audio/transcriptions') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"text":"bonjour"}'); }
  if (url.pathname === '/v1/audio/voices') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"voices":["ff_siwis"]}'); }
  res.writeHead(404); res.end();
});
await new Promise(r => model.listen(0, '127.0.0.1', r));
await new Promise(r => voice.listen(0, '127.0.0.1', r));

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-call-'));
await fs.writeFile(path.join(base, 'rose.txt'), '[Ligne de test] Texte synthétique de la ligne.');
await fs.writeFile(path.join(base, 'rose-rappel.txt'), '[Rappel de test]');
const config = structuredClone(DEFAULTS);
config.source = 'profil de test'; config.privateFolders = []; config.assistant.name = 'Ava';
config.model.url = `http://127.0.0.1:${model.address().port}`; config.model.default = 'modele-test';
config.voice = { url: `http://127.0.0.1:${voice.address().port}`, voice: 'ff_siwis', language: 'fr' };
config.assistant.callLines = [{ id: 'ligne-test', name: 'ligne de test', description: 'Ligne de test, éphémère.', instructionsFile: path.join(base, 'rose.txt'), reminderFile: path.join(base, 'rose-rappel.txt'), ephemeral: true, color: 'rose' }];
const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace') });
await new Promise(r => app.server.listen(Number(process.argv[2]) || 4342, '127.0.0.1', r));
console.log(`http://127.0.0.1:${app.server.address().port}  (debug : http://127.0.0.1:${model.address().port}/debug)`);
