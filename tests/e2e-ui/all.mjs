// Every browser check in one verdict: the journeys, the interface audit (overflow, contrast, touch targets on
// every settings section and four screen sizes) and the theme contrast. Exit code 1 if one of them fails.
// Usage: node tests/e2e-ui/all.mjs   (Chrome or Edge required; synthetic data, no model, no production service)
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = ['new-user', 'journeys', 'thread-journeys', 'settings-journeys', 'settings-v1', 'language-journeys', 'menu-journeys', 'question-journeys', 'scroll-journeys', 'audit', 'contrast'];
const run = name => new Promise(resolve => {
  const started = Date.now(); let output = '';
  const child = spawn(process.execPath, [path.join(here, `${name}.mjs`)], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
  child.on('close', code => resolve({ name, ok: code === 0, seconds: Math.round((Date.now() - started) / 1000), output }));
});
let failed = 0;
for (const name of CHECKS) {
  const r = await run(name);
  console.log(`${r.ok ? 'OK' : 'KO'}  ${name} (${r.seconds} s)`);
  if (!r.ok) { failed++; console.log(r.output.trim().split('\n').slice(-25).join('\n')); }
}
console.log(failed ? `${failed} vérification(s) en échec.` : 'Toutes les vérifications du navigateur sont vertes.');
process.exitCode = failed ? 1 : 0;
