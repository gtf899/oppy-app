// Native dropdowns and action menus, with real mouse/key input. Synthetic OPPY only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';

const output = path.resolve('output', 'menus'); await fs.mkdir(output, { recursive: true });
const server = await startUiServer(0);
const b = await launch();
if (!b) { await server.close(); throw new Error('Chrome ou Edge nécessaire.'); }
const checks = [];
const lang = 'select[data-setting-label="Langue"]';
const section = '.settings-section-picker select';
const wait = expression => b.eval(`(async()=>{for(let i=0;i<120;i++){if(${expression})return;await new Promise(r=>setTimeout(r,50));}throw new Error(${JSON.stringify(expression)});})()`);
const click = async selector => {
  await b.eval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'})`);
  const point = await b.eval(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
};
const key = async (key, code) => {
  for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
};
const escape = () => key('Escape', 27);
const down = () => key('ArrowDown', 40);
const enter = () => key('Enter', 13);
const route = async page => {
  await b.eval(`location.hash='#reglages/${page}'`);
  await wait(`document.querySelector('#settings-body')?.dataset.section===${JSON.stringify(page)} && !document.querySelector('#settings-body')?.matches('[aria-busy="true"]')`);
  await b.wait(100);
};
const shot = name => b.shot(path.join(output, `${name}.png`));
const appearance = patch => b.eval(`import('/appearance.js').then(m=>m.setAppearance(${JSON.stringify(patch)}))`);
const read = selector => b.eval(`(()=>{const s=document.querySelector(${JSON.stringify(selector)}),p=getComputedStyle(s,'::picker(select)'),root=getComputedStyle(document.documentElement);return {open:s.matches(':open'),appearance:getComputedStyle(s).appearance,bg:p.backgroundColor,color:p.color,font:p.fontFamily,border:p.borderTopColor,raised:root.getPropertyValue('--raised').trim(),text:root.getPropertyValue('--text').trim(),accent:root.getPropertyValue('--accent').trim(),checked:getComputedStyle(s.selectedOptions[0]).color};})()`);

try {
  await b.viewport(1440, 900); await b.goto(server.url);
  await appearance({ boot: false, reduceMotion: true });
  await route('general');
  assert.equal(await b.eval(`CSS.supports('appearance','base-select')`), true, 'le navigateur de vérification doit permettre de voir la liste personnalisée');
  await click(lang); await wait(`document.querySelector(${JSON.stringify(lang)}).matches(':open')`);
  await shot('sombre-langues');
  const dark = await read(lang);
  assert.equal(dark.bg, 'rgb(24, 28, 25)'); assert.equal(dark.appearance, 'base-select');
  assert.match(dark.font, /Cascadia/);
  await down(); await enter();
  await wait(`document.documentElement.lang==='en'`);
  assert.equal(await b.eval(`JSON.parse(localStorage.getItem('noeud.appearance')).language`), 'en');
  await b.goto(server.url + '/?menus=reload#reglages/general');
  assert.equal(await b.eval(`document.documentElement.lang`), 'en');
  await click(lang); await down(); await escape();
  assert.equal(await b.eval(`document.documentElement.lang`), 'en', 'Échap abandonne le choix');
  assert.equal(await b.eval(`document.activeElement.matches(${JSON.stringify(lang)})`), true, 'le focus revient au contrôle');
  await click(lang); await click('.settings-head h1');
  assert.equal((await read(lang)).open, false, 'un clic extérieur referme la liste');
  checks.push('liste native : souris, clavier, sauvegarde, rechargement, Échap et clic extérieur');

  await appearance({ language: 'fr' }); await route('appearance');
  const theme = 'select[data-setting-label="Thème"]';
  await click(theme); await key('End', 35); await enter();
  await wait(`document.documentElement.dataset.theme==='light'`);
  await route('general'); await click(lang); await shot('clair-langues');
  assert.equal((await read(lang)).bg, 'rgb(255, 255, 255)'); await escape();
  for (const theme of ['dark', 'light']) for (const accent of ['amber', 'sage', 'copper', 'slate', 'rose']) {
    await appearance({ theme, accent }); await click(lang);
    assert.equal(await b.eval(`(()=>{const s=document.querySelector(${JSON.stringify(lang)}),probe=document.createElement('span');probe.style.color='var(--accent)';document.body.append(probe);const equal=getComputedStyle(s.selectedOptions[0]).color===getComputedStyle(probe).color;probe.remove();return equal;})()`), true, `${theme}/${accent} : sélection dans la couleur choisie`);
    await escape();
  }
  checks.push('thème changé depuis le menu et cinq accents dans les deux thèmes');

  for (const page of ['appearance', 'mia', 'model', 'voice', 'agent', 'permissions', 'connections', 'users', 'challenges']) {
    await route(page);
    assert.deepEqual(await b.eval(`[...document.querySelectorAll('#settings-body select')].filter(s=>s.getClientRects().length).filter(s=>getComputedStyle(s).appearance!=='base-select').map(s=>s.getAttribute('aria-label'))`), [], page);
  }
  checks.push('sélecteurs partagés sur les pages de réglages, modèles et formulaires');

  await appearance({ theme: 'dark', accent: 'amber' });
  for (const [width, height] of [[1024, 768], [390, 844], [320, 700]]) {
    await b.viewport(width, height, width < 720); await route('general');
    await click(section); await shot(`sections-${width}`);
    await key('Home', 36); await down(); await enter();
    await wait(`location.hash==='#reglages/appearance'`);
    await route('general'); await click(lang);
    const bounds = await b.eval(`(()=>{const s=document.querySelector(${JSON.stringify(lang)}),o=s.options[0].getBoundingClientRect();return {left:o.left,right:o.right,top:o.top,height:o.height,width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth};})()`);
    assert.ok(bounds.left >= 0 && bounds.right <= width, JSON.stringify(bounds));
    assert.equal(bounds.overflow, false);
    if (width < 720) assert.ok(bounds.height >= 40, 'options tactiles');
    if (width === 390) await shot('telephone-langues');
    await escape();
  }
  checks.push('navigation des réglages et listes sur tablette, téléphone et écran de 320 px');

  // Stress the actual shared selector without saving invented values.
  await b.eval(`(()=>{const l=document.querySelector(${JSON.stringify(lang)}).parentElement.cloneNode(true);l.id='long-menu';const s=l.querySelector('select');s.removeAttribute('data-setting-label');for(const o of [...s.options])o.remove();for(let i=0;i<30;i++){const o=new Option(i===2?'Un nom de modèle particulièrement long, avec un contexte et une variante qui doivent rester lisibles sur téléphone':'Choix '+i,String(i));o.disabled=i===1;s.append(o);}document.querySelector('#settings-body').prepend(l);})()`);
  await click('#long-menu select'); await down(); await enter();
  assert.equal(await b.eval(`document.querySelector('#long-menu select').value`), '2', 'le clavier saute une option désactivée');
  assert.equal(await b.eval(`(()=>{const s=document.querySelector('#long-menu select'),text=s.querySelector('selectedcontent');return text.textContent===s.selectedOptions[0].textContent && text.scrollWidth>text.clientWidth && getComputedStyle(text).textOverflow==='ellipsis';})()`), true, 'le libellé fermé est synchronisé et tronqué');
  await click('#long-menu select'); await shot('telephone-libelle-long');
  assert.equal(await b.eval(`document.documentElement.scrollWidth<=innerWidth`), true);
  await key('End', 35); await enter();
  assert.equal(await b.eval(`document.querySelector('#long-menu select').value`), '29', 'la fin d’une longue liste reste accessible');
  await b.eval(`document.querySelector('#long-menu select').disabled=true`); await click('#long-menu select');
  assert.equal(await b.eval(`document.querySelector('#long-menu select').matches(':open')`), false);
  checks.push('libellé long, liste défilante, options et contrôle désactivés');

  await b.viewport(1440, 900); await b.eval(`document.querySelector('.settings-back').click()`); await b.wait(200);
  await click('#plus-btn'); await wait(`!document.querySelector('#plus-menu').hidden`);
  await down(); await shot('menu-actions');
  assert.equal(await b.eval(`getComputedStyle(document.querySelector('#plus-menu')).backgroundColor`), dark.bg);
  await escape();
  await click('.row-more'); await wait(`document.querySelector('.ctxmenu')`); await down(); await shot('menu-conversation');
  assert.equal(await b.eval(`getComputedStyle(document.querySelector('.ctxmenu')).backgroundColor`), dark.bg);
  await escape();
  await b.eval(`const p=document.querySelector('#prompt');p.value='/';p.dispatchEvent(new Event('input',{bubbles:true}));p.focus()`);
  await wait(`!document.querySelector('#slash-menu').hidden`); await down(); await shot('menu-commandes');
  assert.equal(await b.eval(`getComputedStyle(document.querySelector('#slash-menu')).backgroundColor`), dark.bg);
  await b.media([{ name: 'hover', value: 'none' }]);
  assert.notEqual(await b.eval(`getComputedStyle(document.querySelector('#slash-menu .active')).backgroundColor`), 'rgba(0, 0, 0, 0)', 'sélection visible sans survol');
  checks.push('menus +, conversations et commandes : fond commun et repères clavier');
  console.log(JSON.stringify({ ok: true, checks, captures: output }, null, 2));
} finally { await b.close(); await server.close(); }
