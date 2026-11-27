// Markdown d’OPPY : un analyseur pur (texte -> arbre, testable sous Node) et
// un constructeur DOM. Aucun HTML venant du modele n'est jamais interprete :
// tout devient des noeuds texte, et seuls les liens http(s)/mailto sont gardes.

// ---------------------------------------------------------------- en ligne
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

export function parseInline(text) {
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if (rest[0] === '\\' && /[\\`*_~[\]()#+\-.!|<>]/.test(rest[1] || '')) { buf += rest[1]; i += 2; continue; }
    if ((m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) { flush(); out.push({ t: 'code', v: m[2].replace(/^ (.*) $/, '$1') }); i += m[0].length; continue; }
    if ((m = /^\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest)) && SAFE_LINK.test(m[2])) {
      flush(); out.push({ t: 'link', href: m[2], c: parseInline(m[1]) }); i += m[0].length; continue;
    }
    if ((m = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/i.exec(rest))) { flush(); out.push({ t: 'link', href: m[1], c: [{ t: 'text', v: m[1] }] }); i += m[0].length; continue; }
    if ((m = /^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"»]/.exec(rest)) && !/[\w/]$/.test(buf)) {
      flush(); out.push({ t: 'link', href: m[0], c: [{ t: 'text', v: m[0] }] }); i += m[0].length; continue;
    }
    if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest))) { flush(); out.push({ t: 'strong', c: parseInline(m[2]) }); i += m[0].length; continue; }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { flush(); out.push({ t: 'del', c: parseInline(m[1]) }); i += m[0].length; continue; }
    if ((m = /^\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/.exec(rest)) || (!/\w$/.test(buf) && (m = /^_(?=\S)([\s\S]*?\S)_(?!\w)/.exec(rest)))) {
      flush(); out.push({ t: 'em', c: parseInline(m[1]) }); i += m[0].length; continue;
    }
    if (rest[0] === '\n') { flush(); out.push({ t: 'br' }); i += 1; continue; }
    buf += rest[0]; i += 1;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- blocs
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BULLET = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

export function parse(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  return blocks(lines);
}

function blocks(lines) {
  const out = [];
  let i = 0;
  const paragraph = [];
  const endParagraph = () => { if (paragraph.length) { out.push({ t: 'p', c: parseInline(paragraph.join('\n').trim()) }); paragraph.length = 0; } };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { endParagraph(); i++; continue; }
    if ((m = FENCE.exec(line))) {
      endParagraph();
      const fence = m[1]; const code = []; i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(lines[i])) code.push(lines[i++]);
      i++; out.push({ t: 'code', lang: m[2] || '', v: code.join('\n') }); continue;
    }
    if ((m = HEADING.exec(line))) { endParagraph(); out.push({ t: 'h', level: m[1].length, c: parseInline(m[2]) }); i++; continue; }
    if (HR.test(line) && !paragraph.length) { out.push({ t: 'hr' }); i++; continue; }
    if (HR.test(line) && /^ {0,3}-/.test(line) && paragraph.length) {
      // « Texte\n---» : titre de niveau 2 façon Setext.
      out.push({ t: 'h', level: 2, c: parseInline(paragraph.join('\n').trim()) }); paragraph.length = 0; i++; continue;
    }
    if (QUOTE.test(line)) {
      endParagraph();
      const inner = [];
      while (i < lines.length && (m = QUOTE.exec(lines[i]))) { inner.push(m[1]); i++; }
      out.push({ t: 'quote', c: blocks(inner) }); continue;
    }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && TABLE_SEP.test(lines[i + 1]) && !paragraph.length) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
      const rows = []; i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push({ t: 'table', align, head: head.map(parseInline), rows: rows.map(r => head.map((_, k) => parseInline(r[k] || ''))) });
      continue;
    }
    if ((m = BULLET.exec(line)) && (!paragraph.length || m[1].length < 4)) {
      endParagraph();
      const [list, next] = parseList(lines, i);
      out.push(list); i = next; continue;
    }
    paragraph.push(line); i++;
  }
  endParagraph();
  return out;
}

function parseList(lines, start) {
  const first = BULLET.exec(lines[start]);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const list = { t: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
  let i = start;
  while (i < lines.length) {
    const m = BULLET.exec(lines[i]);
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) {
      if (m && m[1].length < indent) break;
      if (!m) break;
      if (m[1].length > indent) { /* gere dans le corps de l'item */ } else break;
    }
    const body = [m[3]]; const contentIndent = m[1].length + m[2].length + 1; i++;
    // Lignes de continuation : indentees, ou paragraphe colle sans ligne vide.
    while (i < lines.length) {
      const l = lines[i];
      const sub = BULLET.exec(l);
      if (!l.trim()) {
        const next = lines[i + 1];
        if (next !== undefined && next.trim() && (next.match(/^ */)[0].length > indent)) { body.push(''); i++; continue; }
        break;
      }
      if (sub && sub[1].length <= indent) break;
      if (!sub && l.match(/^ */)[0].length <= indent && (HEADING.test(l) || FENCE.test(l) || QUOTE.test(l) || HR.test(l))) break;
      body.push(l.slice(Math.min(contentIndent, l.match(/^ */)[0].length))); i++;
    }
    let task = null;
    const tm = /^\[([ xX])\]\s+/.exec(body[0]);
    if (tm) { task = tm[1] !== ' '; body[0] = body[0].slice(tm[0].length); }
    const inner = blocks(body);
    list.items.push({ task, c: inner.length === 1 && inner[0].t === 'p' ? inner[0].c : null, blocks: inner });
  }
  return [list, i];
}

// ---------------------------------------------------------------- DOM
export function render(source, { onCopy } = {}) {
  const frag = document.createDocumentFragment();
  for (const b of parse(source)) frag.append(block(b, onCopy));
  return frag;
}

function el(tag, className) { const e = document.createElement(tag); if (className) e.className = className; return e; }

function inline(nodes, parent) {
  for (const n of nodes) {
    if (n.t === 'text') parent.append(document.createTextNode(n.v));
    else if (n.t === 'br') parent.append(el('br'));
    else if (n.t === 'code') { const c = el('code'); c.textContent = n.v; parent.append(c); }
    else if (n.t === 'link') {
      const a = el('a'); a.href = n.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = n.href;
      inline(n.c, a); parent.append(a);
    } else { const e = el({ strong: 'strong', em: 'em', del: 'del' }[n.t]); inline(n.c, e); parent.append(e); }
  }
  return parent;
}

function block(b, onCopy) {
  switch (b.t) {
    case 'p': return inline(b.c, el('p'));
    case 'h': return inline(b.c, el(`h${Math.min(6, b.level + 2)}`, 'md-h'));
    case 'hr': return el('hr');
    case 'quote': { const q = el('blockquote'); for (const c of b.c) q.append(block(c, onCopy)); return q; }
    case 'code': {
      const wrap = el('div', 'code-block');
      const head = el('div', 'code-head');
      const lang = el('span', 'code-lang'); lang.textContent = b.lang || 'texte';
      const copy = el('button', 'code-copy'); copy.type = 'button'; copy.textContent = 'Copier';
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(b.v); copy.textContent = 'Copié'; setTimeout(() => { copy.textContent = 'Copier'; }, 1500); onCopy?.(); }
        catch { copy.textContent = 'Impossible'; }
      });
      head.append(lang, copy);
      const pre = el('pre'); const code = el('code'); code.textContent = b.v; pre.append(code);
      wrap.append(head, pre);
      return wrap;
    }
    case 'list': {
      const list = el(b.ordered ? 'ol' : 'ul');
      if (b.ordered && b.start !== 1) list.start = b.start;
      for (const item of b.items) {
        const li = el('li');
        if (item.task !== null) {
          li.className = 'task';
          const box = el('span', `task-box${item.task ? ' done' : ''}`); box.setAttribute('aria-hidden', 'true');
          li.append(box);
          li.setAttribute('aria-label', item.task ? 'Fait' : 'À faire');
        }
        if (item.c) inline(item.c, li); else for (const c of item.blocks) li.append(block(c, onCopy));
        list.append(li);
      }
      return list;
    }
    case 'table': {
      const wrap = el('div', 'table-wrap'); const table = el('table');
      const thead = el('thead'); const tr = el('tr');
      b.head.forEach((c, k) => { const th = el('th'); if (b.align[k]) th.style.textAlign = b.align[k]; tr.append(inline(c, th)); });
      thead.append(tr); table.append(thead);
      const tbody = el('tbody');
      for (const row of b.rows) {
        const r = el('tr');
        row.forEach((c, k) => { const td = el('td'); if (b.align[k]) td.style.textAlign = b.align[k]; r.append(inline(c, td)); });
        tbody.append(r);
      }
      table.append(tbody); wrap.append(table);
      return wrap;
    }
    default: return document.createTextNode('');
  }
}
