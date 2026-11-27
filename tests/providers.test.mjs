import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Connections } from '../src/connections.mjs';
import { Setup } from '../src/setup.mjs';
import { DEFAULTS } from '../src/config.mjs';
import { parseSSE, ToolCalls } from '../src/protocol.mjs';
import { anthropicRequest, anthropicResponse } from '../src/provider-protocol.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';

const json = value => Response.json(value);
const sse = events => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
const temporary = async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oppy-providers-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
};

test('Gemini compatibility uses its documented root for discovery and completion', async () => {
  const seen = [];
  const connections = new Connections({ router: 'https://generativelanguage.googleapis.com/v1beta/openai', allowRemote: true, apiKey: 'google-secret',
    fetchImpl: async (url, init) => { seen.push({ url, init }); return json(url.endsWith('/models') ? { data: [{ id: 'gemini-test' }] } : { choices: [] }); } });
  assert.equal((await connections.models())[0].id, 'gemini-test');
  await connections.complete({ messages: [], model: 'gemini-test' });
  assert.deepEqual(seen.map(c => c.url), ['https://generativelanguage.googleapis.com/v1beta/openai/models', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions']);
  assert.equal(seen[0].init.headers.Authorization, 'Bearer google-secret');
});

test('local OpenAI-compatible gateway preserves its configured base path', async t => {
  const root = await temporary(t), config = structuredClone(DEFAULTS), seen = [];
  const connections = new Connections({ router: 'http://127.0.0.1:8080/proxy/openai/v1',
    fetchImpl: async (url) => { seen.push(url); return json({ data: [{ id: 'local-model' }] }); } });
  assert.equal(connections.router, 'http://127.0.0.1:8080/proxy/openai');
  await connections.models();
  assert.equal(seen[0], 'http://127.0.0.1:8080/proxy/openai/v1/models');
  const setup = new Setup({ root, config, connections, fetchImpl: async (url) => { seen.push(url); return json({ data: [{ id: 'local-model' }] }); } });
  const result = await setup.test({ url: 'http://127.0.0.1:8080/proxy/openai/v1' });
  assert.equal(result.ok, true); assert.equal(seen[1], seen[0]);
  assert.throws(() => new Connections({ router: 'http://example.com/proxy/openai/v1' }), /locales/);
  assert.throws(() => new Connections({ router: 'http://127.0.0.1:8080/proxy/v1', forbiddenUrls: ['http://127.0.0.1:8080'] }), /proxy/);
  const guarded = new Connections({ router: 'http://127.0.0.1:8081', forbiddenUrls: ['http://127.0.0.1:8080'] });
  assert.throws(() => guarded.reconfigure({ router: 'http://127.0.0.1:8080/proxy/v1' }), /proxy/);
});

test('explicit hosted model is retained even when discovery omits it or is unavailable', async () => {
  let fail = false;
  const connections = new Connections({ router: 'https://api.example.com', allowRemote: true, defaultModel: 'private/model',
    fetchImpl: async () => { if (fail) throw new Error('no model catalog'); return json({ data: [{ id: 'public-model' }] }); } });
  assert.equal(await connections.pickModel(), 'private/model');
  assert.equal(await connections.pickModel('another/private'), 'another/private');
  assert.equal((await connections.status()).selectedModel, 'private/model');
  fail = true;
  assert.equal(await connections.pickModel(), 'private/model');
  assert.equal((await connections.status()).selectedModel, 'private/model');
  const local = new Connections({ router: 'http://localhost:8080', defaultModel: 'old-model', fetchImpl: async () => json({ data: [{ id: 'new-model' }] }) });
  assert.equal(await local.pickModel('old-model'), 'new-model', 'a local router still chooses a model it offers');
});

test('hosted OpenAI receives compatible parameters and local gateways keep native options', async () => {
  const seen = [];
  const input = { model: 'gpt-5.2', max_tokens: 2048, temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0,
    chat_template_kwargs: { enable_thinking: true }, thinking_budget_tokens: 500, reasoning_budget_message: 'finish',
    messages: [{ role: 'assistant', content: 'hello', _oppy_anthropic_blocks: [{ type: 'thinking', signature: 'private' }] }] };
  const fetchImpl = async (url, init) => { seen.push(JSON.parse(init.body)); return json({ choices: [] }); };
  const remote = new Connections({ router: 'https://api.openai.com', allowRemote: true, apiKey: 'key', fetchImpl });
  await remote.complete(input);
  assert.equal(seen[0].max_completion_tokens, 2048); assert.equal(seen[0].max_tokens, undefined);
  for (const key of ['temperature', 'top_p', 'top_k', 'min_p', 'chat_template_kwargs', 'thinking_budget_tokens', 'reasoning_budget_message']) assert.equal(seen[0][key], undefined, key);
  assert.equal(seen[0].messages[0]._oppy_anthropic_blocks, undefined);
  const local = new Connections({ router: 'http://127.0.0.1:8080', fetchImpl });
  await local.complete(input);
  assert.equal(seen[1].top_k, 20); assert.equal(seen[1].temperature, 0.7);
  assert.deepEqual(seen[1].chat_template_kwargs, { enable_thinking: true });
  assert.equal(seen[1].messages[0]._oppy_anthropic_blocks, undefined);
  assert.equal(input.messages[0]._oppy_anthropic_blocks[0].signature, 'private', 'caller data remains untouched');
});

test('Claude converts system, images, tools and adjacent tool results to Messages', () => {
  const request = anthropicRequest({ model: 'claude-test', stream: true, temperature: 0.3, top_p: 0.8, max_tokens: 1234,
    messages: [{ role: 'system', content: 'Be clear.' }, { role: 'user', content: [{ type: 'text', text: 'Read this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,YWJj' } }] },
      { role: 'assistant', content: '', tool_calls: [{ id: 'a', function: { name: 'read', arguments: '{"path":"a"}' } }, { id: 'b', function: { name: 'read', arguments: '{"path":"b"}' } }] },
      { role: 'tool', tool_call_id: 'a', content: 'first' }, { role: 'tool', tool_call_id: 'b', content: 'second' }],
    tools: [{ type: 'function', function: { name: 'read', description: 'Read', parameters: { type: 'object' } } }], tool_choice: 'auto' });
  assert.deepEqual(request.system, [{ type: 'text', text: 'Be clear.' }]);
  assert.equal(request.messages.length, 3);
  assert.deepEqual(request.messages[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } });
  assert.equal(request.messages[1].content[0].type, 'tool_use');
  assert.equal(request.messages[2].content.length, 2);
  assert.equal(request.messages[2].content[1].tool_use_id, 'b');
  assert.equal(request.tools[0].name, 'read'); assert.equal(request.max_tokens, 1234);
  assert.equal(request.temperature, undefined); assert.equal(request.top_p, undefined); assert.equal(request.top_k, undefined);
});

