import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, parseInline } from '../public/markdown.js';

const text = nodes => nodes.map(n => (n.t === 'text' ? n.v : n.t === 'br' ? '\n' : n.c ? text(n.c) : n.v || '')).join('');

test('inline: bold, italic, strike, code, links; unsafe links stay text', () => {
  const n = parseInline('**gras** et *ital* et ~~barré~~ et `code *pas*` et [site](https://ex.fr) et [mal](javascript:alert(1))');
  assert.deepEqual(n.filter(x => x.t !== 'text').map(x => x.t), ['strong', 'em', 'del', 'code', 'link']);
  assert.equal(n.find(x => x.t === 'code').v, 'code *pas*');
  assert.equal(n.find(x => x.t === 'link').href, 'https://ex.fr');
  assert.match(text(n), /\[mal\]\(javascript:alert\(1\)\)/);
});

test('inline: bare URLs become links without trailing punctuation; snake_case is not italic', () => {
  const n = parseInline('Voir https://nodejs.org/fr. Et ma_variable_ici.');
  assert.equal(n.find(x => x.t === 'link').href, 'https://nodejs.org/fr');
  assert.equal(n.some(x => x.t === 'em'), false);
});

test('blocks: headings, paragraphs, code fences with language, rules, quotes', () => {
  const b = parse('# Titre\n\nUn paragraphe\nsur deux lignes.\n\n```python\nprint("x")\n\n# commentaire\n```\n\n---\n\n> cité\n> encore');
  assert.deepEqual(b.map(x => x.t), ['h', 'p', 'code', 'hr', 'quote']);
  assert.equal(b[2].lang, 'python'); assert.equal(b[2].v, 'print("x")\n\n# commentaire');
  assert.equal(text(b[1].c), 'Un paragraphe\nsur deux lignes.');
  assert.equal(b[4].c[0].t, 'p');
});

test('lists: ordered start, nesting, tasks, continuation lines', () => {
  const b = parse('3. trois\n4. quatre\n   - sous-élément\n   - autre\n\n- [x] fait\n- [ ] à faire\n  suite du texte');
  assert.equal(b[0].t, 'list'); assert.equal(b[0].ordered, true); assert.equal(b[0].start, 3);
  const nested = b[0].items[1].blocks.find(x => x.t === 'list');
  assert.equal(nested.items.length, 2);
  assert.deepEqual(b[1].items.map(i => i.task), [true, false]);
  assert.match(text(b[1].items[1].c || b[1].items[1].blocks[0].c), /à faire\nsuite du texte/);
});

test('tables with alignment and escaped pipes', () => {
  const b = parse('| Nom | Valeur |\n|:---|---:|\n| a \\| b | 1 |\n| c | 2 |');
  assert.equal(b[0].t, 'table'); assert.deepEqual(b[0].align, ['left', 'right']);
  assert.equal(b[0].rows.length, 2); assert.equal(text(b[0].rows[0][0]), 'a | b');
});

test('table separators with a single dash, as models often write them', () => {
  const b = parse('### Résultat\n| A | B | C |\n|:--|--:|:-:|\n| 1 | 2 | 3 |');
  assert.equal(b[1].t, 'table'); assert.deepEqual(b[1].align, ['left', 'right', 'center']);
});

test('HTML is never markup: it stays literal text', () => {
  const b = parse('<script>alert(1)</script> <img src=x onerror=y>');
  assert.equal(b[0].t, 'p'); assert.equal(text(b[0].c), '<script>alert(1)</script> <img src=x onerror=y>');
});

test('an unclosed fence (streaming) still renders the code so far', () => {
  const b = parse('Voici :\n```js\nconst a = 1;');
  assert.equal(b[1].t, 'code'); assert.equal(b[1].v, 'const a = 1;');
});
