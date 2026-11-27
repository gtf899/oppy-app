import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Customization, validateServer } from '../src/customization.mjs';
import { Harness } from '../src/harness.mjs';
import { McpHub } from '../src/mcp.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { recommendedPrompt } from '../src/system-prompt.mjs';

async function fixture(t, config = {}, connections = { name: 'OPPY', persona: () => 'Profil de base.' }) {
  const base = path.resolve('output/tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'customization-'));
  const directory = path.join(root, 'data');
  const mcp = new McpHub(config.mcpServers || {});
  t.after(async () => { await mcp.close(); await fs.rm(root, { recursive: true, force: true }); });
  const customization = new Customization({ directory, config, mcp, connections });
  await customization.apply();
  return { root, directory, config, mcp, connections, customization };
}

test('assistant prompt layers persist without modifying installation profiles and reset to defaults', async t => {
  const config = { assistant: { name: 'Profil' }, source: '/private/profile.json' };
  const { customization, directory, connections } = await fixture(t, config);
  customization.patchAssistant({ name: 'Ada', systemPrompt: 'Sois précise.', chatInstructions: 'Réponds brièvement.', workInstructions: 'Vérifie tes modifications.' });
  assert.equal(connections.name, 'Ada');
  assert.equal(customization.persona('Profil.', 'chat'), 'Profil.\n\nSois précise.\n\nRéponds brièvement.');
  assert.equal(customization.persona('Profil.', 'work'), 'Profil.\n\nSois précise.\n\nVérifie tes modifications.');
  customization.patchAssistant({ promptMode: 'replace' });
  assert.equal(customization.persona('Profil.', 'work'), 'Sois précise.\n\nVérifie tes modifications.');
  assert.equal(config.assistant.name, 'Profil');
  const reloaded = new Customization({ directory, config, connections });
  assert.equal(reloaded.view().assistant.name, 'Ada');
  assert.equal(reloaded.view().defaultPrompt, 'Profil de base.');
  reloaded.patchAssistant(null);
  assert.equal(reloaded.assistant().name, 'Profil');
  assert.equal(reloaded.persona('Profil.', 'chat'), 'Profil.');
  assert.throws(() => customization.patchAssistant({ systemPrompt: 'x'.repeat(100_001) }), /100000/);
  assert.throws(() => customization.patchAssistant({ permission: 'auto' }), /champ inconnu/);
});

test('the editable base is the active common text, without mode supplements or duplication', async t => {
  const { customization, directory, connections } = await fixture(t);
  customization.patchAssistant({ systemPrompt: 'Ajout.', chatInstructions: 'Discussion.', workInstructions: 'Travail.' });
  let view = customization.view();
  assert.equal(view.basePrompt, 'Profil de base.\n\nAjout.');
  assert.equal(view.preview.chat, `${view.basePrompt}\n\nDiscussion.`);
  assert.equal(view.preview.work, `${view.basePrompt}\n\nTravail.`);
  customization.patchAssistant({ systemPrompt: view.basePrompt + '\nNouvelle consigne.', promptMode: 'replace' });
  view = new Customization({ directory, connections }).view();
  assert.equal(view.basePrompt.match(/Profil de base/g).length, 1);
  assert.equal(view.preview.work, 'Profil de base.\n\nAjout.\nNouvelle consigne.\n\nTravail.');
  customization.patchAssistant({ systemPrompt: '', promptMode: 'replace' });
  assert.equal(customization.view().basePrompt, '', 'an intentionally empty base does not resurrect the original persona');
  assert.equal(customization.view().preview.chat, 'Discussion.');
  customization.patchAssistant(null);
  assert.equal(customization.view().basePrompt, 'Profil de base.');
});

test('recommended prompts persist, support the original profile size and keep mode supplements separate', async t => {
  const { customization, directory, connections } = await fixture(t);
  const recommended = customization.view().recommended;
  assert.deepEqual(recommended, recommendedPrompt('OPPY'));
  customization.patchAssistant(recommended);
  const reloaded = new Customization({ directory, connections });
  assert.equal(reloaded.view().basePrompt, recommended.systemPrompt);
  assert.equal(reloaded.persona('Ancien profil.', 'chat'), `${recommended.systemPrompt}\n\n${recommended.chatInstructions}`);
  assert.equal(reloaded.persona('Ancien profil.', 'work'), `${recommended.systemPrompt}\n\n${recommended.workInstructions}`);
  assert.doesNotMatch(reloaded.persona('Ancien profil.', 'work'), /Ancien profil/);
  const large = '界'.repeat(54000);
  reloaded.patchAssistant({ systemPrompt: large, chatInstructions: 'x'.repeat(30000) });
  assert.equal(new Customization({ directory, connections }).view().basePrompt, large);
});

test('MCP secrets stay masked through editing and deleting inherited servers survives restart', async t => {
  const config = { mcpServers: { inherited: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer private' } } } };
  const { customization, directory, mcp } = await fixture(t, config);
  let server = customization.view().mcpServers[0];
  assert.equal(JSON.stringify(server).includes('Bearer private'), false);
  assert.deepEqual(server.secretKeys.headers, ['Authorization']);
  server.config.label = 'Documentation';
  await customization.saveServer('inherited', server.config);
  assert.equal(mcp.servers.get('inherited').config.headers.Authorization, 'Bearer private');
  await customization.saveServer('inherited', { ...server.config, headers: { Authorization: null } });
  assert.deepEqual(mcp.servers.get('inherited').config.headers, {});
  await customization.deleteServer('inherited');
  assert.equal(mcp.servers.has('inherited'), false);
  const reloaded = new Customization({ directory, config });
  assert.equal(reloaded.servers().inherited, undefined);
  assert.equal(config.mcpServers.inherited.headers.Authorization, 'Bearer private');
});

test('changing an MCP endpoint cannot silently send existing headers to another destination', async t => {
  const config = { mcpServers: { inherited: { url: 'https://trusted.example/mcp', headers: { 'X-Api-Key': 'private' } } } };
  const { customization } = await fixture(t, config);
  const view = customization.view().mcpServers[0].config;
  await assert.rejects(customization.saveServer('inherited', { ...view, url: 'https://other.example/mcp' }), /ressaisis/);
  await assert.rejects(customization.saveServer('inherited', { url: 'https://other.example/mcp' }), /ressaisis/);
  assert.equal(customization.servers().inherited.url, 'https://trusted.example/mcp');
  await customization.saveServer('inherited', { ...view, url: 'https://other.example/mcp', headers: { 'X-Api-Key': null } });
  assert.deepEqual(customization.servers().inherited.headers, {});
});

test('MCP import supports Claude and OpenCode, validates the entire batch before writing', async t => {
  const { customization, directory } = await fixture(t);
  await customization.importServers({ mcp: { docs: { type: 'local', command: ['node', 'server.mjs'], environment: { TOKEN: '${DOC_TOKEN}' }, modes: ['work'] },
    remote: { type: 'remote', url: 'https://example.com/mcp' } } });
  assert.equal(customization.servers().docs.command, 'node');
  assert.deepEqual(customization.servers().docs.args, ['server.mjs']);
  assert.equal(customization.servers().docs.env.TOKEN, '${DOC_TOKEN}');
  assert.deepEqual(customization.servers().docs.modes, ['work']);
  const before = await fs.readFile(path.join(directory, 'customization.json'), 'utf8');
  await assert.rejects(customization.importServers({ mcpServers: { valid: { command: 'node' }, bad: { url: 'http://remote.example/mcp' } } }), /HTTPS/);
  assert.equal(customization.servers().valid, undefined);
  assert.equal(await fs.readFile(path.join(directory, 'customization.json'), 'utf8'), before);
  await assert.rejects(customization.importServers(JSON.parse('{"mcpServers":{"__proto__":{"command":"node"}}}')), /Nom de serveur/);
  await assert.rejects(customization.importServers({ mcpServers: {}, mcp: {} }), /seule section/);
  assert.throws(() => validateServer({ url: 'https://user:password@example.com/mcp' }), /sans identifiants/);
  assert.throws(() => validateServer({ command: 'node', headers: { x: 123 } }), /En-têtes HTTP/);
});

test('MCP live replacement keeps unchanged processes and detaches removed/disabled definitions', async t => {
  const { customization, mcp } = await fixture(t);
  const command = { command: process.execPath, args: [path.resolve('tests/fixtures/mcp-echo.mjs')], default: true, approval: false };
  await customization.saveServer('echo', command);
  await mcp.prepare('work', 10_000);
  const original = mcp.servers.get('echo');
  assert.equal(original.state, 'ready');
  assert.equal(customization.view().mcpServers[0].toolSchemas[0].parameters.type, 'object');
  const fn = mcp.definitions('work')[0].function.name;
  assert.ok(mcp.resolve(fn));
  await customization.apply();
  assert.equal(mcp.servers.get('echo'), original);
  mcp.setDisabled(['echo']);
  assert.equal(mcp.resolve(fn), null);
  assert.equal(customization.view().mcpServers[0].config.enabled, false);
  mcp.setDisabled([]);
  await customization.saveServer('echo', { ...command, enabled: false });
  assert.equal(mcp.resolve(fn), null);
  assert.equal(original.transport, null);
  assert.equal(mcp.definitions('work').length, 0);
  assert.equal(customization.view().mcpServers[0].config.enabled, false);
});

test('custom built-in descriptions reach the model, switches prevent execution and prompt guards remain', async t => {
  const seen = [];
  const connections = { name: 'OPPY', persona: () => 'Base profile.', memory: () => [],
    complete: async body => { seen.push(body); return new Response('data: {"choices":[{"delta":{"content":"Bonjour."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }); } };
  const { customization, root, directory } = await fixture(t, {}, connections);
  const store = new Store(directory); const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const harness = new Harness({ store, workspace, connections, dataDir: directory, customization, finishGate: false });
  t.after(() => harness.close());
  customization.patchAssistant({ systemPrompt: 'Custom instruction.', promptMode: 'replace', chatInstructions: 'Chat supplement.', workInstructions: 'Use short answers.' });
  customization.patchTool('read_file', { description: 'Inspect a file carefully.' });
  customization.patchTool('write_file', { enabled: false });
  const session = store.create('work');
  const definitions = await harness.tools(session);
  assert.equal(definitions.find(d => d.function.name === 'read_file').function.description, 'Inspect a file carefully.');
  assert.equal(definitions.some(d => d.function.name === 'write_file'), false);
  await assert.rejects(harness.execute(session, { function: { name: 'write_file' } }, { path: 'x', content: 'x' }, { ws: workspace, signal: new AbortController().signal }), /indisponible/);
  await harness.run(session, { text: 'Bonjour.', model: 'test' });
  const prompt = seen[0].messages[0].content;
  assert.match(prompt, /Custom instruction/); assert.match(prompt, /Use short answers/);
  assert.doesNotMatch(prompt, /Chat supplement/);
  assert.doesNotMatch(prompt, /Base profile/); assert.match(prompt, /capacités réelles/);
  await harness.run(store.create('chat'), { text: 'Bonjour.', model: 'test' });
  const chatPrompt = seen[1].messages[0].content;
  assert.match(chatPrompt, /Custom instruction/); assert.match(chatPrompt, /Chat supplement/);
  assert.doesNotMatch(chatPrompt, /Use short answers|Base profile/);
  const props = seen[0].tools.find(d => d.function.name === 'read_file').function.parameters.properties;
  assert.equal(props.path.noNul, undefined, 'internal validation annotations must not leak with copied definitions');
  assert.throws(() => customization.patchTool('write_file', { parameters: {} }), /champ inconnu/);
  assert.throws(() => customization.patchTool('desktop_companion', { modes: ['work'] }), /Modes invalides/);
  customization.patchTool('write_file', null);
  assert.equal(harness.toolNames(session).includes('write_file'), true);
});

test('renommer un personnage à fichier de personnalité le lui dit en une ligne, et rien tant que le nom est celui du profil', async t => {
  const { Connections } = await import('../src/connections.mjs');
  const dir = path.resolve('output/tests', `rename-${process.pid}-${Date.now()}`); await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const personaFile = path.join(dir, 'persona.md'); await fs.writeFile(personaFile, 'Tu es Ava, curieuse.');
  const conn = new Connections({ personaFile, name: 'Ava' });
  assert.equal(conn.persona(false).includes('[Ton nom]'), false);
  const customization = new Customization({ directory: dir, config: { assistant: { name: 'Ava' } }, connections: conn });
  customization.patchAssistant({ name: 'Lys' });
  assert.equal(conn.name, 'Lys');
  assert.match(conn.persona(false), /^Tu es Ava, curieuse\.[\s\S]*\[Ton nom\].*maintenant Lys, plus Ava\./);
  customization.patchAssistant({ name: 'Ava' });
  assert.equal(conn.persona(false).includes('[Ton nom]'), false);
  // Sans fichier de personnalité, le profil neutre porte déjà le nouveau nom : pas de ligne en plus.
  const plain = new Connections({ name: 'OPPY' }); plain.name = 'Zed';
  assert.match(plain.persona(false), /^Tu es Zed,/); assert.equal(plain.persona(false).includes('[Ton nom]'), false);
});
