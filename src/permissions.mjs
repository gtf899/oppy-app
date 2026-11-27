/**
 * Shell command permissions: deny list, allow patterns, allow suggestions.
 *
 * Public API
 *   DEFAULT_DENY                      glob patterns that are always refused
 *   globMatch(pattern, text)          '*' = any sequence, case-insensitive, linear time
 *   normalize(command)                trim, collapse spaces, drop a leading "cd x &&"
 *   matchesAny(command, patterns)     does any pattern match the command or one of its parts
 *   checkCommand(command, {allow, deny}) -> { decision: 'allow'|'ask'|'deny', reason, rule }
 *   suggestPattern(command)           allow pattern to offer to the user, or null
 *   commandUnits(command)             (added) the commands really executed, after unwrapping
 *
 * The deny check is a safety net, not a sandbox: it unwraps quotes, escapes, env prefixes,
 * wrappers (sudo, cmd /c, powershell -Command / -EncodedCommand, bash -c, iex, ...), full paths,
 * aliases and substitutions, and also looks at every sub-command. Constructs it cannot read
 * (computed command names, string concatenation) are never auto-allowed.
 */
import path from 'node:path';

// Commands that are always refused, whatever the user allowed.
export const DEFAULT_DENY = [
  'rm -rf /*',
  'rm -rf ~*',
  'rm -rf .',
  'format *',
  'del /s /q c:*',
  'git push --force*',
  'git push -f*',
  'git reset --hard origin*',
  'Remove-Item -Recurse -Force C:*',
  'shutdown*',
  'mkfs*',
  'dd if=*of=/dev/*',
  'dd *of=\\\\.\\*',
  'poweroff*',
  'reboot*',
  'Stop-Computer*',
  'Restart-Computer*',
  'Format-Volume*',
  'Clear-Disk*',
  'diskpart*',
  'wipefs*',
];

// ---------------------------------------------------------------- text helpers

const ZERO_WIDTH = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u0000]/g;

// Fold look-alike characters and drop invisible ones, so "ｒｍ" or "r\u200Bm" cannot hide a word.
function clean(text) {
  return String(text ?? '').normalize('NFKC').replace(ZERO_WIDTH, '');
}

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

// Full-string glob match: '*' is any sequence (possibly empty), case-insensitive. Linear-time.
export function globMatch(pattern, text) {
  if (typeof pattern !== 'string' || typeof text !== 'string') return false;
  const p = pattern.toLowerCase();
  const t = text.toLowerCase();
  let pi = 0;
  let ti = 0;
  let star = -1;
  let mark = 0;
  while (ti < t.length) {
    if (pi < p.length && p[pi] === '*') {
      star = pi++;
      mark = ti;
    } else if (pi < p.length && p[pi] === t[ti]) {
      pi++;
      ti++;
    } else if (star !== -1) {
      pi = star + 1;
      ti = ++mark;
    } else {
      return false;
    }
  }
  while (p[pi] === '*') pi++;
  return pi === p.length;
}

// Trim, collapse spaces, and drop a leading "cd <path> && " or "cd <path>; ".
export function normalize(command) {
  if (typeof command !== 'string') return '';
  const text = command.replace(/\s+/g, ' ').trim();
  return text.replace(/^cd\s+[^&;]+?\s*(?:&&|;)\s*/i, '').trim();
}

// ---------------------------------------------------------------- splitting and words

// Separators: newline, ;, & (also &&), | (also ||). Deep mode adds grouping characters.
const SPLIT_SHALLOW = /[\r\n;&|]+/;
const SPLIT_DEEP = /[\r\n;&|(){}]+/;

// Redirections that do nothing risky: 2>&1, >nul, >/dev/null, >$null.
function stripHarmless(text) {
  return text
    .replace(/\d*>>?&\d+/g, ' ')
    .replace(/\d*>>?\s*(?:\/dev\/null|\$null|nul)(?![\w.\/\\-])/gi, ' ');
}

