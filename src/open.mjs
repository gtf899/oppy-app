// Open a folder or file in the system's default application (no shell).
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const SPAWN_WAIT_MS = 1500;

// Looks for an executable on PATH (used to detect VS Code).
function defaultWhich(name, env, platform) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const names = platform === 'win32' ? [`${name}.cmd`, `${name}.exe`, name] : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

function pathOf(target) {
  const value = typeof target === 'string' ? target : target?.path;
  if (typeof value !== 'string' || value === '') {
    throw new Error('Chemin manquant.');
  }
  // A leading dash would be read as an option by the opener (code, xdg-open...).
  if (value.startsWith('-')) throw new Error('Chemin invalide : il ne doit pas commencer par un tiret.');
  return value;
}

// Builds the command to run, without running it.
export function openCommand(kind, target, { platform = process.platform, env = process.env, which } = {}) {
  const finder = which ?? ((name) => defaultWhich(name, env, platform));

  if (kind === 'folder') {
    const dir = pathOf(target);
    if (platform === 'win32') return { file: 'explorer.exe', args: [dir] };
    if (platform === 'darwin') return { file: 'open', args: [dir] };
    return { file: 'xdg-open', args: [dir] };
  }

  if (kind === 'file') {
    const filePath = pathOf(target);
    const line = typeof target === 'object' ? target.line : undefined;
    if (finder('code')) {
      return { file: 'code', args: line ? ['--goto', `${filePath}:${line}`] : [filePath] };
    }
    if (platform === 'win32') return { file: 'notepad.exe', args: [filePath] };
    if (platform === 'darwin') return { file: 'open', args: ['-t', filePath] };
    return { file: 'xdg-open', args: [filePath] };
  }

  if (kind === 'reveal') {
    const filePath = pathOf(target);
    if (platform === 'win32') return { file: 'explorer.exe', args: [`/select,${filePath}`] };
    if (platform === 'darwin') return { file: 'open', args: ['-R', filePath] };
    return { file: 'xdg-open', args: [path.dirname(filePath)] };
  }

  throw new Error(`Type d'ouverture inconnu : ${kind}`);
}

// Launches the command detached and reports whether it started.
export async function openPath(kind, target, { spawnImpl = nodeSpawn, ...options } = {}) {
  const first = await launch(openCommand(kind, target, options), spawnImpl);
  // Under Windows `code` is a .cmd script that spawn cannot start without a shell (ENOENT): fall back to the system opener.
  if (!first.ok && first.file === 'code') return launch(openCommand(kind, target, { ...options, which: () => null }), spawnImpl);
  return first;
}

function launch({ file, args }, spawnImpl) {

  let child;
  try {
    child = spawnImpl(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
  } catch (error) {
    return Promise.resolve({ ok: false, error, file });
  }
  if (typeof child?.unref === 'function') child.unref();
  if (typeof child?.once !== 'function') return Promise.resolve({ ok: true, file, args });

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: true, file, args }), SPAWN_WAIT_MS);
    child.once('spawn', () => {
      clearTimeout(timer);
      resolve({ ok: true, file, args });
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error, file });
    });
  });
}
