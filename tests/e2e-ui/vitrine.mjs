// The showcase picture of the README (docs/vitrine.png): a work session on an invented project, a simulated model,
// temporary folders. Nothing of a real installation is read. Usage: node tests/e2e-ui/vitrine.mjs
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';
import { launch } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'docs', 'vitrine.png');
const MODEL = 'qwen3-27b-q4-64k';
const connections = {
  name: 'OPPY', hasMemory: false, searxng: null, persona: () => 'Assistant de démonstration.',
  status: async () => ({ router: { ok: true, url: 'modèle simulé' }, models: [{ id: MODEL, loaded: true, window: 65536 }], selectedModel: MODEL, mcp: [] }),
  pickModel: async () => MODEL,
  complete: async () => new Response('data: [DONE]\n\n'),
};

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'noeud-vitrine-'));
const project = path.join(base, 'site-perso');
await fs.mkdir(project, { recursive: true });
for (const [name, text] of [['index.html', '<!doctype html>\n'], ['styles.css', ':root { --fond: #fff; }\n'], ['theme.js', '// thème\n'], ['package.json', '{}\n'], ['README.md', '# Site perso\n']]) await fs.writeFile(path.join(project, name), text);

const config = structuredClone(DEFAULTS);
config.source = 'démonstration'; config.privateFolders = [];
const app = await createApp({ config, connections, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'bac-a-sable') });
const { store } = app; const now = Date.now(); const min = 60_000;
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

const other = store.create('work', project); other.title = 'Ajouter un formulaire de contact'; other.updated = now - 3 * 864e5;
const recipes = path.join(base, 'carnet-recettes'); await fs.mkdir(recipes, { recursive: true });
const r1 = store.create('work', recipes); r1.title = 'Trier les recettes par saison'; r1.updated = now - 864e5;

const s = store.create('work', project); s.title = 'Thème sombre avec bouton de bascule';
s.messages.push(
  { role: 'user', content: 'Ajoute un thème sombre au site, avec un bouton pour basculer, et garde le choix d’une visite à l’autre.', at: now - 6 * min },
  { role: 'assistant', content: 'Je regarde d’abord comment les couleurs sont définies.', at: now - 6 * min + 4000,
    tool_calls: [call('v1', 'read_file', { path: 'index.html' }), call('v2', 'read_file', { path: 'styles.css' }), call('v3', 'search_text', { pattern: '--fond' })] },
  { role: 'tool', tool_call_id: 'v1', content: '{"content":"…"}' }, { role: 'tool', tool_call_id: 'v2', content: '{"content":"…"}' }, { role: 'tool', tool_call_id: 'v3', content: '{"matches":4}' },
  { role: 'assistant', content: 'Les couleurs sont déjà dans des variables : il suffit d’en ajouter une variante sombre.', at: now - 5 * min,
    tool_calls: [call('v4', 'edit_file', { path: 'styles.css' }), call('v5', 'write_file', { path: 'theme.js' }), call('v6', 'edit_file', { path: 'index.html' }), call('v7', 'run_command', { command: 'npm test' })] },
  { role: 'tool', tool_call_id: 'v4', content: '{"saved":true}' }, { role: 'tool', tool_call_id: 'v5', content: '{"saved":true}' },
  { role: 'tool', tool_call_id: 'v6', content: '{"saved":true}' }, { role: 'tool', tool_call_id: 'v7', content: '{"exit_code":0}' },
  { role: 'assistant', at: now - 3 * min, content: 'C’est en place.\n\n- **`styles.css`** : une variante `[data-theme="sombre"]` des variables de couleur.\n- **`theme.js`** : le bouton bascule le thème et garde le choix dans `localStorage`.\n- **`index.html`** : le bouton est dans l’en-tête, à droite du menu.\n\n**Vérifié** : `npm test` passe (12 tests).\n**Pas vérifié** : le rendu sous Safari, que je ne peux pas lancer ici.' },
);
s.plan = [{ text: 'Repérer où sont définies les couleurs', status: 'done' }, { text: 'Ajouter la variante sombre', status: 'done' }, { text: 'Bouton de bascule et mémoire du choix', status: 'done' }, { text: 'Lancer les tests', status: 'done' }];
const diff = (added, removed, text) => ({ added, removed, text });
s.events = [
  { type: 'start', text: 'Travail dans site-perso.', at: now - 6 * min },
  { type: 'tool_end', callId: 'v1', name: 'read_file', ok: true, target: 'index.html', at: now - 6 * min + 6000 },
  { type: 'tool_end', callId: 'v2', name: 'read_file', ok: true, target: 'styles.css', at: now - 6 * min + 8000 },
  { type: 'tool_end', callId: 'v3', name: 'search_text', ok: true, target: '--fond', at: now - 6 * min + 9000 },
  { type: 'tool_end', callId: 'v4', name: 'edit_file', ok: true, path: 'styles.css', target: 'styles.css', at: now - 5 * min + 20000, diff: diff(18, 2, '@@ -1,4 +1,20 @@\n :root {\n-  --fond: #fff;\n+  --fond: #fbfaf7;\n+  --texte: #1d1b18;\n }\n+[data-theme="sombre"] {\n+  --fond: #14110f;\n+  --texte: #ece4da;\n+}') },
  { type: 'tool_end', callId: 'v5', name: 'write_file', ok: true, path: 'theme.js', target: 'theme.js', at: now - 5 * min + 40000, diff: diff(14, 0, '+const bouton = document.querySelector("#theme");') },
  { type: 'tool_end', callId: 'v6', name: 'edit_file', ok: true, path: 'index.html', target: 'index.html', at: now - 4 * min, diff: diff(3, 1, '+<button id="theme">Thème</button>') },
  { type: 'tool_end', callId: 'v7', name: 'run_command', ok: true, target: 'npm test', exit: 0, output: '12 tests réussis\n', at: now - 3 * min - 20000 },
  { type: 'done', text: 'Terminé.', at: now - 3 * min },
];
s.status = 'done';
store.save();

await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${app.server.address().port}`;
const b = await launch();
try {
  await b.viewport(1440, 900);
  await b.goto(url);
  await b.eval(`localStorage.setItem('atelier-mode', 'work')`);
  await b.goto(url);
  await b.eval(`[...document.querySelectorAll('#session-list .session-item')].find(e => /Thème sombre/.test(e.textContent)).click()`);
  await b.wait(900);
  // The second group of actions open, so its actions show as nodes on the thread; the reader at the top of the answer.
  // Open first, then go up: the page follows the end of the thread and would follow the taller content back down.
  await b.eval(`(() => { const groups = document.querySelectorAll('.tool-group'); groups[groups.length - 1].open = true; })()`);
  await b.wait(400);
  await b.eval(`(() => { const t = document.querySelector('#transcript'); t.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })); t.scrollTop = 0; })()`);
  await b.wait(500);
  await b.shot(OUT);
  console.log(OUT);
} finally {
  await b.close();
  await new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); });
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