// Words of one segment with quotes and PowerShell escapes removed. Never throws.
function tokenize(segment) {
  const words = [];
  let cur = '';
  let has = false;
  let quote = null;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (quote === '"' && c === '`' && i + 1 < segment.length) {
        cur += segment[++i];
      } else {
        cur += c;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '`' && i + 1 < segment.length) {
      cur += segment[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) words.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) words.push(cur);
  return words;
}

// Same text with quoted regions blanked, under PowerShell or bash rules; null when a quote is left open.
function blankQuoted(text, mode) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (mode === 'bash' && quote === '"' && c === '\\') {
        i++;
        out += '  ';
        continue;
      }
      if (mode === 'ps' && quote === '"' && c === '`') {
        i++;
        out += '  ';
        continue;
      }
      if (c === quote) quote = null;
      out += ' ';
      continue;
    }
    if (mode === 'bash' && c === '\\') {
      i++;
      out += '  ';
      continue;
    }
    if (mode === 'ps' && c === '`') {
      i++;
      out += '  ';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      out += ' ';
      continue;
    }
    out += c;
  }
  return quote ? null : out;
}

// ---------------------------------------------------------------- command units

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish']);
const POWERSHELLS = new Set(['powershell', 'pwsh', 'powershell_ise']);
const EVALS = new Set(['iex', 'invoke-expression', 'eval']);
const STARTERS = new Set(['start-process', 'saps']);
const NAVIGATION = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl']);
const PASS = new Set(['sudo', 'doas', 'env', 'command', 'builtin', 'exec', 'nohup', 'time', 'call',
  'setsid', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs', 'start', 'runas']);
const VALUED = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-c', '-d', '-r', '-t', '-u', '--user', '--group']),
  doas: new Set(['-u', '-c']),
  env: new Set(['-u', '-c', '-s']),
  nice: new Set(['-n']),
  ionice: new Set(['-c', '-n']),
  stdbuf: new Set(['-i', '-o', '-e']),
  xargs: new Set(['-n', '-i', '-p', '-d', '-a', '-s', '-e', '-l']),
};
const DELETE_GROUP = ['rm', 'del', 'erase', 'ri', 'remove-item', 'rd', 'rmdir'];
const RECURSIVE_TOOLS = new Set([...DELETE_GROUP, 'chmod', 'chown', 'chgrp']);
const POWEROFF = new Set(['shutdown', 'poweroff', 'reboot', 'stop-computer', 'restart-computer',
  'format-volume', 'clear-disk', 'diskpart', 'wipefs']);

// Executable name: last path segment, lower case, without a launcher extension.
function resolveName(word) {
  const base = word.split(/[\\/]/).pop().toLowerCase();
  return base.replace(/\.(exe|cmd|bat|com|ps1|sh)$/, '');
}

// A word can spell the command name in several ways (r\m, r^m); try each.
function nameCandidates(word) {
  const variants = new Set([word, word.replace(/\^/g, ''), word.replace(/\\(?=[A-Za-z])/g, '')]);
  return [...variants].map(resolveName).filter(Boolean);
}

const isDynamic = (word) => /^[$%]|[$]\{?\w|%\w+%/.test(word);

function decodeEncoded(value) {
  try {
    const buffer = Buffer.from(value, 'base64');
    return buffer.length ? buffer.toString('utf16le') : '';
  } catch {
    return '';
  }
}

// Words of a git command line without the global options (-C path, -c key=value, ...).
function gitArgs(args) {
  const out = [];
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    i += a === '-C' || a === '-c' || a === '--exec-path' ? 2 : 1;
  }
  out.push(...args.slice(i));
  return out;
}

// Drop leading options of a wrapper command (and the values of the valued ones).
function skipOptions(name, args) {
  const valued = VALUED[name] ?? new Set();
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    const low = a.toLowerCase();
    if (name === 'env' && /^[A-Za-z_]\w*=/.test(a)) { i++; continue; }
    if ((name === 'nice' || name === 'timeout') && /^[\d.]+[smhd]?$/.test(a)) { i++; continue; }
    if (name === 'start' && /^\/[a-z]+$/i.test(a)) { i++; continue; }
    if (name === 'start' && a === '') { i++; continue; }
    if (name === 'runas' && /^\/[a-z]+(:.*)?$/i.test(a)) { i++; continue; }
    if (a === '--') { i++; break; }
    if (!a.startsWith('-') || a === '-') break;
    i += valued.has(low) ? 2 : 1;
  }
  return args.slice(i);
}

