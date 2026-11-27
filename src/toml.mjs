// The part of TOML that configuration files use (Codex config.toml, Gemini CLI commands).

function unquoteKey(k) {
  const t = k.trim();
  if (t.startsWith('"') && t.endsWith('"')) { try { return JSON.parse(t); } catch { return t.slice(1, -1); } }
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
  return t;
}

function splitOutside(text, separator) {
  const parts = []; let quote = null; let depth = 0; let current = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { current += c; if (c === '\\' && quote === '"') { current += text[++i] ?? ''; continue; } if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; current += c; continue; }
    if (c === '[' || c === '{') depth++; else if (c === ']' || c === '}') depth--;
    if (c === separator && depth === 0) { parts.push(current); current = ''; } else current += c;
  }
  parts.push(current);
  return parts;
}

const splitKey = k => splitOutside(k, '.').map(unquoteKey);

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === '#') return line.slice(0, i);
  }
  return line;
}

function basicString(body) {
  return body.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[btnfr"\\]|\r?\n\s*)/g, (_, e) => {
    if (e[0] === 'u' || e[0] === 'U') return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (/^\r?\n/.test(e)) return '';
    return { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }[e];
  });
}

function tomlValue(raw) {
  const v = raw.trim();
  if (v.startsWith('"""')) return basicString(v.slice(3, v.lastIndexOf('"""')).replace(/^\r?\n/, ''));
  if (v.startsWith("'''")) return v.slice(3, v.lastIndexOf("'''")).replace(/^\r?\n/, '');
  if (v.startsWith('"')) return basicString(v.slice(1, v.lastIndexOf('"')));
  if (v.startsWith("'")) return v.slice(1, v.lastIndexOf("'"));
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.startsWith('[')) {
    const inner = v.slice(1, v.lastIndexOf(']'));
    return splitOutside(inner.split('\n').map(stripComment).join('\n'), ',').map(s => s.trim()).filter(Boolean).map(tomlValue);
  }
  if (v.startsWith('{')) {
    const out = {};
    for (const pair of splitOutside(v.slice(1, v.lastIndexOf('}')), ',')) {
      const eq = splitOutside(pair, '=');
      if (eq.length < 2) continue;
      const keys = splitKey(eq[0]); let t = out;
      for (const k of keys.slice(0, -1)) t = (t[k] ||= {});
      t[keys.at(-1)] = tomlValue(eq.slice(1).join('='));
    }
    return out;
  }
  const n = Number(v.replace(/_/g, ''));
  return Number.isFinite(n) && /^[+-]?[\d_.eE+-]+$/.test(v) ? n : v;
}

// True when `raw` (the text after "=") is complete: closed multi-line strings and brackets.
function complete(raw) {
  const t = raw.trim();
  for (const q of ['"""', "'''"]) if (t.startsWith(q)) return t.length >= 6 && t.slice(3).includes(q);
  let depth = 0; let quote = null;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c; else if (c === '[' || c === '{') depth++; else if (c === ']' || c === '}') depth--;
  }
  return depth <= 0;
}

/** A TOML document as an object: tables, arrays of tables, dotted keys, strings (all four kinds), numbers, booleans, arrays and inline tables. */
export function parseToml(text) {
  const root = {}; let table = root;
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]).trim(); if (!line) continue;
    const header = /^\[(\[?)\s*(.+?)\s*\]?\]$/.exec(line);
    if (header && !line.includes('=')) {
      const keys = splitKey(header[2]); const isArray = header[1] === '[';
      let t = root;
      keys.forEach((k, n) => {
        if (n === keys.length - 1 && isArray) { if (!Array.isArray(t[k])) t[k] = []; t[k].push({}); t = t[k].at(-1); }
        else if (Array.isArray(t[k])) t = t[k].at(-1);
        else { if (!t[k] || typeof t[k] !== 'object') t[k] = {}; t = t[k]; }
      });
      table = t; continue;
    }
    const eq = splitOutside(lines[i], '=');
    if (eq.length < 2) continue;
    let raw = eq.slice(1).join('=');
    if (!raw.trim().startsWith('"""') && !raw.trim().startsWith("'''")) raw = stripComment(raw);
    while (!complete(raw) && i + 1 < lines.length) raw += '\n' + lines[++i];
    const keys = splitKey(eq[0]); let t = table;
    for (const k of keys.slice(0, -1)) { if (!t[k] || typeof t[k] !== 'object') t[k] = {}; t = t[k]; }
    t[keys.at(-1)] = tomlValue(raw);
  }
  return root;
}

