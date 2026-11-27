import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { OutputKeeper, runCommand } from '../src/system.mjs';

// A long command output keeps its start and its end. The end carries the summary of a failing
// test run or build; cutting it off (as the first version did) hid exactly what the model needed.

test('OutputKeeper : une sortie courte passe sans marque', () => {
  const k = new OutputKeeper(10, 20);
  k.push('bonjour '); k.push('monde');
  assert.equal(k.toString(), 'bonjour monde');
  assert.equal(k.truncated, false);
});

test('OutputKeeper : début et fin gardés, le nombre de caractères omis est exact', () => {
  const k = new OutputKeeper(10, 20);
  for (let i = 0; i < 10; i++) k.push(String(i).repeat(10)); // 100 caractères au total
  assert.equal(k.truncated, true);
  assert.equal(k.omitted, 70);
  const text = k.toString();
  assert.ok(text.startsWith('0000000000'), 'le début est conservé');
  assert.ok(text.endsWith('8888888888' + '9999999999'), 'la fin est conservée');
  assert.match(text, /70 caractères omis/);
});

test('OutputKeeper : la tête est remplie d’abord, puis la queue suit sans trou', () => {
  const k = new OutputKeeper(4, 6);
  k.push('abcdefghij'); // tête abcd, queue efghij : rien d’omis
  assert.equal(k.toString(), 'abcdefghij');
  assert.equal(k.truncated, false);
  k.push('klmnop'); // queue efghijklmnop, on garde les 6 dernières
  assert.equal(k.start, 'abcd');
  assert.equal(k.end, 'klmnop');
  assert.equal(k.omitted, 6, 'efghij a été omis');
});

test('runCommand : une erreur de cmdlet donne 1, un succès 0, un code natif est rendu tel quel', { timeout: 60_000 }, async () => {
  const failing = process.platform === 'win32' ? 'Get-Item C:/chemin/absent/xyz' : 'false';
  const ok = process.platform === 'win32' ? 'Write-Output ok' : 'true';
  assert.equal((await runCommand(failing, { cwd: os.tmpdir(), timeoutMs: 50_000 })).exit_code, 1);
  assert.equal((await runCommand(ok, { cwd: os.tmpdir(), timeoutMs: 50_000 })).exit_code, 0);
});

test('runCommand : une sortie longue garde le début, la fin et le code de sortie',{ timeout: 60_000 }, async () => {
  const node = process.execPath;
  const code = 'for(let i=0;i<20000;i++)console.log(\'ligne \'+i);console.log(\'RESUME fin\');process.exit(3)';
  const cmd = process.platform === 'win32' ? `& '${node}' -e "${code}"` : `'${node}' -e "${code}"`;
  const r = await runCommand(cmd, { cwd: os.tmpdir(), timeoutMs: 50_000 });
  assert.equal(r.exit_code, 3);
  assert.equal(r.truncated, true);
  assert.match(r.output, /ligne 0\b/, 'le début est là');
  assert.match(r.output, /RESUME fin$/, 'la dernière ligne est là');
  assert.match(r.output, /caractères omis/);
  assert.ok(r.output.length < 16_000, 'la sortie tient dans le budget d’un résultat d’outil');
});
