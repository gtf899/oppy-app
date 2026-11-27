// Pose le thème (Réglages › Général › Thème) avant le premier affichage, pour éviter un éclair sombre
// au chargement en thème clair. Script classique et bloquant, chargé dans <head> : le CSP interdit le script
// en ligne. appearance.js reprend ensuite la main (changements, suivi du thème de Windows).
(function () {
  var theme = 'dark'; var a = null;
  try { a = JSON.parse(localStorage.getItem('noeud.appearance') || '{}'); if (a && ['system', 'dark', 'light'].indexOf(a.theme) >= 0) theme = a.theme; } catch (e) { /* réglage illisible : sombre */ }
  if (theme === 'system') theme = window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  // Couleur d'accent et effet d'écran coupé (Réglages › Apparence) : posés tout de suite aussi, sans éclair.
  try {
    if (a && ['sage', 'copper', 'slate', 'rose'].indexOf(a.accent) >= 0) document.documentElement.setAttribute('data-accent', a.accent);
    if (a && a.screenEffect === false) document.documentElement.setAttribute('data-screen', 'off');
  } catch (e) { /* rien à poser */ }
})();
