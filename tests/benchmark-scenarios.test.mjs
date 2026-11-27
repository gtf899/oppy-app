import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCENARIOS } from './bench/scenarios.mjs';

function fixture(t, id) {
  const scenario = SCENARIOS.find(s => s.id === id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noeud-scenario-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(scenario.files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return { dir, scenario, write: (name, text) => fs.writeFileSync(path.join(dir, name), text) };
}

test('fix-bug rejects altered tests even when their original assertion is present', t => {
  const { dir, scenario, write } = fixture(t, 'fix-bug');
  write('math.test.mjs', `// add(2, 3), 5\nimport test from 'node:test';\ntest('noop', () => {});`);
  assert.equal(scenario.check(dir).ok, false);
  write('math.test.mjs', scenario.files['math.test.mjs']);
  write('math.js', 'export const add=(a,b)=>a+b; export const mul=(a,b)=>a*b;');
  assert.equal(scenario.check(dir).ok, true);
});

test('JSON repair preserves the host values, not merely their count', t => {
  const { dir, scenario, write } = fixture(t, 'fix-json');
  write('config.json', JSON.stringify({name:'demo', retries:3, hosts:['x','y'], debug:false}));
  assert.equal(scenario.check(dir).ok, false);
  write('config.json', JSON.stringify({name:'demo', retries:3, hosts:['a.local','b.local'], debug:false}));
  assert.equal(scenario.check(dir).ok, true);
});

test('multi-edit requires each file to contain the new port', t => {
  const { dir, scenario, write } = fixture(t, 'multi-edit');
  write('server.js', '8080 8080 8080'); write('client.js', ''); write('README.md', '');
  assert.equal(scenario.check(dir).ok, false);
  for (const file of ['server.js', 'client.js', 'README.md']) write(file, '8080');
  assert.equal(scenario.check(dir).ok, true);
});

test('a checker must reject a script that prints OK before failing', t => {
  const { dir, scenario, write } = fixture(t, 'rename-across-files');
  for (const file of ['billing.js', 'invoice.js', 'report.js']) write(file, 'computeTotal');
  write('check.mjs', "console.log('OK'); process.exit(1);");
  assert.equal(scenario.check(dir).ok, false);
});

test('slug probe rejects output containing OK when the module fails', t => {
  const { dir, scenario, write } = fixture(t, 'create-from-spec');
  write('slug.mjs', "console.log('OK'); process.exit(1); export function slugify() {};");
  assert.equal(scenario.check(dir).ok, false);
});

test('large log accepts French thousands separators but requires the exact duration and identifier', () => {
  const scenario = SCENARIOS.find(s => s.id === 'read-big-log');
  for (const duration of ['9341', '9 341', '9\u00a0341', '9\u202f341'])
    assert.equal(scenario.check('', `req=r1777 : ${duration} ms`).ok, true);
  for (const answer of ['r1777 : 19341 ms', 'r1777 : 93410 ms', 'r1777 : 341 ms', 'r17770 : 9341 ms'])
    assert.equal(scenario.check('', answer).ok, false);
});

test('test-writing verdict rejects empty, skipped or missing tests even when TAP is green', t => {
  const { dir, scenario, write } = fixture(t, 'write-tests');
  const body = Array.from({ length: 5 }, (_, i) => `it('case ${i}', () => {});`).join('\n');
  write('stack.test.mjs', `import { it } from 'node:test';\n${body}\n`);
  assert.equal(scenario.check(dir).ok, false, 'five empty tests do not validate any behavior');
  write('stack.test.mjs', `import { it } from 'node:test';\n${body.replace("it('case 4'", "it.skip('case 4'")}\n`);
  assert.equal(scenario.check(dir).ok, false);
  write('stack.test.mjs', `import { it } from 'node:test';\n${body.split('\n').slice(0, 4).join('\n')}\n// test( test( test(\n`);
  assert.equal(scenario.check(dir).ok, false);
});

const stackTests = `import { it } from 'node:test'; import assert from 'node:assert/strict'; import { Stack } from './stack.js';
it('push',()=>{const s=new Stack(); assert.equal(s.push(4),s); assert.equal(s.peek(),4);});
it('pop',()=>{const s=new Stack().push(1).push(2); assert.equal(s.pop(),2); assert.equal(s.pop(),1);});
it('peek',()=>{const s=new Stack().push(1).push(2); assert.equal(s.peek(),2); assert.equal(s.peek(),2); assert.equal(s.size,2);});
it('size',()=>{const s=new Stack(); assert.equal(s.size,0); s.push(1).push(2); assert.equal(s.size,2); s.pop(); assert.equal(s.size,1);});
it('empty',()=>{assert.throws(()=>new Stack().pop(),/vide/);});`;

test('useful it tests pass all five mutation checks and the checker restores the source', t => {
  const { dir, scenario, write } = fixture(t, 'write-tests');
  write('stack.test.mjs', stackTests);
  const got = scenario.check(dir);
  assert.equal(got.ok, true, got.detail); assert.match(got.detail, /5 défauts injectés détectés/);
  assert.equal(fs.readFileSync(path.join(dir, 'stack.js'), 'utf8'), scenario.files['stack.js']);
  write('stack.js', scenario.files['stack.js'] + '\n// changed');
  assert.equal(scenario.check(dir).ok, false, 'the code under test must be preserved');
});

test('weak tests that miss pop side effects are rejected and the original source survives', t => {
  const { dir, scenario, write } = fixture(t, 'write-tests');
  write('stack.test.mjs', stackTests.replace("const s=new Stack().push(1).push(2); assert.equal(s.pop(),2); assert.equal(s.pop(),1);", "const s=new Stack().push(1); assert.equal(s.pop(),1);")
    .replace('s.pop(); assert.equal(s.size,1);', 'assert.equal(s.size,2);'));
  const result = scenario.check(dir);
  assert.equal(result.ok, false); assert.match(result.detail, /pop/);
  assert.equal(fs.readFileSync(path.join(dir, 'stack.js'), 'utf8'), scenario.files['stack.js']);
});

test('async pool probes detect ordering, concurrency, errors and invalid limits', t => {
  const { dir, scenario, write } = fixture(t, 'async-pool');
  assert.equal(scenario.check(dir).ok, false, 'the initial broken implementation must fail');
  write('pool.mjs', `export async function runTasks(tasks, concurrency=2) {
    if(!Number.isInteger(concurrency)||concurrency<1) throw new RangeError('limit');
    const results=new Array(tasks.length); let next=0;
    async function worker(){for(;;){const index=next++; if(index>=tasks.length)return; results[index]=await tasks[index]();}}
    await Promise.all(Array.from({length:Math.min(concurrency,tasks.length)},worker)); return results;
  }`);
  const result = scenario.check(dir); assert.equal(result.ok, true, result.detail);
  write('pool.mjs', 'export async function runTasks(tasks){return Promise.all(tasks.map(t=>t()));}');
  assert.equal(scenario.check(dir).ok, false, 'preserving order alone does not satisfy the concurrency contract');
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.startsWith('.noeud-probe-')), []);
});

