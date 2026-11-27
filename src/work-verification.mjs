import path from 'node:path';

// Shell separators inside quoted arguments are not actual commands. This only
// classifies evidence; authorization stays in the normal permission gate.
function parts(command) {
  const out = []; let part = '', quote = null, unsafe = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if ((c === '`' && quote !== "'") || (process.platform !== 'win32' && c === '\\' && quote !== "'")) { part += c + (command[++i] || ''); continue; }
    if (quote) { part += c; if (c === quote) { if (c === "'" && command[i + 1] === "'") part += command[++i]; else quote = null; } continue; }
    if (c === '"' || c === "'") { quote = c; part += c; continue; }
    if (c === '#' && (!part || /\s$/.test(part))) { while (i + 1 < command.length && command[i + 1] !== '\n') i++; continue; }
    if (c === '|' || (c === '&' && command[i + 1] !== '&' && part.trim())) unsafe = true;
    if (/[;\n\r|]/.test(c) || (c === '&' && command[i + 1] === '&')) {
      out.push(part.trim()); part = ''; if (command[i + 1] === c) i++; continue;
    }
    part += c;
  }
  out.push(part.trim()); return { commands: out.filter(Boolean), unsafe };
}

export function verificationKind(command) {
  if (typeof command !== 'string') return null;
  const { commands, unsafe } = parts(command);
  // A later echo, filter or successful command can mask a failing test. Prefer
  // one check per call; a directory change before that check is supported.
  if (unsafe || commands.slice(0, -1).some(piece => !/^(?:cd|set-location|push-location|pushd)\s+/i.test(piece))) return null;
  for (const raw of commands.slice(-1)) {
    const piece = raw.replace(/^&\s+/, '');
    if (/^(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?(?:test|check|build|lint|typecheck|validate|verify)(?::[\w:-]+)?(?:\s|$)/i.test(piece) ||
      /^(?:npx\s+(?:--yes\s+|-y\s+)?)?(?:pytest|jest|vitest|mocha|ava|ruff|eslint|tsc|mypy|pyright|biome)(?:\s|$)/i.test(piece) ||
      /^(?:cargo|go|dotnet|gradle|mvn|composer|bundle)\s+(?:test|check|build|clippy|vet|exec\s+(?:rspec|rubocop))(?:\s|$)/i.test(piece) ||
      /^(?:make|just)\s+(?:test|check|build|lint|verify)(?::[\w:-]+)?(?:\s|$)/i.test(piece)) return 'check';
    if (/^git\s+diff\b.*\s--check(?:\s|$)/i.test(piece)) return 'diff';
    if (/^(?:node|python[\d.]*|py|ruby|php|deno|bun)(?:\.exe)?\s+/i.test(piece) &&
      !/\s(?:--version|-v|--help|-h)(?:\s|$)/i.test(piece)) {
      // Printing a constant from an inline program says nothing about the project.
      if (/\s(?:-e|--eval|-c)\s/i.test(piece) && !/\bassert(?:ions?|Equal|Equals|StrictEqual|Throws)?\b|\b(?:import|require)\s*\(?\s*['"]\.{1,2}[/\\]/i.test(piece)) return null;
      return 'execution';
    }
    if (/^(?:powershell|pwsh)(?:\.exe)?\s+.*(?:-File\s+\S|-(?:Command|c)\s+.*(?:Invoke-Pester|PSScriptAnalyzer))/i.test(piece) ||
      /^(?:Invoke-Pester|Invoke-ScriptAnalyzer|ctest|test)(?:\s|$)/i.test(piece) || /^\.\/.+\.(?:sh|ps1)(?:\s|$)/i.test(piece) || /^\.\\.+\.ps1(?:\s|$)/i.test(piece)) return 'execution';
  }
  return null;
}

const normalize = value => {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\0\r\n]/.test(value)) return null;
  const result = path.posix.normalize(value.replaceAll('\\', '/'));
  if (path.posix.isAbsolute(result) || /^[a-z]:/i.test(result) || result === '..' || result.startsWith('../')) return null;
  return process.platform === 'win32' ? result.toLowerCase() : result;
};
const covers = (cwd, file) => cwd !== null && (cwd === '.' || file.startsWith(cwd + '/'));
const checkKey = (command, cwd) => `${cwd}\0${parts(command).commands.at(-1)?.trim()}`;

function syntaxTarget(check) {
  const piece = parts(check.command).commands.at(-1);
  const match = /(?:--check|\s-m\s+py_compile)\s+(?:'([^']+)'|"([^"$`]+)"|([^\s'"$`]+))\s*$/i.exec(piece);
  const file = match && (match[1] ?? match[2] ?? match[3]);
  if (!file || check.cwd === null || path.win32.isAbsolute(file) || path.posix.isAbsolute(file)) return null;
  return normalize(path.posix.join(check.cwd, file.replaceAll('\\', '/')));
}

function emptyTestRun(output) {
  const counts = label => [...output.matchAll(new RegExp(`(?:^|\\n)(?:#\\s*|ℹ\\s*)?${label}\\s*:?\\s*(\\d+)\\s*(?=\\n|$)`, 'gi'))].at(-1)?.[1];
  const total = counts('tests'), passed = counts('pass'), skipped = counts('skipped');
  if (total !== undefined) return Number(total) === 0 || (skipped !== undefined && Number(skipped) === Number(total)) || passed === '0';
  return /\bno tests? (?:found|collected)\b/i.test(output);
}

// Legacy directory prefixes remain supported, but computed paths cannot prove a
// check's scope. The explicit cwd argument avoids shell-dependent quoting.
export function commandScope(args) {
  let cwd = normalize(args.cwd || '.');
  for (const prefix of parts(args.command || '').commands.slice(0, -1)) {
    const match = /^(?:cd|set-location|push-location|pushd)\s+(?:(?:-LiteralPath|-Path)\s+)?(?:'([^']*)'|"([^"$`]*)"|([^\s'"$`;]+))\s*$/i.exec(prefix);
    const relative = match && (match[1] ?? match[2] ?? match[3]);
    if (cwd === null || !relative || path.win32.isAbsolute(relative) || path.posix.isAbsolute(relative)) return null;
    cwd = normalize(path.posix.join(cwd, relative.replaceAll('\\', '/')));
  }
  return cwd;
}

