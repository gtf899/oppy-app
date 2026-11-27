import test from 'node:test';
import assert from 'node:assert/strict';
import { SHORTCUTS, matchShortcut, cyclePermission, helpMarkdown } from '../public/shortcuts.js';

const BODY = { tagName: 'BODY', isContentEditable: false };
const INPUT = { tagName: 'INPUT', isContentEditable: false };
const TEXTAREA = { tagName: 'TEXTAREA', isContentEditable: false };
const SELECT = { tagName: 'SELECT', isContentEditable: false };
const EDITABLE = { tagName: 'DIV', isContentEditable: true };

const ev = (key, extra = {}) => ({
  key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: BODY, ...extra,
});

test('SHORTCUTS covers the four groups with the expected keys', () => {
  const groups = [...new Set(SHORTCUTS.map(s => s.group))];
  assert.deepEqual(groups, ['Saisie', 'Navigation', 'Conversation']);
  for (const k of ['Entrée', 'Maj+Entrée', 'Maj+Tab', 'Échap', '↑', 'Ctrl+↑ / Ctrl+↓', '@', '!', '#', '/']) {
    assert.ok(SHORTCUTS.some(s => s.group === 'Saisie' && s.keys === k), k);
  }
  for (const k of ['N', 'Ctrl+K', '/', '?', 'Ctrl+,']) assert.ok(SHORTCUTS.some(s => s.group === 'Navigation' && s.keys === k), k);
  for (const k of ['Ctrl+Maj+C', 'Ctrl+Maj+E']) assert.ok(SHORTCUTS.some(s => s.group === 'Conversation' && s.keys === k), k);
});

test('plain "n" starts a new conversation outside fields only', () => {
  assert.equal(matchShortcut(ev('n')), 'new');
  assert.equal(matchShortcut(ev('n'), { inField: true }), null);
  assert.equal(matchShortcut(ev('n', { target: TEXTAREA })), null);
  assert.equal(matchShortcut(ev('N', { shiftKey: true })), null);
});

test('"/" focuses the input outside fields and is ignored inside them', () => {
  assert.equal(matchShortcut(ev('/')), 'focus');
  assert.equal(matchShortcut(ev('/', { target: INPUT })), null);
  assert.equal(matchShortcut(ev('/', { target: SELECT })), null);
  assert.equal(matchShortcut(ev('/', { target: EDITABLE })), null);
  assert.equal(matchShortcut(ev('/'), { inField: true }), null);
});

test('"?" opens help outside fields, even when shift is held', () => {
  assert.equal(matchShortcut(ev('?', { shiftKey: true })), 'help');
  assert.equal(matchShortcut(ev('?', { shiftKey: true, target: TEXTAREA })), null);
});

test('Ctrl/Cmd+K searches everywhere, including inside fields', () => {
  assert.equal(matchShortcut(ev('k', { ctrlKey: true })), 'search');
  assert.equal(matchShortcut(ev('k', { metaKey: true, target: INPUT })), 'search');
});

test('Ctrl/Cmd+, opens settings everywhere', () => {
  assert.equal(matchShortcut(ev(',', { ctrlKey: true })), 'settings');
  assert.equal(matchShortcut(ev(',', { metaKey: true, target: TEXTAREA })), 'settings');
});

test('Ctrl/Cmd+Shift+C copies the last answer and Ctrl/Cmd+Shift+E exports', () => {
  assert.equal(matchShortcut(ev('C', { ctrlKey: true, shiftKey: true, target: TEXTAREA })), 'copy-last');
  assert.equal(matchShortcut(ev('c', { metaKey: true, shiftKey: true })), 'copy-last');
  assert.equal(matchShortcut(ev('E', { ctrlKey: true, shiftKey: true, target: INPUT })), 'export');
  assert.equal(matchShortcut(ev('e', { metaKey: true, shiftKey: true })), 'export');
});

test('combinations with Alt are refused', () => {
  assert.equal(matchShortcut(ev('k', { ctrlKey: true, altKey: true })), null);
  assert.equal(matchShortcut(ev('n', { altKey: true })), null);
  assert.equal(matchShortcut(ev('c', { ctrlKey: true, shiftKey: true, altKey: true })), null);
});

test('"n" combined with Ctrl or Meta is refused', () => {
  assert.equal(matchShortcut(ev('n', { ctrlKey: true })), null);
  assert.equal(matchShortcut(ev('n', { metaKey: true })), null);
});

test('unrelated keys and Ctrl combinations without an action return null', () => {
  assert.equal(matchShortcut(ev('a')), null);
  assert.equal(matchShortcut(ev('Enter')), null);
  assert.equal(matchShortcut(ev('Escape')), null);
  assert.equal(matchShortcut(ev('k', { ctrlKey: true, shiftKey: true })), null);
  assert.equal(matchShortcut(ev('x', { ctrlKey: true })), null);
});

test('cyclePermission goes ask, plan, auto and wraps around', () => {
  assert.equal(cyclePermission('ask'), 'plan');
  assert.equal(cyclePermission('plan'), 'auto');
  assert.equal(cyclePermission('auto'), 'ask');
});

test('cyclePermission returns ask for an unknown mode and accepts custom modes', () => {
  assert.equal(cyclePermission('inconnu'), 'ask');
  assert.equal(cyclePermission(undefined), 'ask');
  assert.equal(cyclePermission('a', ['a', 'b']), 'b');
  assert.equal(cyclePermission('b', ['a', 'b']), 'a');
});

test('helpMarkdown lists every shortcut key as a bullet under its group heading', () => {
  const md = helpMarkdown();
  for (const s of SHORTCUTS) {
    assert.ok(md.includes(`- \`${s.keys.toLowerCase()}\` : ${s.label}`), s.keys);  // written in lower case, like the tmux bar
  }
  for (const g of ['Saisie', 'Navigation', 'Conversation']) assert.ok(md.includes(`### ${g}`), g);
  assert.ok(md.indexOf('### Saisie') < md.indexOf('### Navigation'));
});
