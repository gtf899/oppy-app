// A stand-in for llama-server in tests: same command line, /health, /v1/models, /tokenize and a streamed
// /v1/chat/completions that answers the model bench's trials well (code that passes, codes found, tool calls).
//   node tests/fixtures/fake-llama.mjs -m model.gguf -c 8192 --port 1234
// A model file whose name contains "badarch" fails the way llama-server does with an unknown architecture.
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const SOLUTIONS = {
  dureeEnSecondes: `function dureeEnSecondes(t) { const s = String(t).replace(/\\s+/g, ''); if (!/^(\\d+h)?(\\d+m)?(\\d+s)?$/.test(s) || !s) return null;
    const g = k => Number((new RegExp('(\\\\d+)' + k).exec(s) || [0, 0])[1]); return g('h') * 3600 + g('m') * 60 + g('s'); }`,
  fusionner: `function fusionner(l) { const a = l.map(x => [...x]).sort((x, y) => x[0] - y[0]); const o = []; for (const i of a) { const p = o.at(-1); if (p && i[0] <= p[1]) p[1] = Math.max(p[1], i[1]); else o.push(i); } return o; }`,
  versRomain: `export function versRomain(n) { const v = [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]; let o = ''; for (const [k, s] of v) while (n >= k) { o += s; n -= k; } return o; }`,
  moyenne: `function moyenne(notes) { const n = notes.filter(x => typeof x === 'number'); return n.length ? Math.round(n.reduce((a, b) => a + b, 0) / n.length * 100) / 100 : null; }`,
  slug: `const slug = t => t.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');`,
};

/** What the fake model says to one request: { content } or { tool }. */
export function answer(body) {
  const last = body.messages.at(-1); const text = String(last.content || '');
  if (last.role === 'tool') return { content: `Résultat : ${last.content} — 13 degrés et pluie, voir taxes.js.` };
  for (const [name, code] of Object.entries(SOLUTIONS)) if (text.includes(`\`${name}(`) || (name === 'moyenne' && text.includes('function moyenne'))) return { content: `\`\`\`js\n${code}\n\`\`\`` };
  const codes = [...text.matchAll(/le code (ROUGE|VERT|BLEU) est (\w+)/g)];
  if (codes.length) return { content: codes.map(m => `${m[1]} : ${m[2]}`).join('\n') };
  if (body.tools) {
    if (/Brest/.test(text)) return { tool: ['meteo', { ville: 'Brest', unite: 'celsius' }] };
    if (/calculerTva/.test(text)) return { tool: ['chercher_texte', { motif: 'calculerTva', dossier: 'src' }] };
    if (/courses\.md/.test(text)) return { tool: ['ecrire_fichier', { chemin: 'notes/courses.md', contenu: '- acheter du pain' }] };
    if (/7 fois 8/.test(text)) return { content: '56' };
  }
  if (/cinq idées/.test(text)) return { content: '1. Le Fournil\n2. Pain Doré\n3. La Mie\n4. Croûte & Co\n5. Le Levain' };
  if (/JSON/.test(text)) return { content: '{"ville": "Lyon", "population": 520000, "pays": "France"}' };
  if (/Lune/.test(String(body.messages[0].content))) return { content: 'Je m’appelle Lune, et je te dis bonjour !' };
  return { content: 'Je ne sais pas, mais la réponse est dans le texte et elle est simple pour une personne qui lit. Réponse : 0' };
}

export function handler(model) {
  return async (request, response) => {
    if (request.url === '/health') { response.end('{"status":"ok"}'); return; }
    if (request.url === '/v1/models') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: [{ id: model }] })); return; }
    let raw = ''; for await (const c of request) raw += c;
    const body = JSON.parse(raw || '{}');
    if (request.url === '/tokenize') { response.end(JSON.stringify({ tokens: Array.from({ length: Math.ceil(body.content.length / 4) }, () => 1) })); return; }
    const said = answer(body);
    response.setHeader('Content-Type', 'text/event-stream');
    const send = o => response.write(`data: ${JSON.stringify(o)}\n\n`);
    if (said.tool) send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: said.tool[0], arguments: JSON.stringify(said.tool[1]) } }] } }] });
    else for (const piece of said.content.match(/[\s\S]{1,12}/g)) send({ choices: [{ index: 0, delta: { content: piece } }] });
    const prompt = Math.ceil(JSON.stringify(body.messages).length / 4);
    send({ choices: [{ index: 0, delta: {}, finish_reason: said.tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: prompt, completion_tokens: 40 },
      timings: { prompt_n: prompt, prompt_per_second: 2000, predicted_n: 40, predicted_per_second: 55 } });
    response.end('data: [DONE]\n\n');
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const arg = name => process.argv[process.argv.indexOf(name) + 1];
  const model = arg('-m');
  if (/badarch/.test(model)) { console.error("llama_model_load: error loading model: error loading model architecture: unknown model architecture: 'zzz'"); process.exit(1); }
  console.log(`fake llama-server ${process.argv.slice(2).join(' ')}`);
  http.createServer(handler(path.basename(model))).listen(Number(arg('--port')), '127.0.0.1');
}