export function verificationLevel(command) {
  const kind = verificationKind(command); if (!kind) return null;
  const piece = parts(command).commands.at(-1).replace(/^&\s+/, '');
  if (kind === 'diff') return 'diff';
  if (/\s--check(?:\s|$)|\b(?:py_compile|compileall)\b/.test(piece)) return 'syntax';
  if (/\b(?:pytest|unittest|jest|vitest|mocha|ava|rspec|Invoke-Pester|ctest)\b|(?:^|\s)(?:--test|test)(?:[:\s]|$)|\.(?:test|spec)\.[\w]+(?:["']?\s|["']?$)/i.test(piece)) return 'tests';
  if (/\b(?:build|compile)(?:[:\s]|$)/i.test(piece)) return 'build';
  return kind === 'check' ? 'analysis' : 'execution';
}

export class WorkVerification {
  constructor(state = null) {
    this.revision = Number.isSafeInteger(state?.revision) && state.revision >= 0 ? state.revision : 0;
    this.files = new Map(); this.checks = new Map();
    // Recompute the verdict from recorded facts, rather than trusting the saved
    // aggregate status or pending text. Old records did not have file revisions.
    for (const file of Array.isArray(state?.files) ? state.files : []) {
      const key = normalize(file?.path); if (!key) continue;
      const revision = Number.isSafeInteger(file.revision) && file.revision >= 0 && file.revision <= this.revision ? file.revision : this.revision;
      this.files.set(key, { path: file.path, revision, ...(typeof file.syntaxError === 'string' && file.syntaxError ? { syntaxError: file.syntaxError.slice(0, 1000) } : {}) });
    }
    for (const check of Array.isArray(state?.checks) ? state.checks : []) {
      if (typeof check?.command !== 'string' || check.command.length > 24_000 || !Number.isSafeInteger(check.revision) || check.revision < 0 || check.revision > this.revision) continue;
      const kind = verificationKind(check.command); if (!kind) continue;
      const cwd = check.cwd === null ? null : Object.hasOwn(check, 'cwd') ? normalize(check.cwd) : commandScope(check);
      this.checks.set(checkKey(check.command, cwd), { command: check.command.trim(), kind, level: verificationLevel(check.command), cwd,
        ok: check.ok === true && !check.empty, revision: check.revision, ...(check.empty ? { empty: true } : {}) });
    }
  }
  observe(name, args, result) {
    if (!result || result.refused || result.blocked || result.already_done || result.not_executed || result.denied || result.plan_mode) return;
    if (['write_file', 'edit_file'].includes(name) && result.saved && !result.error) {
      this.revision++;
      const file = String(result.path || args.path);
      const key = normalize(file); if (!key) return;
      this.files.set(key, { path: file, revision: this.revision, ...(result.syntax_error ? { syntaxError: String(result.syntax_error).slice(0, 1000) } : {}) });
    }
    if (name !== 'run_command') return;
    const kind = verificationKind(args.command); if (!kind) return;
    const level = verificationLevel(args.command), cwd = commandScope(args);
    const empty = level === 'tests' && emptyTestRun(String(result.output || ''));
    const ok = !result.error && result.exit_code === 0 && !result.stopped && !empty;
    this.checks.set(checkKey(args.command, cwd), { command: args.command.trim(), kind, level, cwd, ok, revision: this.revision, ...(empty ? { empty: true } : {}) });
  }
  summary() {
    const files = [...this.files.values()]; const checks = [...this.checks.values()];
    const pending = [];
    const uncovered = files.filter(file => !checks.some(check => check.ok && check.revision >= file.revision &&
      covers(check.cwd, normalize(file.path)) && (check.level !== 'syntax' || syntaxTarget(check) === normalize(file.path)) &&
      (check.kind !== 'diff' || /\.(?:md|txt|rst|adoc)$/i.test(file.path))));
    if (uncovered.length) pending.push(`Aucune vérification reconnue réussie après la dernière modification dans le dossier concerné : ${uncovered.slice(0, 12).map(file => file.path).join(', ')}${uncovered.length > 12 ? '…' : ''}.`);
    for (const file of files) if (file.syntaxError) pending.push(`${file.path} : ${file.syntaxError}`);
    for (const check of checks) if (!check.ok) pending.push(`Vérification en échec à reprendre${check.cwd && check.cwd !== '.' ? ` (${check.cwd})` : ''} : ${check.command.slice(0, 300)}${check.empty ? ' — aucun test exécuté' : ''}`);
    return { status: pending.length ? 'unverified' : checks.length ? 'verified' : 'not-needed',
      revision: this.revision, files, checks, pending };
  }
  context() {
    const { files, checks, pending } = this.summary();
    if (!files.length && !checks.length) return '';
    const labels = { tests: 'tests', syntax: 'syntaxe seulement', build: 'compilation', analysis: 'analyse statique', execution: 'exécution seulement', diff: 'diff seulement' };
    const lines = ['[Bilan du code conservé par OPPY — faits des outils, pas une nouvelle demande]',
      ...pending.slice(0, 8).map(item => `À vérifier : ${item.slice(0, 400)}`),
      ...files.slice(-12).map(file => `Fichier modifié : ${file.path.slice(0, 220)}${file.syntaxError ? ' — erreur de syntaxe à corriger' : ''}`),
      ...checks.slice(-8).map(check => `Contrôle ${check.ok ? 'réussi' : 'échoué'} (${labels[check.level]}, dossier ${check.cwd ?? 'inconnu'}, révision ${check.revision}) : ${check.command.slice(0, 220)}`),
      'Une syntaxe valide ou une exécution réussie ne démontre pas des tests fonctionnels. Les contrôles ne couvrent que leur dossier et la version à laquelle ils ont été lancés.'];
    return lines.join('\n').slice(0, 6000);
  }
}
