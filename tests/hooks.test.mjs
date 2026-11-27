import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Hooks } from '../src/hooks.mjs';

// Fake runCommand: records calls, returns scripted responses (default: success).
function makeRunner(responses = {}) {
  const calls = [];
  const runCommand = async (command, opts) => {
    calls.push({ command, opts });
    const r = responses[command] ?? { exit_code: 0, output: '', stopped: false };
    return typeof r === 'function' ? r(opts) : r;
  };
  return { runCommand, calls };
}

test('filtre par match sur le nom de l outil', async () => {
  const { runCommand, calls } = makeRunner();
  const hooks = new Hooks(
    { PreToolUse: [{ match: 'write_file|edit_file', command: 'check-write' }] },
    { runCommand },
  );
  await hooks.run('PreToolUse', { tool: 'read_file' }, { cwd: '/w' });
  assert.equal(calls.length, 0);
  await hooks.run('PreToolUse', { tool: 'edit_file' }, { cwd: '/w' });
  assert.equal(calls.length, 1);
});

test('match absent ou * couvre tous les outils', async () => {
  const { runCommand, calls } = makeRunner();
  const hooks = new Hooks(
    {
      PostToolUse: [{ command: 'a' }, { match: '*', command: 'b' }],
    },
    { runCommand },
  );
  await hooks.run('PostToolUse', { tool: 'anything' }, { cwd: '/w' });
  assert.deepEqual(calls.map((c) => c.command), ['a', 'b']);
});

test('les hooks s exécutent dans l ordre de configuration', async () => {
  const { runCommand, calls } = makeRunner();
  const hooks = new Hooks(
    {
      Stop: [{ command: 'first' }, { command: 'second' }, { command: 'third' }],
    },
    { runCommand },
  );
  await hooks.run('Stop', {}, { cwd: '/w' });
  assert.deepEqual(calls.map((c) => c.command), ['first', 'second', 'third']);
});

test('un code non nul sur PreToolUse bloque avec la sortie du hook', async () => {
  const { runCommand } = makeRunner({
    verif: { exit_code: 2, output: '  refusé : fichier protégé  \n', stopped: false },
  });
  const hooks = new Hooks({ PreToolUse: [{ command: 'verif' }] }, { runCommand });
  const res = await hooks.run('PreToolUse', { tool: 'write_file' }, { cwd: '/w' });
  assert.equal(res.blocked, true);
  assert.equal(res.message, 'refusé : fichier protégé');
  assert.deepEqual(res.results, [{ command: 'verif', exit_code: 2, output: '  refusé : fichier protégé  \n' }]);
});

test('blocage sur PreToolUse sans sortie utilise le message par défaut', async () => {
  const { runCommand } = makeRunner({ verif: { exit_code: 1, output: '', stopped: false } });
  const hooks = new Hooks({ PreToolUse: [{ command: 'verif' }] }, { runCommand });
  const res = await hooks.run('PreToolUse', { tool: 'run_command' }, { cwd: '/w' });
  assert.equal(res.blocked, true);
  assert.equal(res.message, 'Bloqué par un hook.');
});

test('un blocage arrête la séquence de hooks', async () => {
  const { runCommand, calls } = makeRunner({ first: { exit_code: 1, output: 'non', stopped: false } });
  const hooks = new Hooks(
    { PreToolUse: [{ command: 'first' }, { command: 'second' }] },
    { runCommand },
  );
  const res = await hooks.run('PreToolUse', { tool: 'edit_file' }, { cwd: '/w' });
  assert.equal(res.blocked, true);
  assert.deepEqual(calls.map((c) => c.command), ['first']);
  assert.equal(res.results.length, 1);
});

test('un échec sur PostToolUse ne bloque jamais et poursuit la séquence', async () => {
  const { runCommand, calls } = makeRunner({
    lint: { exit_code: 1, output: 'lint KO', stopped: false },
  });
  const hooks = new Hooks(
    { PostToolUse: [{ command: 'lint' }, { command: 'after' }] },
    { runCommand },
  );
  const res = await hooks.run('PostToolUse', { tool: 'write_file' }, { cwd: '/w' });
  assert.equal(res.blocked, false);
  assert.equal(res.message, 'lint KO');
  assert.deepEqual(calls.map((c) => c.command), ['lint', 'after']);
});

test('un échec sur Stop ne bloque pas mais ajoute son message', async () => {
  const { runCommand } = makeRunner({ fin: { exit_code: 3, output: '', stopped: false } });
  const hooks = new Hooks({ Stop: [{ command: 'fin' }] }, { runCommand });
  const res = await hooks.run('Stop', {}, { cwd: '/w' });
  assert.equal(res.blocked, false);
  assert.equal(res.message, 'Le hook a échoué (code 3).');
});

test('UserPromptSubmit peut bloquer et ignore match', async () => {
  const { runCommand, calls } = makeRunner({ filtre: { exit_code: 1, output: 'pas ce sujet', stopped: false } });
  const hooks = new Hooks(
    { UserPromptSubmit: [{ match: 'ignored', command: 'filtre' }] },
    { runCommand },
  );
  const res = await hooks.run('UserPromptSubmit', { prompt: 'bonjour' }, { cwd: '/w' });
  assert.equal(calls.length, 1);
  assert.equal(res.blocked, true);
  assert.equal(res.message, 'pas ce sujet');
});

