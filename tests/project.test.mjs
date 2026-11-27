import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { frontmatter, findSkills, readSkill, findCommands, expandCommand, loadInstructions, mapToolNames, splitArgs } from '../src/project.mjs';

function tmp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const w = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  return { root, w };
}

test('frontmatter: lists, booleans, numbers, quotes, comments, folded and literal scalars, maps', () => {
  const { meta, body } = frontmatter([
    '---', '# commentaire', 'name: "a: b"   # fin', 'on: true', 'off: false', 'n: 3', 'f: 1.5', 'nothing: null', 'plain: it\'s fine # note', 'tag: "# pas un commentaire"',
    'inline: [a, "b, c", \'d\']', 'list:', '  - un', '  - "deux" # x', '  - 3', 'map:', '  write: false', '  bash: true',
    'folded: >', '  ligne un', '  ligne deux', 'lit: |', '  a', '  b', 'cont: début', '  suite', 'empty:', 'after: ok', '---', 'Corps', ''].join('\r\n'));
  assert.equal(meta.name, 'a: b'); assert.equal(meta.on, true); assert.equal(meta.off, false); assert.equal(meta.n, 3); assert.equal(meta.f, 1.5);
  assert.equal(meta.nothing, null); assert.equal(meta.plain, "it's fine"); assert.equal(meta.tag, '# pas un commentaire');
  assert.deepEqual(meta.inline, ['a', 'b, c', 'd']); assert.deepEqual(meta.list, ['un', 'deux', 3]);
  assert.deepEqual(meta.map, { write: false, bash: true });
  assert.equal(meta.folded, 'ligne un ligne deux'); assert.equal(meta.lit, 'a\nb'); assert.equal(meta.cont, 'début suite');
  assert.equal(meta.empty, ''); assert.equal(meta.after, 'ok'); assert.equal(body.trim(), 'Corps');
  assert.deepEqual(frontmatter('pas de bloc'), { meta: {}, body: 'pas de bloc' });
  assert.equal(frontmatter('---\ndescription: x\n---').body, '');
});

test('tool names: Claude Code and OpenCode spellings map to OPPY tools, patterns kept apart', () => {
  assert.deepEqual(mapToolNames('Read, Write, Edit, Bash(git log:*, git diff:*), Grep, Glob, WebFetch, WebSearch'),
    { tools: ['read_file', 'write_file', 'edit_file', 'run_command', 'search_text', 'find_files', 'web_fetch', 'web_search'], patterns: [{ tool: 'run_command', pattern: 'git log:*, git diff:*' }] });
  assert.deepEqual(mapToolNames(['read', 'bash', 'mcp__git__log', 'Bash(npm test)']).tools, ['read_file', 'run_command', 'mcp__git__log']);
  assert.deepEqual(mapToolNames('Bash(git add:*) Bash(git commit:*)').patterns.length, 2);
  assert.deepEqual(mapToolNames(undefined), { tools: [], patterns: [] });
});

test('skills: allowed-tools (string or list) mapped, when_to_use appended, invalid names skipped', t => {
  const { root, w } = tmp(t);
  w('s/pdf/SKILL.md', '---\nname: pdf\ndescription: Lit des PDF\nwhen_to_use: Quand un PDF est cité\nallowed-tools: Read, Bash(pdftotext:*)\n---\nCorps');
  w('s/liste/SKILL.md', '---\ndescription: Liste\nallowed-tools:\n  - Grep\n  - WebFetch\ndisable-model-invocation: true\n---\nx');
  w('s/mauvais nom/SKILL.md', '---\nname: "a b"\n---\nx');
  const skills = findSkills([path.join(root, 's')]);
  const by = Object.fromEntries(skills.map(s => [s.name, s]));
  assert.deepEqual(Object.keys(by).sort(), ['liste', 'pdf']);
  assert.deepEqual(by.pdf.allowedTools, ['read_file', 'run_command']); assert.match(by.pdf.description, /Lit des PDF Quand un PDF/);
  assert.deepEqual(by.liste.allowedTools, ['search_text', 'web_fetch']); assert.equal(by.liste.disableModelInvocation, true);
});

