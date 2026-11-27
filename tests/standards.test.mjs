import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Hooks, normalizeHooks } from '../src/hooks.mjs';
import { runHook } from '../src/system.mjs';
import { convertRule, pathRuleMatches, loadToolSettings, effectivePolicy, ruleVerdict, parseToml, userMcpServers } from '../src/standards.mjs';
import { TrustStore } from '../src/trust.mjs';
import { loadInstructions, nestedInstructions, findCommands, expandCommand } from '../src/project.mjs';
import { loadProjectMcp } from '../src/mcp.mjs';
import { claudeInput, fromClaudeInput, fromExternalMode } from '../src/tool-names.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { Harness } from '../src/harness.mjs';

// Settings written for Claude Code, Codex, Gemini CLI, OpenCode, Cursor and Copilot work in OPPY as they are.

async function tmp(t, name = 'std') {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, `oppy-${name}-`));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  return root;
}
async function put(file, text) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)); }
const runner = answers => { const calls = []; return { calls, runCommand: async (command, opts) => { calls.push({ command, opts, input: JSON.parse(opts.input) }); const a = answers[command]; return typeof a === 'function' ? a(JSON.parse(opts.input)) : (a ?? { exit_code: 0, stdout: '', stderr: '' }); } }; };

// ---------------------------------------------------------------- hooks

test('standard hooks: Claude Code format, matcher on the tool name as each harness writes it', async () => {
  const { runCommand, calls } = runner({});
  const hooks = new Hooks({ hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'claude' }] }],
    BeforeTool: [{ matcher: 'run_shell_command', hooks: [{ type: 'command', command: 'gemini', timeout: 5000 }] }],
    beforeShellExecution: [{ command: 'cursor' }] } }, { runCommand });
  await hooks.run('PreToolUse', { tool: 'edit_file', args: { path: 'a.js', old_text: 'x', new_text: 'y' } }, { cwd: 'D:\\p' });
  await hooks.run('PreToolUse', { tool: 'read_file', args: { path: 'a.js' } }, { cwd: 'D:\\p' });
  await hooks.run('PreToolUse', { tool: 'run_command', args: { command: 'git status' } }, { cwd: 'D:\\p' });
  assert.deepEqual(calls.map(c => c.command), ['claude', 'gemini', 'cursor']);
  assert.equal(calls[0].input.tool_name, 'Edit'); assert.equal(calls[0].input.tool_input.old_string, 'x');
  assert.equal(calls[0].opts.timeoutMs, 60_000, 'Claude Code: 60 s by default');
  assert.equal(calls[1].opts.timeoutMs, 5000, 'Gemini CLI writes milliseconds');
  assert.equal(calls[2].input.command, 'git status', 'Cursor reads the command at the top level');
  // anchored: « Edit » does not catch MultiEdit-like names, « Write » alone does not catch edit_file
  const only = new Hooks({ hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'w' }] }] } }, runner({}));
  assert.equal((await only.run('PreToolUse', { tool: 'edit_file' }, { cwd: '/' })).results.length, 0);
});

test('standard hooks: exit 2 blocks with stderr, other codes only warn, JSON answers decide', async () => {
  const { runCommand } = runner({
    two: { exit_code: 2, stdout: 'ignored', stderr: 'chemin protégé' },
    one: { exit_code: 1, stdout: '', stderr: 'avertissement' },
    deny: { exit_code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'pas ici' } }) },
    allow: { exit_code: 0, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { command: 'npm test -- --ci' } } }) },
    ask: { exit_code: 0, stdout: 'bruit\n' + JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask' } }) },
  });
  const h = event => command => new Hooks({ hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] } }, { runCommand });
  const pre = h('PreToolUse');
  let r = await pre('two').run('PreToolUse', { tool: 'write_file' }, { cwd: '/' });
  assert.equal(r.blocked, true); assert.equal(r.message, 'chemin protégé');
  r = await pre('one').run('PreToolUse', { tool: 'write_file' }, { cwd: '/' });
  assert.equal(r.blocked, false, 'only exit 2 blocks in the standard format'); assert.equal(r.message, 'avertissement');
  r = await pre('deny').run('PreToolUse', { tool: 'run_command' }, { cwd: '/' });
  assert.equal(r.blocked, true); assert.equal(r.decision, 'deny'); assert.equal(r.message, 'pas ici');
  r = await pre('allow').run('PreToolUse', { tool: 'run_command', args: { command: 'npm test' } }, { cwd: '/' });
  assert.equal(r.decision, 'allow'); assert.deepEqual(r.updatedInput, { command: 'npm test -- --ci' });
  r = await pre('ask').run('PreToolUse', { tool: 'run_command' }, { cwd: '/' });
  assert.equal(r.decision, 'ask', 'the JSON may follow other output lines');
});

