// Parcours réel d'un défi (src/challenges.mjs) : une instance OPPY jetable, un faux modèle qui écrit vraiment dans les fichiers,
// un vrai juge. Un travail finit en échec → le bandeau de ténacité → un défi → essais : pire (défait), mieux (gardé), réussi.
// Usage : node tests/e2e-ui/challenge-journey.mjs [--serve]   (--serve : laisse l'instance ouverte pour la regarder)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';

const JUDGE = 'const fs = require("fs"); const v = fs.existsSync("valeur.txt") ? Number(fs.readFileSync("valeur.txt", "utf8")) : 2;\n' +
  'console.log("# tests 10\\n# fail " + Math.max(0, 10 - v)); process.exit(v >= 10 ? 0 : 1);\n';

// The fake model: a défi attempt n°N writes its value, then reports PISTE / LEÇON; an ordinary work turn runs the judge and gives up.
let n = 0; const call = (name, args) => ({ index: 0, id: `c${++n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const PLAN = { 1: ['write_file', { path: 'valeur.txt', content: '1' }, 'baisser la valeur'], 2: ['write_file', { path: 'valeur.txt', content: '6' }, 'monter à 6'],
  3: ['edit_file', { path: 'valeur.txt', old_text: '6', new_text: '12' }, 'monter à 12'] };
const prompts = [];
const model = http.createServer(async (req, res) => {
  if (req.url.startsWith('/v1/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'modele-charge', status: { value: 'loaded' } }] })); }
  let raw = ''; for await (const c of req) raw += c;
  const { messages } = JSON.parse(raw);
  // OPPY adds its own notes as user messages (code report…): the attempt is the user message that names it.
  const user = messages.findLast(m => m.role === 'user' && /essai n°\d+/.test(String(m.content))) || messages.findLast(m => m.role === 'user');
  const text = String(user?.content || ''); const afterTool = messages.at(-1).role === 'tool';
  const attempt = Number((/essai n°(\d+)/.exec(text) || [])[1]);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
  if (attempt) {
    if (!afterTool) { prompts[attempt] = text; const [name, args] = PLAN[attempt]; send({ tool_calls: [call(name, args)] }, 'tool_calls'); }
    else send({ content: `Fait.\nPISTE : ${PLAN[attempt][2]}\nLEÇON : essai ${attempt} mesuré` }, 'stop');
  } else if (!afterTool) send({ tool_calls: [call('run_command', { command: 'node juge.cjs' })] }, 'tool_calls');
  else send({ content: 'Le juge échoue encore : la valeur est trop basse.' }, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise(r => model.listen(0, '127.0.0.1', r));

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-defi-'));
const project = path.join(base, 'projet'); await fs.mkdir(project); await fs.writeFile(path.join(project, 'juge.cjs'), JUDGE);
const config = structuredClone(DEFAULTS);
config.source = 'profil de test'; config.model.url = `http://127.0.0.1:${model.address().port}`; config.privateFolders = [];
const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace') });
await new Promise(r => app.server.listen(Number(process.env.PORT) || 0, '127.0.0.1', r));
const url = `http://127.0.0.1:${app.server.address().port}`;
const H = { 'Content-Type': 'application/json', 'X-Atelier-Token': app.token };
const api = async (route, init = {}) => { const r = await fetch(url + route, { headers: H, ...init }); const b = await r.json(); if (!r.ok) throw new Error(`${route} : ${b.error}`); return b; };
const step = text => console.log(`✔ ${text}`);

// 1. An ordinary work turn ends with the judge still failing: by instinct (ténacité « toujours », automatic mode) she goes on
//    alone — nobody types /defi.
const s = app.store.create('work', project); s.permission = 'auto'; app.store.save();
await app.harness.run(s, { text: 'Fais passer le juge.', model: 'modele-charge' }, () => {});
const offer = s.events.find(e => e.type === 'challenge_offer');
assert.ok(offer?.challenge, 'elle continue seule, sans /defi'); assert.equal(offer.reason, 'failing'); assert.equal(offer.check, 'node juge.cjs');
step(`fin de travail non finie : « ${offer.text.slice(0, 80)}… »`);

// 2. The button (or /defi) gives the same défi: never two for one conversation.
const c = await api('/api/challenges', { method: 'POST', body: JSON.stringify({ session: s.id }) });
assert.equal(c.id, offer.challenge); assert.equal(c.check, 'node juge.cjs'); assert.deepEqual(c.locked, ['juge.cjs']);
assert.match(c.context || app.challenges.get(c.id).context, /juge échoue encore/, 'ce qui a été fait est transmis aux essais');
step(`défi lancé tout seul depuis la conversation, juge verrouillé : ${c.locked.join(', ')}`);

// 3. The person just used OPPY: the défi waits (5 min). Then three attempts.
await app.challenges.tick();
assert.match(app.challenges.list()[0].waiting, /Tu viens d’utiliser OPPY/); step(`il attend : « ${app.challenges.list()[0].waiting} »`);
let clock = Date.now() + 10 * 60_000; app.challenges.now = () => clock;
app.challenges.ping = async () => null;  // the games really open on this PC (Roblox, 24/11) must not pause the journey
const value = () => existsSync(path.join(project, 'valeur.txt')) ? readFileSync(path.join(project, 'valeur.txt'), 'utf8') : '(absent)';
for (let i = 1; i <= 3; i++) {
  await app.challenges.tick(); clock += 16 * 60_000;  // the défi made from a conversation has the « doux » pace: 15 min between attempts
  const d = app.challenges.get(c.id); const e = d.log.at(-1);
  step(`essai ${e.attempt} : ${e.verdict}, ${e.partial ?? 0} échec(s) au juge, valeur.txt = ${value()} · piste « ${e.idea} »`);
}
const d = app.challenges.get(c.id);
assert.deepEqual(d.log.map(e => e.verdict), ['départ', 'raté', 'mieux', 'réussi']);
assert.equal(d.state, 'won'); assert.equal(value(), '12');
assert.match(prompts[2], /baisser la valeur/, 'le carnet de l’essai 1 est dans l’essai 2');
assert.equal(app.store.list().filter(x => x.challenge).length, 1, 'seul l’essai gagnant rejoint la liste');
step(`réussi : ${d.note}`);
// The news came in the same conversation: each progress, then the end with the files changed.
const news = s.messages.filter(m => m.role === 'assistant' && m.local).map(m => m.content);
assert.ok(news.some(t => /ça avance/.test(t)), 'le progrès est annoncé dans la conversation');
assert.ok(news.some(t => /C’est fait ✓/.test(t) && /valeur\.txt/.test(t)), 'la réussite et les fichiers modifiés sont annoncés');
step(`dans la conversation : « ${news.at(-1).split('\n')[0]} »`);

// 4. Straight from the chat: /goal (or /defi) in a conversation, and both in the « / » menu.
const menu = await api('/api/commands?mode=chat');
assert.ok(['defi', 'goal'].every(name => menu.builtin?.some?.(c => c.name === name) ?? JSON.stringify(menu).includes(`"name":"${name}"`)), '/defi et /goal dans le menu');
const chat = app.store.create('work', project); app.store.save();
await app.harness.run(chat, { text: '/goal le plus haut possible juge: node juge.cjs score: haut', model: 'modele-charge' }, () => {});
const reply = chat.messages.at(-1).content;
assert.match(reply, /Défi lancé/); assert.match(reply, /node juge\.cjs/);
step(`/goal dans le chat : « ${reply.split('\n')[0]} »`);
await app.harness.run(chat, { text: '/defi', model: 'modele-charge' }, () => {});
assert.match(chat.messages.at(-1).content, /le plus haut possible/); step('/defi seul : l’état des défis du dossier');
await app.harness.run(chat, { text: '/defi stop', model: 'modele-charge' }, () => {});
assert.match(chat.messages.at(-1).content, /arrêté/); step('/defi stop : arrêté depuis le chat');

if (process.argv.includes('--serve')) {
  // A second défi left in progress, to see both states in Réglages › Défis.
  await api('/api/challenges', { method: 'POST', body: JSON.stringify({ goal: 'Le plus rapide possible', check: 'node juge.cjs', folder: project, pace: 'nuit', target: { kind: 'score', direction: 'bas', value: '' } }) });
  console.log(`OPPY jetable : ${url}/#settings/challenges`);
} else {
  await new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); }); model.close();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  console.log('Parcours du défi : tout est bon.'); process.exit(0);
}
