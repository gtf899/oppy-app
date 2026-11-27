// Scrolling journeys: the reader must always be able to reach the end of a conversation, and a thread that
// is being written must keep following the end unless the reader left it. Fake model, synthetic data only.
// Run: node tests/e2e-ui/scroll-journeys.mjs
import assert from 'node:assert/strict';
import { setup } from './live-helpers.mjs';

const h = await setup({ viewport: [1280, 720] });
const { b, ev, click, wait, send, idle } = h;
const checks = [];
const run = async (name, fn) => { await fn(); checks.push(name); };
const metrics = () => ev(`(() => { const t = document.querySelector('#transcript'); return { sh: t.scrollHeight, ch: t.clientHeight, top: Math.round(t.scrollTop), fromEnd: Math.round(t.scrollHeight - t.scrollTop - t.clientHeight), jump: !document.querySelector('#jump-end').hidden }; })()`);
const wheel = async (deltaY, times = 1) => {
  const rect = await ev(`(() => { const r = document.querySelector('#transcript').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  for (let i = 0; i < times; i++) { await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x, y: rect.y, deltaX: 0, deltaY }); await b.wait(60); }
  await b.wait(500);
};
const settled = async () => { await idle(); for (let i = 0; i < 100 && h.server.app.harness.active.size; i++) await b.wait(50); await b.wait(700); };
try {
  await run('première conversation : le bas reste en vue pendant tout le flux, pas seulement à la fin', async () => {
    await click('#new-chat'); await send('long texte');
    const seen = [];
    for (let i = 0; i < 14; i++) { await b.wait(250); seen.push((await metrics()).fromEnd); }
    await settled();
    assert.ok(Math.max(...seen) < 120, `le fil prend du retard sur le texte pendant le flux : ${seen}`);
  });

  await run('le lecteur remonte pendant le flux : il n’est pas ramené en bas, puis « Revenir en bas »', async () => {
    await click('#new-chat'); await send('long texte');
    await wait(`document.querySelector('#transcript').scrollHeight > document.querySelector('#transcript').clientHeight + 400`);
    await wheel(-300, 2);
    const first = await metrics(); await b.wait(900); const later = await metrics();
    assert.ok(later.jump, `le bouton « Revenir en bas » apparaît : ${JSON.stringify(later)}`);
    assert.ok(later.top <= first.top + 2, `le fil a été tiré vers le bas pendant la lecture : ${first.top} puis ${later.top}`);
    await click('#jump-end'); await settled();
    assert.ok((await metrics()).fromEnd < 20, 'le bouton ramène au bout');
  });

  await run('une réponse longue suivie jusqu’au bout, puis lecture vers le haut et retour en bas à la molette', async () => {
    await click('#new-chat'); await send('long texte'); await settled();
    let m = await metrics();
    assert.ok(m.sh > m.ch + 500, 'le fil doit déborder pour que le test ait un sens');
    assert.ok(m.fromEnd < 20, `le fil suit le bas : ${JSON.stringify(m)}`);
    await wheel(-600, 3); m = await metrics();
    assert.ok(m.fromEnd > 100 && m.jump, 'le lecteur a quitté le bas : bouton « Revenir en bas » visible');
    await wheel(600, 12); m = await metrics();
    assert.ok(m.fromEnd < 20, `la molette atteint le tout bas : ${JSON.stringify(m)}`);
  });

  await run('un fil redessiné (vidé puis rempli, comme un tour suivi sans flux) reste en bas, sans « Revenir en bas »', async () => {
    await click('#new-chat'); await send('long texte'); await settled();
    assert.ok((await metrics()).fromEnd < 20, 'le fil part du bas');
    // A repaint empties the thread for an instant: the browser drops the position to the top without the reader.
    await h.ev(`(() => { const th = document.querySelector('#thread'); const kids = [...th.children]; th.replaceChildren();
      void document.querySelector('#transcript').scrollTop; return new Promise(r => requestAnimationFrame(() => { th.append(...kids); r(); })); })()`);
    await b.wait(600); const m = await metrics();
    assert.ok(m.fromEnd < 20 && !m.jump, `le fil a décroché sans geste du lecteur : ${JSON.stringify(m)}`);
  });

  await run('ouvrir une conversation plus courte après une longue : le flux suivant reste suivi', async () => {
    await click('#new-chat'); await send('court'); await settled();
    await h.ev(`document.querySelector('#transcript').scrollTop = 0`); await b.wait(300);
    await click('#new-chat'); await send('long texte');
    // The reader does nothing: the thread must stay at its end all along the stream.
    const seen = [];
    for (let i = 0; i < 12; i++) { await b.wait(250); seen.push((await metrics()).fromEnd); }
    await settled(); const end = await metrics();
    assert.ok(Math.max(...seen.slice(2)) < 120, `le fil décroche pendant le flux : ${seen}`);
    assert.ok(end.fromEnd < 20, `le fil n’est pas au bout : ${JSON.stringify(end)}`);
  });
  console.log('OK', checks.length, 'parcours :', checks.join(' | '));
} finally { await h.close(); }
