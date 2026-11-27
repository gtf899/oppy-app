import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  titleMessages, cleanTitle, formatDuration, formatTokens, turnSummary, statusText,
} from '../src/summaries.mjs';

test('cleanTitle removes a closed think block', () => {
  assert.equal(cleanTitle('<think>je réfléchis\nencore</think>Plan de migration'), 'Plan de migration');
});

test('cleanTitle removes an unclosed think block and uses the fallback', () => {
  assert.equal(cleanTitle('<think>réflexion sans fin', 'Conversation'), 'Conversation');
});

test('cleanTitle strips French and straight quotes', () => {
  assert.equal(cleanTitle('« Migration du serveur »'), 'Migration du serveur');
  assert.equal(cleanTitle('"Bug de rendu"'), 'Bug de rendu');
  assert.equal(cleanTitle('“Test d’export”'), 'Test d’export');
});

test('cleanTitle strips Titre : and Title: prefixes', () => {
  assert.equal(cleanTitle('Titre : Refonte du store'), 'Refonte du store');
  assert.equal(cleanTitle('Title: Fix export'), 'Fix export');
});

test('cleanTitle keeps the first non-empty line and drops bullets and headings', () => {
  assert.equal(cleanTitle('\n\n# Titre du chat\nautre ligne'), 'Titre du chat');
  assert.equal(cleanTitle('- **Réglages IA**'), 'Réglages IA');
});

test('cleanTitle removes final punctuation and collapses spaces', () => {
  assert.equal(cleanTitle('Migration   de   base.'), 'Migration de base');
  assert.equal(cleanTitle('Quoi de neuf !'), 'Quoi de neuf');
});

test('cleanTitle truncates to 60 characters on a word boundary', () => {
  const long = 'Une très longue conversation sur la refonte complète du système de stockage et des exports';
  const r = cleanTitle(long);
  assert.ok(r.length <= 60);
  assert.ok(long.startsWith(r));
  assert.ok(!r.endsWith('…'));
  assert.ok(!/\s$/.test(r));
  assert.equal(cleanTitle('x'.repeat(80)).length, 60);
});

test('cleanTitle returns the fallback when empty or shorter than 3 characters', () => {
  assert.equal(cleanTitle(''), '');
  assert.equal(cleanTitle('  ', 'Défaut'), 'Défaut');
  assert.equal(cleanTitle('ok', 'Sans titre'), 'Sans titre');
});

test('formatDuration handles small values and the 59 s / 60 s boundary', () => {
  assert.equal(formatDuration(850), '850 ms');
  assert.equal(formatDuration(12000), '12 s');
  assert.equal(formatDuration(59000), '59 s');
  assert.equal(formatDuration(59600), '1 min 00 s');
  assert.equal(formatDuration(60000), '1 min 00 s');
  assert.equal(formatDuration(65000), '1 min 05 s');
});

test('formatDuration handles the 3 599 s / 3 600 s boundary', () => {
  assert.equal(formatDuration(3599000), '59 min 59 s');
  assert.equal(formatDuration(3599600), '1 h 00 min');
  assert.equal(formatDuration(3600000), '1 h 00 min');
  assert.equal(formatDuration(3720000), '1 h 02 min');
});

test('formatTokens uses a French decimal comma and drops ",0"', () => {
  assert.equal(formatTokens(953), '953');
  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(1000), '1k');
  assert.equal(formatTokens(12000), '12k');
  assert.equal(formatTokens(12400), '12,4k');
  assert.equal(formatTokens(128000), '128k');
});

test('turnSummary shows every known element', () => {
  assert.equal(
    turnSummary({ ms: 19400, completionTokens: 540, steps: 3 }),
    'Terminé en 19 s · 540 tokens · 28 t/s · 3 étapes',
  );
});

test('turnSummary uses prompt tokens when given and omits missing elements', () => {
  assert.equal(
    turnSummary({ ms: 19400, promptTokens: 12400, completionTokens: 540 }),
    'Terminé en 19 s · 12,4k tokens · 28 t/s',
  );
  assert.equal(turnSummary({ completionTokens: 500 }), 'Terminé · 500 tokens');
  assert.equal(turnSummary({ steps: 1 }), 'Terminé · 1 étape');
  assert.equal(turnSummary({}), 'Terminé.');
});

test('titleMessages returns null without a user message', () => {
  assert.equal(titleMessages({ messages: [] }), null);
  assert.equal(titleMessages({ messages: [{ role: 'assistant', content: 'hi' }, { role: 'tool', content: 'r' }] }), null);
});

test('titleMessages builds the prompt with truncated user and reply', () => {
  const out = titleMessages({
    messages: [
      { role: 'user', content: 'a'.repeat(700) },
      { role: 'assistant', content: 'b'.repeat(500) },
    ],
  });
  assert.equal(out[0].role, 'system');
  assert.equal(out[1].role, 'user');
  assert.equal(out[1].content, `Message : ${'a'.repeat(600)}\nRéponse : ${'b'.repeat(400)}`);
});

test('titleMessages ignores tool and synthetic messages', () => {
  const out = titleMessages({
    messages: [
      { role: 'tool', content: 'x' },
      { role: 'user', content: 'Salut', synthetic: true },
      { role: 'user', content: 'Vrai message' },
      { role: 'assistant', content: 'Oui', synthetic: true },
    ],
  });
  assert.equal(out[1].content, 'Message : Vrai message');
});

test('statusText lists every known field in French', () => {
  const text = statusText({
    model: 'qwen3', windowTokens: 128000, usedTokens: 55000, mode: 'travail',
    permission: 'plan', branch: 'main', dirty: 3, jobs: 2, queued: 1,
  });
  for (const line of [
    '- **Modèle** : qwen3',
    '- **Contexte** : 55k / 128k (43 %)',
    '- **Mode** : Travail',
    '- **Permission** : Plan (lecture seule)',
    '- **Branche** : main (3 fichiers modifiés)',
    '- **Processus** : 2 processus en arrière-plan',
    '- **File** : 1 message en file',
  ]) {
    assert.ok(text.split('\n').includes(line), `missing line: ${line}`);
  }
});

test('statusText omits unknown fields', () => {
  assert.equal(statusText({ model: 'x', dirty: 0 }), '- **Modèle** : x');
  assert.equal(statusText({ usedTokens: 5000 }), 'Aucune information disponible.');
  assert.equal(
    statusText({ model: 'x', permission: 'auto', branch: 'dev', dirty: 1 }),
    '- **Modèle** : x\n- **Permission** : Auto (sans demander)\n- **Branche** : dev (1 fichier modifié)',
  );
});
