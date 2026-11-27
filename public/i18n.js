// Local catalogs only: translating the interface never sends conversation content anywhere.
import { catalog } from './locales.js';

export const LANGUAGES = Object.freeze([
  ['fr', 'Français'], ['en', 'English'], ['es', 'Español'], ['de', 'Deutsch'],
  ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['pl', 'Polski'],
  ['ja', '日本語'], ['zh', '中文（简体）'],
].map(([code, label]) => Object.freeze([code, label])));
export const isLanguage = code => LANGUAGES.some(([value]) => value === code);
export const hasTranslation = source => Object.hasOwn(catalog, source);
export const language = () => globalThis.document?.documentElement?.lang || 'fr';
export function t(source, code = language()) {
  const index = LANGUAGES.findIndex(([value]) => value === code) - 1;
  return index >= 0 ? catalog[source]?.[index] || source : source;
}

// Only explicitly marked interface copy is translated. Inputs, conversations, filenames,
// assistant names and model output are never walked or rewritten.
export function text(element, source) {
  element.textContent = t(source);
  if (hasTranslation(source)) element.dataset.i18n = source;
  else delete element.dataset.i18n;
  return element;
}
export function localize(root = document) {
  for (const element of root.querySelectorAll('[data-i18n]')) {
    const translated = t(element.dataset.i18n);
    if (element.textContent !== translated) element.textContent = translated;
  }
  for (const attr of ['aria-label', 'placeholder', 'title']) {
    for (const element of root.querySelectorAll(`[data-i18n-${attr}]`)) {
      element.setAttribute(attr, t(element.getAttribute(`data-i18n-${attr}`)).replaceAll('{nom}', element.dataset.i18nName || 'OPPY'));
    }
  }
}
export function initI18n() {
  localize();
  document.addEventListener('oppy-language', () => localize());
}
