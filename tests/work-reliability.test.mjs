import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';
import { runCommand, unwrapPowerShell } from '../src/system.mjs';

// Why a Work mission on a PowerShell script never came back: nested powershell -Command lost its $variables, the file
// tools refused absolute paths without saying what to do, and a model that kept thinking blocked every step for minutes.

async function fixture(t) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'atelier-work-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  return { root, store, workspace };
}
const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const thinking = (words, finish = 'stop') => () => stream([...Array.from({ length: words }, (_, i) => ({ choices: [{ delta: { reasoning_content: `hmm voyons voir (${i}). ` } }] })), { choices: [{ delta: {}, finish_reason: finish }] }]);
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(structuredClone(b)); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });

test('unwrapPowerShell: a bash-style nested powershell -Command is run as its inner script', () => {
  assert.equal(unwrapPowerShell(`powershell -NoProfile -Command "$f='x.ps1'; (Get-Item $f).Length"`), `$f='x.ps1'; (Get-Item $f).Length`);
  assert.equal(unwrapPowerShell(`powershell.exe -ExecutionPolicy Bypass -NoProfile -c "$r = 1; $r | ConvertTo-Json"`), '$r = 1; $r | ConvertTo-Json');
  assert.equal(unwrapPowerShell(`pwsh -Command "Write-Output \\"a $x\\""`), 'Write-Output "a $x"');
  assert.equal(unwrapPowerShell(`powershell -NoProfile -Command '$x=1; "v=$x"'`), '$x=1; "v=$x"');
  assert.equal(unwrapPowerShell(`C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command "Get-Date"`), 'Get-Date');
});

test('unwrapPowerShell: anything that is not one quoted script is left alone', () => {
  for (const c of ['Get-ChildItem', 'powershell -NoProfile -File .\\probe.ps1', 'powershell -Command Get-Date | Select Name',
    'powershell -Command "a" ; "b"', 'powershell -Command ""', 'powershell -EncodedCommand AAAA', 'node -e "1"', 'echo powershell -Command "x"'])
    assert.equal(unwrapPowerShell(c), null, c);
  assert.equal(unwrapPowerShell(undefined), null);
});

test('run_command keeps the $variables of a nested powershell -Command', { skip: process.platform !== 'win32' }, async t => {
  const { root } = await fixture(t);
  const r = await runCommand(`powershell -NoProfile -Command "$f='abc'; $g = $f + 'd'; $g | Write-Output"`, { cwd: root });
  assert.equal(r.exit_code, 0, r.output); assert.equal(r.output, 'abcd');
  assert.match(r.note, /déjà PowerShell/);
  const plain = await runCommand(`$f='x'; $f.Length`, { cwd: root });
  assert.equal(plain.output, '1'); assert.equal(plain.note, undefined);
});

test('a file outside the sandbox: the error says what to do, once as a notice', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(call('read_file', { path: 'D:\\AI\\gpu-dash.ps1' }, 'a'), call('search_text', { query: 'x', path: 'C:\\Users\\x' }, 'b'), content('Il faut ouvrir le dossier.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', null); const events = [];
  await h.run(s, { text: 'Modifie D:\\AI\\gpu-dash.ps1', model: 'm' }, (type, d) => events.push({ type, ...d }));
  const errors = s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content).error);
  assert.equal(errors.length, 2);
  for (const e of errors) { assert.match(e, /Chemin absolu refusé/); assert.match(e, /ouvrir le dossier/); }
  assert.equal(events.filter(e => e.type === 'notice' && /hors du bac à sable/.test(e.text)).length, 1);
  assert.equal(s.status, 'done');
});

