// Shared setup for browser journeys that talk to the fake model server (no GPU, no real model).
import path from 'node:path';
import { launch } from './cdp.mjs';
import { startUiServer } from './serve-ui.mjs';
import { startFakeModel } from './fake-model.mjs';

export async function setup({ viewport = [1440, 900] } = {}) {
  const fake = await startFakeModel();
  const server = await startUiServer(0, { modelUrl: fake.url });
  const b = await launch(); if (!b) throw new Error('Chrome ou Edge nécessaire');
  await b.viewport(...viewport); await b.goto(server.url);
  const ev = e => b.eval(e);
  const h = {
    fake, server, b, ev,
    click: sel => ev(`document.querySelector(${JSON.stringify(sel)}).click()`),
    type: text => ev(`(()=>{const p=document.querySelector('#prompt');p.value=${JSON.stringify(text)};p.dispatchEvent(new Event('input',{bubbles:true}));p.focus();})()`),
    value: () => ev(`document.querySelector('#prompt').value`),
    wait: (expr, tries = 200) => ev(`(async()=>{for(let i=0;i<${tries};i++){if(${expr})return true;await new Promise(r=>setTimeout(r,50));}throw new Error('Attente dépassée : '+${JSON.stringify(expr)});})()`),
    text: sel => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`),
    // Real keyboard input through the DevTools protocol (focus and default actions behave as for a user).
    press: async (key, { shift = false, ctrl = false } = {}) => {
      const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowUp: 38, ArrowDown: 40, ' ': 32 };
      const modifiers = (shift ? 8 : 0) | (ctrl ? 2 : 0);
      const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: codes[key] || key.toUpperCase().charCodeAt(0), modifiers };
      const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined;
      await b.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    },
    send: async text => { await h.type(text); await h.press('Enter'); },
    idle: () => h.wait(`document.querySelector('#stop').hidden`),
    open: async id => {
      const title = server.app.store.get(id).title;
      await h.wait(`[...document.querySelectorAll('.session-item')].some(x=>x.title.startsWith(${JSON.stringify(title)}))`);
      await ev(`[...document.querySelectorAll('.session-item')].find(x=>x.title.startsWith(${JSON.stringify(title)})).click()`);
      await h.wait(`localStorage.getItem('atelier-session')===${JSON.stringify(id)}`);
    },
    async close() { await b.close(); await server.close(); await fake.close(); },
  };
  await h.wait(`document.querySelector('#model-chip').title.includes('fake-local-64k')`);
  return h;
}
