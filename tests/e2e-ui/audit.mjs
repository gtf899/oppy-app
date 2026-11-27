// UI audit: headless Chrome/Edge against a synthetic OPPY (see serve-ui.mjs). Falls back to a CSS-only
// reading of the variables when no browser is installed. Usage: node tests/e2e-ui/audit.mjs [--shots dir] [--json]
// Exit code 1 when a hard criterion fails (horizontal overflow, contrast below AA, touch targets under 36 px on mobile).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, findBrowser } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const probe = fs.readFileSync(path.join(here, 'probe.js'), 'utf8');
const args = process.argv.slice(2);
const shotsDir = args.includes('--shots') ? path.resolve(args[args.indexOf('--shots') + 1]) : null;
const asJson = args.includes('--json');

const click = sel => `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(sel.split('|')[0])})].find(e=>new RegExp(${JSON.stringify(sel.split('|')[1] || '.')}).test(e.textContent)); if(!e) throw new Error('introuvable: '+${JSON.stringify(sel)}); e.click();})()`;
const noSmooth = `document.querySelectorAll('*').forEach(e=>{e.style.scrollBehavior='auto'})`;
const SCENES = [
  { name: 'accueil', setup: '' },
  { name: 'discussion', setup: `${click('#mode-chat')}; new Promise(r=>setTimeout(r,400))`, then: click('.session-item|Discussion'), after: `document.querySelector('#transcript').scrollTop=0` },
  { name: 'travail', setup: `${click('#mode-work')}; new Promise(r=>setTimeout(r,400))`, then: click('.session-item|Corriger'), pause: 600 },
  { name: 'reglages', setup: click('#connections-button'), sections: true },
  { name: 'dialogue-fichier', setup: `document.querySelector('#folder-dialog').showModal()` },
];
const VIEWPORTS = [{ k: 'bureau-1440', w: 1440, h: 900 }, { k: 'tablette-768', w: 768, h: 1024 }, { k: 'mobile-375', w: 375, h: 812, mobile: true }, { k: 'court-600', w: 1100, h: 600 }];

async function runScene(b, base, vp, scene, results) {
  await b.viewport(vp.w, vp.h, vp.mobile);
  await b.goto(base);
  await b.eval(noSmooth);
  const grab = async label => {
    // Entry animations start at opacity 0: measure the settled state, not the first frame.
    await b.eval(`(()=>{let s=document.getElementById('audit-still');if(!s){s=document.createElement('style');s.id='audit-still';s.textContent='*,*::before,*::after{animation:none!important;transition:none!important}';document.head.append(s);}})()`); await b.wait(120);
    const r = await b.eval(probe); r.scene = `${scene.name}${label ? ':' + label : ''}`; r.vp = vp.k; r.mobile = !!vp.mobile; results.push(r);
    if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); await b.shot(path.join(shotsDir, `${vp.k}-${r.scene.replace(/[^\w-]/g, '_')}.png`)); }
  };
  try {
    if (scene.setup) { await b.eval(scene.setup); await b.wait(scene.pause || 500); }
    if (scene.then) { await b.eval(scene.then); await b.wait(scene.pause || 500); }
    if (scene.after) { await b.eval(scene.after); await b.wait(150); }
    if (scene.sections) {
      const ids = await b.eval(`[...document.querySelectorAll('.settings-item')].map(e=>e.dataset.section)`);
      for (const id of ids) { await b.eval(`document.querySelector('.settings-item[data-section="${id}"]').click()`); await b.wait(400); await grab(id); }
    } else await grab('');
  } catch (e) { results.push({ scene: scene.name, vp: vp.k, error: e.message, overflow: [], contrast: [], small: [], targets: [], clipped: [], fonts: [] }); }
}

// Fallback without a browser: contrast of the main text variables read from style.css.
function cssOnly() {
  const css = fs.readFileSync(path.join(here, '..', '..', 'public', 'style.css'), 'utf8');
  const get = n => [...css.matchAll(new RegExp(`--${n}:\s*([^;]+);`, 'g'))].at(-1)?.[1].trim();
  const col = v => { const m = v.match(/#([0-9a-f]{6})/i); if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).concat(1); const r = v.match(/rgba\(([^)]+)\)/); const p = r[1].split(',').map(Number); return [p[0], p[1], p[2], p[3]]; };
  const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const bg = col(get('bg')); const fails = [];
  for (const n of ['text', 'text-muted', 'text-faint']) { const f = col(get(n)); const m = [0, 1, 2].map(i => f[i] * f[3] + bg[i] * (1 - f[3])); const x = lum(m), y = lum(bg); const r = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); if (r < 4.5) fails.push(`${n} ${r.toFixed(2)}`); }
  return fails;
}

const server = await startUiServer(0);
const results = []; let b = null;
try {
  b = findBrowser() ? await launch() : null;
  if (!b) { const f = cssOnly(); console.log(`Pas de navigateur : lecture du CSS seulement. Contrastes insuffisants : ${f.join(', ') || 'aucun'}`); process.exitCode = f.length ? 1 : 0; }
  else for (const vp of VIEWPORTS) for (const scene of SCENES) await runScene(b, server.url, vp, scene, results);
} finally { await b?.close(); await server.close(); }

if (b !== null || results.length) {
  const hard = []; const soft = [];
  for (const r of results) {
    if (r.error) { hard.push(`${r.vp} ${r.scene} : ${r.error}`); continue; }
    if (r.page.sw > r.page.iw + 1) hard.push(`${r.vp} ${r.scene} : défilement horizontal de la page (${r.page.sw} > ${r.page.iw})`);
    for (const o of r.overflow) hard.push(`${r.vp} ${r.scene} : déborde ${o}`);
    for (const c of r.contrast) (c.ratio < 3 ? hard : soft).push(`${r.vp} ${r.scene} : contraste ${c.ratio} ${c.el} (${c.size}px) "${c.text}"`);
    if (r.mobile) for (const t of r.targets) hard.push(`${r.vp} ${r.scene} : cible tactile ${t}`);
    for (const s of r.small) soft.push(`${r.vp} ${r.scene} : police ${s}`);
    for (const c of r.clipped) soft.push(`${r.vp} ${r.scene} : texte coupé sans infobulle ${c}`);
  }
  const dedupe = a => [...new Set(a)];
  hard.splice(0, hard.length, ...dedupe(hard)); soft.splice(0, soft.length, ...dedupe(soft));
  const uniq = a => [...new Set(a.map(x => x.replace(/^\S+ \S+ : /, '')))];
  if (asJson) console.log(JSON.stringify({ hard, soft, results }, null, 1));
  else {
    console.log(`${results.length} captures mesurées. Échecs durs : ${hard.length} (${uniq(hard).length} distincts). Réserves : ${soft.length} (${uniq(soft).length} distinctes).`);
    for (const h of hard.slice(0, 60)) console.log('  DUR  ' + h);
    for (const s of soft.slice(0, 40)) console.log('  note ' + s);
  }
  process.exitCode = hard.length ? 1 : 0;
}