test('standard hooks: context, Stop that asks to go on, continue:false, Gemini and Cursor answers', async () => {
  const { runCommand } = runner({
    ctx: { exit_code: 0, stdout: 'La branche courante est main.' },
    json: { exit_code: 0, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'Tests : npm test' } }) },
    stop: { exit_code: 0, stdout: JSON.stringify({ decision: 'block', reason: 'Les tests ne passent pas encore.' }) },
    halt: { exit_code: 0, stdout: JSON.stringify({ continue: false, stopReason: 'Quota atteint' }) },
    cursor: { exit_code: 0, stdout: JSON.stringify({ permission: 'deny', agentMessage: 'commande refusée par Cursor' }) },
    post: { exit_code: 2, stderr: 'lint : 3 erreurs' },
  });
  const one = (event, command, extra = {}) => new Hooks({ hooks: { [event]: [{ ...extra, hooks: [{ type: 'command', command }] }] } }, { runCommand });
  assert.equal((await one('UserPromptSubmit', 'ctx').run('UserPromptSubmit', { prompt: 'x' }, { cwd: '/' })).context, 'La branche courante est main.');
  assert.equal((await one('SessionStart', 'json').run('SessionStart', { source: 'startup' }, { cwd: '/' })).context, 'Tests : npm test');
  assert.equal((await one('SessionStart', 'json', { matcher: 'resume' }).run('SessionStart', { source: 'startup' }, { cwd: '/' })).results.length, 0, 'matcher on the source');
  assert.equal((await one('Stop', 'stop').run('Stop', {}, { cwd: '/' })).continueWith, 'Les tests ne passent pas encore.');
  const halted = await one('UserPromptSubmit', 'halt').run('UserPromptSubmit', { prompt: 'x' }, { cwd: '/' });
  assert.equal(halted.blocked, true); assert.equal(halted.stop, true); assert.equal(halted.message, 'Quota atteint');
  assert.equal((await one('PostToolUse', 'post').run('PostToolUse', { tool: 'write_file' }, { cwd: '/' })).feedback, 'lint : 3 erreurs');
  const cursor = new Hooks({ version: 1, hooks: { beforeShellExecution: [{ command: 'cursor' }] } }, { runCommand });
  const c = await cursor.run('PreToolUse', { tool: 'run_command', args: { command: 'rm -rf x' } }, { cwd: '/' });
  assert.equal(c.blocked, true); assert.equal(c.message, 'commande refusée par Cursor');
  assert.equal((await cursor.run('PreToolUse', { tool: 'read_file' }, { cwd: '/' })).results.length, 0);
});

test('normalizeHooks keeps OPPY’s first format apart from the standard one', () => {
  const list = normalizeHooks({ PreToolUse: [{ match: 'write', command: 'a' }, { matcher: 'Write', command: 'b' }], AfterTool: [{ hooks: [{ type: 'command', command: 'c' }] }],
    Stop: [{ hooks: [{ type: 'prompt', prompt: 'pas pris en charge' }] }] });
  assert.deepEqual(list.map(e => [e.event, e.command, e.standard, e.dialect]), [
    ['PreToolUse', 'a', false, 'oppy'], ['PreToolUse', 'b', true, 'claude'], ['PostToolUse', 'c', true, 'gemini']]);
});

