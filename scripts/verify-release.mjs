// Exercise the actual ZIP, extracted outside the suite, with a real HTTP model fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROOT, buildRelease } from './build-release.mjs';
import { extractRelease } from './extract-release.mjs';

const release = await buildRelease();
const temporary = await fs.mkdtemp(path.join(ROOT, 'dist', 'installation propre '));
const extracted = path.join(temporary, 'extraction');
await extractRelease(release.archive, extracted);
const install = path.join(extracted, path.basename(release.archive, '.zip'));
const manifest = JSON.parse(await fs.readFile(path.join(install, 'release-manifest.json'), 'utf8'));
for (const [file, expected] of Object.entries(manifest.files)) {
  const bytes = await fs.readFile(path.join(install, file));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256, file);
}
for (const file of ['data', 'workspace', 'config/suite-mia.json', '.git', '.claude', 'oppy.config.json', 'noeud.config.json', 'atelier.config.json', 'Lancer-Noeud.ps1', 'public/noeud.ico', 'profiles', 'docs/archives', 'public/suivi.html', 'public/suivi.js']) await assert.rejects(fs.access(path.join(install, file)), { code: 'ENOENT' });
const { startFakeModel } = await import(pathToFileURL(path.join(install, 'tests/e2e-ui/fake-model.mjs')).href);
const model = await startFakeModel();
const socket = http.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r));
const port = socket.address().port; await new Promise(r => socket.close(r));
const configFile = path.join(install, 'oppy.config.json');
await fs.writeFile(configFile, JSON.stringify({ port, model: { url: model.url } }));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPPY|NOEUD|ATELIER)_/.test(key.toUpperCase())));
env.OPPY_CONFIG = configFile;
let child, logs = '', token, chatId, detached = false;
const checks = ['archive ZIP extraite sur ' + process.platform, 'intégrité de tous les fichiers', 'aucune donnée ou configuration privée'];
const base = `http://127.0.0.1:${port}`;
async function request(route, data, authorized = true) {
  return fetch(base + route, { method: data === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorized && token ? { 'X-Atelier-Token': token } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }), signal: AbortSignal.timeout(30000) });
}
async function boot(command = process.execPath, args = ['server.mjs']) {
  child = spawn(command, args, { cwd: install, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  child.on('error', error => { logs += error.message; });
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`Serveur arrêté : ${logs}`);
    try { const r = await request('/api/bootstrap'); if (r.ok) { const b = await r.json(); token = b.token; assert.equal(b.version, release.version); assert.equal(b.assistant, 'OPPY'); return; } } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Démarrage trop long : ${logs}`);
}
async function stop() {
  const current = child; child = null;
  if (!current || current.exitCode !== null || current.signalCode !== null) return;
  const exited = once(current, 'exit'); current.kill();
  await Promise.race([exited, new Promise((_, reject) => { const t = setTimeout(() => reject(new Error('Le serveur ne s’arrête pas.')), 10000); t.unref(); })]);
}
async function windowsScript(file, args = [], expectedCode = 0) {
  const process = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(install, file), ...args], { cwd: install, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; process.stdout.on('data', b => { output += b; }); process.stderr.on('data', b => { output += b; });
  const [code] = await once(process, 'exit'); assert.equal(code, expectedCode, output);
  return output;
}
try {
  const preflight = spawn(process.execPath, ['scripts/preflight.mjs'], { cwd: install, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let preflightText = ''; preflight.stdout.on('data', b => { preflightText += b; }); preflight.stderr.on('data', b => { preflightText += b; });
  assert.equal((await once(preflight, 'exit'))[0], 0, preflightText); checks.push('prérequis et accès aux données vérifiés avant démarrage');
  await boot(); checks.push('démarrage autonome avec chemin contenant des espaces');
  assert.equal((await request('/')).status, 200);
  assert.equal((await request('/api/status')).status, 200);
  const status = await (await request('/api/status')).json(); assert.equal(status.router.ok, true); assert.equal(status.voice.configured, false);
  checks.push('interface et modèle HTTP disponibles sans services de la suite');
  const diagnostic = spawn(process.execPath, ['scripts/doctor.mjs'], { cwd: install, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnosticText = ''; diagnostic.stdout.on('data', b => { diagnosticText += b; }); diagnostic.stderr.on('data', b => { diagnosticText += b; });
  assert.equal((await once(diagnostic, 'exit'))[0], 0, diagnosticText); checks.push('diagnostic de première installation');
  const duplicate = spawn(process.execPath, ['server.mjs'], { cwd: install, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let duplicateText = ''; duplicate.stderr.on('data', b => { duplicateText += b; }); duplicate.stdout.resume();
  assert.notEqual((await once(duplicate, 'exit'))[0], 0); assert.match(duplicateText, /déjà/); checks.push('second serveur refusé sur les mêmes données');
  const refused = await request('/api/sessions', { mode: 'chat' }, false); assert.equal(refused.status, 403);
  const chat = await (await request('/api/sessions', { mode: 'chat' })).json(); chatId = chat.id;
  const answer = await (await request(`/api/sessions/${chatId}/run`, { text: 'Bonjour installation propre' })).text();
  assert.match(answer, /Réponse/); checks.push('discussion par le vrai protocole du modèle');
  const project = path.join(extracted, 'mon projet'); await fs.mkdir(project);
  const work = await (await request('/api/sessions', { mode: 'work', folder: project, permission: 'ask' })).json();
  await (await request(`/api/sessions/${work.id}/run`, { text: 'Crée un fichier' })).text();
  assert.match(await fs.readFile(path.join(project, 'note-test.txt'), 'utf8'), /créé/); checks.push('travail et écriture dans un projet choisi');
  const pending = request(`/api/sessions/${work.id}/run`, { text: 'Exécute une commande' });
  let approval;
  for (let i = 0; i < 150 && !approval; i++) {
    const s = await (await request(`/api/sessions/${work.id}`)).json();
    approval = s.events.findLast(e => e.type === 'approval');
    if (!approval) await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(approval, 'La commande doit demander un accord.');
  const denied = await request(`/api/sessions/${work.id}/approve`, { callId: approval.callId, decision: 'deny' }); assert.equal(denied.status, 200);
  await (await pending).text(); checks.push('commande soumise à accord et refus respecté');
  const exported = await (await request(`/api/sessions/${chatId}/export?format=md`)).text(); assert.match(exported, /Bonjour installation propre/);
  const backup = await (await request('/api/backup')).json(); assert.ok(backup.data.sessions.length >= 2); checks.push('export et sauvegarde');
  await stop(); await boot();
  const recovered = await (await request(`/api/sessions/${chatId}`)).json(); assert.ok(recovered.messages.some(m => String(m.content).includes('Bonjour installation propre')));
  checks.push('historique retrouvé après arrêt et redémarrage');
  await stop();
  if (process.platform !== 'win32') {
    await boot('sh', ['Lancer-OPPY.sh']);
    assert.equal((await request('/api/status')).status, 200);
    checks.push('lanceur shell : démarrage autonome et arrêt propre');
    await stop();
  }
  if (process.platform === 'win32') {
    let foreignVersion = release.version;
    let foreignWorkspace = path.join(extracted, 'autre installation', 'workspace');
    const foreign = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token: 'a'.repeat(64), version: foreignVersion, assistant: 'OPPY', workspace: foreignWorkspace }));
    });
    await new Promise(r => foreign.listen(0, '127.0.0.1', r));
    try {
      const args = ['-SansFenetre', '-Port', String(foreign.address().port)];
      assert.match(await windowsScript('Lancer-OPPY.ps1', args, 1), /autre installation d'OPPY/);
      foreignWorkspace = path.join(install, 'workspace'); foreignVersion = '0.0.0';
      assert.match(await windowsScript('Lancer-OPPY.ps1', args, 1), /autre version d'OPPY/);
      checks.push('lanceur Windows : refuse une autre installation ou version sur le même port');
    } finally { await new Promise(r => foreign.close(r)); }
    detached = true;
    await windowsScript('Lancer-OPPY.ps1', ['-SansFenetre']);
    const launched = await (await request('/api/bootstrap')).json(); assert.equal(launched.version, release.version);
    checks.push('lanceur Windows : serveur détaché disponible après la fin du lanceur');
    await windowsScript('Arreter-OPPY.ps1'); detached = false;
    await assert.rejects(fetch(base + '/api/bootstrap', { signal: AbortSignal.timeout(2000) }));
    checks.push('script d’arrêt Windows : serveur arrêté et données conservées');
  }
  const report = { version: release.version, platform: process.platform, archive: release.archive, sha256: release.sha256, source: release.sourceDir, installation: install, checks, model: 'simulé, serveur HTTP réel', verifiedAt: new Date().toISOString() };
  await fs.writeFile(path.join(ROOT, 'dist', 'verification.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally { if (detached) await windowsScript('Arreter-OPPY.ps1'); await stop(); await model.close(); }
