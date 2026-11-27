// Contraste WCAG des paires texte/fond du thème, calculé depuis les variables :root de style.css.
// Usage : node tests/e2e-ui/contrast.mjs   (code de sortie 1 si une paire passe sous son seuil)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
let vars = {};
for (const f of ['style.css', 'settings.css']) {
  const css = fs.readFileSync(path.join(pub, f), 'utf8').replace(/@media print \{[\s\S]*?\n\}/g, '');
  for (const block of css.matchAll(/:root\s*\{([^}]*)\}/g)) for (const m of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
}
const parse = (v) => {
  v = String(v).trim();
  const ref = v.match(/^var\((--[\w-]+)\)$/); if (ref) return parse(vars[ref[1]]);
  let m = v.match(/^#([0-9a-f]{6})$/i); if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  m = v.match(/^rgba?\(([^)]+)\)$/); if (m) { const n = m[1].split(',').map(Number); return [n[0], n[1], n[2], n[3] ?? 1]; }
  throw new Error(`couleur illisible : ${v}`);
};
const over = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
const lum = (c) => { const g = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * g(c[0]) + 0.7152 * g(c[1]) + 0.0722 * g(c[2]); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

let bad = 0;
function check(theme) {
  console.log(`— thème ${theme}`);
  const BG = { fond: vars['--bg'], panneau: vars['--panel'], 'panneau fort': vars['--raised'], saisie: vars['--field'], 'bulle utilisateur': vars['--user-bg'], code: vars['--code-bg'], flottant: vars['--raised'] };
  const FG = [
    ['texte', '--text', 4.5], ['texte atténué', '--text-muted', 4.5], ['texte discret', '--text-faint', 4.5],
    ['accent (liens, état)', '--accent-hover', 4.5], ['succès', '--ok', 4.5], ['attention', '--warn', 4.5], ['erreur', '--danger', 4.5],
    ['lien', '--link', 4.5], ['lien survolé', '--link-hover', 4.5], ['texte d’erreur', '--danger-text', 4.5],
    ['ligne d’outil', '--tool-text', 4.5], ['cible d’outil', '--tool-target', 4.5], ['diff ajouté', '--diff-add', 4.5], ['diff retiré', '--diff-del', 4.5],
  ];
  for (const [bgName, bg] of Object.entries(BG)) {
    const base = parse(bg).slice(0, 3).concat(1);
    const under = over(base, parse(vars['--bg']));
    for (const [name, token, min] of FG) {
      const fg = over(parse(`var(${token})`), under); const r = ratio(fg, under);
      const ok = r >= min; if (!ok) bad++;
      console.log(`${ok ? 'OK ' : 'BAS'} ${r.toFixed(2).padStart(5)}:1  ${name} sur ${bgName} (min ${min})`);
    }
  }
  // Composants d'interface (3:1) : anneau de focus et bordure forte contre le fond.
  for (const [name, token] of [['anneau de focus', '--accent'], ['bordure forte', '--border-strong']]) {
    const under = parse(vars['--bg']); const r = ratio(over(parse(`var(${token})`), under), under);
    const min = token === '--border-strong' ? 1.3 : 3; const ok = r >= min; if (!ok) bad++;
    console.log(`${ok ? 'OK ' : 'BAS'} ${r.toFixed(2).padStart(5)}:1  ${name} sur fond (min ${min}, indicatif pour une bordure décorative)`);
  }
  // Texte d’un bouton principal (accent) : 4,5:1.
  { const bg = parse(vars['--accent-strong']); const r = ratio(over(parse(vars['--on-accent']), bg), bg); const ok = r >= 4.5; if (!ok) bad++;
    console.log(`${ok ? 'OK ' : 'BAS'} ${r.toFixed(2).padStart(5)}:1  texte sur bouton principal (min 4.5)`); }
}
check('sombre');
// Thème clair : les variables de :root[data-theme='light'] posées sur celles du thème sombre.
{ const dark = { ...vars };
  for (const f of ['style.css']) {
    const css = fs.readFileSync(path.join(pub, f), 'utf8');
    for (const block of css.matchAll(/:root\[data-theme='light'\]\s*\{([^}]*)\}/g)) for (const m of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  }
  if (Object.keys(vars).some(k => vars[k] !== dark[k])) check('clair'); else { console.log('BAS thème clair introuvable'); bad++; }
}
process.exit(bad ? 1 : 0);
