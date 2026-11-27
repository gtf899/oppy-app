// A message written while the assistant works reaches her between two steps of the same turn (POST …/steer).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';

const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id) => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);

// steps[i](harness, session) answers the i-th request to the model.
async function setup(t, steps) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-steer-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const seen = []; let i = 0; const ctx = {};
  const complete = async body => { seen.push(structuredClone(body)); return steps[Math.min(i++, steps.length - 1)](ctx.h, ctx.s); };
  const connections = { name: 'Ava', persona: () => 'Tu es Ava.', complete, status: async () => ({ router: { ok: true }, models: [] }) };
  ctx.h = new Harness({ store, workspace, connections });
  return { seen, store, ctx };
}
const userTexts = body => body.messages.filter(m => m.role === 'user').map(m => typeof m.content === 'string' ? m.content : '');

test('un message envoyé pendant une étape arrive au modèle à l’étape suivante, dans le même tour', async t => {
  const { seen, store, ctx } = await setup(t, [
    (h, s) => { assert.equal(h.steer(s.id, 'ajoute aussi un titre'), true); return call('list_files', { path: '.' }, 'c1'); },
    () => content('Fait, avec le titre.'),
  ]);
  const s = ctx.s = store.create('work'); const events = [];
  await ctx.h.run(s, { text: 'fais la page', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done'); assert.equal(seen.length, 2);
  assert.ok(userTexts(seen[1]).some(x => x.includes('ajoute aussi un titre')), 'le modèle a lu le message à l’étape 2');
  const order = s.messages.map(m => m.role + (m.steered ? ':steer' : ''));
  assert.deepEqual(order, ['user', 'assistant', 'tool', 'user:steer', 'assistant'], 'le message se place après l’étape qui finissait');
  assert.deepEqual(events.filter(e => e.type === 'steer').map(e => e.text), ['ajoute aussi un titre']);
});

test('un message arrivé pendant la conclusion attend le tour suivant sans interrompre la réponse', async t => {
  const { seen, store, ctx } = await setup(t, [
    (h, s) => { h.steer(s.id, 'et en bleu ?'); return content('Voilà la page.'); },
    () => content('En bleu aussi.'),
  ]);
  const s = ctx.s = store.create('chat');
  await ctx.h.run(s, { text: 'fais la page', model: 'm' });
  assert.equal(s.status, 'done'); assert.equal(seen.length, 1);
  assert.equal(s.messages.at(-1).content, 'Voilà la page.');
  assert.equal(s.pending[0].text, 'et en bleu ?');
});

test('sans tour en cours, le message est refusé (la fenêtre l’envoie alors normalement) et rien ne reste en attente', async t => {
  const { store, ctx } = await setup(t, [() => content('Ok')]);
  const s = store.create('chat');
  assert.equal(ctx.h.steer(s.id, 'coucou'), false);
  await ctx.h.run(s, { text: 'yo', model: 'm' });
  assert.equal(ctx.h.steering.has(s.id), false);
  assert.equal(s.messages.filter(m => m.steered).length, 0);
});