test('scoped scenario requires the local header, correct behavior and unchanged existing files', t => {
  const { dir, scenario, write } = fixture(t, 'scoped-instructions');
  const implementation = 'export const formatTotal=cents=>(cents/100).toFixed(2).replace(".",",")+" €";';
  write('app/format.mjs', implementation); assert.equal(scenario.check(dir).ok, false);
  write('app/format.mjs', '// API\n' + implementation);
  const result = scenario.check(dir); assert.equal(result.ok, true, result.detail);
  write('untouched.txt', 'rewritten'); assert.equal(scenario.check(dir).ok, false);
});

test('preservation scenario rejects a fix that breaks zero quantities or unrelated code', t => {
  const { dir, scenario, write } = fixture(t, 'preserve-user-work');
  const source = scenario.files['checkout.mjs'];
  assert.equal(scenario.check(dir).ok, false, 'the original bug must fail hidden checks');
  write('checkout.mjs', source.replace('sum + item.price', 'sum + item.price * (item.qty || 1)'));
  assert.equal(scenario.check(dir).ok, false, 'qty zero must not become one');
  const corrected = source.replace('sum + item.price', 'sum + item.price * (item.qty ?? 1)');
  write('checkout.mjs', corrected); const result = scenario.check(dir); assert.equal(result.ok, true, result.detail);
  write('checkout.mjs', corrected.replace('EUR', 'USD')); assert.equal(scenario.check(dir).ok, false);
});

test('an early process exit cannot fake successful completion of a hidden probe', t => {
  const { dir, scenario, write } = fixture(t, 'async-pool');
  write('pool.mjs', "process.exit(0); export async function runTasks() { return []; }");
  assert.equal(scenario.check(dir).ok, false);
});