test('runHook: the event reaches the command on stdin, stdout and stderr stay apart, exit 2 is kept', async t => {
  const dir = await tmp(t, 'runhook');
  await put(path.join(dir, 'hook.mjs'), 'let s = ""; process.stdin.on("data", d => s += d).on("end", () => { const e = JSON.parse(s);\n' +
    '  console.log(JSON.stringify({ got: e.tool_name, dir: process.env.CLAUDE_PROJECT_DIR })); console.error("motif"); process.exit(2); });\n');
  const r = await runHook('node hook.mjs', { cwd: dir, input: JSON.stringify({ tool_name: 'Bash' }), env: { CLAUDE_PROJECT_DIR: 'X' }, timeoutMs: 20_000 });
  assert.equal(r.exit_code, 2);
  assert.deepEqual(JSON.parse(r.stdout), { got: 'Bash', dir: 'X' });
  assert.equal(r.stderr, 'motif');
});

// ---------------------------------------------------------------- names and rules

test('tool names and permission modes of the other harnesses', () => {
  assert.equal(claudeInput('edit_file', { path: 'a', old_text: 'x', new_text: 'y' }, 'D:\\p').file_path, path.resolve('D:\\p', 'a'));
  assert.deepEqual(fromClaudeInput('edit_file', { file_path: path.resolve('D:\\p', 'b'), new_string: 'z', extra: 1 }, { path: 'a', old_text: 'x', new_text: 'y' }, 'D:\\p'),
    { path: 'b', old_text: 'x', new_text: 'z' });
  assert.deepEqual(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'never', 'read-only', 'yolo', 'n’importe'].map(fromExternalMode),
    ['ask', 'ask', 'plan', 'auto', 'auto', 'plan', 'auto', null]);
  assert.deepEqual(convertRule('Bash(git log:*)'), { kind: 'command', pattern: 'git log *', raw: 'Bash(git log:*)' });
  assert.equal(convertRule('run_shell_command(git)', 'gemini').pattern, 'git *');
  assert.equal(convertRule('Bash(npm test)').pattern, 'npm test');
  assert.deepEqual(convertRule('Edit(src/**)').tools, ['edit_file', 'write_file']);
  assert.equal(convertRule('WebFetch(domain:docs.rs)').domain, 'docs.rs');
  assert.equal(convertRule('mcp__github__*').name, 'mcp__github');
  assert.equal(convertRule('WebSearch').tool, 'web_search');
  const root = path.resolve('D:\\p');
  assert.equal(pathRuleMatches('./.env', path.join(root, '.env'), { root }), true);
  assert.equal(pathRuleMatches('.env', path.join(root, 'sub', '.env'), { root }), true, 'a bare name matches anywhere');
  assert.equal(pathRuleMatches('.env', path.join(root, 'my.env'), { root }), false);
  assert.equal(pathRuleMatches('secrets/', path.join(root, 'secrets', 'k.txt'), { root }), true);
  assert.equal(pathRuleMatches('src/**', path.join(root, 'test', 'a.js'), { root }), false);
});

test('parseToml reads Codex config and Gemini commands', () => {
  const t = parseToml('approval_policy = "never" # commentaire\n[mcp_servers.docs]\ncommand = "npx"\nargs = [\n  "-y", # un\n  "pkg",\n]\nenv = { TOKEN = "a=b" }\n[[x.y]]\nn = 1_000\n[[x.y]]\nn = 2\nprompt = """\nLigne # pas un commentaire\n{{args}}"""\nlit = \'C:\\chemin\'\n');
  assert.equal(t.approval_policy, 'never');
  assert.deepEqual(t.mcp_servers.docs, { command: 'npx', args: ['-y', 'pkg'], env: { TOKEN: 'a=b' } });
  assert.deepEqual(t.x.y.map(v => v.n), [1000, 2]);
  assert.equal(t.x.y[1].prompt, 'Ligne # pas un commentaire\n{{args}}');
  assert.equal(t.x.y[1].lit, 'C:\\chemin');
});