test('Claude streams text and multiple tool arguments through the existing parser', async () => {
  let sent;
  const connections = new Connections({ router: 'https://api.anthropic.com', allowRemote: true, apiKey: 'claude-secret', fetchImpl: async (url, init) => {
    sent = { url, init };
    return sse([
      { type: 'message_start', message: { id: 'msg-1', model: 'claude-test', usage: { input_tokens: 10, cache_read_input_tokens: 4 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Bonjour ' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tool-a', name: 'read', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a"}' } },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tool-b', name: 'list', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ]);
  } });
  const response = await connections.complete({ model: 'claude-test', messages: [{ role: 'user', content: 'Hello' }], stream: true });
  const tools = new ToolCalls(); let text = '', finish, usage;
  for await (const event of parseSSE(response.body)) {
    const choice = event.choices[0]; text += choice.delta.content || '';
    if (choice.delta.tool_calls) tools.add(choice.delta.tool_calls);
    if (choice.finish_reason) finish = choice.finish_reason;
    if (event.usage) usage = event.usage;
  }
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.init.headers['x-api-key'], 'claude-secret');
  assert.equal(sent.init.headers.Authorization, undefined);
  assert.equal(JSON.parse(sent.init.body).max_tokens, 8192);
  assert.equal(text, 'Bonjour '); assert.equal(finish, 'tool_calls');
  assert.deepEqual(usage, { prompt_tokens: 14, completion_tokens: 9 });
  assert.deepEqual(tools.values().map(t => [t.id, t.function.name, JSON.parse(t.function.arguments)]), [['tool-a', 'read', { path: 'a' }], ['tool-b', 'list', {}]]);
});

test('Claude signed thinking is replayed for tool continuation without leaking to history or events', async t => {
  const root = await temporary(t), store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  await workspace.write('note.txt', 'Contenu.');
  const sent = [], events = [];
  const privateSignature = 'opaque-signed-thinking-secret';
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); sent.push(body);
    if (sent.length === 1) return sse([
      { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private reasoning' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: privateSignature } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { id: 'tool_1', name: 'read_file', type: 'tool_use', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"note.txt"}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ]);
    const assistant = body.messages.find(m => m.role === 'assistant' && m.content.some(b => b.type === 'tool_use'));
    assert.deepEqual(assistant.content[0], { type: 'thinking', thinking: 'private reasoning', signature: privateSignature });
    assert.deepEqual(assistant.content[1], { id: 'tool_1', name: 'read_file', type: 'tool_use', input: { path: 'note.txt' } });
    assert.ok(body.messages.some(m => m.role === 'user' && m.content.some(b => b.type === 'tool_result')));
    return sse([{ type: 'message_start', message: { id: 'm2' } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Le fichier contient du texte.' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }]);
  };
  const connections = new Connections({ router: 'https://api.anthropic.com', allowRemote: true, apiKey: 'secret', fetchImpl });
  const harness = new Harness({ store, workspace, connections, finishGate: false }); t.after(() => harness.close());
  const session = store.create('work');
  await harness.run(session, { text: 'Lis le fichier.', model: 'claude-sonnet' }, (type, data) => events.push({ type, data }));
  assert.equal(session.status, 'done'); assert.equal(sent.length, 2);
  assert.equal(JSON.stringify(session).includes(privateSignature), false);
  assert.equal(JSON.stringify(session).includes('private reasoning'), false);
  assert.equal(JSON.stringify(events).includes(privateSignature), false);
  assert.equal(JSON.stringify(events).includes('private reasoning'), false);
  assert.equal((await fs.readFile(path.join(root, 'data', 'atelier.json'), 'utf8')).includes(privateSignature), false);
  const internalMessage = session.messages.find(m => m.tool_calls?.length);
  connections.reconfigure({ router: 'http://localhost:8080' });
  assert.equal((await harness.modelMessage(internalMessage, false))._oppy_anthropic_blocks, undefined, 'provider switch cannot leak signed blocks');
});

test('Claude nonstream response and errors preserve the completion contract', async () => {
  const response = await anthropicResponse(json({ id: 'm', model: 'c', content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', id: 'a', name: 'read', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 4, output_tokens: 2 } }), false);
  const value = await response.json();
  assert.equal(value.choices[0].message.content, 'Hi');
  assert.equal(value.choices[0].message.tool_calls[0].function.arguments, '{}');
  assert.equal(value.choices[0].finish_reason, 'tool_calls');
  const refused = new Response('{"error":{"message":"key refused"}}', { status: 401 });
  assert.equal(await anthropicResponse(refused, true), refused);
  const broken = await anthropicResponse(sse([{ type: 'error', error: { message: 'overloaded' } }]), true);
  await assert.rejects(async () => { for await (const e of parseSSE(broken.body)) void e; }, /overloaded/);
  const truncated = await anthropicResponse(sse([{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } }]), true);
  await assert.rejects(async () => { for await (const e of parseSSE(truncated.body)) void e; }, /interrompu/);
});

test('Claude cancellation reaches a silent upstream stream', async () => {
  let cancelSource;
  const sourceCancelled = new Promise(resolve => { cancelSource = resolve; });
  const source = new ReadableStream({ cancel() { cancelSource(); } });
  const response = await anthropicResponse(new Response(source), true);
  const reader = response.body.getReader();
  const pending = reader.read();
  await reader.cancel(); await pending;
  await Promise.race([sourceCancelled, new Promise((_, reject) => setTimeout(() => reject(new Error('upstream not cancelled')), 1000))]);
});

test('saved connections are redacted, switch live and persist independently of suite profiles', async t => {
  const root = await temporary(t), dataDir = path.join(root, 'private-data');
  const config = structuredClone(DEFAULTS); config.source = path.join(root, 'config', 'suite.json');
  const connections = new Connections({});
  const setup = new Setup({ root, dataDir, config, connections });
  const claude = setup.saveConnection({ provider: 'anthropic', label: 'Claude travail', apiKey: 'super-secret', model: 'claude-test' });
  const firstId = claude.activeId;
  assert.equal(connections.protocol, 'anthropic'); assert.equal(connections.defaultModel, 'claude-test');
  assert.equal(JSON.stringify(claude).includes('super-secret'), false);
  assert.equal(claude.connections[0].hasKey, true);
  const second = setup.saveConnection({ url: 'http://127.0.0.1:11434', label: 'Chez moi', model: 'qwen', activate: false });
  const secondId = second.connections.find(c => c.label === 'Chez moi').id;
  assert.equal(second.activeId, firstId);
  setup.activateConnection(secondId); assert.equal(connections.router, 'http://127.0.0.1:11434');
  assert.throws(() => setup.deleteConnection(secondId), /Active une autre/);
  setup.saveConnection({ id: firstId, apiKey: '', label: 'Claude', activate: false });
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'connections.json'), 'utf8')).connections.find(c => c.id === firstId).apiKey, 'super-secret');
  setup.activateConnection(firstId); setup.deleteConnection(secondId);
  const reloaded = new Connections({}); new Setup({ root, dataDir, config, connections: reloaded });
  assert.equal(reloaded.key, 'super-secret'); assert.equal(reloaded.protocol, 'anthropic');
  assert.equal(reloaded.name, 'OPPY', 'activation preserves persona identity');
  await assert.rejects(fs.access(config.source), /ENOENT/, 'suite configuration is never rewritten');
});

test('saved connection validation never borrows another connection key and never overwrites broken data', async t => {
  const root = await temporary(t), config = structuredClone(DEFAULTS); config.source = 'défauts intégrés';
  const connections = new Connections({ router: 'https://api.openai.com', allowRemote: true, apiKey: 'other-secret' });
  const setup = new Setup({ root, config, connections });
  assert.throws(() => setup.saveConnection({ provider: 'openai' }), /demande une clé/);
  assert.throws(() => setup.saveConnection({ url: 'http://example.com', apiKey: 'x' }), /sur ce PC/);
  assert.throws(() => setup.saveConnection({ id: '__proto__', url: 'http://127.0.0.1' }), /introuvable/);
  assert.throws(() => setup.saveConnection({ provider: 'xai', apiKey: 'bad key' }), /Clé invalide/);
  assert.throws(() => setup.saveConnection({ url: 'https://example.com', apiKey: 'x', protocol: 'invalid' }), /Protocole/);
  await fs.mkdir(path.join(root, 'data')); await fs.writeFile(path.join(root, 'data', 'connections.json'), '{broken');
  const broken = new Setup({ root, config, connections });
  assert.match(broken.listConnections().error, /illisible/);
  assert.throws(() => broken.saveConnection({ url: 'http://127.0.0.1' }), /illisible/);
  assert.equal(await fs.readFile(path.join(root, 'data', 'connections.json'), 'utf8'), '{broken');
});

test('provider discovery authenticates Claude and recognizes its display names', async t => {
  const root = await temporary(t), config = structuredClone(DEFAULTS), connections = new Connections({});
  const setup = new Setup({ root, config, connections, fetchImpl: async (url, init) => {
    assert.equal(url, 'https://api.anthropic.com/v1/models'); assert.equal(init.headers['x-api-key'], 'secret');
    return json({ data: [{ id: 'claude-test', display_name: 'Claude Test' }] });
  } });
  const result = await setup.test({ provider: 'anthropic', apiKey: 'secret' });
  assert.equal(result.ok, true); assert.equal(result.models[0].name, 'Claude Test');
});

test('Claude model discovery follows bounded pagination for setup and runtime', async t => {
  const root = await temporary(t), config = structuredClone(DEFAULTS), seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(url); assert.equal(init.headers['x-api-key'], 'secret');
    if (url.endsWith('/models')) return json({ data: [{ id: 'claude-first' }], has_more: true, last_id: 'claude-first' });
    assert.equal(url, 'https://api.anthropic.com/v1/models?after_id=claude-first');
    return json({ data: [{ id: 'claude-second' }], has_more: false, last_id: 'claude-second' });
  };
  const connections = new Connections({ router: 'https://api.anthropic.com', allowRemote: true, apiKey: 'secret', fetchImpl });
  const setup = new Setup({ root, config, connections, fetchImpl });
  assert.deepEqual((await setup.test({ provider: 'anthropic', apiKey: 'secret' })).models.map(m => m.id), ['claude-first', 'claude-second']);
  assert.deepEqual((await connections.models()).map(m => m.id), ['claude-first', 'claude-second']);
  assert.equal(seen.length, 4);
  const loop = new Connections({ router: 'https://api.anthropic.com', allowRemote: true, apiKey: 'secret', fetchImpl: async () => json({ data: [], has_more: true, last_id: 'same' }) });
  await assert.rejects(loop.models(), /Pagination/);
});