// The commands a command line really runs: [{ name, args, text, raw, dynamic }].
function expand(text, depth = 0, units = []) {
  if (depth > 5 || units.length > 300) return units;
  const source = clean(text);
  for (const inner of substitutions(source)) expand(inner, depth + 1, units);
  for (const segment of source.split(SPLIT_DEEP)) {
    const raw = collapse(segment);
    if (raw) unitsFromWords(tokenize(segment), raw, depth, units);
  }
  return units;
}

// Contents of $( ), backticks, <( ), >( ) and @( ), so they can be checked as commands too.
function substitutions(text) {
  const found = [];
  for (let i = 0; i < text.length && found.length < 50; i++) {
    const open = text[i + 1] === '(' && '$<>@'.includes(text[i]);
    if (open) {
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === '(') depth++;
        else if (text[j] === ')' && --depth === 0) break;
      }
      found.push(text.slice(i + 2, j));
    }
  }
  const ticks = text.split('`');
  for (let k = 1; k < ticks.length; k += 2) found.push(ticks[k]);
  return found;
}

function unitsFromWords(allWords, raw, depth, units) {
  const words = [...allWords];
  while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
  if (!words.length) return;
  const dynamic = isDynamic(words[0]);
  for (const name of dynamic ? [''] : nameCandidates(words[0])) {
    let args = words.slice(1);
    if (PASS.has(name)) {
      const rest = skipOptions(name, args);
      if (rest.length) unitsFromWords(rest, raw, depth + 1, units);
      continue;
    }
    if (SHELLS.has(name)) {
      const i = args.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a));
      if (i >= 0 && args[i + 1] !== undefined) expand(args[i + 1], depth + 1, units);
    } else if (name === 'cmd') {
      const i = args.findIndex((a) => /^\/[ckr]$/i.test(a));
      if (i >= 0) expand(args.slice(i + 1).join(' '), depth + 1, units);
    } else if (POWERSHELLS.has(name)) {
      for (let i = 0; i < args.length; i++) {
        const low = args[i].toLowerCase();
        if (/^-c(o(m(m(a(n(d)?)?)?)?)?)?$/.test(low)) {
          expand(args.slice(i + 1).join(' '), depth + 1, units);
          break;
        }
        if (/^-e(c|nc|ncodedcommand)?$/.test(low) || /^-enco/.test(low)) {
          if (args[i + 1] !== undefined) expand(decodeEncoded(args[i + 1]), depth + 1, units);
          break;
        }
      }
    } else if (name === 'wsl') {
      const rest = args.filter((a, i) => !['-e', '--exec', '--', '-d', '--distribution', '-u', '--user'].includes(a.toLowerCase())
        && !['-d', '--distribution', '-u', '--user'].includes((args[i - 1] ?? '').toLowerCase()));
      if (rest.length) unitsFromWords(rest, raw, depth + 1, units);
    } else if (EVALS.has(name)) {
      expand(args.filter((a) => !/^-c(ommand)?$/i.test(a)).join(' '), depth + 1, units);
    } else if (STARTERS.has(name)) {
      const rest = args.filter((a) => !/^-[A-Za-z]+$/.test(a));
      if (rest.length) expand(rest.join(' '), depth + 1, units);
    } else if (name === 'find') {
      const i = args.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
      if (i >= 0) unitsFromWords(args.slice(i + 1), raw, depth + 1, units);
    }
    if (name === 'git') args = gitArgs(args);
    units.push({ name, args, text: [name, ...args].join(' ').trim(), raw, dynamic });
  }
}

// ---------------------------------------------------------------- deny logic

const HOME_START = /^(~|\$home|\$\{home\}|\$env:(userprofile|home|homepath|homedrive|systemdrive|windir|systemroot|programfiles|appdata|localappdata)|%(userprofile|homepath|homedrive|systemdrive|windir|systemroot|programfiles|appdata|localappdata)%)/;
const SYSTEM_DIRS = new Set(['bin', 'boot', 'dev', 'etc', 'home', 'lib', 'lib64', 'opt', 'proc', 'root', 'sbin',
  'srv', 'sys', 'usr', 'var', 'users', 'windows', 'system', 'library', 'applications']);