test('les entrées mal formées sont ignorées', async () => {
  const { runCommand, calls } = makeRunner();
  const hooks = new Hooks(
    {
      PreToolUse: [
        null,
        'texte',
        { match: 'edit_file' },
        { command: '   ' },
        { command: 42 },
        { match: '([', command: 'regex-cassee' },
        { match: 5, command: 'match-non-texte' },
      ],
      Stop: 'pas un tableau',
    },
    { runCommand },
  );
  assert.equal(hooks.has('PreToolUse'), false);
  assert.equal(hooks.has('Stop'), false);
  await hooks.run('PreToolUse', { tool: 'edit_file' }, { cwd: '/w' });
  assert.equal(calls.length, 0);
  assert.deepEqual(Hooks.describe({ PreToolUse: [{ match: '([', command: 'x' }] }), []);
});

test('has et describe ne retiennent que les hooks valides', () => {
  const { runCommand } = makeRunner();
  const config = {
    PreToolUse: [{ match: 'run_command', command: 'garde' }, { command: '' }],
    Stop: [{ command: 'fin' }],
  };
  const hooks = new Hooks(config, { runCommand });
  assert.equal(hooks.has('PreToolUse'), true);
  assert.equal(hooks.has('PostToolUse'), false);
  assert.deepEqual(Hooks.describe(config), [
    { event: 'PreToolUse', match: 'run_command', command: 'garde' },
    { event: 'Stop', match: '*', command: 'fin' },
  ]);
});

test('input JSON et variables d environnement sont transmis', async () => {
  const { runCommand, calls } = makeRunner();
  const hooks = new Hooks({ PostToolUse: [{ command: 'journal' }] }, { runCommand });
  await hooks.run(
    'PostToolUse',
    { tool: 'edit_file', session: 's1', args: { path: 'a.txt' } },
    { cwd: 'D:\\projet' },
  );
  const { opts } = calls[0];
  const input = JSON.parse(opts.input);
  // OPPY's first fields stay, for hooks written before the standard format…
  assert.equal(input.event, 'PostToolUse'); assert.equal(input.tool, 'edit_file');
  assert.equal(input.session, 's1'); assert.deepEqual(input.args, { path: 'a.txt' });
  // …and Claude Code's are there too.
  assert.equal(input.hook_event_name, 'PostToolUse'); assert.equal(input.session_id, 's1');
  assert.equal(input.tool_name, 'Edit'); assert.equal(input.cwd, 'D:\\projet');
  assert.equal(input.tool_input.file_path, path.resolve('D:\\projet', 'a.txt'));
  assert.equal(opts.env.CLAUDE_PROJECT_DIR, 'D:\\projet');
  assert.equal(opts.env.OPPY_EVENT, 'PostToolUse'); assert.equal(opts.env.OPPY_TOOL, 'edit_file');
  assert.equal(opts.env.OPPY_CWD, 'D:\\projet'); assert.equal(opts.env.OPPY_SESSION, 's1');
  assert.equal(opts.env.NOEUD_EVENT, 'PostToolUse'); assert.equal(opts.env.NOEUD_TOOL, 'edit_file');
  assert.equal(opts.env.ATELIER_EVENT, 'PostToolUse', 'old names kept for hooks written before the rename');
  assert.equal(opts.env.ATELIER_TOOL, 'edit_file');
  assert.equal(opts.env.ATELIER_CWD, 'D:\\projet');
  assert.equal(opts.env.ATELIER_SESSION, 's1');
  assert.equal(opts.cwd, 'D:\\projet');
});

test('timeout de 30 s : échec non bloquant, séquence poursuivie', async () => {
  const { runCommand, calls } = makeRunner({
    lent: { exit_code: null, output: '', stopped: true },
  });
  const hooks = new Hooks(
    { PreToolUse: [{ command: 'lent' }, { command: 'rapide' }] },
    { runCommand },
  );
  const res = await hooks.run('PreToolUse', { tool: 'write_file' }, { cwd: '/w' });
  assert.equal(calls[0].opts.timeoutMs, 30000);
  assert.equal(res.blocked, false);
  assert.equal(res.message, 'Le hook a dépassé 30 s');
  assert.deepEqual(calls.map((c) => c.command), ['lent', 'rapide']);
});

test('la sortie bloquante est tronquée à 1000 caractères', async () => {
  const { runCommand } = makeRunner({
    long: { exit_code: 1, output: 'x'.repeat(2000), stopped: false },
  });
  const hooks = new Hooks({ PreToolUse: [{ command: 'long' }] }, { runCommand });
  const res = await hooks.run('PreToolUse', { tool: 'edit_file' }, { cwd: '/w' });
  assert.equal(res.message.length, 1000);
});

test('une exception de runCommand compte comme échec non bloquant', async () => {
  const runCommand = async () => {
    throw new Error('introuvable');
  };
  const hooks = new Hooks({ Stop: [{ command: 'absent' }] }, { runCommand });
  const res = await hooks.run('Stop', {}, { cwd: '/w' });
  assert.equal(res.blocked, false);
  assert.equal(res.message, 'introuvable');
});

test('runCommand est obligatoire', () => {
  assert.throws(() => new Hooks({}), TypeError);
});
