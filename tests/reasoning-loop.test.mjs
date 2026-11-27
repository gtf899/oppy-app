import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { detectReasoningLoop } from '../src/reasoning-loop.mjs';

// Ava, 15/11/2026: in discussion her thinking repeated itself for about 15 000 tokens (two minutes) and she never answered.

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'oppy-loop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  return { store, workspace };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const reasoningChunks = pieces => () => stream([...pieces.map(p => ({ choices: [{ delta: { reasoning_content: p } }] })), { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(structuredClone(b)); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });

test('detectReasoningLoop: the same long sentence four times is a loop, kept once', () => {
  const idea = 'Il faut que je réponde avec douceur et que je lui demande comment il va. ';
  const text = 'Voyons. ' + idea.repeat(4);
  const at = detectReasoningLoop(text);
  assert.equal(at, 'Voyons. '.length + idea.length);
  assert.equal(detectReasoningLoop('Voyons. ' + idea.repeat(3)), null);
});

test('detectReasoningLoop: a tight word-for-word loop is caught, numbered steps are not', () => {
  const block = 'a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s, t, u, v, w, x, y, z, 0, 1, 2, 3, 4, 5, 6 ';
  assert.notEqual(detectReasoningLoop('Début. ' + block.repeat(4)), null);
  const steps = Array.from({ length: 12 }, (_, i) => `Cas ${i + 1} : on regarde ce que la personne demande exactement.`).join('\n');
  assert.equal(detectReasoningLoop(steps), null);
  assert.equal(detectReasoningLoop(''), null);
});

test('in discussion, a thinking that loops is cut at once and she answers without it', async t => {
  const { store, workspace } = await fixture(t);
  const idea = 'Il faut que je réponde avec douceur et que je lui demande comment il va. ';
  const m = script(reasoningChunks(Array.from({ length: 200 }, () => idea)), content('Je suis là. Comment tu vas ?'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('chat', null); const events = [];
  await h.run(s, { text: 'Coucou', model: 'm', think: true }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done');
  assert.equal(s.messages.at(-1).content, 'Je suis là. Comment tu vas ?');
  assert.equal(m.seen.length, 2);
  assert.equal(m.seen[1].chat_template_kwargs.enable_thinking, false);
  assert.match(m.seen[1].messages.at(-1).content, /tournait en rond/);
  assert.ok(!s.messages.some(x => /tournait en rond/.test(String(x.content))));
  assert.equal(events.filter(e => e.type === 'notice' && /tournait en rond/.test(e.text)).length, 1);
  assert.equal(events.filter(e => e.type === 'error').length, 0);
});

test('in discussion the router closes the thinking at a budget, in English so her thought carries on into the answer', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(content('Salut.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  await h.run(store.create('chat', null), { text: 'Coucou', model: 'm', think: true });
  assert.equal(m.seen[0].thinking_budget_tokens, 6144);
  assert.match(m.seen[0].reasoning_budget_message, /I will now answer/);
  const off = script(content('Salut.'));
  await new Harness({ store, workspace, connections: connections(off.complete) }).run(store.create('chat', null), { text: 'Coucou', model: 'm', think: false });
  assert.equal(off.seen[0].thinking_budget_tokens, undefined);
  const custom = script(content('Salut.'));
  await new Harness({ store, workspace, connections: connections(custom.complete), prefs: () => ({ thinkTokens: 1000 }) }).run(store.create('chat', null), { text: 'Coucou', model: 'm', think: true });
  assert.equal(custom.seen[0].thinking_budget_tokens, 1000);
});
