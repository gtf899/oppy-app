// Tiny MCP server for tests: stdio by default, HTTP with --http <port>.
import http from 'node:http';
import readline from 'node:readline';

const tools = [
  { name: 'echo', description: 'Renvoie le texte.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'casse', description: 'Échoue toujours.', inputSchema: { type: 'object', properties: {} } },
  { name: 'capture', description: 'Renvoie une capture.', inputSchema: { type: 'object', properties: {} } },
];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
function handle(m) {
  if (m.method === 'initialize') return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } };
  if (m.method === 'tools/list') return { tools };
  if (m.method === 'tools/call' && m.params.name === 'echo') return { content: [{ type: 'text', text: `écho : ${m.params.arguments.text}` }] };
  if (m.method === 'tools/call' && m.params.name === 'capture') return { content: [{ type: 'text', text: 'écran capturé' }, { type: 'image', data: PNG, mimeType: 'image/png' }] };
  if (m.method === 'tools/call') return { isError: true, content: [{ type: 'text', text: 'cassé exprès' }] };
  return null;
}
const port = process.argv.indexOf('--http');
if (port > 0) {
  http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const m = JSON.parse(body);
    if (m.id === undefined) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'test-session' });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: handle(m) })}\n\n`);
  }).listen(Number(process.argv[port + 1]), '127.0.0.1', () => process.stdout.write('ready\n'));
} else {
  console.log('un journal sur stdout, pas du JSON');
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const m = JSON.parse(line);
    if (m.id === undefined) return;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: handle(m) }) + '\n');
  });
}
