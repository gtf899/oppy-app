// Test server for UI audits: synthetic data, temporary folders, no model call.
// Usage: node tests/e2e-ui/serve-ui.mjs [port]  (default 4339). Exports startUiServer for audit.mjs.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createApp } from '../../server.mjs';
import { DEFAULTS } from '../../src/config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LONG = 'Voici une réponse volontairement longue pour vérifier les retours à la ligne, les marges et la lisibilité du texte courant sur plusieurs lignes. '.repeat(6);
const MD = `## Résumé\n\n${LONG}\n\n- premier point avec \`code en ligne\`\n- second point **en gras** et *en italique*\n\n> Une citation pour vérifier le filet latéral.\n\n\`\`\`js\nexport function add(a, b) {\n  // une ligne de code assez longue pour tester le défilement horizontal des blocs ${'x'.repeat(120)}\n  return a + b;\n}\n\`\`\`\n\n| Colonne | Valeur | Remarque |\n|---|---|---|\n| alpha | 1 | première ligne |\n| beta | 22 | seconde ligne avec un texte plus long |\n\nLien : [exemple](https://example.com) et un identifiant très long sans espace ${'abcdefghij'.repeat(12)}.`;
const DIFF = '@@ -1,3 +1,4 @@\n function add(a, b) {\n-  return a - b;\n+  return a + b;\n+  // corrigé\n }';

export async function startUiServer(port = 4339, { connections, modelUrl, boardUrl, autonomy, assistant, images, memory } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-ui-'));
  const config = structuredClone(DEFAULTS);
  if (autonomy) config.autonomy = { url: autonomy };  // une fausse Anima (serve-life.mjs), jamais la vraie
  if (assistant) config.assistant.name = assistant;
  if (memory) config.memory = { sqlite: memory };  // une base synthétique, jamais la mémoire commune
  if (images) config.images = images;  // un faux serveur d'images (serve-images.mjs), jamais le vrai serveur d’images
  config.source = 'profil de test'; config.model.url = modelUrl || 'http://127.0.0.1:1'; if (boardUrl) config.board = { url: boardUrl }; config.privateFolders = [];  // model.url: never the user's router
  const app = await createApp({ config, dataDir: path.join(base, 'data'), workspaceDir: path.join(base, 'workspace'), ...(connections ? { connections } : {}) });
  const { store } = app; const now = Date.now();
  const chat = store.create('chat'); chat.title = 'Discussion avec un titre assez long pour tester la troncature dans la barre latérale';
  chat.messages.push({ role: 'user', content: 'Peux-tu résumer ceci ?', at: now - 9e4 }, { role: 'assistant', content: MD, at: now - 8e4 },
    { role: 'user', content: LONG, at: now - 7e4 }, { role: 'assistant', content: 'Court.', at: now - 6e4 });
  const chat2 = store.create('chat'); chat2.title = 'Autre idée'; chat2.updated = now - 864e5 * 3;
  store.create('chat');
  const dir = path.join(base, 'projet-demo'); await fs.mkdir(dir, { recursive: true });
  const work = store.create('work', dir); work.title = 'Corriger la fonction add';
  const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  work.messages.push({ role: 'user', content: 'Corrige add et lance les tests.', at: now - 5e4 },
    { role: 'assistant', content: 'Je lis le fichier puis je corrige.', at: now - 4e4, tool_calls: [call('c1', 'read_file', { path: 'math.js' }), call('c2', 'edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a + b' }), call('c3', 'run_command', { command: 'node --test' }), call('c4', 'update_plan', { items: [] })] },
    { role: 'tool', tool_call_id: 'c1', content: '{"content":"x"}', at: now }, { role: 'tool', tool_call_id: 'c2', content: '{"saved":true}', at: now },
    { role: 'tool', tool_call_id: 'c3', content: '{"exit_code":0}', at: now },
    { role: 'assistant', content: MD, at: now - 3e4 });
  work.plan = [{ text: 'Lire le fichier', status: 'done' }, { text: 'Corriger la fonction', status: 'doing' }, { text: 'Lancer les tests', status: 'todo' }];
  work.events = [{ type: 'tool_end', callId: 'c2', name: 'edit_file', ok: true, path: 'math.js', text: 'Fait.', diff: { added: 2, removed: 1, text: DIFF }, undo: { path: 'math.js', version: null, created: false } },
    { type: 'tool_end', callId: 'c3', name: 'run_command', ok: true, text: 'Code de sortie 0', exit: 0, output: 'ok 1 - add\n# pass 1\n' }];
  store.save();
  await new Promise(r => app.server.listen(port, '127.0.0.1', r));
  const close = async () => { await new Promise(r => { app.server.close(r); app.server.closeAllConnections?.(); }); await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); };
  return { url: `http://127.0.0.1:${app.server.address().port}`, close, app, ids: { chat: chat.id, work: work.id } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const s = await startUiServer(Number(process.argv[2]) || 4339);
  console.log('UI test server', s.url);
  const stop = async () => { await s.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
