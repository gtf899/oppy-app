// Les carrés de l'accueil du mode Travailler : messages, actions et commits comptés par jour, sans contenu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkActivity, streaks, isoDay } from '../src/work-activity.mjs';
import { gitCommits } from '../src/system.mjs';

const NOW = new Date(2026, 10, 6, 15, 0).getTime();  // 6 nov. 2026, 15 h (heure locale)
const DAY = 864e5;
const call = name => ({ id: name, type: 'function', function: { name, arguments: '{}' } });

function storeWith(sessions, folders = []) { return { state: { sessions, folders } }; }

test('compte les messages, les actions (sans update_plan) et les commits du bon jour', async () => {
  const work = { id: 'w1', mode: 'work', folder: 'D:/a', updated: NOW, messages: [
    { role: 'user', content: 'go', at: NOW - 2 * DAY },
    { role: 'assistant', content: '', at: NOW - 2 * DAY + 1000, tool_calls: [call('read_file'), call('update_plan'), call('edit_file')] },
    { role: 'user', content: '/resume', quiet: true, at: NOW - 2 * DAY + 2000 },
    { role: 'user', content: 'résumé', synthetic: true, at: NOW },
    { role: 'user', content: 'aujourd’hui', at: NOW },
  ] };
  const chat = { id: 'c1', mode: 'chat', messages: [{ role: 'user', content: 'pas compté', at: NOW }] };
  const commits = async folder => folder === 'D:/a'
    ? [{ hash: 'aaa1111', at: NOW - DAY }, { hash: 'bbb2222', at: NOW - DAY }, { hash: 'ccc3333', at: NOW - 400 * DAY }] : null;
  const activity = createWorkActivity(storeWith([work, chat]), { commits, now: () => NOW });
  const a = await activity();
  assert.equal(a.days.length, 365);
  assert.equal(a.today, '2026-11-06');
  const byDate = Object.fromEntries(a.days.map(d => [d.date, d]));
  assert.deepEqual(byDate['2026-11-04'], { date: '2026-11-04', messages: 1, actions: 2, commits: 0, total: 3, sessions: ['w1'] });
  assert.equal(byDate['2026-11-05'].commits, 2);
  assert.equal(byDate['2026-11-05'].sessions.length, 0);
  assert.equal(byDate['2026-11-06'].messages, 1);
  assert.deepEqual(a.totals, { messages: 2, actions: 2, commits: 2, total: 6, activeDays: 3, current: 3, longest: 3 });
  assert.equal(a.repos, 1);
});

test('un même commit vu depuis deux dossiers du même dépôt compte une fois ; le résultat est gardé une minute', async () => {
  let calls = 0; let t = NOW;
  const commits = async () => { calls++; return [{ hash: 'abc1234', at: NOW }]; };
  const sessions = [{ id: 'a', mode: 'work', folder: 'D:/r', updated: 2, messages: [] }, { id: 'b', mode: 'work', folder: 'D:/r/sous', updated: 1, messages: [] }];
  const activity = createWorkActivity(storeWith(sessions, ['D:/r']), { commits, now: () => t });
  const a = await activity();
  assert.equal(a.totals.commits, 1); assert.equal(a.repos, 1); assert.equal(calls, 2);  // D:/r compté une fois parmi les dossiers
  await activity(); assert.equal(calls, 2);
  t += 61_000; await activity(); assert.equal(calls, 4);
});

test('séries : en cours (aujourd’hui vide ne la casse pas) et record', () => {
  const d = totals => totals.map(total => ({ total }));
  assert.deepEqual(streaks(d([1, 1, 1, 0, 1, 1, 0])), { current: 2, longest: 3 });
  assert.deepEqual(streaks(d([1, 0, 0])), { current: 0, longest: 1 });
  assert.deepEqual(streaks(d([0, 1, 1, 1, 1])), { current: 4, longest: 4 });
  assert.equal(isoDay(new Date(2026, 0, 5, 23, 59).getTime()), '2026-01-05');
});

test('gitCommits lit les commits de l’auteur du dépôt sur toutes les branches', { skip: !hasGit() }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noeud-commits-'));
  try {
    const g = (...args) => execFileSync('git', ['-C', dir, ...args], { windowsHide: true, stdio: 'pipe' });
    g('init', '-q'); g('config', 'user.email', 'moi@example.test'); g('config', 'user.name', 'Moi');
    g('commit', '-q', '--allow-empty', '-m', 'un');
    g('-c', 'user.email=autre@example.test', 'commit', '-q', '--allow-empty', '-m', 'pas le mien');
    g('checkout', '-q', '-b', 'branche'); g('commit', '-q', '--allow-empty', '-m', 'deux');
    g('checkout', '-q', '-');
    const list = await gitCommits(dir, Date.now() - DAY);
    assert.equal(list.length, 2);
    assert.ok(list.every(c => /^[0-9a-f]{40}$/.test(c.hash) && Math.abs(c.at - Date.now()) < 120_000));
    assert.equal(await gitCommits(path.join(dir, 'absent'), 0), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function hasGit() { try { execFileSync('git', ['--version'], { windowsHide: true, stdio: 'pipe' }); return true; } catch { return false; } }