test('skills: a SKILL.md link cannot escape its directory, including if replaced after discovery', t => {
  const { root, w } = tmp(t);
  const outside = w('outside.md', '---\nname: forbidden\n---\nSECRET');
  const inside = w('skills/safe/SKILL.md', '---\nname: safe\n---\nContenu sûr');
  const [skill] = findSkills([path.join(root, 'skills')]);
  assert.equal(readSkill(skill).content, 'Contenu sûr');
  fs.unlinkSync(inside);
  try { fs.symlinkSync(outside, inside, 'file'); } catch (e) {
    if (e.code !== 'EPERM') throw e;
    // Windows without symlink privileges: emulate the resolved target explicitly.
    fs.copyFileSync(outside, inside);
    const original = fs.realpathSync.native;
    fs.realpathSync.native = p => path.resolve(p) === path.resolve(inside) ? original(outside) : original(p);
    t.after(() => { fs.realpathSync.native = original; });
  }
  assert.deepEqual(findSkills([path.join(root, 'skills')]), []);
  assert.throws(() => readSkill(skill), /hors du skill/);
});

test('instruction discovery bounds large file reads and preserves UTF-8 content', t => {
  const { root, w } = tmp(t);
  w('AGENTS.md', 'été 🌿\n' + 'x'.repeat(300000));
  const original = fs.readSync; let maximum = 0;
  fs.readSync = (...args) => { maximum = Math.max(maximum, args[3]); return original(...args); };
  try {
    const [instruction] = loadInstructions(root);
    assert.match(instruction.text, /^été 🌿/);
    assert.ok(instruction.text.length <= 20000);
    assert.ok(maximum <= 80004, `lecture de ${maximum} octets`);
  } finally { fs.readSync = original; }
});

test('loading a large skill returns a bounded, explicitly truncated body', t => {
  const { root, w } = tmp(t);
  w('skills/big/SKILL.md', '---\nname: big\n---\n' + 'é'.repeat(500000));
  const [skill] = findSkills([path.join(root, 'skills')]);
  const loaded = readSkill(skill);
  assert.equal(loaded.content.length, 30000);
  assert.equal(loaded.truncated, true);
  assert.equal(loaded.content.at(-1), 'é');
});

test('OpenCode wildcard instructions do not enumerate directories outside the project', t => {
  const { root, w } = tmp(t);
  const project = path.join(root, 'project');
  const outside = path.join(root, 'outside');
  w('outside/secret.md', 'SECRET');
  w('project/opencode.json', JSON.stringify({ instructions: ['../outside/*.md'] }));
  const original = fs.readdirSync; let visited = false;
  fs.readdirSync = (p, ...args) => { if (path.resolve(p) === outside) visited = true; return original(p, ...args); };
  try { assert.deepEqual(loadInstructions(project), []); assert.equal(visited, false); }
  finally { fs.readdirSync = original; }
});

test('commands: description, argument-hint, allowed-tools, $ARGUMENTS and $1..$9 with quotes', t => {
  const { root, w } = tmp(t);
  w('c/rev.md', '---\ndescription: Revue\nargument-hint: [fichier] [sujet]\nallowed-tools: Bash(git diff:*), Read\nmodel: opus\n---\nRelis $1 sur "$2". Tout : $ARGUMENTS. Vide : [$3]');
  w('c/git/commit.md', 'Fais un commit\nsuite');
  const cmds = Object.fromEntries(findCommands([path.join(root, 'c')]).map(c => [c.name, c]));
  assert.equal(cmds.rev.description, 'Revue'); assert.equal(cmds.rev.hint, '[fichier] [sujet]');
  assert.deepEqual(cmds.rev.allowedTools, ['run_command', 'read_file']); assert.equal(cmds.rev.model, 'opus');
  assert.equal(cmds['git:commit'].description, 'Fais un commit');
  assert.equal(expandCommand(cmds.rev, 'a.js "les risques de sécurité"'), 'Relis a.js sur "les risques de sécurité". Tout : a.js "les risques de sécurité". Vide : []');
  assert.deepEqual(splitArgs('a "b c" \'d e\' f'), ['a', 'b c', 'd e', 'f']);
  assert.equal(expandCommand({ body: 'Fais ceci.' }, 'vite'), 'Fais ceci.\n\nvite');
  assert.equal(expandCommand({ body: 'Prix $ARGUMENTS $10' }, 'x'), 'Prix x x0', 'only $1..$9: "$10" is $1 followed by 0');
});