test('a project folder gets the project wording, and the system prompt tells the sandbox rule only in the sandbox', async t => {
  const { root, store, workspace } = await fixture(t);
  const project = path.join(root, 'projet'); await fs.mkdir(project);
  const m = script(content('ok'), content('ok'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  await h.run(store.create('work', null), { text: 'Bonjour', model: 'm' });
  await h.run(store.create('work', project), { text: 'Bonjour', model: 'm' });
  assert.match(m.seen[0].messages[0].content, /bac à sable est séparé/);
  assert.doesNotMatch(m.seen[1].messages[0].content, /bac à sable est séparé/);
  await assert.rejects(h.workspaceFor({ folder: project }).then(ws => ws.resolve('C:\\Windows\\win.ini')), /hors du projet/);
});

test('work instructions reflect plan mode and the tools actually available', async t => {
  const { store, workspace } = await fixture(t);
  const h = new Harness({ store, workspace, connections: connections(content('ok')) });
  const s = store.create('work');
  s.permission = 'plan';
  let tools = await h.tools(s); let prompt = h.rules(s, workspace, tools);
  assert.match(prompt, /MODE PLAN actif : lecture seule/);
  assert.doesNotMatch(prompt, /run_command lance|Pour edit_file|utilise start_background/);
  s.permission = 'auto';
  tools = await h.tools(s); prompt = h.rules(s, workspace, tools);
  assert.match(prompt, /selon les permissions configurées/);
  assert.match(prompt, /shell n’est pas confiné/);
  assert.doesNotMatch(prompt, /attend l’accord|utilise toutes tes étapes|Flappy Bird/);
  const disabled = tools.filter(t => !['run_command', 'update_plan', 'start_background', 'load_skill'].includes(t.function.name));
  h.scan = () => ({ instructions: [], skills: [{ name: 'developpeur-expert', description: 'code' }] });
  prompt = h.rules(s, workspace, disabled);
  assert.doesNotMatch(prompt, /run_command lance|utilise update_plan|utilise start_background|charge le skill/);
});

test('thinking that never ends is cut, the step is redone without thinking, and work thinks again on the next step', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(thinking(400), call('list_files', { path: '.' }), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), reasoningCap: { work: 2000 } });
  const s = store.create('work', null); const events = [];
  await h.run(s, { text: 'Fais-le', model: 'm', think: true }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done');
  assert.equal(m.seen[0].chat_template_kwargs.enable_thinking, true);
  assert.equal(m.seen[1].chat_template_kwargs.enable_thinking, false);
  assert.match(m.seen[1].messages.at(-1).content, /réflexion a été coupée/);
  // The note is for the retried step only, and never stored in the conversation; in work, thinking is back on the next step.
  assert.ok(!m.seen[2].messages.some(x => /réflexion a été coupée/.test(String(x.content))));
  assert.equal(m.seen[2].chat_template_kwargs.enable_thinking, true);
  // Qwen's recommended sampling: never the low temperature that made it loop while thinking.
  assert.equal(m.seen[0].temperature, 0.6); assert.equal(m.seen[0].top_k, 20); assert.equal(m.seen[1].temperature, 0.7);
  assert.ok(!s.messages.some(x => /réflexion a été coupée/.test(String(x.content))));
  assert.equal(events.filter(e => e.type === 'notice' && /trop longue/.test(e.text)).length, 0); // cut silently
  assert.equal(events.filter(e => e.type === 'error').length, 0);
});

test('the generation limit reached while only thinking is recovered instead of ending the turn in error', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(thinking(20, 'length'), content('Voilà.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', null);
  await h.run(s, { text: 'Fais-le', model: 'm', think: true });
  assert.equal(s.status, 'done'); assert.equal(s.messages.at(-1).content, 'Voilà.');
  assert.equal(m.seen[1].chat_template_kwargs.enable_thinking, false);
});

