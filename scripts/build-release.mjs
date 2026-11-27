// Explicit release contents: never copy a working tree, personal profile or history wholesale.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FILES = ['package.json', 'server.mjs', 'README.md', 'README.en.md', 'PRODUCT.md', 'CHANGELOG.md', 'VERIFICATION.md',
  'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'SECURITY.md', 'CONTRIBUTING.md', '.gitignore', '.gitattributes',
  'oppy.config.example.json', 'Lancer-OPPY.cmd', 'Lancer-OPPY.ps1', 'Lancer-OPPY.sh', 'Arreter-OPPY.ps1', 'Installer-OPPY.cmd', 'Installer-OPPY.ps1', 'docs/vitrine.png',
  'tests/bench/scenarios.mjs', 'tests/bench/options.mjs', 'tests/bench/run.mjs', 'tests/bench/opencode.mjs',
  'tests/bench/opencode.bench.json', 'tests/bench/latency.mjs', 'tests/bench/README.md',
  'tests/bench/gratuit.mjs', 'tests/bench/claude-code.mjs', 'tests/bench/comparer.mjs', 'tests/bench/banc-gratuit.mjs',
  'skills-integres/developpeur-expert/SKILL.md', 'skills-integres/film-animation/SKILL.md', 'skills-integres/jeu-web/SKILL.md'];
const TREES = { src: /\.mjs$/, public: /\.(js|css|html|svg|png|ico|webmanifest|ttf|txt)$/,
  scripts: /\.(mjs|ps1)$/, addons: /\.(json|mjs|md)$/, '.github': /\.(yml|md)$/, tests: /\.test\.mjs$/,
  'tests/fixtures': /\.mjs$/, 'tests/e2e-ui': /\.mjs$/ };
// Kept in the repository, left out of a release: the follow page of the people and agents building OPPY, and the
// icon of the old name (still used by shortcuts made before the rename).
const PRIVATE = /^public\/(suivi\.|noeud\.ico$)/;
const DOCS = ['configuration', 'choisir-modele', 'securite', 'depannage', 'guide-utilisation', 'migration-claude-code',
  'extensions', 'modules', 'api', 'distribution', 'publication', 'v1-release',
  'ameliorations-harness-2026-10-16', 'ux-quotidien-2026-10-19', 'audit-harness-v1-2026-10-30', 'agent-code-2026-11-06'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function walk(root, dir, pattern, recursive = true) {
  const names = [];
  for (const e of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
    const name = `${dir}/${e.name}`;
    if (e.isSymbolicLink()) throw new Error(`Lien interdit dans une livraison : ${name}`);
    if (e.isDirectory() && recursive) names.push(...await walk(root, name, pattern));
    else if (e.isFile() && pattern.test(e.name)) names.push(name);
  }
  return names;
}

// ZIP stored entries, standard CRC32, fixed timestamps: same inputs produce identical bytes.
const crcTable = Array.from({ length: 256 }, (_, i) => { for (let j = 0; j < 8; j++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0); return i >>> 0; });
const crc32 = bytes => { let c = 0xffffffff; for (const b of bytes) c = (c >>> 8) ^ crcTable[(c ^ b) & 255]; return (c ^ 0xffffffff) >>> 0; };
export function zip(entries) {
  const local = [], central = []; let offset = 0;
  for (const [name, bytes] of entries) {
    const n = Buffer.from(name); const crc = crc32(bytes);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(33, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(bytes.length, 18); h.writeUInt32LE(bytes.length, 22); h.writeUInt16LE(n.length, 26);
    local.push(h, n, bytes);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(33, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(bytes.length, 20); c.writeUInt32LE(bytes.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n); offset += h.length + n.length + bytes.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export async function buildRelease({ root = ROOT, out = path.join(ROOT, 'dist') } = {}) {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version)) throw new Error('Version invalide.');
  const name = `oppy-${pkg.version}`;
  const files = [...FILES, ...DOCS.map(n => `docs/${n}.md`)];
  for (const [dir, pattern] of Object.entries(TREES)) files.push(...(await walk(root, dir, pattern, dir !== 'tests')).filter(f => !PRIVATE.test(f)));
  const entries = [];
  for (const f of [...new Set(files)].sort()) {
    // No symlink in any ancestor, even for individually selected documents.
    let target = root;
    for (const part of f.split('/')) { target = path.join(target, part); if ((await fs.lstat(target)).isSymbolicLink()) throw new Error(`Lien interdit : ${f}`); }
    entries.push([f, await fs.readFile(target)]);
  }
  const manifest = { version: pkg.version, platform: 'source', platforms: ['win32', 'linux', 'darwin'], node: pkg.engines.node, license: pkg.license,
    files: Object.fromEntries(entries.map(([f, b]) => [f, { bytes: b.length, sha256: hash(b) }])) };
  entries.push(['release-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')]);
  await fs.mkdir(out, { recursive: true });
  const stage = await fs.mkdtemp(path.join(out, 'source-'));
  const sourceDir = path.join(stage, name);
  for (const [f, bytes] of entries) { const dest = path.join(sourceDir, f); await fs.mkdir(path.dirname(dest), { recursive: true }); await fs.writeFile(dest, bytes); }
  const archive = path.join(out, `${name}.zip`);
  const bytes = zip(entries.map(([f, b]) => [`${name}/${f}`, b]));
  await fs.writeFile(archive, bytes);
  await fs.writeFile(`${archive}.sha256`, `${hash(bytes)}  ${path.basename(archive)}\n`);
  return { version: pkg.version, archive, sourceDir, files: entries.length, sha256: hash(bytes) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(await buildRelease(), null, 2));