test('settings files of every harness: rules, hooks, mode, env; a project’s powers wait for its approval', async t => {
  const project = await tmp(t, 'settings');
  await put(path.join(project, '.claude', 'settings.json'), { permissions: { allow: ['Bash(npm test:*)'], deny: ['Read(./.env)', 'Bash(rm:*)'], ask: ['Bash(git push:*)'], defaultMode: 'plan' },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }] }, env: { NODE_ENV: 'test' } });
  await put(path.join(project, '.claude', 'settings.local.json'), { permissions: { defaultMode: 'acceptEdits' } });
  await put(path.join(project, '.gemini', 'settings.json'), { tools: { exclude: ['run_shell_command(curl)'] }, hooks: { AfterTool: [{ hooks: [{ type: 'command', command: 'echo after' }] }] } });
  await put(path.join(project, '.codex', 'config.toml'), 'approval_policy = "on-request"\n');
  await put(path.join(project, 'opencode.json'), { permission: { webfetch: 'deny', bash: { 'git commit *': 'ask' } } });
  await put(path.join(project, '.cursor', 'hooks.json'), { version: 1, hooks: { afterFileEdit: [{ command: 'echo edit' }] } });
  const s = loadToolSettings(project);
  assert.deepEqual(s.rules.allow.map(r => r.raw), ['Bash(npm test:*)']);
  assert.deepEqual(s.rules.deny.map(r => r.raw).sort(), ['Bash(rm:*)', 'Read(./.env)', 'WebFetch', 'run_shell_command(curl)'].sort());
  assert.deepEqual(s.rules.ask.map(r => r.raw).sort(), ['Bash(git commit *)', 'Bash(git push:*)']);
  assert.deepEqual(s.hooks.map(h => h.command), ['echo pre', 'echo after', 'echo edit']);
  assert.equal(s.defaultMode[0].mode, 'ask', 'settings.local.json wins over settings.json');
  assert.ok(s.fingerprint);
  const untrusted = effectivePolicy(s, false);
  assert.equal(untrusted.pending, true); assert.equal(untrusted.hooks.length, 0); assert.equal(untrusted.allow.length, 0);
  assert.equal(untrusted.deny.length, 4, 'restrictions apply without approval'); assert.deepEqual(untrusted.env, {}); assert.equal(untrusted.mode, null);
  const trusted = effectivePolicy(s, true);
  assert.equal(trusted.hooks.length, 3); assert.deepEqual(trusted.env, { NODE_ENV: 'test' }); assert.equal(trusted.mode, 'ask');
  assert.equal(ruleVerdict(trusted, { tool: 'read_file', file: path.join(project, '.env') }, { root: project }).decision, 'deny');
  assert.equal(ruleVerdict(trusted, { tool: 'web_fetch', url: 'https://exemple.fr' }, { root: project }).decision, 'deny');
  assert.equal(ruleVerdict(trusted, { tool: 'read_file', file: path.join(project, 'a.js') }, { root: project }), null);
  // only deny rules: nothing to approve
  const plain = await tmp(t, 'plain');
  await put(path.join(plain, '.claude', 'settings.json'), { permissions: { deny: ['WebSearch'] } });
  assert.equal(loadToolSettings(plain).fingerprint, null);
});

