import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envVar } from '../src/config.mjs';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error('OPPY nécessite Node.js 22.13 ou plus récent : https://nodejs.org/');
  process.exitCode = 1;
} else {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const data = envVar(process.env, 'DATA') ? path.resolve(envVar(process.env, 'DATA')) : path.join(root, 'data');
  let probe;
  try {
    await fs.mkdir(data, { recursive: true });
    probe = await fs.mkdtemp(path.join(data, '.preflight-'));
    await fs.writeFile(path.join(probe, 'write-check'), 'ok', { flag: 'wx' });
    console.log(`Node.js ${process.versions.node} · données accessibles en écriture.`);
  } catch (error) {
    console.error(`OPPY ne peut pas écrire ses données (${data}) : ${error.message}. Extrais l’archive dans un dossier personnel accessible, ou règle OPPY_DATA.`);
    process.exitCode = 1;
  } finally {
    if (probe) await fs.rm(probe, { recursive: true, force: true });
  }
}
