import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// A quick syntax check of a file the assistant has just written. The result goes back with the write itself, so a broken
// script is seen at once instead of after an approved run_command, a failure and a guess. Unknown types and missing tools
// are simply not checked (null): this is a help, never a gate.
const windows = process.platform === 'win32';
const PS_PARSE = '$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($env:ATELIER_CHECK_FILE,[ref]$null,[ref]$e);' +
  '$e|Select-Object -First 5|ForEach-Object{"ligne $($_.Extent.StartLineNumber), colonne $($_.Extent.StartColumnNumber) : $($_.Message)"}';
const PY_PARSE = 'import ast,sys;ast.parse(open(sys.argv[1],encoding="utf-8-sig").read(),sys.argv[1])';

const run = (file, args, env = {}) => new Promise(resolve => execFile(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 1 << 20, env: { ...process.env, ...env } },
  (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })));
const first = (text, n = 600) => String(text).replace(/\r/g, '').trim().split('\n').filter(Boolean).slice(0, 6).join('\n').slice(0, n);

/** `{ ok: true, kind }`, `{ ok: false, kind, errors }`, or null when this kind of file is not checked here. */
export async function checkSyntax(file, { name = file } = {}) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (!ext) return null;
  if (ext === 'json') {
    try { JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); return { ok: true, kind: 'JSON' }; }
    catch (e) { return { ok: false, kind: 'JSON', errors: String(e.message).slice(0, 300) }; }
  }
  if (['ps1', 'psm1', 'psd1'].includes(ext) && windows) {
    const r = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_PARSE], { ATELIER_CHECK_FILE: file });
    if (r.error && !r.stdout.trim()) return null;
    return r.stdout.trim() ? { ok: false, kind: 'PowerShell', errors: first(r.stdout) } : { ok: true, kind: 'PowerShell' };
  }
  if (['js', 'mjs', 'cjs'].includes(ext)) {
    const r = await run(process.execPath, ['--check', file]);
    if (!r.error) return { ok: true, kind: 'JavaScript' };
    return r.stderr.trim() ? { ok: false, kind: 'JavaScript', errors: first(r.stderr) } : null;
  }
  if (ext === 'html' || ext === 'htm') return checkHtmlScripts(file, name);
  if (ext === 'py') {
    for (const exe of windows ? ['python', 'py'] : ['python3', 'python']) {
      const r = await run(exe, ['-I', '-c', PY_PARSE, file]);
      if (!r.error) return { ok: true, kind: 'Python' };
      if (r.error.code === 'ENOENT') continue;
      return r.stderr.trim() ? { ok: false, kind: 'Python', errors: first(r.stderr.split('\n').slice(-4).join('\n')) } : null;
    }
  }
  return null;
}

// The inline scripts of a page (games, small apps are one .html): each block goes through node --check, padded with empty
// lines so the line numbers in the message are those of the HTML file.
const SCRIPT_TYPES = ['', 'module', 'text/javascript', 'application/javascript'];
async function checkHtmlScripts(file, name) {
  const html = await fs.readFile(file, 'utf8');
  const blocks = []; const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const type = (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] || '').toLowerCase();
    if (/\bsrc\s*=/i.test(attrs) || !SCRIPT_TYPES.includes(type) || !m[2].trim()) continue;
    const start = html.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length;
    blocks.push({ code: m[2], start, module: type === 'module' });
  }
  if (!blocks.length) return null;
  const kind = 'JavaScript de la page';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-html-'));
  try {
    for (const [i, b] of blocks.entries()) {
      const temp = path.join(dir, `script${i + 1}.${b.module ? 'mjs' : 'cjs'}`);
      await fs.writeFile(temp, '\n'.repeat(b.start - 1) + b.code);
      const r = await run(process.execPath, ['--check', temp]);
      if (!r.error) continue;
      const said = r.stderr.split(temp).join(name).split('\n').filter(l => !/^\s+at /.test(l)).join('\n');
      return said.trim() ? { ok: false, kind, errors: first(said) } : null;
    }
    return { ok: true, kind };
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
