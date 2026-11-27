import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, t, isLanguage } from '../public/i18n.js';
import { catalog } from '../public/locales.js';

test('every selectable language has a complete catalog for the localized interface', () => {
  assert.equal(new Set(LANGUAGES.map(([code]) => code)).size, 10);
  for (const [source, translations] of Object.entries(catalog)) {
    assert.equal(translations.length, LANGUAGES.length - 1, source);
    for (const [code] of LANGUAGES) {
      assert.ok(t(source, code)?.trim(), `${code}: ${source}`);
      assert.equal((t(source, code).match(/\{nom\}/g) || []).length, (source.match(/\{nom\}/g) || []).length);
    }
  }
  assert.equal(t('Langue', 'en'), 'Language');
  assert.equal(t('Réglages', 'es'), 'Ajustes');
});

test('unknown languages and copy safely fall back to French', () => {
  for (const invalid of ['', null, '__proto__', 'toString', 'xx', 'en-US']) assert.equal(isLanguage(invalid), false);
  assert.equal(t('Langue', 'xx'), 'Langue');
  assert.equal(t('Texte privé <script> inchangé', 'es'), 'Texte privé <script> inchangé');
  assert.equal(t('Réglages', 'fr'), 'Réglages');
});