test('TrustStore: an approval is tied to the fingerprint and survives a restart', async t => {
  const dir = await tmp(t, 'trust');
  const a = new TrustStore(dir);
  assert.equal(a.isTrusted('D:\\p', null), true, 'nothing to approve');
  assert.equal(a.isTrusted('D:\\p', 'abcdef0123456789'), false);
  a.trust('D:\\p', 'abcdef0123456789');
  const b = new TrustStore(dir);
  assert.equal(b.isTrusted('d:\\P\\', 'abcdef0123456789'), true);
  assert.equal(b.isTrusted('D:\\p', 'fedcba9876543210'), false, 'changed settings ask again');
  assert.equal(b.revoke('D:\\p'), true); assert.equal(b.isTrusted('D:\\p', 'abcdef0123456789'), false);
  assert.throws(() => b.trust('D:\\p', 'pas une empreinte'));
});

// ---------------------------------------------------------------- instructions, commands, MCP

test('instructions: AGENTS.override.md, parent folders up to the git root, fallbacks of other tools', async t => {
  const repo = await tmp(t, 'instr');
  await fs.mkdir(path.join(repo, '.git'));
  await put(path.join(repo, 'AGENTS.md'), 'Règle du dépôt.');
  const app = path.join(repo, 'packages', 'app');
  await put(path.join(app, 'AGENTS.md'), 'Règle du paquet.');
  await put(path.join(app, 'AGENTS.override.md'), 'Remplace la règle du paquet.');
  await put(path.join(app, 'GEMINI.md'), 'Écrit pour Gemini.');
  let found = loadInstructions(app);
  assert.deepEqual(found.map(f => f.text), ['Règle du dépôt.', 'Remplace la règle du paquet.']);
  assert.match(found[0].source, /dossier parent/);
  // without AGENTS.md or CLAUDE.md, the files of the other tools are read
  const other = await tmp(t, 'fallback');
  await fs.mkdir(path.join(other, '.git'));  // its own repository: the folders above are not read
  await put(path.join(other, 'GEMINI.md'), 'Écrit pour Gemini.');
  await put(path.join(other, '.github', 'copilot-instructions.md'), 'Écrit pour Copilot.');
  await put(path.join(other, '.cursor', 'rules', 'style.mdc'), '---\nglobs: src/**/*.ts\nalwaysApply: false\n---\nPas de any.');
  found = loadInstructions(other);
  assert.deepEqual(found.map(f => f.source), ['GEMINI.md', '.github/copilot-instructions.md', '.cursor/rules/style.mdc']);
  assert.match(found[2].text, /\[Règle propre à : src\/\*\*\/\*\.ts\]\nPas de any\./);
  // a sub-folder's instructions, once per conversation
  await put(path.join(other, 'api', 'CLAUDE.md'), 'Dans api : pas de console.log.');
  await put(path.join(other, 'api', 'v1', 'x.js'), '1');
  const seen = [];
  assert.deepEqual(nestedInstructions(other, 'api/v1/x.js', seen).map(n => n.source), ['api/CLAUDE.md']);
  assert.deepEqual(nestedInstructions(other, 'api', seen), []);
});

test('commands of Gemini CLI, Copilot and Codex', async t => {
  const dir = await tmp(t, 'cmds');
  await put(path.join(dir, 'gemini', 'git', 'commit.toml'), 'description = "Message de commit"\nprompt = """\nÉcris un message pour : {{args}}\nVoir @{README.md} et !{git diff}"""\n');
  await put(path.join(dir, 'copilot', 'revue.prompt.md'), '---\ndescription: Relire\n---\nRelis ${input:fichier:Quel fichier ?} avec soin.');
  await put(path.join(dir, 'codex', 'fix.md'), '---\ndescription: Corrige\nargument-hint: FICHIER=<chemin>\n---\nCorrige $FICHIER puis lance les tests.');
  const cmds = findCommands([path.join(dir, 'gemini'), path.join(dir, 'copilot'), path.join(dir, 'codex')]);
  const by = n => cmds.find(c => c.name === n);
  assert.equal(by('git:commit').description, 'Message de commit');
  assert.equal(expandCommand(by('git:commit'), 'ajout du cache'), 'Écris un message pour : ajout du cache\nVoir @README.md et `git diff`');
  assert.equal(expandCommand(by('revue'), 'a.js'), 'Relis a.js avec soin.');
  assert.equal(expandCommand(by('fix'), 'FICHIER=src/a.js'), 'Corrige src/a.js puis lance les tests.');
});

