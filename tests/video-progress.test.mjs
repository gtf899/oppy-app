import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '../src/mcp.mjs';
import { Harness } from '../src/harness.mjs';

test('MCP progress is scoped to its request and stops after completion', async () => {
  const server = new McpServer('test', {}); let sent;
  server.transport = { send: async message => { sent = message; } };
  const received = [];
  const pending = server.request('tools/call', { name: 'video', _meta: { sessionId: 'session-test' } }, { onProgress: data => received.push(data.message) });
  const token = sent.params._meta.progressToken;
  assert.equal(sent.params._meta.sessionId, 'session-test');
  server.receive({ method: 'notifications/progress', params: { progressToken: token + 1, message: 'autre' } });
  server.receive({ method: 'notifications/progress', params: { progressToken: token, message: 'plan 1' } });
  server.receive({ id: sent.id, result: { ok: true } });
  await pending;
  server.receive({ method: 'notifications/progress', params: { progressToken: token, message: 'trop tard' } });
  assert.deepEqual(received, ['plan 1']);
});

test('video progress images are saved and the contact sheet is returned for the model', async t => {
  const base = path.resolve('output/tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'video-progress-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const events = [];
  const server = { name: 'mia', call: async (_tool, _args, _signal, { onProgress }) => {
    onProgress({ message: 'Plan 1', image: { mimeType: 'image/png', data: 'eA==' } });
    onProgress({ message: 'Planche', contactSheet: true, image: { mimeType: 'image/png', data: 'eQ==' } });
    return { content: 'vidéo prête' };
  } };
  const h = new Harness({ store: { touch() {} }, dataDir: root, connections: {}, mcp: { resolve: () => ({ server, tool: 'video' }) } });
  h.mcpActive = () => ['mia'];
  const result = await h.execute({ mode: 'chat' }, { id: 'call', function: { name: 'mcp__mia__video' } }, {}, { emit: (type, data) => events.push({ type, ...data }), ws: {} });
  const updates = events.filter(e => e.type === 'tool_progress');
  assert.equal(updates.length, 2);
  assert.equal(await fs.readFile(path.join(root, 'attachments', updates[0].images[0]), 'utf8'), 'x');
  assert.equal(result.progressContactSheet.file, updates[1].images[0]);
});
