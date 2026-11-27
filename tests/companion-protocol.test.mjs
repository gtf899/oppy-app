import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DesktopCompanion } from '../src/companion.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const python = path.join(root, 'runtime', 'ow', 'Scripts', 'python.exe');
const run = promisify(execFile);

test('pont Node vers vrai moteur Python : ordre à horloge fixe, audio, mouvement et résultats, sans fenêtre', async t => {
  try { await fs.access(python); } catch { t.skip('Python de la suite absent.'); return; }
  const base = path.join(root, 'atelier', 'output', 'tests'); await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(path.join(base, 'companion-protocol-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const session = 'a'.repeat(32); const live = path.join(dir, '.local', session); const inbox = path.join(live, 'inbox');
  await fs.mkdir(inbox, { recursive: true });
  const now = Date.now();
  await fs.writeFile(path.join(dir, '.local', 'session.json'), JSON.stringify({ session }));
  await fs.writeFile(path.join(live, 'frame.json'), JSON.stringify({ session, running: true, generated_at: now / 1000 }));
  const bridge = new DesktopCompanion({ directory: dir, python }, { now: () => now, ackTimeout: 0 });
  const turn = bridge.beginTurn('discussion');
  const move = await bridge.act({ action: 'move_to', x: 25, y: 100, duration_ms: 1000 });
  assert.equal(bridge.audioEvent({ name: 'speech_start', session_id: 'discussion', turn_id: turn, playback_id: 'audio' }).accepted, true);
  assert.equal(bridge.audioEvent({ name: 'speech_end', session_id: 'discussion', turn_id: turn, playback_id: 'audio' }).accepted, true);
  bridge.finishTurn(turn, true); bridge.endTurn(turn); await bridge.serial;
  const files = (await fs.readdir(inbox)).sort();
  const packets = await Promise.all(files.map(f => fs.readFile(path.join(inbox, f), 'utf8').then(JSON.parse)));
  assert.deepEqual(packets.map(p => p.command.kind === 'event' ? p.command.name : p.command.kind),
    ['turn_start', 'move_to', 'speech_start', 'speech_end', 'reply_ready', 'turn_end']);
  const code = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from main import load_project, Inbox, atomic_json
from engine import Engine
cfg, manifest, _ = load_project(Path(sys.argv[1]))
engine = Engine(cfg, manifest)
results = Inbox(Path(sys.argv[2]) / 'inbox', sys.argv[3]).consume(engine, 0, float(sys.argv[4]))
state = engine.sample(1)
state.update(session=sys.argv[3], generated_at=float(sys.argv[4]), results=results)
atomic_json(Path(sys.argv[2]) / 'frame.json', state)
print(json.dumps({'state': state['state'], 'results': results, 'moving': engine.move is not None}))
`;
  const { stdout } = await run(python, ['-c', code, path.join(root, 'compagnon-mia'), live, session, String(now / 1000)], { windowsHide: true });
  const result = JSON.parse(stdout);
  assert.equal(result.state, 'idle'); assert.equal(result.moving, false);
  assert.deepEqual(result.results.map(r => r.status), Array(6).fill('applied'));
  const confirmed = await bridge.act({ action: 'results', id: move.id });
  assert.equal(confirmed.results.length, 1); assert.equal(confirmed.results[0].status, 'applied');
  assert.equal((await fs.readdir(inbox)).length, 0);
});
