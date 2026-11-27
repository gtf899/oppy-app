// Réglages propres à cet appareil (comme le thème ou la taille du texte d'un navigateur) : rangés dans
// localStorage, appliqués dès le chargement de la page. Le serveur ne les connaît pas.

import { isLanguage } from './i18n.js';

const KEY = 'noeud.appearance';
// Thème sombre par défaut : c'est l'identité d’OPPY ; « Système » suit le réglage de Windows.
// Réglages › Apparence : l'effet VHS du fond se règle morceau par morceau (lignes, coins, bande, intensité).
export const APPEARANCE_DEFAULTS = Object.freeze({
  language: 'fr', theme: 'dark', accent: 'amber', textSize: 100, threadWidth: 'normal', reduceMotion: false, sendKey: 'enter',
  screenEffect: true, scanlines: true, vignette: true, screenRoll: true, screenStrength: 'normal',
  boot: true, homeTyping: true, statusbar: true,
});
const bool = v => typeof v === 'boolean';
const VALID = {
  language: isLanguage,
  theme: v => ['system', 'dark', 'light'].includes(v),
  accent: v => ['amber', 'sage', 'copper', 'slate', 'rose'].includes(v),
  textSize: v => [90, 100, 110, 125].includes(v),
  threadWidth: v => ['narrow', 'normal', 'wide'].includes(v),
  reduceMotion: bool, screenEffect: bool, scanlines: bool, vignette: bool, screenRoll: bool,
  screenStrength: v => ['soft', 'normal', 'strong'].includes(v),
  boot: bool, homeTyping: bool, statusbar: bool,
  sendKey: v => ['enter', 'ctrl'].includes(v),
};
// Le bouton de la page Apparence conserve la langue et la touche d'envoi, réglées dans Général.
export const APPEARANCE_PAGE_KEYS = Object.freeze(Object.keys(APPEARANCE_DEFAULTS).filter(k => !['sendKey', 'language'].includes(k)));

function read() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { raw = {}; }
  const out = { ...APPEARANCE_DEFAULTS };
  for (const k of Object.keys(VALID)) if (Object.hasOwn(raw, k) && VALID[k](raw[k])) out[k] = raw[k];
  return out;
}

export const appearance = () => read();

export function setAppearance(patch) {
  const next = { ...read() };
  for (const [k, v] of Object.entries(patch)) {
    if (!VALID[k]?.(v)) throw new Error('Valeur non prise en charge.');
    next[k] = v;
  }
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { throw new Error('Ce navigateur n’autorise pas l’enregistrement des réglages sur cet appareil.'); }
  applyAppearance(next);
  return next;
}

export function resetAppearance() {
  try { localStorage.removeItem(KEY); } catch { /* rien à effacer */ }
  applyAppearance(APPEARANCE_DEFAULTS);
}

// Taille du texte : zoom de toute l'interface (au-dessus de 720 px seulement, voir settings.css).
const lightSystem = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : null;
export const shownTheme = (a = read()) => a.theme === 'system' ? (lightSystem?.matches ? 'light' : 'dark') : a.theme;
export function applyAppearance(a = read()) {
  const root = document.documentElement;
  const languageChanged = root.lang !== a.language;
  root.lang = a.language;
  const theme = shownTheme(a); root.dataset.theme = theme;
  // The bar of the phone browser and the PWA window take the colour of the page.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f6f4ee' : '#0d0f0e');
  if (a.textSize === 100) { root.removeAttribute('data-text-size'); root.style.removeProperty('--ui-zoom'); }
  else { root.dataset.textSize = String(a.textSize); root.style.setProperty('--ui-zoom', String(a.textSize / 100)); }
  if (a.reduceMotion) root.dataset.motion = 'reduce'; else root.removeAttribute('data-motion');
  // L'effet d'écran (lignes de balayage, coins, bande qui descend) : style.css, body::before / ::after.
  // Chaque morceau éteint pose un attribut « off » ; la valeur par défaut n'en pose aucun.
  const attr = (name, value, normal) => { if (value === normal) root.removeAttribute(name); else root.setAttribute(name, String(value)); };
  attr('data-screen', a.screenEffect ? 'on' : 'off', 'on');
  attr('data-scanlines', a.scanlines ? 'on' : 'off', 'on');
  attr('data-vignette', a.vignette ? 'on' : 'off', 'on');
  attr('data-roll', a.screenRoll ? 'on' : 'off', 'on');
  attr('data-screen-strength', a.screenStrength, 'normal');
  attr('data-accent', a.accent, 'amber');
  attr('data-width', a.threadWidth, 'normal');
  attr('data-statusbar', a.statusbar ? 'on' : 'off', 'on');
  attr('data-boot', a.boot ? 'on' : 'off', 'on');
  attr('data-home-typing', a.homeTyping ? 'on' : 'off', 'on');
  if (languageChanged) document.dispatchEvent(new Event('oppy-language'));
}

// Entrée envoie, ou Ctrl+Entrée envoie (Entrée passe alors à la ligne). Maj+Entrée reste toujours une nouvelle ligne.
export function isSendKey(e) {
  if (e.key !== 'Enter' || e.shiftKey) return false;
  return read().sendKey === 'ctrl' ? (e.ctrlKey || e.metaKey) : true;
}

applyAppearance();
// « Système » follows Windows when it switches between light and dark.
lightSystem?.addEventListener?.('change', () => { if (read().theme === 'system') applyAppearance(); });
// Other tabs on this device follow the same saved preferences.
globalThis.addEventListener?.('storage', e => { if (e.key === KEY || e.key === null) applyAppearance(); });
