import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { longRunning, TIMEOUT_NOTE } from '../src/long-running.mjs';

// On the real bench of 30/10 a one-file game was « served » with run_command until the 180 s limit:
// a server or watcher now goes to start_background at once, and a command that hits the time limit says why.

test('longRunning : serveurs et watchers reconnus, dans une ligne composée aussi', () => {
  for (const c of ['python -m http.server 8000', 'py -m http.server', 'python3 -u -m http.server', 'php -S localhost:8000', 'npm run dev', 'npm start',
    'yarn dev', 'pnpm run preview', 'npx serve .', 'npx -y http-server -p 8080', 'npx vite', 'vite --port 5173', 'npx vite preview', 'next dev', 'ng serve',
    'flask run', 'uvicorn main:app --reload', 'python manage.py runserver', 'tsc -w', 'npx tailwindcss -i a.css -o b.css --watch', 'node server.js',
    'node .\\src\\app.mjs', 'cd jeu && npm run dev', 'Set-Location .\\site; python -m http.server 8080', '& node server.js', 'nodemon index.js'])
    assert.ok(longRunning(c), c);
});

test('longRunning : les commandes qui se terminent, ou déjà détachées, passent', () => {
  for (const c of ['npm test', 'npm run build', 'npx vite build', 'vite build --outDir dist', 'node test.js', 'node --test', 'node server.test.mjs',
    'python main.py', 'python -m pytest', 'git status', 'npm install', 'Start-Process node server.js', 'nohup npm run dev', 'npm run dev & sleep 2',
    'timeout 5 npm run dev', 'tsc', 'echo "npm run dev"', '', null, 'Get-Content server.js', 'npm run lint'])
    assert.equal(longRunning(c), null, String(c));
});

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-long-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  return { store: new Store(path.join(root, 'data')), workspace: await new Workspace(path.join(root, 'workspace')).initialize() };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const script = (...steps) => { let i = 0; return async () => steps[Math.min(i++, steps.length - 1)](); };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });

test('run_command « npm run dev » : rien n’est lancé, le modèle est envoyé vers start_background', async t => {
  const { store, workspace } = await fixture(t); const ran = [];
  const h = new Harness({ store, workspace, connections: connections(script(call('run_command', { command: 'npm run dev' }), content('Je le lance en arrière-plan.'))),
    system: { runCommand: async c => { ran.push(c); return { exit_code: 0, output: '' }; } } });
  const s = store.create('work', null); h.setPermission?.(s, 'auto'); s.permission = 'auto';
  await h.run(s, { text: 'Lance le site', model: 'm' }, () => {});
  assert.deepEqual(ran, [], 'nothing ran, no approval asked');
  const r = JSON.parse(s.messages.find(m => m.role === 'tool').content);
  assert.match(r.error, /start_background/); assert.match(r.error, /Rien n’a été lancé/);
});

test('sans start_background (outil coupé), la commande suit son cours normal', async t => {
  const { store, workspace } = await fixture(t); const ran = [];
  const h = new Harness({ store, workspace, prefs: () => ({ permission: 'auto', toolsOff: ['work:start_background'] }),
    connections: connections(script(call('run_command', { command: 'npm run dev' }), content('Fait.'))),
    system: { runCommand: async c => { ran.push(c); return { exit_code: 0, output: 'ok' }; } } });
  const s = store.create('work', null); s.permission = 'auto';
  await h.run(s, { text: 'Lance le site', model: 'm' }, () => {});
  assert.deepEqual(ran, ['npm run dev']);
});

test('une commande arrêtée par le délai dit quoi faire ensuite', async t => {
  const { store, workspace } = await fixture(t);
  const h = new Harness({ store, workspace, connections: connections(script(call('run_command', { command: 'python jeu.py' }), content('Le jeu reste ouvert.'))),
    system: { runCommand: async () => ({ exit_code: 1, output: '', stopped: 'Délai de 120 s dépassé : commande arrêtée.' }) } });
  const s = store.create('work', null); s.permission = 'auto';
  await h.run(s, { text: 'Lance le jeu', model: 'm' }, () => {});
  const r = JSON.parse(s.messages.find(m => m.role === 'tool').content);
  assert.ok(r.note.includes(TIMEOUT_NOTE), r.note);
});

test('banc du 06/11 : node --check, --test ou -e ne sont pas des serveurs', () => {
  for (const c of ['node --check server.js', 'node --check server.js; node --check client.js', 'node -c app.js', 'node --test server.test.js', 'node -e "require(\'./server.js\')"'])
    assert.equal(longRunning(c), null, c);
  assert.ok(longRunning('node server.js --port 3000'));
});

test('banc du 06/11 : la même commande en boucle n’est plus relancée, puis le tour conclut', async t => {
  const { store, workspace } = await fixture(t); const ran = [];
  const steps = [...Array.from({ length: 12 }, (_, i) => call('run_command', { command: 'node -v' }, `c${i}`)), content('Le module est prêt.')];
  let i = 0; const asked = [];
  const complete = async b => { asked.push(b); return (b.tools ? steps[Math.min(i++, steps.length - 1)] : content('Le module est prêt, vérifié.'))(); };
  const h = new Harness({ store, workspace, connections: connections(complete),
    system: { runCommand: async c => { ran.push(c); return { exit_code: 0, output: 'v22' }; } } });
  const s = store.create('work', null); s.permission = 'auto'; const events = [];
  await h.run(s, { text: 'Crée le module', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(ran.length, 2, 'the third identical call in a row is not run');
  const tools = s.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  assert.match(tools[2].already_done, /n’a pas été relancé/);
  assert.ok(tools.length <= 8, `stopped after ${tools.length} calls`);
  assert.ok(events.some(e => e.type === 'notice' && /conclure/.test(e.text)));
  assert.equal(asked.at(-1).tools, undefined, 'the last step has no tools: it must answer');
  assert.match(s.messages.at(-1).content, /prêt/);
});

test('une modification entre deux essais identiques remet le compteur à zéro', async t => {
  const { store, workspace } = await fixture(t); const ran = [];
  const steps = [call('run_command', { command: 'npm test' }, 'a'), call('run_command', { command: 'npm test' }, 'b'),
    call('write_file', { path: 'x.txt', content: 'ok' }, 'w'), call('run_command', { command: 'npm test' }, 'c'), call('run_command', { command: 'npm test' }, 'd'), content('Tests verts.')];
  const h = new Harness({ store, workspace, connections: connections(script(...steps)),
    system: { runCommand: async c => { ran.push(c); return { exit_code: 0, output: 'ok' }; } } });
  const s = store.create('work', null); s.permission = 'auto';
  await h.run(s, { text: 'Corrige', model: 'm' }, () => {});
  assert.equal(ran.length, 4);
});