// What a delete target stands for: 'root', 'home', 'dot', 'drive' or null.
function targetKind(target) {
  const t = clean(target).trim().toLowerCase();
  if (!t) return null;
  if (HOME_START.test(t)) return 'home';
  const flat = path.posix.normalize(t.replace(/\\/g, '/')).replace(/\/+$/, '');
  const base = flat.replace(/\/(\*|\.\*|\.)$/, '');
  if (base === '.' || base === '..' || base === '*' || base === '.*' || base === '') {
    return flat.startsWith('/') || t.startsWith('\\') || t === '/' || t === '\\' ? 'root' : base === '' ? 'root' : 'dot';
  }
  if (/^(\/\/\?\/|\/\/\.\/)?[a-z]:/.test(base)) {
    const rest = base.replace(/^(\/\/\?\/|\/\/\.\/)?[a-z]:/, '').replace(/^\/+/, '');
    return rest === '' || base.startsWith('c:') || /^(\/\/\?\/)?c:/.test(base) ? 'drive' : null;
  }
  const first = base.replace(/^\/+/, '').split('/');
  if (base.startsWith('/') && first.length === 1 && SYSTEM_DIRS.has(first[0])) return 'root';
  return null;
}

// Splits delete-like arguments into recursion flag and targets.
function deleteArgs(args) {
  let recursive = false;
  const targets = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const low = a.toLowerCase();
    const flag = low.split(':')[0];
    if (/^-(path|literalpath|lp)$/.test(flag)) {
      if (low.includes(':') && low.length > flag.length + 1) targets.push(a.slice(flag.length + 1));
      else if (args[i + 1] !== undefined) targets.push(args[++i]);
      continue;
    }
    if (a === '--') continue;
    if (/^--?(recursive)$/.test(flag) || /^-re(c(u(r(s(e)?)?)?)?)?$/.test(flag) || /^-[a-z]{1,4}$/.test(flag) && flag.includes('r')) {
      recursive = true;
      continue;
    }
    if (/^(\/[a-z0-9]+)+$/i.test(a) && a.slice(1).split('/').some((p) => p.toLowerCase() === 's')) {
      recursive = true;
      continue;
    }
    if (a.startsWith('-') && a.length > 1) continue;
    if (/^\/[a-z]$/i.test(a)) continue;
    targets.push(a);
  }
  return { recursive, targets };
}

const KIND_RULE = {
  root: 'rm -rf /*',
  home: 'rm -rf ~*',
  dot: 'rm -rf .',
  drive: 'Remove-Item -Recurse -Force C:*',
};

// First structural deny rule violated by a unit, or null.
function structuralDeny(unit) {
  const { name, args } = unit;
  if (unit.dynamic || RECURSIVE_TOOLS.has(name)) {
    const { recursive, targets } = deleteArgs(args);
    if (recursive) {
      for (const target of targets) {
        const kind = targetKind(target);
        if (kind) {
          if (name === 'del' || name === 'erase') return kind === 'drive' ? 'del /s /q c:*' : KIND_RULE[kind];
          return KIND_RULE[kind];
        }
      }
    }
  }
  if (name === 'git') {
    const sub = args[0]?.toLowerCase();
    if (sub === 'push') {
      const rest = args.slice(1);
      if (rest.some((a) => a === '--force' || a.startsWith('--force-') || a === '--mirror'
        || /^-[a-z]*f[a-z]*$/.test(a) || /^\+\S/.test(a))) {
        return 'git push --force*';
      }
      // Deleting a remote branch or tag is as final as a forced push.
      if (rest.some((a) => a === '--delete' || a === '-d' || /^:\S/.test(a))) return 'git push --delete*';
    }
  }
  if (name === 'find' && args.some((a) => a === '-delete')) {
    const starts = [];
    for (const a of args) {
      if (a.startsWith('-') || a === '(' || a === '!') break;
      starts.push(a);
    }
    if (starts.some((s) => targetKind(s))) return 'rm -rf /*';
  }
  if (POWEROFF.has(name)) {
    return name === 'shutdown' ? 'shutdown*' : DEFAULT_DENY.find((p) => p.toLowerCase().startsWith(name)) ?? 'shutdown*';
  }
  if (name.startsWith('mkfs')) return 'mkfs*';
  if (name === 'format' && args.length) return 'format *';
  return null;
}

