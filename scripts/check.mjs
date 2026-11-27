import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let count = 0;
async function check(dir) {
  for (const entry of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Lien inattendu : ${name}`);
    if (entry.isDirectory()) await check(name);
    else if (/\.(mjs|js)$/.test(name)) {
      const result = spawnSync(process.execPath, ['--check', path.join(root, name)], { encoding: 'utf8', timeout: 15000 });
      if (result.status !== 0) throw new Error(result.stderr || result.error?.message || name);
      count++;
    }
  }
}
for (const dir of ['src', 'public', 'scripts']) await check(dir);
const server = spawnSync(process.execPath, ['--check', path.join(root, 'server.mjs')], { encoding: 'utf8' });
if (server.status !== 0) throw new Error(server.stderr);
console.log(`Syntaxe vérifiée : ${count + 1} fichiers.`);
