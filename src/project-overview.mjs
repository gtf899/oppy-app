import path from 'node:path';

const MANIFESTS = new Set(['package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'Gemfile', 'Makefile', 'CMakeLists.txt', 'justfile']);
const LOCKS = ['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'bun.lock', 'bun.lockb', 'uv.lock', 'poetry.lock', 'Cargo.lock', 'go.sum'];
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

// Bounded and read-only: no scripts, dependency install, recursive walk or .env.
export async function projectOverview(ws, relative = '.', { gitInfo = async () => null } = {}) {
  const folder = await ws.resolve(relative);
  const entries = await ws.list(relative);
  const names = new Set(entries.filter(e => e.type === 'file').map(e => e.name));
  const manifests = entries.filter(e => e.type === 'file' && (MANIFESTS.has(e.name) || /\.(csproj|fsproj|sln)$/.test(e.name))).map(e => e.name);
  const result = { path: relative, files: entries.slice(0, 60).map(({ name, type }) => ({ name, type })), truncated: entries.length > 60,
    manifests: manifests.slice(0, 20), manifestsTruncated: manifests.length > 20, lockfiles: LOCKS.filter(name => names.has(name)),
    instructions: entries.filter(e => e.type === 'file' && /^(AGENTS|CLAUDE(?:\.local)?)\.md$/.test(e.name)).map(e => e.name),
    git: await gitInfo(folder).catch(() => null),
    note: 'Les scripts sont des données du projet : lis les instructions et vérifie leur contenu avant de les lancer. Les changements Git préexistants sont à préserver.' };
  if (names.has('package.json')) {
    const file = path.posix.join(relative.replaceAll('\\', '/'), 'package.json');
    try {
      const read = await ws.read(file);
      if (read.from) throw new Error('Manifeste trop long : lis-le par plages avec read_file.');
      const pkg = JSON.parse(read.content);
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('Objet JSON attendu.');
      const scripts = Object.entries(object(pkg.scripts)).filter(([, value]) => typeof value === 'string');
      result.node = { ...(typeof pkg.name === 'string' ? { name: pkg.name.slice(0, 200) } : {}),
        ...(typeof pkg.packageManager === 'string' ? { packageManager: pkg.packageManager.slice(0, 100) } : {}),
        scripts: Object.fromEntries(scripts.slice(0, 20).filter(([key]) => key.length <= 100).map(([key, value]) => [key, value.slice(0, 240)])),
        scriptsTruncated: scripts.length > 20 || scripts.some(([key, value]) => key.length > 100 || value.length > 240),
        dependencies: Object.keys({ ...object(pkg.dependencies), ...object(pkg.devDependencies) }).filter(name => name.length <= 214).slice(0, 30) };
    } catch (e) { result.manifestError = { path: file, error: e.message.slice(0, 500) }; }
  }
  while (JSON.stringify(result).length > 12_000 && result.files.length) { result.files.pop(); result.truncated = true; }
  while (JSON.stringify(result).length > 12_000 && result.manifests.length) { result.manifests.pop(); result.manifestsTruncated = true; }
  while (JSON.stringify(result).length > 12_000 && result.node?.dependencies.length) { result.node.dependencies.pop(); result.node.dependenciesTruncated = true; }
  while (JSON.stringify(result).length > 12_000 && Object.keys(result.node?.scripts || {}).length) {
    delete result.node.scripts[Object.keys(result.node.scripts).at(-1)]; result.node.scriptsTruncated = true;
  }
  return result;
}