// Raw-text deny rules that need no parsing.
function rawDeny(text) {
  if (/:\(\)\s*\{/.test(text)) return ':(){ :|:& };:';
  if (/>>?\s*\/dev\/(sd|hd|nvme|vd|xvd|disk)/i.test(text)) return 'dd if=*of=/dev/*';
  // A download piped straight into a shell runs code nobody read.
  if (/\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\r\n;&]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|iex|invoke-expression|powershell|pwsh)\b/i.test(text)) {
    return 'curl * | sh';
  }
  return null;
}

// Texts a unit can be compared with a glob pattern on.
function unitCandidates(unit) {
  const out = new Set([unit.text, unit.raw]);
  if (DELETE_GROUP.includes(unit.name)) {
    for (const alias of DELETE_GROUP) out.add([alias, ...unit.args].join(' '));
  }
  if (unit.name === 'rmdir' || unit.name === 'rd') {
    for (const alias of ['rd', 'rmdir']) out.add([alias, ...unit.args].join(' '));
  }
  return [...out];
}

// First deny pattern or structural rule that matches, or null.
function findDeny(command, patterns) {
  const text = clean(command);
  const base = collapse(text);
  if (!base) return null;
  const raw = rawDeny(text);
  if (raw) return raw;
  const units = expand(text);
  const candidates = new Set([base, normalize(base)]);
  for (const unit of units) for (const c of unitCandidates(unit)) candidates.add(c);
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || !pattern.trim()) continue;
    for (const c of candidates) if (globMatch(pattern, c)) return pattern;
  }
  for (const unit of units) {
    const rule = structuralDeny(unit);
    if (rule) return rule;
  }
  return null;
}

/** The commands a command line really executes, after unwrapping quotes, wrappers and substitutions. */
export function commandUnits(command) {
  return expand(command).map(({ name, args, text, raw }) => ({ name, args, text, raw }));
}

export function matchesAny(command, patterns = []) {
  return findDeny(command, patterns ?? []) !== null;
}

// ---------------------------------------------------------------- allow logic

