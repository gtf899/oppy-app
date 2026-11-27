// Minimal Chrome DevTools Protocol client (no dependency): headless Chrome/Edge, evaluate, screenshot.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [process.env.OPPY_BROWSER, process.env.NOEUD_BROWSER, process.env.ATELIER_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].filter(Boolean);
export const findBrowser = () => CANDIDATES.find(f => fs.existsSync(f)) || null;

export async function launch() {
  const exe = findBrowser(); if (!exe) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-cdp-'));
  const child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars=false', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = ''; child.stderr.on('data', d => { errors = (errors + d).slice(-2000); });
  let port = null;
  // A first start on a fresh machine (GitHub's runners) can take more than 10 s.
  for (let i = 0; i < 450 && !port; i++) {
    await new Promise(r => setTimeout(r, 100));
    try { port = Number(fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch {}
  }
  if (!port) { child.kill(); console.error(`Le navigateur ${exe} n’a pas ouvert son port de débogage en 45 s.${errors ? `\n${errors.trim()}` : ''}`); return null; }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const waiting = new Map(); const listeners = [];
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } else listeners.forEach(l => l(m)); };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; waiting.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Runtime.enable');
  const api = {
    send,
    async viewport(width, height, mobile = false) { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }); },
    async media(features) { await send('Emulation.setEmulatedMedia', { features }); },
    async goto(url) {
      const loaded = new Promise(r => { const l = m => { if (m.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(l), 1); r(); } }; listeners.push(l); });
      await send('Page.navigate', { url }); await loaded; await api.wait(700);
    },
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async shot(file) { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file; },
    wait: ms => new Promise(r => setTimeout(r, ms)),
    // Chrome may quit before answering Browser.close: wait 1 s at most, else the journey never ends (seen 1 run in 6).
    async close() { try { await Promise.race([send('Browser.close'), new Promise(r => setTimeout(r, 1000))]); } catch {} try { ws.close(); } catch {} child.kill(); await api.wait(300); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} },
  };
  return api;
}