test('thinking within the limit is left alone', async t => {
  const { store, workspace } = await fixture(t);
  const withAnswer = () => stream([{ choices: [{ delta: { reasoning_content: 'court. ' } }] }, { choices: [{ delta: { content: 'a' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
  const m = script(withAnswer);
  const h = new Harness({ store, workspace, connections: connections(m.complete), reasoningCap: { work: 2000 } });
  const s = store.create('work', null);
  await h.run(s, { text: 'Fais-le', model: 'm', think: true });
  assert.equal(m.seen.length, 1); assert.equal(m.seen[0].chat_template_kwargs.enable_thinking, true);
  assert.equal(s.status, 'done'); assert.equal(s.messages.at(-1).content, 'a');
});

test('a step that thought and then stopped with nothing to say is redone without thinking', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(thinking(5, 'stop'), content('Réponse.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', null);
  await h.run(s, { text: 'Fais-le', model: 'm', think: true });
  assert.equal(s.status, 'done'); assert.equal(s.messages.at(-1).content, 'Réponse.');
  assert.equal(m.seen[1].chat_template_kwargs.enable_thinking, false);
});

test('PowerShell scripts keep or get their BOM, and the model never sees it', async t => {
  const { workspace } = await fixture(t);
  const bytes = async name => fs.readFile(path.join(workspace.root, name));
  // A new .ps1 with accents gets a BOM (Windows PowerShell 5.1 would read it as ANSI otherwise); plain ASCII and other types do not.
  await workspace.write('accents.ps1', 'Write-Output "été"\n');
  assert.deepEqual([...(await bytes('accents.ps1')).subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  await workspace.write('ascii.ps1', 'Write-Output 1\n'); assert.notEqual((await bytes('ascii.ps1'))[0], 0xEF);
  await workspace.write('notes.txt', 'été\n'); assert.notEqual((await bytes('notes.txt'))[0], 0xEF);
  // A file that had a BOM keeps it through write_file and edit_file; the text read back has none.
  assert.equal((await workspace.read('accents.ps1')).content, 'Write-Output "été"\n');
  await workspace.write('accents.ps1', 'Write-Output "ça"\n');
  assert.deepEqual([...(await bytes('accents.ps1')).subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  const edited = await workspace.edit('accents.ps1', 'Write-Output "ça"', 'Write-Output "voilà"');
  assert.equal(edited.replaced, 1); assert.doesNotMatch(edited.diff.text, /\uFEFF/);
  assert.equal((await bytes('accents.ps1')).toString('utf8'), '\uFEFFWrite-Output "voilà"\n');
  assert.equal((await workspace.read('accents.ps1')).content, 'Write-Output "voilà"\n');
});

test('a script saved with a syntax error is reported with the write itself', { skip: process.platform !== 'win32' }, async t => {
  const { store, workspace } = await fixture(t);
  const bad = 'function Get-X {\n  $a = 1 |\n}\n';
  const m = script(call('write_file', { path: 'x.ps1', content: bad }, 'a'), call('edit_file', { path: 'x.ps1', old_text: bad, new_text: 'Write-Output 1\n' }, 'b'),
    call('write_file', { path: 'd.json', content: '{"a":' }, 'c'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', null);
  await h.run(s, { text: 'Écris le script', model: 'm' });
  const [badPs, goodPs, badJson] = s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));
  assert.match(badPs.syntax_error, /PowerShell : ligne \d+/); assert.match(badPs.note, /syntaxe est invalide/);
  assert.equal(goodPs.syntax_error, undefined); assert.match(goodPs.syntax, /PowerShell : syntaxe valide/);
  assert.match(badJson.syntax_error, /^JSON : /);
  assert.match(s.events.find(e => e.type === 'tool_end' && e.callId === 'a').text, /erreur de syntaxe/);
});

test('the inline scripts of a page are checked, with the line number of the HTML file', async t => {
  const { store, workspace } = await fixture(t);
  const bad = '<!DOCTYPE html>\n<html>\n<body>\n<script>\nconst a = 1;\nfunction f( {\n  return a;\n}\n</script>\n</body></html>\n';
  const good = '<script src="x.js"></script>\n<script type="module">\nimport x from "./x.js";\nconsole.log(x);\n</script>\n<script type="text/plain">pas du code {</script>\n';
  const m = script(call('write_file', { path: 'jeu.html', content: bad }, 'a'), call('write_file', { path: 'ok.html', content: good }, 'b'),
    call('write_file', { path: 'vide.html', content: '<p>Bonjour</p>' }, 'c'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), finishGate: false });
  const s = store.create('work', null);
  await h.run(s, { text: 'Écris la page', model: 'm' });
  const [badPage, goodPage, plain] = s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));
  assert.match(badPage.syntax_error, /^JavaScript de la page : jeu\.html:7/); assert.doesNotMatch(badPage.syntax_error, /\bat wrapSafe|atelier-html-/);
  assert.match(goodPage.syntax, /JavaScript de la page : syntaxe valide/);
  assert.equal(plain.syntax, undefined); assert.equal(plain.syntax_error, undefined);
});

test('a command that failed is flagged when it is run again, and a PowerShell parse error points to a .ps1 file', async t => {
  const { store, workspace } = await fixture(t);
  const failing = async command => ({ command, exit_code: 1, output: 'At line:1 char:5\nParserError: EmptyPipeElement', seconds: 0 });
  const m = script(call('run_command', { command: 'a | ' }, 'a'), call('run_command', { command: 'a |  ' }, 'b'), content('Je change.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), system: { runCommand: failing }, prefs: () => ({ permission: 'auto' }) });
  const s = store.create('work', null); s.permission = 'auto';
  await h.run(s, { text: 'Lance', model: 'm' });
  const [first, again] = s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));
  assert.doesNotMatch(first.note || '', /déjà échoué/);
  assert.match(again.note, /déjà échoué dans ce tour/);
  if (process.platform === 'win32') assert.match(first.note, /fichier \.ps1/);
});

test('a stream the server closes without a finish reason is redone, then reported after two cuts', async t => {
  const { store, workspace } = await fixture(t);
  const cut = () => stream([{ choices: [{ delta: { content: 'Les tuy' } }] }]);
  const m = script(cut, content('Voilà.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete) });
  const s = store.create('work', null); const events = [];
  await h.run(s, { text: 'Fais-le', model: 'm' }, (type, d) => events.push({ type, ...d }));
  assert.equal(s.status, 'done'); assert.equal(s.messages.at(-1).content, 'Voilà.');
  assert.equal(events.filter(e => e.type === 'notice' && /s’est coupé/.test(e.text)).length, 1);
  const always = script(cut);
  const h2 = new Harness({ store, workspace, connections: connections(always.complete) });
  const s2 = store.create('work', null); const events2 = [];
  await h2.run(s2, { text: 'Fais-le', model: 'm' }, (type, d) => events2.push({ type, ...d }));
  assert.equal(always.seen.length, 3);
  assert.ok(events2.some(e => e.type === 'error' && /interrompu avant sa fin/.test(e.text)));
});

test('the thinking limit counts the reasoning only: the step keeps its full room for the answer and tool calls', async t => {
  const { store, workspace } = await fixture(t);
  const m = script(thinking(400), call('list_files', { path: '.' }), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), prefs: () => ({ thinkTokens: 100 }) });
  const s = store.create('work', null); const events = [];
  await h.run(s, { text: 'Fais-le', model: 'm', think: true }, (type, d) => events.push({ type, ...d }));
  assert.equal(m.seen[0].max_tokens, 16384);
  assert.equal(s.status, 'done');
  assert.equal(events.filter(e => e.type === 'notice' && /trop longue/.test(e.text)).length, 0); // cut silently
});