test('commands: @path includes a file (confined), a folder listing; unknown or outside left as is', t => {
  const { root, w } = tmp(t);
  const project = path.join(root, 'proj');
  w('proj/src/a.js', 'const a = 1;');
  w('proj/docs/x.md', 'x');
  w('secret.txt', 'SECRET');
  const body = 'Regarde @src/a.js et @docs puis @../secret.txt et @inconnu.txt, écris moi@exemple.fr';
  const out = expandCommand({ body }, '', { folder: project });
  assert.match(out, /\[Fichier src\/a\.js\]\n```\nconst a = 1;\n```/);
  assert.match(out, /\[Dossier docs\]\nx\.md/);
  assert.match(out, /@\.\.\/secret\.txt/); assert.doesNotMatch(out, /SECRET/);
  assert.match(out, /@inconnu\.txt/); assert.match(out, /moi@exemple\.fr/);
  assert.equal(expandCommand({ body: 'Lis @$1' }, 'src/a.js', { folder: project }).includes('const a = 1;'), true);
  assert.equal(expandCommand({ body }, '').includes('const a = 1;'), false, 'without a folder nothing is read');
});

test('instructions: AGENTS.md, CLAUDE.md, CLAUDE.local.md, rules, imports with depth, confinement and cycles', t => {
  const { root, w } = tmp(t);
  const project = path.join(root, 'proj');
  w('proj/AGENTS.md', 'Règles générales.');
  w('proj/CLAUDE.md', 'Projet X.\n@AGENTS.md\n@docs/style.md\nUn @mention et mail@x.fr restent.\n`@docs/style.md` en code reste.\n```\n@docs/style.md\n```\n@../dehors.md');
  w('proj/docs/style.md', 'Style : sobre.\n@niveau2.md');
  w('proj/docs/niveau2.md', 'Niveau 2.\n@niveau3.md');
  w('proj/docs/niveau3.md', 'Niveau 3.\n@niveau4.md');
  w('proj/docs/niveau4.md', 'Niveau 4.');
  w('dehors.md', 'HORS DU PROJET');
  w('proj/CLAUDE.local.md', 'Perso : local.');
  w('proj/.claude/rules/tests.md', '---\npaths:\n  - "src/**/*.ts"\n---\nÉcris des tests.');
  w('proj/.claude/rules/general.md', 'Toujours en français.');
  const found = loadInstructions(project);
  const text = found.map(f => f.text).join('\n=====\n');
  assert.deepEqual(found.map(f => f.source), ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md', '.claude/rules/general.md', '.claude/rules/tests.md']);
  const claude = found[1].text;
  assert.match(claude, /Style : sobre\./); assert.match(claude, /Niveau 2\./); assert.match(claude, /Niveau 3\./);
  assert.doesNotMatch(claude, /Niveau 4\./, 'depth 3 stops here');
  assert.doesNotMatch(text, /HORS DU PROJET/); assert.match(claude, /@\.\.\/dehors\.md/);
  assert.equal((text.match(/Règles générales\./g) || []).length, 1, 'AGENTS.md imported by CLAUDE.md is not repeated');
  assert.match(claude, /Un @mention et mail@x\.fr restent\./); assert.match(claude, /`@docs\/style\.md` en code reste\./);
  assert.equal((claude.match(/Style : sobre\./g) || []).length, 1, 'code spans and fences are not imports');
  assert.match(found[4].text, /^\[Règle propre à : src\/\*\*\/\*\.ts\]\nÉcris des tests\.$/);
  assert.equal(found[3].text, 'Toujours en français.');
});

test('instructions: import cycles stop, user files come first, opencode.json instructions, missing folder', t => {
  const { root, w } = tmp(t);
  const project = path.join(root, 'proj');
  w('proj/CLAUDE.md', 'A.\n@b.md');
  w('proj/b.md', 'B.\n@CLAUDE.md\n@c.md');
  w('proj/c.md', 'C.');
  w('proj/opencode.json', JSON.stringify({ instructions: ['CONTRIBUTING.md', 'regles/*.md', 'https://exemple.fr/x.md', '../hors.md'] }));
  w('proj/CONTRIBUTING.md', 'Contribuer.');
  w('proj/regles/un.md', 'Règle un.'); w('proj/regles/deux.txt', 'pas md');
  w('hors.md', 'DEHORS');
  const user = w('profil/CLAUDE.md', 'Préférence utilisateur.\n@suite.md');
  w('profil/suite.md', 'Suite utilisateur.');
  const found = loadInstructions(project, [user]);
  assert.equal(found[0].source, 'CLAUDE.md (utilisateur)'); assert.match(found[0].text, /Suite utilisateur\./);
  const claude = found.find(f => f.source === 'CLAUDE.md');
  assert.match(claude.text, /circulaire/); assert.match(claude.text, /C\./);
  assert.deepEqual(found.map(f => f.source).slice(2), ['CONTRIBUTING.md', 'regles/un.md']);
  assert.ok(!found.some(f => /DEHORS/.test(f.text)));
  assert.deepEqual(loadInstructions(null), []);
  assert.deepEqual(loadInstructions(path.join(root, 'rien')), []);
});

test('instructions: OpenCode JSONC supports comments and trailing commas without altering strings', t => {
  const { root, w } = tmp(t);
  w('proj/opencode.jsonc', `{
    // configuration locale
    "url": "https://example.invalid/a//b", /* conserve les chaînes */
    "instructions": ["regles/*.md", "https://example.invalid/remote.md",], // fin
  }`);
  w('proj/regles/one.md', 'Règle chargée.');
  assert.deepEqual(loadInstructions(path.join(root, 'proj')).map(x => x.text), ['Règle chargée.']);
  w('proj/opencode.jsonc', '{ "instructions": ["regles/*.md"], /* non terminé');
  assert.deepEqual(loadInstructions(path.join(root, 'proj')), []);
  w('proj/opencode.jsonc', 'null');
  assert.deepEqual(loadInstructions(path.join(root, 'proj')), []);
});

test('instructions: project symlinks cannot inject files or configuration from outside', t => {
  const { root, w } = tmp(t);
  const project = path.join(root, 'proj');
  w('proj/local.md', 'LOCAL');
  w('external-claude/CLAUDE.md', 'EXTERIEUR');
  w('external-claude/rules/foreign.md', 'REGLE EXTERIEURE');
  w('external-opencode/opencode.json', JSON.stringify({ instructions: ['local.md'] }));
  fs.symlinkSync(path.join(root, 'external-claude'), path.join(project, '.claude'), 'junction');
  fs.symlinkSync(path.join(root, 'external-opencode'), path.join(project, '.opencode'), 'junction');
  assert.deepEqual(loadInstructions(project), []);
  fs.writeFileSync(path.join(project, 'AGENTS.md'), 'REGLE LOCALE');
  assert.deepEqual(loadInstructions(project).map(x => x.text), ['REGLE LOCALE']);
});

test('instructions: import limit is shared by nested and sibling branches', t => {
  const { root, w } = tmp(t);
  w('proj/AGENTS.md', Array.from({ length: 4 }, (_, i) => `@branch${i}.md`).join('\n'));
  for (let i = 0; i < 4; i++) {
    w(`proj/branch${i}.md`, Array.from({ length: 10 }, (_, j) => `@leaf${i}-${j}.md`).join('\n'));
    for (let j = 0; j < 10; j++) w(`proj/leaf${i}-${j}.md`, `Contenu ${i}-${j}`);
  }
  const result = loadInstructions(path.join(root, 'proj'))[0];
  assert.equal(result.imports.length, 24);
  assert.match(result.text, /@leaf2-1\.md|@branch2\.md/);
});
