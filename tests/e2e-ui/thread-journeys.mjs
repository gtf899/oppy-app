// Real disclosure and approval interactions against synthetic persisted conversations.
import assert from 'node:assert/strict';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const connections = { name: 'OPPY', hasMemory: false, persona: () => 'Test.', status: async () => ({ router: { ok: true, url: 'modèle simulé' }, models: [{ id: 'test-64k', loaded: true }], selectedModel: 'test-64k', mcp: [] }), pickModel: async () => 'test-64k' };
const server = await startUiServer(0, { connections });
const waiting = server.app.store.create('work', server.app.store.get(server.ids.work).folder);
waiting.title = 'Accord regroupé'; waiting.status = 'running';
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
waiting.messages = [{ role: 'user', content: 'Lis puis vérifie.', at: Date.now() }, { role: 'assistant', content: '', tool_calls: [call('read', 'read_file', { path: 'a.txt' }), call('cmd', 'run_command', { command: 'echo test' })] }, { role: 'tool', tool_call_id: 'read', content: '{"content":"a"}' }];
waiting.events = [{ type: 'tool_end', name: 'read_file', callId: 'read', ok: true }, { type: 'approval', callId: 'cmd', kind: 'command', command: 'echo test', cwd: waiting.folder }];
server.app.store.save();
const b = await launch(); assert.ok(b, 'Navigateur requis');
const wait = async expr => { for (let i=0;i<100;i++) { if(await b.eval(expr)) return; await b.wait(50); } throw new Error(expr); };
const click = sel => b.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const open = async title => {
  await wait(`[...document.querySelectorAll('.session-item')].some(x=>x.title.startsWith(${JSON.stringify(title)}))`);
  await b.eval(`[...document.querySelectorAll('.session-item')].find(x=>x.title.startsWith(${JSON.stringify(title)})).click()`);
  await wait(`document.querySelector('#conversation-title').textContent===${JSON.stringify(title)}`);
};
try {
  await b.viewport(1440, 900); await b.goto(server.url); await wait(`document.querySelector('#model-chip').title.includes('test-64k')`);
  await click('#mode-work'); await open('Corriger la fonction add');
  assert.equal(await b.eval(`document.querySelector('.tool-group').open`), false);
  assert.equal(await b.eval(`document.querySelectorAll('.tool-group .tool').length`), 3);
  assert.equal(await b.eval(`!!(document.querySelector('.message.assistant').compareDocumentPosition(document.querySelector('.tool-group')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true, 'le texte précède les appels d’outils au rechargement');
  await click('.tool-group > summary'); assert.equal(await b.eval(`document.querySelector('.tool-group').open`), true);
  await click('.tool-group > summary'); assert.equal(await b.eval(`document.querySelector('.tool-group').open`), false);
  await open('Accord regroupé');
  assert.equal(await b.eval(`document.querySelector('.tool-group').open`), true);
  assert.equal(await b.eval(`document.querySelector('.approval').closest('.tool-group').open`), true);
  assert.equal(await b.eval(`document.querySelector('.tool[data-call-id="cmd"]').classList.contains('running')`), true);
  await click('.tool-group > summary'); await wait(`document.querySelector('.tool-group').open`);
  assert.equal(await b.eval(`document.querySelector('.approval .btn-primary').getBoundingClientRect().height>0`), true);
  await b.viewport(375, 812, true);
  assert.equal(await b.eval(`document.documentElement.scrollWidth<=innerWidth`), true);
  assert.equal(await b.eval(`document.querySelector('.approval .btn-primary').getBoundingClientRect().height>0`), true);
  console.log(JSON.stringify({ passed: 5, checks: ['actions terminées regroupées et repliées', 'ouverture et fermeture du groupe', 'accord toujours visible même après tentative de repli', 'outil en attente affiché en cours', 'accord lisible sans débordement sur téléphone'] }, null, 2));
} finally { await b.close(); await server.close(); }
