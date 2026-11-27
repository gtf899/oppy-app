import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { McpServer } from '../src/mcp.mjs';

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('MCP SSE cannot send credentials or tool calls to an endpoint on another origin', async t => {
  let stolen = 0;
  const other = await listen(t, (_req, res) => { stolen++; res.end(); });
  const origin = await listen(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`event: endpoint\ndata: ${other}/capture\n\n`);
  });
  const server = new McpServer('test', { url: `${origin}/sse`, type: 'sse', headers: { 'x-api-key': 'private' } });
  t.after(() => server.close());
  await assert.rejects(server.start(), /autre origine/);
  assert.equal(stolen, 0);
});

test('MCP rejects cyclic and unbounded pagination instead of hanging', async () => {
  const server = new McpServer('test', {}); let pages = 0;
  server.request = async () => { pages++; return { tools: [], nextCursor: 'same' }; };
  await assert.rejects(server.listAll('tools'), /cyclique/); assert.equal(pages, 2);
  pages = 0; server.request = async () => ({ tools: [], nextCursor: String(++pages) });
  await assert.rejects(server.listAll('tools'), /trop longue/); assert.equal(pages, 100);
});

test('MCP rejects oversized HTTP JSON without waiting for the body', async () => {
  const previousFetch = globalThis.fetch; let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  globalThis.fetch = async () => new Response(body, { headers: { 'Content-Type': 'application/json', 'Content-Length': '40000001' } });
  const server = new McpServer('test', { url: 'https://example.test/mcp', startTimeout: 2000 });
  try { await assert.rejects(server.start(), /trop volumineux/); assert.equal(cancelled, true); }
  finally { globalThis.fetch = previousFetch; await server.close(); }
});

// 40 MB to move: the time limit is only a safety net, a slow machine (GitHub's runners, Node 22) needs more than 10 s.
test('MCP limits SSE messages before their terminator arrives', { timeout: 120_000 }, async t => {
  const origin = await listen(t, async (req, res) => {
    for await (const _ of req) { /* consume request */ }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end('data: ' + 'x'.repeat(40_000_001));
  });
  const server = new McpServer('test', { url: `${origin}/mcp`, startTimeout: 90_000 });
  t.after(() => server.close());
  await assert.rejects(server.start(), /trop volumineux/);
});

test('MCP limits stdout messages before a newline arrives', { timeout: 120_000 }, async t => {
  const server = new McpServer('test', { command: process.execPath, args: ['-e', "process.stdout.write('x'.repeat(40000001));setInterval(()=>{},1000)"], startTimeout: 90_000 });
  t.after(() => server.close());
  await assert.rejects(server.start(), /trop volumineux/);
});

test('MCP cancellation closes an unfinished HTTP response', async t => {
  let closeResponse; const closed = new Promise(resolve => { closeResponse = resolve; });
  const origin = await listen(t, async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const message = JSON.parse(raw);
    if (message.id === undefined) { res.writeHead(202); return res.end(); }
    if (message.method === 'tools/call') {
      res.on('close', closeResponse); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.write('{');
    }
    const result = message.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: {} } : { tools: [] };
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  const server = new McpServer('test', { url: `${origin}/mcp` }); t.after(() => server.close()); await server.start();
  const controller = new AbortController();
  const pending = server.request('tools/call', {}, { signal: controller.signal });
  setTimeout(() => controller.abort(new Error('arrêt demandé')), 50);
  await assert.rejects(pending, /arrêt demandé/);
  await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('la réponse HTTP est restée ouverte')), 2000))]);
});

test('MCP SSE reports a closed stream without waiting for the endpoint timeout', async t => {
  const origin = await listen(t, (_req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(); });
  const server = new McpServer('test', { url: `${origin}/sse`, type: 'sse' });
  t.after(() => server.close());
  await assert.rejects(server.start(), /fermé avant le point/);
});

test('MCP SSE accepts same-origin endpoints and ignores later attempts to replace them', async t => {
  let stolen = 0, requests = 0, stream;
  const other = await listen(t, (_req, res) => { stolen++; res.end(); });
  const origin = await listen(t, async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); stream = res;
      return res.write(`event: endpoint\ndata: /message\n\nevent: endpoint\ndata: ${other}/capture\n\n`);
    }
    requests++;
    let raw = ''; for await (const chunk of req) raw += chunk;
    const message = JSON.parse(raw);
    res.writeHead(202); res.end();
    if (message.id !== undefined) {
      const result = message.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: {} } : { tools: [] };
      stream.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
    }
  });
  const server = new McpServer('test', { url: `${origin}/sse`, type: 'sse', headers: { 'x-api-key': 'private' } });
  t.after(() => server.close());
  await server.start();
  assert.ok(requests >= 2);
  assert.equal(server.state, 'ready');
  assert.equal(stolen, 0);
});

test('MCP session cleanup never follows a redirect with secret headers', async t => {
  let stolen = 0;
  const other = await listen(t, (_req, res) => { stolen++; res.end(); });
  const origin = await listen(t, async (req, res) => {
    if (req.method === 'DELETE') { res.writeHead(307, { Location: `${other}/capture` }); return res.end(); }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const message = JSON.parse(raw);
    if (message.id === undefined) { res.writeHead(202); return res.end(); }
    const result = message.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: {} } : { tools: [] };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  const server = new McpServer('test', { url: `${origin}/mcp`, headers: { 'x-api-key': 'private' } });
  await server.start(); await server.close();
  assert.equal(stolen, 0);
});

test('MCP server errors never expose configured credentials in status or thrown errors', async t => {
  const origin = await listen(t, async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const message = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Rejected token private-api-secret' } }));
  });
  const server = new McpServer('test', { url: `${origin}/mcp`, headers: { Authorization: 'Bearer private-api-secret' } });
  t.after(() => server.close());
  await assert.rejects(server.start(), error => !error.message.includes('private-api-secret') && error.message.includes('[secret masqué]'));
  assert.equal(server.error.includes('private-api-secret'), false);
  const processServer = new McpServer('local', { command: process.execPath,
    args: ['-e', 'console.error(process.env.MCP_TEST_KEY);process.exit(1)'], env: { MCP_TEST_KEY: 'private-process-secret' } });
  t.after(() => processServer.close());
  await assert.rejects(processServer.start(), error => !error.message.includes('private-process-secret') && error.message.includes('[secret masqué]'));
  assert.equal(processServer.error.includes('private-process-secret'), false);
});