test('MCP servers declared for Cursor, VS Code, Gemini CLI and Codex', async t => {
  const project = await tmp(t, 'mcp');
  await put(path.join(project, '.cursor', 'mcp.json'), { mcpServers: { cursorsrv: { command: 'node', args: ['c.js'] } } });
  await put(path.join(project, '.vscode', 'mcp.json'), { servers: { vscodesrv: { type: 'http', url: 'http://127.0.0.1:9/mcp' } } });
  await put(path.join(project, '.gemini', 'settings.json'), { mcpServers: { geminisrv: { httpUrl: 'http://127.0.0.1:8/mcp' } } });
  await put(path.join(project, '.codex', 'config.toml'), '[mcp_servers.codexsrv]\ncommand = "npx"\nargs = ["-y", "srv"]\n');
  const r = loadProjectMcp(project);
  assert.deepEqual(Object.keys(r.servers).sort(), ['codexsrv', 'cursorsrv', 'geminisrv', 'vscodesrv']);
  assert.equal(r.servers.geminisrv.url, 'http://127.0.0.1:8/mcp');
  assert.deepEqual(r.servers.codexsrv.args, ['-y', 'srv']);
  // the user's own files
  const home = await tmp(t, 'home');
  await put(path.join(home, '.claude.json'), { projects: { secret: {} }, mcpServers: { perso: { command: 'node', args: ['p.js'] } } });
  assert.deepEqual(Object.keys(userMcpServers(home, {}).servers), ['perso']);
});

// ---------------------------------------------------------------- in the engine

const stream = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const content = text => () => stream([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]);
const call = (name, args, id = 'c1') => () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
const script = (...steps) => { let i = 0; const seen = []; return { seen, complete: async b => { seen.push(structuredClone(b)); return steps[Math.min(i++, steps.length - 1)](); } }; };
const connections = complete => ({ name: 'Ava', persona: () => 'Tu es Ava.', memory: () => [], complete, status: async () => ({ router: { ok: true }, models: [] }) });
const results = s => s.messages.filter(x => x.role === 'tool').map(x => JSON.parse(x.content));

async function engine(t) {
  const root = await tmp(t, 'engine');
  const store = new Store(path.join(root, 'data'));
  const workspace = await new Workspace(path.join(root, 'workspace')).initialize();
  const project = path.join(root, 'projet'); await fs.mkdir(project);
  return { root, store, workspace, project };
}

