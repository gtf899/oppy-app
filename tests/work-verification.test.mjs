import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WorkVerification, verificationKind } from '../src/work-verification.mjs';
import { Harness } from '../src/harness.mjs';
import { Store } from '../src/store.mjs';
import { Workspace } from '../src/workspace.mjs';
import { checkSyntax } from '../src/syntax-check.mjs';

const write = (v, file = 'main.js', extra = {}) => v.observe('write_file', { path: file }, { saved: true, path: file, ...extra });
const run = (v, command, exit_code = 0, extra = {}) => v.observe('run_command', { command }, { exit_code, ...extra });

test('un résultat d’affichage ou un outil externe quelconque ne valide pas du code', () => {
  const v = new WorkVerification(); write(v);
  for (const command of ['echo OK', 'Write-Output "npm test"', 'git status', 'node --version', "echo 'a; npm test'", 'npm run testificate', 'npm test; echo OK', 'npm test | Select-Object -Last 1', 'npm test || echo OK', 'npm test & echo OK', 'echo x # ; npm test', 'node -e "console.log(1)"', "python -c 'x = 1; print(x)'"]) run(v, command);
  v.observe('mcp__memory__search', {}, { results: ['OK'] });
  assert.equal(v.summary().status, 'unverified'); assert.equal(v.summary().checks.length, 0);
});

test('tests, types, compilation et exécution se distinguent des lectures', () => {
  for (const command of ['npm test', 'pnpm run test:unit', 'yarn check', 'npx --yes tsc --noEmit', 'python -m pytest', 'node --check main.js', 'node tests/smoke.mjs', 'cargo test', 'go test ./...', 'dotnet build', 'make check', 'node -e "assert(true); console.log(1)"', 'node --test # done']) {
    const v = new WorkVerification(); write(v); run(v, command);
    assert.equal(v.summary().status, 'verified', command);
  }
});

test('une nouvelle modification invalide les contrôles précédents, même dans le même lot', () => {
  const v = new WorkVerification(); run(v, 'npm test'); write(v);
  assert.equal(v.summary().status, 'unverified'); run(v, 'npm test');
  assert.equal(v.summary().status, 'verified'); write(v, 'utils.js');
  assert.equal(v.summary().status, 'unverified'); assert.equal(v.summary().files.length, 2);
});

test('un contrôle vert différent n’efface pas les échecs encore non rejoués', () => {
  const v = new WorkVerification(); run(v, 'npm test', 1); write(v); run(v, 'npm run build');
  assert.equal(v.summary().status, 'unverified'); assert.match(v.summary().pending.join('\n'), /npm test/);
  run(v, 'npm test'); assert.equal(v.summary().status, 'verified');
});

test('les erreurs de syntaxe persistent par fichier jusqu’à sa correction', () => {
  const v = new WorkVerification(); write(v, 'main.js', { syntax_error: 'Unexpected token' });
  write(v, 'other.js'); run(v, 'npm test'); assert.equal(v.summary().status, 'unverified');
  write(v, './main.js'); run(v, 'npm test'); assert.equal(v.summary().status, 'verified');
});

test('refus, délais et appels non exécutés ne constituent pas une validation', () => {
  for (const result of [{ refused: true }, { blocked: true }, { already_done: 'cached' }, { error: 'unavailable' }, { stopped: 'timeout' }]) {
    const v = new WorkVerification(); write(v); run(v, 'npm test', 0, result);
    assert.equal(v.summary().status, 'unverified');
  }
});

test('git diff --check peut valider une modification de prose mais pas de code', () => {
  const prose = new WorkVerification(); write(prose, 'README.md'); run(prose, 'git diff --check');
  assert.equal(prose.summary().status, 'verified');
  const code = new WorkVerification(); write(code); run(code, 'git diff --check');
  assert.equal(code.summary().status, 'unverified'); assert.equal(verificationKind('Get-Content main.js'), null);
});

async function fixture(t, steps, { syntax = async () => ({ ok: true, kind: 'JavaScript' }) } = {}) {
  const base = path.resolve('output', 'tests'); await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'work-verification-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const store = new Store(path.join(root, 'data')); const workspace = await new Workspace(path.join(root, 'project')).initialize();
  let index = 0; const requests = []; const events = [];
  const connections = { persona: () => 'Test', complete: async body => {
    requests.push(structuredClone(body));
    const step = steps[Math.min(index++, steps.length - 1)];
    const choice = typeof step === 'string' ? { delta: { content: step }, finish_reason: 'stop' }
      : { delta: { tool_calls: [{ index: 0, id: `c${index}`, function: { name: step[0], arguments: JSON.stringify(step[1]) } }] }, finish_reason: 'tool_calls' };
    return new Response(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
  } };
  const h = new Harness({ store, workspace, connections, prefs: () => ({ permission: 'auto', parallel: 1, autoTitle: false }),
    system: { runCommand: async command => ({ command, exit_code: command.includes('fail') ? 1 : 0, output: 'synthetic', seconds: 0 }),
      checkSyntax: syntax } });
  const session = store.create('work');
  await h.run(session, { text: 'Corrige le module et vérifie-le.', model: 'synthetic' }, (type, data) => events.push({ type, ...data }));
  return { session, requests, events, store, root };
}

test('le moteur refuse de conclure sur un simple echo et conserve la réserve après deux relances', async t => {
  const { session, requests, events, root } = await fixture(t, [['write_file', { path: 'main.js', content: 'export const n = 1;' }], ['run_command', { command: 'echo OK' }], 'Terminé.']);
  assert.equal(session.status, 'done'); assert.equal(requests.length, 5);
  assert.equal(session.verification.status, 'unverified');
  assert.equal(events.filter(e => e.type === 'notice' && /sans avoir testé/.test(e.text)).length, 2);
  assert.ok(events.some(e => e.type === 'notice' && /^Vérification incomplète/.test(e.text)));
  assert.equal(new Store(path.join(root, 'data')).get(session.id).verification.status, 'unverified');
  assert.equal(new Store(path.join(root, 'data')).list()[0].verification, undefined, 'la liste légère ne duplique pas le journal des contrôles');
});

test('une vérification ciblée réussie permet de conclure sans boucle supplémentaire', async t => {
  const { session, requests } = await fixture(t, [['write_file', { path: 'main.js', content: 'export const n = 1;' }], ['run_command', { command: 'node --check main.js' }], 'Terminé.']);
  assert.equal(requests.length, 3); assert.equal(session.verification.status, 'verified');
  assert.equal(session.verification.checks[0].command, 'node --check main.js');
});

test('le moteur rappelle le contrôle en échec malgré une compilation verte', async t => {
  const { session, requests } = await fixture(t, [['write_file', { path: 'main.js', content: 'export const n = 1;' }], ['run_command', { command: 'npm test -- fail' }], ['run_command', { command: 'npm run build' }], 'Terminé.']);
  assert.equal(session.verification.status, 'unverified');
  assert.ok(requests.some(r => /Rappel d’OPPY/.test(r.messages.at(-1).content) && /npm test -- fail/.test(r.messages.at(-1).content)));
});

test('une vraie erreur de syntaxe reste visible même si une commande simulée est verte', async t => {
  const { session, events } = await fixture(t, [['write_file', { path: 'main.mjs', content: 'export const = ;' }], ['run_command', { command: 'npm test' }], 'Terminé.'], { syntax: checkSyntax });
  assert.equal(session.verification.status, 'unverified');
  assert.ok(session.verification.files[0].syntaxError.includes('JavaScript'));
  assert.ok(events.some(e => e.type === 'notice' && /main.mjs/.test(e.text)));
});
