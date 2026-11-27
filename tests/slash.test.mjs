import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTINS, INIT_PROMPT, parseBuiltin, helpText, suggest } from '../src/slash.mjs';

const custom = [
  { name: 'deploy', description: 'Lancer le déploiement' },
  { name: 'lint', description: 'Lancer le linter' },
];

test('BUILTINS contient les 17 commandes attendues avec des kinds valides', () => {
  const names = BUILTINS.map((c) => c.name);
  assert.equal(BUILTINS.length, 17);
  for (const n of ['help', 'clear', 'compact', 'init', 'status', 'diff', 'rename', 'export',
    'plan', 'auto', 'ask', 'undo', 'resume', 'copy', 'memory', 'defi', 'goal']) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
  for (const c of BUILTINS) {
    assert.ok(['client', 'server', 'prompt'].includes(c.kind), c.name);
    assert.ok(c.modes.every((m) => m === 'chat' || m === 'work'), c.name);
  }
});

test('parseBuiltin renvoie name, args et command', () => {
  const r = parseBuiltin('  /rename  Mon projet  ', 'chat');
  assert.equal(r.name, 'rename');
  assert.equal(r.args, 'Mon projet');
  assert.equal(r.command.kind, 'client');
});

test('parseBuiltin sans argument donne args vide', () => {
  const r = parseBuiltin('/clear', 'work');
  assert.deepEqual({ name: r.name, args: r.args }, { name: 'clear', args: '' });
});

test('parseBuiltin ignore la casse du nom', () => {
  assert.equal(parseBuiltin('/HELP', 'chat').name, 'help');
  assert.equal(parseBuiltin('/Plan', 'work').name, 'plan');
});

test('parseBuiltin respecte les modes', () => {
  assert.equal(parseBuiltin('/plan', 'chat'), null);
  assert.equal(parseBuiltin('/init', 'chat'), null);
  assert.equal(parseBuiltin('/plan', 'work').name, 'plan');
  assert.equal(parseBuiltin('/compact', 'chat').name, 'compact');
});

test('parseBuiltin ne prend pas un chemin pour une commande', () => {
  assert.equal(parseBuiltin('/usr/bin', 'work'), null);
  assert.equal(parseBuiltin('/usr/bin/help', 'chat'), null);
});

test('parseBuiltin refuse un texte multi-ligne, un texte sans slash ou inconnu', () => {
  assert.equal(parseBuiltin('/clear\nbonjour', 'chat'), null);
  assert.equal(parseBuiltin('bonjour /help', 'chat'), null);
  assert.equal(parseBuiltin('/inconnue', 'chat'), null);
  assert.equal(parseBuiltin('', 'chat'), null);
  assert.equal(parseBuiltin(undefined, 'chat'), null);
});

test('helpText liste toutes les commandes du mode et les raccourcis', () => {
  const chat = helpText({ mode: 'chat' });
  const work = helpText({ mode: 'work' });
  for (const c of BUILTINS.filter((b) => b.modes.includes('chat'))) {
    assert.ok(chat.includes(`/${c.name}`), `chat: ${c.name}`);
  }
  for (const c of BUILTINS) {
    assert.ok(work.includes(`/${c.name}`), `work: ${c.name}`);
  }
  assert.ok(!chat.includes('`/plan'));
  assert.ok(chat.includes('`/rename <titre>`'));
  assert.ok(chat.includes('Raccourcis'));
  assert.ok(chat.includes('Maj+Tab'));
});

test('helpText ajoute les commandes personnalisées sous « Tes commandes »', () => {
  const text = helpText({ mode: 'work', custom });
  const idx = text.indexOf('Tes commandes');
  assert.ok(idx > 0);
  assert.ok(text.indexOf('`/deploy`') > idx);
  assert.ok(text.indexOf('`/lint`') > idx);
  assert.ok(!helpText({ mode: 'work' }).includes('Tes commandes'));
});

test('INIT_PROMPT demande les points clés et le fichier AGENTS.md', () => {
  assert.equal(typeof INIT_PROMPT, 'string');
  for (const s of ['list_files', 'README', 'package.json', 'write_file', 'AGENTS.md', '60 lignes']) {
    assert.ok(INIT_PROMPT.includes(s), s);
  }
});

test('suggest renvoie les commandes du préfixe, intégrées d’abord', () => {
  const r = suggest('re', { mode: 'chat', custom: [{ name: 'redo', description: 'Refaire' }] });
  assert.deepEqual(r.map((x) => x.name), ['rename', 'resume', 'redo']);
  assert.equal(r[0].builtin, true);
  assert.equal(r[2].builtin, false);
});

test('suggest accepte un slash, ignore la casse et filtre par mode', () => {
  assert.deepEqual(suggest('/PL', { mode: 'work' }).map((x) => x.name), ['plan']);
  assert.deepEqual(suggest('plan', { mode: 'chat' }), []);
});

test('suggest renvoie au plus 8 suggestions', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ name: `cmd${i}`, description: 'x' }));
  assert.equal(suggest('', { mode: 'work', custom: many }).length, 8);
  assert.equal(suggest('', { mode: 'work' }).length, 8);
});