// Whether the text uses constructs an allow rule cannot vouch for.
function isUnsafe(text) {
  const t = stripHarmless(clean(text));
  if (/\$\(|`|<\(|>\(|@\(/.test(t)) return true;
  if (/\b(invoke-expression|iex)\b/i.test(t)) return true;
  for (const mode of ['ps', 'bash']) {
    const open = blankQuoted(t, mode);
    if (open === null) return true;
    if (/[><(){}]/.test(open)) return true;
  }
  return false;
}

// Allow-level sub-commands: split on newline, ;, &, |, with navigation (cd) left out.
function allowSegments(command) {
  const text = stripHarmless(clean(command));
  const parts = text.split(SPLIT_SHALLOW).map(collapse).filter(Boolean);
  const real = parts.filter((p) => !NAVIGATION.has(resolveName(p.split(' ')[0])) || p.split(' ').length < 2);
  return real.length ? real : parts;
}

// An allow pattern ending in " *" also accepts the bare command ("npm test" for "npm test *").
function allowMatches(pattern, text) {
  if (typeof pattern !== 'string') return false;
  if (globMatch(pattern, text)) return true;
  return pattern.endsWith(' *') && globMatch(pattern.slice(0, -2), text);
}

export function checkCommand(command, { allow = [], deny = [] } = {}) {
  const base = normalize(command);
  if (!base) {
    return { decision: 'ask', reason: 'Commande vide : validation manuelle requise.', rule: null };
  }

  // 1. Deny rules always win.
  const denied = findDeny(command, [...DEFAULT_DENY, ...(deny ?? [])]);
  if (denied !== null) {
    return {
      decision: 'deny',
      reason: `Commande refusée : elle correspond au motif interdit « ${denied} ».`,
      rule: denied,
    };
  }

  // 2. Never auto-allow substitutions, redirections or dynamic execution.
  if (isUnsafe(command)) {
    return {
      decision: 'ask',
      reason: 'Substitution, redirection ou exécution dynamique détectée : validation manuelle requise.',
      rule: null,
    };
  }

  // 3. Allow only if every sub-command matches an allow pattern.
  const patterns = Array.isArray(allow) ? allow : [];
  if (patterns.length > 0) {
    const rules = allowSegments(command).map((part) => patterns.find((p) => allowMatches(p, part)) ?? null);
    if (rules.length > 0 && rules.every(Boolean)) {
      return {
        decision: 'allow',
        reason: 'Toutes les sous-commandes sont couvertes par une règle d\'autorisation.',
        rule: [...new Set(rules)].join(' | '),
      };
    }
  }

  return { decision: 'ask', reason: 'Aucune règle d\'autorisation ne couvre cette commande.', rule: null };
}

// ---------------------------------------------------------------- suggestions

// First words that never get an automatic allow suggestion.
const DANGEROUS_WORDS = new Set([
  'rm', 'del', 'erase', 'ri', 'rd', 'rmdir', 'remove-item', 'format', 'sudo', 'doas', 'su', 'runas',
  'curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod',
  'dd', 'mkfs', 'shutdown', 'chmod', 'chown', 'chgrp', 'takeown', 'icacls', 'reg', 'regedit', 'schtasks',
  'diskpart', 'kill', 'pkill', 'killall', 'taskkill', 'stop-process',
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'cmd', 'powershell', 'pwsh', 'wsl', 'eval', 'iex',
  'invoke-expression', 'invoke-command', 'icm', 'start-process', 'saps', 'start', 'xargs', 'npx', 'bunx',
]);
const EVAL_FLAGS = /^-{1,2}(c|e|command|encodedcommand|enc|ec|eval|exec|print|p)$/i;
const RUNNERS = [['npm', 'exec'], ['npm', 'x'], ['pnpm', 'dlx'], ['pnpm', 'exec'], ['yarn', 'dlx']];

// Suggest an allow pattern from the first sub-command, or null when unsafe.
export function suggestPattern(command) {
  const text = clean(command);
  if (!collapse(text)) return null;
  if (/\$\(|`/.test(text)) return null;
  if (/\|\s*(sh|bash|zsh|iex|invoke-expression)\b/i.test(text)) return null;
  if (/\bpowershell\b.*\s-e(nc|ncodedcommand)?\b/i.test(text)) return null;
  if (findDeny(text, DEFAULT_DENY) !== null) return null;

  for (const unit of expand(text)) {
    if (DANGEROUS_WORDS.has(unit.name) || unit.dynamic) return null;
    if (unit.name === 'find' && unit.args.some((a) => /^-(exec|execdir|ok|okdir|delete)$/.test(a))) return null;
  }

  const parts = text.split(SPLIT_SHALLOW).map(collapse).filter(Boolean);
  const part = parts.find((p) => !NAVIGATION.has(resolveName(p.split(' ')[0])) || p.split(' ').length < 2) ?? parts[0];
  if (!part) return null;
  let words = tokenize(part);
  if (!words.length) return null;
  if (resolveName(words[0]) === 'git') words = [words[0], ...gitArgs(words.slice(1))];
  const [first, second, third] = words;
  if (/^[A-Za-z_]\w*=/.test(first) || /[*?$%&]/.test(first) || DANGEROUS_WORDS.has(resolveName(first))) return null;
  if (second !== undefined && (EVAL_FLAGS.test(second) || RUNNERS.some(([a, b]) => resolveName(first) === a && second.toLowerCase() === b))) {
    return null;
  }
  if (second === undefined) return `${first} *`;
  if (/[*?$%]/.test(second)) return null;
  if (second === '-m' && third !== undefined && !/[*?$%]/.test(third) && !third.startsWith('-')) {
    return `${first} ${second} ${third} *`;
  }
  return `${first} ${second} *`;
}