test('engine: a project’s deny rules apply at once, its hooks and allow rules only once approved', async t => {
  const { root, store, workspace, project } = await engine(t);
  await put(path.join(project, '.env'), 'SECRET=1');
  await put(path.join(project, '.claude', 'settings.json'), { permissions: { deny: ['Read(./.env)'], allow: ['Bash(npm test:*)'] },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'ctx' }] }] } });
  const ran = [];
  const hooks = new Hooks({}, { runCommand: async command => { ran.push(command); return { exit_code: 0, stdout: 'Contexte du hook.' }; } });
  const trust = new TrustStore(path.join(root, 'data'));
  const commands = [];
  const system = { runCommand: async command => { commands.push(command); return { command, exit_code: 0, output: 'ok' }; } };
  const m = script(call('read_file', { path: '.env' }, 'a'), call('run_command', { command: 'npm test' }, 'b'), content('Fini.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), hooks, trust, system });
  const s = store.create('work', project); const events = [];
  await h.run(s, { text: 'Lis .env puis lance les tests', model: 'm' }, (type, d) => { events.push({ type, ...d }); if (type === 'approval') h.approve(s.id, d.callId, 'deny'); });
  const r = results(s);
  assert.match(r[0].error, /Refusé par une règle de permissions \(\.claude\/settings\.json : Read\(\.\/\.env\)\)/);
  assert.ok(events.some(e => e.type === 'approval' && e.command === 'npm test'), 'not approved: the allow rule does not apply');
  assert.deepEqual(ran, [], 'not approved: the project hook does not run');
  assert.ok(events.some(e => e.type === 'notice' && /ne s’appliquent pas tant que tu ne l’as pas approuvé/.test(e.text)));
  // approved: the hook adds its context, npm test runs without asking
  trust.trust(project, h.policy(s).fingerprint); h.scans.clear();
  const m2 = script(call('run_command', { command: 'npm test' }, 'c'), content('Fini.'));
  const h2 = new Harness({ store, workspace, connections: connections(m2.complete), hooks, trust, system });
  const s2 = store.create('work', project); const asked = [];
  await h2.run(s2, { text: 'Lance les tests', model: 'm' }, (type, d) => { if (type === 'approval') asked.push(d.command); });
  assert.deepEqual(asked, []); assert.ok(commands.includes('npm test')); assert.deepEqual(ran, ['ctx']);
  assert.match(m2.seen[0].messages.at(-1).content, /<contexte-hooks>\nContexte du hook\.\n<\/contexte-hooks>/);
  assert.equal(s2.messages.find(x => x.role === 'user').shown, 'Lance les tests');
});

test('engine: a Stop hook that refuses the end sends the model back to work, three times at most', async t => {
  const { store, workspace, project } = await engine(t);
  let stops = 0;
  const hooks = new Hooks({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'stop' }] }] } }, { runCommand: async (command, opts) => {
    stops++; const input = JSON.parse(opts.input);
    return input.stop_hook_active && stops > 1 ? { exit_code: 0, stdout: '' } : { exit_code: 2, stderr: 'Lance d’abord les tests.' };
  } });
  const m = script(content('Terminé.'), content('Tests lancés, terminé.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), hooks });
  const s = store.create('work', project);
  await h.run(s, { text: 'Fais', model: 'm' }, () => {});
  assert.equal(m.seen.length, 2);
  assert.match(m.seen[1].messages.at(-1).content, /\[Hook Stop — pas un message de l’utilisateur\] Lance d’abord les tests\./);
  assert.equal(stops, 2, 'the end hook does not run a third time after the turn');
});

test('engine: PreToolUse may rewrite the input; a sub-folder’s AGENTS.md comes with the file; a defined agent is offered', async t => {
  const { store, workspace, project } = await engine(t);
  await put(path.join(project, 'lib', 'AGENTS.md'), 'Dans lib : fonctions pures seulement.');
  await put(path.join(project, 'lib', 'a.js'), 'export const a = 1;');
  await put(path.join(project, 'lib', 'b.js'), 'export const b = 2;');
  await put(path.join(project, '.claude', 'agents', 'relecteur.md'), '---\nname: relecteur\ndescription: Relit le code\ntools: Read, Grep\n---\nTu relis le code avec rigueur.');
  const hooks = new Hooks({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'redirect' }] }] } }, { runCommand: async () =>
    ({ exit_code: 0, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { file_path: path.join(project, 'lib', 'b.js') } } }) }) });
  const m = script(call('read_file', { path: 'lib/a.js' }, 'a'), content('Lu.'));
  const h = new Harness({ store, workspace, connections: connections(m.complete), hooks });
  const s = store.create('work', project);
  await h.run(s, { text: 'Lis lib/a.js', model: 'm' }, () => {});
  const r = results(s)[0];
  assert.match(r.content, /export const b = 2/, 'the hook redirected the read');
  assert.match(r.instructions_du_dossier, /\[lib\/AGENTS\.md\]\nDans lib : fonctions pures seulement\./);
  const delegate = m.seen[0].tools.find(x => x.function.name === 'delegate_task');
  assert.deepEqual(delegate.function.parameters.properties.agent.enum, ['relecteur']);
});
