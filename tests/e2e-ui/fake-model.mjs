// Fake OpenAI-compatible model server: scripted SSE streams, tool calls, errors, cuts and slow answers.
// No GPU, no real model. Usage: const fake = await startFakeModel(); fake.url; fake.calls; await fake.close().
// The last user message picks the script (see SCRIPTS). `fake.down = true` makes the server refuse everything.
import http from 'node:http';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
});
const lastUser = messages => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const m = messages[index]; if (m.role !== 'user') continue;
    const c = m.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p.text || '').join(' ') : '';
    if (/^\[(?:Rappel d’OPPY|Message d’OPPY|Résumé de la conversation|Images renvoyées)/.test(text)) continue;
    return { index, text: text.split(/\n\n\[(?:Bilan du code conservé|Consignes locales conservées)/)[0] };
  }
  return { index: -1, text: '' };
};
let counter = 0;
const toolCall = (id, name, args) => ({ index: 0, id: `${id}-${++counter}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

export async function startFakeModel({ port = 0 } = {}) {
  const state = { down: false, calls: [], slowMs: 1500, chunkMs: 30 };
  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    if (state.down) { req.socket.destroy(); return; }
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'fake-local-64k', status: { value: 'loaded' } }, { id: 'fake-small', status: { value: 'unloaded' } }] }));
    }
    if (url.pathname !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404); return res.end('{}'); }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const aborted = new AbortController(); res.on('close', () => aborted.abort());
    const send = choice => { if (!res.destroyed) res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`); };
    const sse = () => res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const text = async (content, ms = state.chunkMs) => {
      for (const part of content.match(/.{1,18}/gs) || []) { send({ delta: { content: part } }); await sleep(ms, aborted.signal); }
    };
    const finish = reason => { send({ delta: {}, finish_reason: reason }); res.write('data: [DONE]\n\n'); res.end(); };
    try {
      if (body.max_tokens === 40) { sse(); send({ delta: { content: 'Titre simulé' }, finish_reason: 'stop' }); res.write('data: [DONE]\n\n'); return res.end(); }
      const turn = lastUser(body.messages); const user = turn.text;
      const afterTool = body.messages.slice(turn.index + 1).some(message => message.role === 'tool');
      state.calls.push(user);
      if (user.includes('erreur500')) { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":{"message":"Erreur interne simulée"}}'); }
      if (user.includes('erreur503')) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end('{"error":{"message":"Modèle en cours de chargement"}}'); }
      sse();
      if (user.includes('coupure')) { await text('Début de réponse puis coupure du serveur '); req.socket.destroy(); return; }
      if (user.includes('lent')) { await sleep(state.slowMs, aborted.signal); await text('Réponse lente terminée.'); return finish('stop'); }
      if (user.includes('long')) { for (let i = 1; i <= 60; i++) await text(`Ligne ${i} de la longue réponse.\n\n`, 10); return finish('stop'); }
      if (user.includes('réflexion')) { for (const p of ['Je regarde ', 'le problème ', 'sous deux angles.']) { send({ delta: { reasoning_content: p } }); await sleep(40, aborted.signal); } await text('Voici la réponse après réflexion.'); return finish('stop'); }
      if (user.includes('question') && !afterTool) { send({ delta: { tool_calls: [toolCall('fm-ask', 'ask_user', { question: 'Tu veux un jeu Snake ou une notification ?', options: ['Un jeu Snake', 'Une notification'] })] } }); return finish('tool_calls'); }
      if (user.includes('question') && afterTool) { await text(`Réponse reçue : ${body.messages.at(-1).content}`); return finish('stop'); }
      if (user.includes('commande') && !afterTool) { send({ delta: { tool_calls: [toolCall('fm-cmd', 'run_command', { command: 'echo bonjour' })] } }); return finish('tool_calls'); }
      if (user.includes('fichier') && !afterTool) { send({ delta: { tool_calls: [toolCall('fm-write', 'write_file', { path: 'note-test.txt', content: 'créé par le faux modèle\n' })] } }); return finish('tool_calls'); }
      if (user.includes('plan') && !afterTool) { send({ delta: { tool_calls: [toolCall('fm-plan', 'update_plan', { items: [{ text: 'Lire', status: 'done' }, { text: 'Écrire', status: 'doing' }, { text: 'Tester', status: 'todo' }] })] } }); return finish('tool_calls'); }
      if (afterTool) { await text('Outil terminé, voici le résultat.'); return finish('stop'); }
      await text(`Réponse : ${user}`); return finish('stop');
    } catch { /* client gone */ }
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state, get calls() { return state.calls; },
    set down(v) { state.down = v; if (v) for (const s of sockets) s.destroy(); },
    close: () => new Promise(r => { for (const s of sockets) s.destroy(); server.close(r); }),
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const fake = await startFakeModel({ port: Number(process.argv[2]) || 0 });
  console.log('Faux modèle', fake.url);
}
