import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { timingSafeEqual, randomBytes, randomUUID } from 'node:crypto';
import { Store, USER_LEVELS } from './src/store.mjs';
import { Workspace } from './src/workspace.mjs';
import { Connections, localEndpoint } from './src/connections.mjs';
import { Harness, TOOL_SETS, TOOL_INFO } from './src/harness.mjs';
import { McpHub } from './src/mcp.mjs';
import { checkFolder, browseFolders, createFolder, listDrives, pickFolder, gpuInfo, processStartTime, gitInfo, gitDiff, runCommand, runHook } from './src/system.mjs';
import { TrustStore } from './src/trust.mjs';
import { loadToolSettings, userMcpServers } from './src/standards.mjs';
import { loadProjectMcp } from './src/mcp.mjs';
import { fromExternalMode } from './src/tool-names.mjs';
import { toMarkdown } from './src/export.mjs';
import { buildBackup, restore as restoreBackup, folderGuard, MAX_BACKUP_BYTES } from './src/backup.mjs';
import { loadConfig, envVar } from './src/config.mjs';
import { Remote } from './src/remote.mjs';
import { Prefs, DEFAULTS as PREF_DEFAULTS } from './src/prefs.mjs';
import { Hooks } from './src/hooks.mjs';
import { changedFiles, userTurns } from './src/checkpoints.mjs';
import { listProjectFiles, searchFiles } from './src/file-index.mjs';
import { BUILTINS } from './src/slash.mjs';
import { appendNote } from './src/notes.mjs';
import { openPath } from './src/open.mjs';
import { serveMedia } from './src/media.mjs';
import { DesktopCompanion } from './src/companion.mjs';
import * as coordination from './src/coordination.mjs';
import { deliverInbox } from './src/inbox.mjs';
import { createBoard } from './src/board.mjs';
import { createAutonomy } from './src/autonomy.mjs';
import { createWorkActivity } from './src/work-activity.mjs';
import { MoodLog } from './src/mood-log.mjs';
import { ModelLoader } from './src/model-loader.mjs';
import { Automations } from './src/automations.mjs';
import { Challenges } from './src/challenges.mjs';
import { detectGame } from './src/game-detect.mjs';
import { checkCommand } from './src/permissions.mjs';
import { benchStatus, saveCriteria, requestStop, normalizeCriteria } from './src/models-bench.mjs';
import { Setup } from './src/setup.mjs';
import { Customization } from './src/customization.mjs';
import { RunHub, pipeRun } from './src/runs.mjs';
import { Images } from './src/images.mjs';
import { PcView } from './src/pc-view.mjs';
import { CallLineStore, normalizeLine, availableLines, publicLine } from './src/call.mjs';
import { youtubeOptions } from './src/youtube.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const json = (response, code, body) => { response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
// Réglages > Son travail : seulement des entrées complètes en http(s), jamais un javascript: ou un file:.
export const workPages = pages => (Array.isArray(pages) ? pages : []).flatMap(p => {
  const label = String(p?.label ?? '').trim().slice(0, 80); let url;
  try { url = new URL(String(p?.url ?? '')); } catch { return []; }
  return label && ['http:', 'https:'].includes(url.protocol) ? [{ label, url: url.href, desc: String(p?.desc ?? '').trim().slice(0, 240) }] : [];
});
async function body(request, limit = 160_000) {
  if (!(request.headers['content-type'] || '').startsWith('application/json')) throw fail('Corps JSON requis.', 415);
  let bytes = 0; const chunks = [];
  for await (const chunk of request) { bytes += chunk.length; if (bytes > limit) throw fail('Requête trop volumineuse.', 413); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('JSON invalide.'); }
}
async function rawBody(request, limit) {
  let bytes = 0; const chunks = [];
  for await (const chunk of request) { bytes += chunk.length; if (bytes > limit) throw fail('Enregistrement trop volumineux.', 413); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
// Windows cannot start code.cmd without a shell. The path was already confined to the project folder;
// cmd.exe is only used when no argument carries a shell metacharacter, otherwise a plain editor opens the file.
export function openSpawner(spawnImpl = spawn, platform = process.platform) {
  return (file, args, options) => {
    if (platform === 'win32' && file === 'code') {
      if (!args.some(a => /[&|<>^%"!\r\n]/.test(a))) return spawnImpl('cmd.exe', ['/d', '/c', 'code', ...args], options);
      const target = String(args.at(-1)).replace(args[0] === '--goto' ? /:\d+$/ : /$^/, '');
      return spawnImpl('notepad.exe', [target], options);
    }
    return spawnImpl(file, args, options);
  };
}
const PERMISSIONS = ['ask', 'plan', 'auto'];
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const ATTACHMENT_FILE = /^[a-f0-9-]{36}\.(png|jpg|webp|gif)$/;

export async function createApp({ root = ROOT, config = loadConfig(ROOT), connections, mcp = null, gpu = gpuInfo,
  dataDir = path.join(root, 'data'), workspaceDir = path.join(root, 'workspace'), opener = openPath, companion = null, setupFetch = fetch, images = null, processStart = processStartTime, pcViewer = null } = {}) {
  // Local ears and voice (Whisper / Kokoro behind an OpenAI-style API): never anything but a local address.
  const voice = config.voice?.url ? { url: localEndpoint(config.voice.url), voice: config.voice.voice || 'ff_siwis', language: config.voice.language || 'fr' } : null;
  // Live view of the assistant's own PC screen: a local page the composer button opens in a new tab.
  pcViewer ||= new PcView(config.pcView);
  const pcView = pcViewer.url;
  await fs.mkdir(dataDir, { recursive: true });
  const lockFile = path.join(dataDir, 'server.lock');
  const lockId = randomBytes(16).toString('hex');
  let lock;
  try { lock = await fs.open(lockFile, 'wx'); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let previous;
    try { previous = JSON.parse(await fs.readFile(lockFile, 'utf8')); }
    catch { throw new Error('Verrou OPPY illisible. Vérifie que le serveur est arrêté avant de retirer data/server.lock.'); }
    let alive = true;
    try { process.kill(previous.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; }
    // The system hands a dead server's number to the next program (seen 2026-11-14: ApplicationFrameHost). The
    // server that wrote the lock started before writing it; a process born after the lock cannot be that server.
    // When the start time is unknown (access denied, no tool), stay careful and keep the lock.
    if (alive) {
      const [started, written] = await Promise.all([processStart(previous.pid), fs.stat(lockFile).then(s => s.mtimeMs, () => null)]);
      if (started !== null && written !== null && started > written + 2000) alive = false;
    }
    if (alive) throw new Error('OPPY utilise déjà ces données. Ouvre son adresse existante ; un second serveur ne peut pas modifier son historique.');
    await fs.unlink(lockFile); lock = await fs.open(lockFile, 'wx');
  }
  await lock.writeFile(JSON.stringify({ pid: process.pid, id: lockId })); await lock.close();
  // Idempotent: the server's close event and the caller may both release.
  let releasing = null;
  const release = () => releasing ||= (async () => {
    try { const current = JSON.parse(await fs.readFile(lockFile, 'utf8')); if (current.id === lockId) await fs.unlink(lockFile); }
    catch (e) { if (e.code !== 'ENOENT') console.error('Impossible de libérer le verrou OPPY.'); }
  })();
  let store, workspace, prefs;
  try {
    connections ||= Connections.fromConfig(config);
    workspace = new Workspace(workspaceDir); await workspace.initialize();
    store = new Store(dataDir);
    prefs = new Prefs(dataDir);
  } catch (e) { await release(); throw e; }
  mcp ||= new McpHub(config.mcpServers || {});
  if (mcp) { mcp.setDisabled(store.state.mcpDisabled || []); mcp.setModeOff?.(prefs.get().toolsOff); }
  // Hooks get the event as JSON on stdin and their own environment, as in Claude Code (src/hooks.mjs).
  const hooks = new Hooks(config.hooks, { runCommand: runHook });
  // Projects approved by the person: their hooks, allow rules, environment and MCP servers apply (src/trust.mjs).
  const trust = new TrustStore(dataDir);
  const projectFingerprint = folder => loadToolSettings(folder, { mcpServers: loadProjectMcp(folder).servers }).fingerprint;
  if (mcp) mcp.trustCheck = folder => { const fp = folder && projectFingerprint(folder); return Boolean(fp && trust.isTrusted(folder, fp)); };
  // The person's own MCP servers of other harnesses, when the preference allows reading those files.
  const syncUserServers = () => { try { mcp?.setUserServers?.(prefs.get().userToolFiles ? userMcpServers().servers : {}); } catch { /* unreadable files: none */ } };
  syncUserServers();
  // Aide au premier démarrage : trouver un modèle, l'enregistrer dans oppy.config.json, sans redémarrer (src/setup.mjs).
  let setup, customization;
  try {
    setup = new Setup({ root, dataDir, config, connections, fetchImpl: setupFetch });
    customization = new Customization({ directory: dataDir, config, mcp, connections });
    await customization.apply();
  } catch (e) { mcp.close(); await release(); throw e; }
  const workActivity = createWorkActivity(store);  // les carrés de l'accueil du mode Travailler
  companion ||= new DesktopCompanion(config.companion);
  const ephemeralAttachments = new Map();
  // Call lines: the ordinary call, the profile's (assistant.callLines) and the person's own (Réglages › Voix, src/call.mjs).
  const callStore = new CallLineStore(dataDir);
  const profileLines = (config.assistant?.callLines || []).map(l => normalizeLine(l, { source: 'profil' })).filter(Boolean);
  const callLines = () => availableLines({ voiceConfigured: Boolean(config.voice?.url), profile: profileLines, user: callStore.list() });
  const calls = { find: id => callLines().find(l => l.id === id) || null };
  const harness = new Harness({ store, connections, workspace, dataDir, mcp, customization, ephemeralAttachments, prefs: () => prefs.get(), hooks, trust, calls, companion,
    youtube: youtubeOptions(config.youtube, voice),
    project: { instructions: config.instructions || [], skillDirs: config.skillDirs || [], commandDirs: config.commandDirs || [] } });
  // Les travaux lancés vivent ici, détachés des pages qui les suivent (src/runs.mjs).
  const runs = new RunHub();
  // A model chosen in the Réglages loads at once (src/model-loader.mjs), never in the middle of an answer.
  const modelLoader = new ModelLoader({ connections, busy: () => harness.active.size > 0 });
  // One conversation works at most once; the number of parallel works is the engine's call (canStart), when it has one.
  let settingsMutation = false;
  // Page « Images » (src/images.mjs). Une adresse mal écrite dans le profil coupe la page, pas OPPY.
  if (!images) {
    try { images = new Images(config.images || {}); }
    catch (e) { console.error('Images désactivées :', e.message); images = new Images({}); }
  }
  const canStart = session => {
    if (settingsMutation) return { ok: false, reason: 'Un réglage est en cours d’enregistrement. Réessaie dans un instant.' };
    // Une image occupe la carte graphique du modèle : le texte attend sa fin (sinon le modèle se recharge en pleine image).
    if (images.busy && images.gpu) return { ok: false, reason: 'Une image est en cours sur la carte graphique. Attends sa fin ou arrête-la dans Images.' };
    if (typeof harness.canStart === 'function') {
      const r = harness.canStart(session);
      return r?.ok === false ? { ok: false, reason: r.reason || 'Impossible de lancer ce travail maintenant.' } : { ok: true };
    }
    return harness.active.has(session.id) ? { ok: false, reason: 'Cette conversation travaille déjà.' } : { ok: true };
  };
  // The assistant's mood (profile `presence.emotions`) sampled every ten minutes, for the curves of the context window.
  const moods = connections.emotionsUrl ? new MoodLog(dataDir) : null;
  let moodTimer = null;
  if (moods) {
    const sample = async () => { const m = await connections.emotions().catch(() => null); if (m) moods.record(m); };
    moodTimer = setInterval(sample, 10 * 60_000); moodTimer.unref?.();
    setTimeout(sample, 10_000).unref?.();
  }
  // What the assistant writes first (src/inbox.mjs): checked every minute when the profile names a queue.
  let inboxTimer = null;
  if (config.inbox?.file) {
    const deliver = () => {
      try { deliverInbox({ file: config.inbox.file, store, quietHours: config.inbox.quietHours, staleHours: config.inbox.staleHours }); }
      catch (e) { console.error('Message de l’assistant non livré :', e.message); }
    };
    inboxTimer = setInterval(deliver, 60_000); inboxTimer.unref?.();
    setTimeout(deliver, 5_000).unref?.();
  }
  const mustStart = session => { if (runs.running(session.id)) throw fail('Cette conversation travaille déjà.', 409); const c = canStart(session); if (!c.ok) throw fail(c.reason, 409); };
  const needEngine = (name, what) => { if (typeof harness[name] !== 'function') throw fail(`${what} n’est pas encore disponible.`, 501); };
  const spawnForOpen = openSpawner();
  const indexCache = new Map();
  const remote = new Remote(config.remote || {});
  const board = config.board?.url ? createBoard(config.board.url) : null;
  const autonomy = config.autonomy?.url ? createAutonomy(config.autonomy.url) : null;
  const changeSettings = async (host, run) => {
    if (remote.kind(host) !== 'local') throw fail('Ces réglages se modifient depuis ce PC.', 403);
    if (settingsMutation || harness.active.size) throw fail('Un travail ou un réglage est en cours : attends sa fin pour modifier la configuration.', 409);
    settingsMutation = true;
    try { return await run(); } finally { settingsMutation = false; }
  };
  const voiceFetch = async (route, options = {}) => {
    try { return await fetch(voice.url + route, { redirect: 'error', signal: AbortSignal.timeout(120_000), ...options }); }
    catch { throw fail('Le service de voix ne répond pas.', 502); }
  };
  const attachmentsDir = path.join(dataDir, 'attachments');
  // OPPY's own data is private too: a conversation cannot open its own history.
  const folder = value => value == null || value === '' ? null : checkFolder(value, { privateFolders: [...config.privateFolders, dataDir] });
  // Automatisations (src/automations.mjs): a task the assistant runs alone, at a fixed time or every N minutes.
  const automations = new Automations({ file: path.join(dataDir, 'automations.json'), store, harness, folder,
    pickModel: () => connections.pickModel(prefs.get().model), think: () => prefs.get().think });
  automations.start();
  // Défis (src/challenges.mjs): an objective pursued alone, attempt after attempt, until a judge says it is reached.
  // Always the model already loaded: a défi never makes the router load a second one.
  // A game holds the PC: the proxy says so when its « mode jeu » is on; otherwise OPPY looks for one itself (src/game-detect.mjs).
  const challengePing = async () => { const live = await connections.ping(); if (live?.paused || live?.jeu) return live; const game = await detectGame(); return game ? { ...(live || {}), jeu: game } : live; };
  const challenges = new Challenges({ file: path.join(dataDir, 'challenges.json'), dataDir, store, harness, folder, ping: challengePing,
    checkCommand: command => checkCommand(command, { deny: prefs.get().deny || [] }), think: () => prefs.get().think,
    pickModel: async () => (await connections.models().catch(() => [])).find(m => m.loaded)?.id || connections.pickModel(prefs.get().model) });
  challenges.start();
  harness.onChallengeCommand = (s, args, root) => challenges.command(s, args, root);
  // /defi <objectif> starts commands without approvals: from this PC only. Reading or pausing works from anywhere.
  const challengeFromHere = (text, host) => {
    const m = /^\/(?:defi|goal)\s+(\S[\s\S]*)$/i.exec(String(text || '').trim());
    if (m && !/^(?:pause|stop|arr[eê]te)$/i.test(m[1].trim()) && remote.kind(host) !== 'local') throw fail('Un défi (commandes sans accord) se lance depuis ce PC. Depuis le téléphone : /defi pour voir où il en est, /defi pause ou /defi stop.', 403);
  };
  // Ténacité « toujours »: a work turn that ends with a failing check becomes a défi by itself, only when that conversation
  // already runs without approvals (a défi's attempts run in automatic permission).
  // « toujours » (default): in a conversation that already runs without approvals; « partout »: also where commands wait for
  // an approval (the person chose it in Réglages › Défis); « proposer »: a one-click banner; « jamais »: nothing.
  harness.onUnfinished = (s, { failing, answer = '' } = {}) => {
    const mode = prefs.get().tenacity; const auto = harness.permissionOf(s) === 'auto';
    if (!(mode === 'partout' || (mode === 'toujours' && auto))) return null;
    return challenges.fromSession(s, { ...(failing?.command ? { check: failing.command } : {}), context: answer });
  };

  // The project a request talks about: a work conversation's folder, an explicit folder, or the sandbox. Always checked, always confined.
  async function project(sessionId, folderPath) {
    if (sessionId != null && sessionId !== '') {
      const s = typeof sessionId === 'string' && /^[a-f0-9-]{36}$/.test(sessionId) ? store.get(sessionId) : null;
      if (!s) throw fail('Conversation introuvable.', 404);
      if (s.mode !== 'work') throw fail('Cette conversation n’a pas de dossier de travail.');
      if (!s.folder) return { session: s, dir: workspace.realRoot || workspace.root, ws: workspace };
      const dir = folder(s.folder);
      return { session: s, dir, ws: await harness.workspaceFor({ folder: dir }) };
    }
    if (folderPath != null && folderPath !== '') { const dir = folder(folderPath); return { dir, ws: await harness.workspaceFor({ folder: dir }) }; }
    return { dir: workspace.realRoot || workspace.root, ws: workspace };
  }
  async function fileIndex(dir) {
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir; const hit = indexCache.get(key);
    if (hit && Date.now() - hit.at < 10_000) return hit.entries;
    const entries = await listProjectFiles(dir);
    indexCache.set(key, { at: Date.now(), entries });
    if (indexCache.size > 12) indexCache.delete(indexCache.keys().next().value);
    return entries;
  }

  // Attachments arrive with the message: text inline, images saved once in data/attachments.
  async function attachments(list, session) {
    if (list === undefined) return { files: [], added: [] };
    if (!Array.isArray(list) || list.length > 8) throw fail('8 pièces jointes au plus.');
    const out = []; const staged = []; let textTotal = 0;
    for (const a of list) {
      const name = String(a?.name || 'pièce jointe').slice(0, 120);
      if (a?.kind === 'text') {
        if (typeof a.text !== 'string') throw fail(`Pièce jointe illisible : ${name}`);
        textTotal += a.text.length;
        if (textTotal > 200_000) throw fail('Pièces jointes texte limitées à 200 000 caractères au total.');
        out.push({ name, kind: 'text', text: a.text });
      } else if (a?.kind === 'image' && typeof a.file === 'string') {
        const memory = session.ephemeral && ephemeralAttachments.get(a.file);
        const owned = memory && (memory.owners?.has(session.id) || memory.session === session.id);
        if (!ATTACHMENT_FILE.test(a.file) || (!owned && !existsSync(path.join(attachmentsDir, a.file)))) throw fail(`Image introuvable : ${name}`);
        out.push({ name, kind: 'image', file: a.file, mime: owned ? memory.mime : a.mime || 'image/png', bytes: owned ? memory.bytes.length : a.bytes });
      } else if (a?.kind === 'image' && typeof a.dataUrl === 'string') {
        const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(a.dataUrl);
        if (!m) throw fail(`Format d’image non pris en charge : ${name} (PNG, JPEG, WebP ou GIF).`);
        const bytes = Buffer.from(m[2], 'base64');
        if (bytes.length > 8 * 1024 * 1024) throw fail(`Image trop lourde (8 Mo au plus) : ${name}`);
        const file = `${randomUUID()}.${IMAGE_TYPES[m[1]]}`;
        if (session.ephemeral) staged.push({ file, mime: m[1], bytes });
        else { await fs.mkdir(attachmentsDir, { recursive: true }); await fs.writeFile(path.join(attachmentsDir, file), bytes, { flag: 'wx' }); }
        out.push({ name, kind: 'image', file, mime: m[1], bytes: bytes.length });
      } else throw fail(`Pièce jointe inconnue : ${name}`);
    }
    const added = [];
    try { for (const image of staged) { harness.storeEphemeralAttachment(session.id, image.file, image.mime, image.bytes); added.push(image.file); } }
    catch (e) { for (const file of added) ephemeralAttachments.delete(file); throw e; }
    return { files: out, added };
  }

  // One stream owns successive turns, even when the originating page leaves.
  // Queue entries are consumed by Harness only when their user message is saved.
  const startConversation = (session, initial = null) => runs.start(session.id, async send => {
    const emit = (type, data) => {
      if (type === 'model' && data?.model && data.model !== prefs.get().model) { try { prefs.patch({ model: data.model }); } catch {} }
      send(type, data);
    };
    let options = initial;
    for (;;) {
      if (!options) {
        if (!harness.pendingMessages.list(session).length) return;
        const allowed = canStart(session);
        if (!allowed.ok) { emit('notice', { text: allowed.reason }); return; }
        const chosen = prefs.get();
        const model = await connections.pickModel(chosen.model);
        if (!model) { emit('notice', { text: 'Le message reste en attente : aucun modèle disponible.' }); return; }
        const next = harness.pendingMessages.list(session)[0];
        if (!next) return; // it may have been taken back while picking the model
        options = { text: next.text, model, includeLife: next.includeLife, think: chosen.think, attachments: next.attachments, queuedId: next.id };
      }
      const queuedId = options.queuedId;
      await harness.run(session, options, emit);
      options = null;
      if (queuedId && harness.pendingMessages.list(session).some(item => item.id === queuedId)) return;
      const stoppedByUser = session.status === 'interrupted' && session.events.findLast(e => e.type === 'interrupted')?.text === 'Arrêt demandé.';
      if (session.status !== 'done' && !stoppedByUser) return;
    }
  });

  const token = randomBytes(32).toString('hex');
  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      // Local, or one of the private remote names; never anything else (DNS rebinding).
      const host = request.headers.host || '';
      if (!remote.kind(host)) throw fail('Hôte non autorisé.', 403);
      // Retour de la connexion OpenRouter : une navigation venue d'openrouter.ai (donc « cross-site »), seulement sur ce
      // PC, avec un état que ce serveur a lui-même distribué. Le code est échangé ici ; la clé ne passe jamais par la page.
      if (request.url.startsWith('/connexion/openrouter?') && request.method === 'GET') {
        if (remote.kind(host) !== 'local') throw fail('La connexion se fait depuis ce PC.', 403);
        const q = new URL(request.url, 'http://localhost').searchParams;
        let result;
        try { result = await changeSettings(host, () => setup.finishSignIn({ state: q.get('state'), code: q.get('code'), error: q.get('error') })); }
        catch (e) { result = { ok: false, error: e.message }; }
        const page = `/connexion.html?${new URLSearchParams(result.ok ? { etat: 'ok' } : { etat: 'erreur', message: result.error })}`;
        response.writeHead(303, { Location: page, 'Cache-Control': 'no-store' }); return response.end();
      }
      const origin = request.headers.origin;
      if ((origin && origin !== remote.origin(host)) || request.headers['sec-fetch-site'] === 'cross-site') throw fail('Origine refusée.', 403);
      const url = new URL(request.url, `http://${host}`); const route = url.pathname; const method = request.method;
      if (!['GET', 'HEAD'].includes(method)) {
        const supplied = Buffer.from(String(request.headers['x-atelier-token'] || ''));
        const expected = Buffer.from(token);
        if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw fail('Session navigateur expirée. Recharge la page.', 403);
      }
      if (route === '/api/bootstrap' && method === 'GET') return json(response, 200, { token, version: VERSION, assistant: connections.name || config.assistant.name, longTools: config.longTools || [], emotions: Boolean(connections.emotionsUrl), config: config.source,
        life: Boolean(config.assistant.lifeFile && existsSync(config.assistant.lifeFile)), workspace: workspaceDir, sessions: store.list(), active: [...harness.active.keys()], prefs: prefs.get() });
      if (route === '/api/emotions' && method === 'GET') {
        const mood = await connections.emotions?.();
        if (mood) moods?.record(mood);
        return json(response, 200, { ...(mood || { emotions: [] }), history: moods?.recent(24) || [] });
      }
      if (route === '/api/status' && method === 'GET') {
        let voiceOk = false;
        if (voice) { try { voiceOk = (await fetch(voice.url + '/health', { signal: AbortSignal.timeout(1500), redirect: 'error' })).ok; } catch {} }
        const status = await connections.status(prefs.get().model);
        return json(response, 200, { ...status, load: modelLoader.view(status.models), mcp: mcp ? mcp.status() : [], voice: { configured: Boolean(voice), ok: voiceOk, voice: voice?.voice || null }, call: { lines: callLines().map(publicLine) },
          autonomy: Boolean(autonomy), images: images.configured, pcView });
      }
      // The person's own call lines (Réglages › Voix); the profile's are shown, never edited here.
      if (route === '/api/call/lines' && method === 'GET') return json(response, 200, { lines: callStore.list(), profile: profileLines.map(publicLine), voice: Boolean(config.voice?.url) });
      const lineRoute = route.match(/^\/api\/call\/lines(?:\/([a-z0-9-]{1,40}))?$/);
      if (lineRoute && method !== 'GET') {
        const [, lineId] = lineRoute;
        try {
          if (!lineId && method === 'POST') return json(response, 201, callStore.save(await body(request, 40_000)));
          if (lineId && method === 'PATCH') return json(response, 200, callStore.save(await body(request, 40_000), lineId));
          if (lineId && method === 'DELETE') { if (!callStore.remove(lineId)) throw fail('Ligne introuvable.', 404); return json(response, 200, { ok: true }); }
        } catch (e) { throw fail(e.message, e.status || 400); }
        throw fail('Route inconnue.', 404);
      }
      if (route === '/api/pc-view/start' && method === 'POST') {
        if (remote.kind(host) !== 'local') throw fail('Son PC s’ouvre depuis cet ordinateur.', 403);
        return json(response, 200, await pcViewer.open());
      }
      if (route === '/api/setup' && method === 'GET') {
        const status = await connections.status(prefs.get().model);
        return json(response, 200, { ...setup.view(), ok: status.router.ok, models: status.models.length, needed: !status.router.ok || !status.models.length,
          local: remote.kind(host) === 'local' ? setup.view().local : [], fromHere: remote.kind(host) === 'local', autonomy: Boolean(autonomy), images: images.configured });
      }
      if (route === '/api/setup/openrouter' && method === 'GET') return json(response, 200, setup.flow(url.searchParams.get('state')));
      if (route === '/api/connections' && method === 'GET') {
        if (remote.kind(host) !== 'local') throw fail('Les connexions se règlent depuis ce PC.', 403);
        return json(response, 200, setup.listConnections());
      }
      if (route === '/api/connections' && method === 'POST') {
        const b = await body(request, 16 * 1024);
        const result = await changeSettings(host, () => setup.saveConnection(b));
        if (b.activate !== false) prefs.patch({ model: connections.defaultModel || '' });
        return json(response, 200, { ...result, prefs: prefs.get() });
      }
      const connectionRoute = route.match(/^\/api\/connections\/([\w-]{1,80})(?:\/(activate))?$/);
      if (connectionRoute && ((connectionRoute[2] && method === 'POST') || (!connectionRoute[2] && method === 'DELETE'))) {
        const result = await changeSettings(host, () => connectionRoute[2] ? setup.activateConnection(connectionRoute[1]) : setup.deleteConnection(connectionRoute[1]));
        if (connectionRoute[2]) prefs.patch({ model: connections.defaultModel || '' });
        return json(response, 200, { ...result, prefs: prefs.get() });
      }
      if (route === '/api/customization' && method === 'GET') {
        if (remote.kind(host) !== 'local') throw fail('Ces réglages se consultent depuis ce PC.', 403);
        return json(response, 200, customization.view());
      }
      if (route === '/api/customization/assistant' && method === 'PATCH') {
        // The limits are expressed in characters; UTF-8 and JSON escaping can
        // require several bytes per character even for a valid form.
        const b = await body(request, 1024 * 1024);
        return json(response, 200, await changeSettings(host, () => customization.patchAssistant(b)));
      }
      if (route === '/api/customization/mcp/import' && method === 'POST') {
        const b = await body(request, 128 * 1024);
        return json(response, 200, await changeSettings(host, () => customization.importServers(b)));
      }
      const customServer = route.match(/^\/api\/customization\/mcp\/([\w.-]{1,64})$/);
      if (customServer && ['PUT', 'DELETE'].includes(method)) {
        const b = method === 'PUT' ? await body(request, 64 * 1024) : null;
        return json(response, 200, await changeSettings(host, async () => {
          const result = method === 'PUT' ? await customization.saveServer(customServer[1], b) : await customization.deleteServer(customServer[1]);
          if (method === 'PUT' && b.enabled === true) {
            store.state.mcpDisabled = (store.state.mcpDisabled || []).filter(name => name !== customServer[1]); store.save(); mcp.setDisabled(store.state.mcpDisabled);
          }
          return { ...result, ...customization.view() };
        }));
      }
      const customTool = route.match(/^\/api\/customization\/tools\/([\w-]{1,80})$/);
      if (customTool && method === 'PATCH') {
        const b = await body(request, 12 * 1024);
        return json(response, 200, await changeSettings(host, () => customization.patchTool(customTool[1], b)));
      }
      if (route.startsWith('/api/setup/') && method === 'POST') {
        // Choisir le modèle à qui parler se fait depuis ce PC, jamais depuis un téléphone relayé.
        if (remote.kind(host) !== 'local') throw fail('La connexion au modèle se règle depuis ce PC.', 403);
        if (route === '/api/setup/detect') return json(response, 200, { servers: await setup.detect() });
        const b = await body(request, 8 * 1024);
        if (route === '/api/setup/test') return json(response, 200, await setup.test(b));
        if (route === '/api/setup/save') {
          if (harness.active.size) throw fail('Un travail est en cours : attends sa fin pour changer de modèle.', 409);
          let saved; try { saved = await changeSettings(host, () => setup.save(b)); } catch (e) { throw fail(e.message, e.status || 400); }
          // Le modèle choisi devient celui de toutes les conversations (Réglages › Modèles).
          if (typeof b.model === 'string' && b.model.trim()) { try { prefs.patch({ model: b.model.trim() }); } catch { /* nom refusé par les préférences : le modèle par défaut du fichier suffit */ } }
          return json(response, 200, { ...saved, prefs: prefs.get() });
        }
        if (route === '/api/setup/openrouter') {
          try { return json(response, 200, setup.startSignIn({ port: Number(host.split(':').pop()), returnTo: remote.origin(host) })); } catch (e) { throw fail(e.message); }
        }
        // Premier démarrage, une question à la fois (public/setup.js) : images, puis identité et prompt.
        if (route === '/api/setup/images/detect') return json(response, 200, { configured: images.configured, url: images.url, servers: await setup.detectImages() });
        if (route === '/api/setup/images') {
          if (images.busy) throw fail('Une image est en cours : attends sa fin.', 409);
          let saved; try { saved = await changeSettings(host, () => setup.saveImages(b.url)); } catch (e) { throw fail(e.message, e.status || 400); }
          // The page « Images » follows at once, without a restart.
          images = new Images(config.images);
          return json(response, 200, saved);
        }
        if (route === '/api/setup/finish') {
          if (harness.active.size) throw fail('Un travail est en cours : attends sa fin.', 409);
          let done; try { done = await changeSettings(host, () => {
            // Starting with the current settings must never reset an existing name or instructions.
            const r = setup.finish(b.personalize === false ? { assistant: customization.assistant() } : b);
            if (b.personalize !== false) customization.patchAssistant(r.assistant);
            return r;
          }); } catch (e) { throw fail(e.message, e.status || 400); }
          return json(response, 200, { ok: true, assistant: customization.assistant(), marker: done.marker });
        }
        throw fail('Route inconnue.', 404);
      }
      if (route === '/api/board' && method === 'GET') return json(response, 200, board ? { configured: true, ...await board.list() } : { configured: false, jobs: [] });
      if (route === '/api/board/speed' && method === 'GET') {
        if (!board) throw fail('Aucun service de travaux configuré.', 404);
        try { return json(response, 200, await board.speed()); } catch (e) { throw fail(e.message, e.status || 502); }
      }
      if (route.startsWith('/api/board/') && method === 'POST') {
        if (!board) throw fail('Aucun service de travaux configuré.', 404);
        // Accepter une commande ou arrêter un travail : depuis ce PC seulement.
        if (remote.kind(host) !== 'local') throw fail('Les accords se donnent depuis ce PC.', 403);
        const b = await body(request, 4000);
        if (!b || typeof b !== 'object' || Array.isArray(b)) throw fail('Objet de commande requis.');
        try {
          if (route === '/api/board/answer') return json(response, 200, await board.answer(b.session, b.request, b.reply));
          if (route === '/api/board/stop') return json(response, 200, await board.stop(b.session));
          if (route === '/api/board/rush') return json(response, 200, await board.rush(b.session));
          if (route === '/api/board/enable') return json(response, 200, await board.enable(b.on));
        } catch (e) { throw fail(e.message, e.status || 502); }
        throw fail('Commande inconnue.', 404);
      }
      // La vie autonome de l'assistant (src/autonomy.mjs) : vue « Vie de … ».
      if (route.startsWith('/api/autonomy')) {
        if (!autonomy) throw fail('Aucun service de vie autonome configuré.', 404);
        const mission = /^\/api\/autonomy\/missions\/([^/]+)(\/file)?$/.exec(route);
        try {
          if (method === 'GET') {
            if (route === '/api/autonomy') return json(response, 200, await autonomy.status());
            if (route === '/api/autonomy/flux') return json(response, 200, await autonomy.flux());
            if (route === '/api/autonomy/direct') return json(response, 200, await autonomy.direct(url.searchParams.get('after')));
            if (route === '/api/autonomy/life') return json(response, 200, await autonomy.life());
            if (route === '/api/autonomy/days') return json(response, 200, await autonomy.days(url.searchParams.get('n')));
            if (route === '/api/autonomy/period') return json(response, 200, await autonomy.period(url.searchParams.get('from'), url.searchParams.get('to')));
            if (mission && !mission[2]) return json(response, 200, await autonomy.mission(mission[1]));
            if (mission) {
              const file = await autonomy.file(mission[1], url.searchParams.get('path'));
              // Un fichier écrit par l'assistant : jamais exécuté dans la page d’OPPY (SVG, HTML…).
              response.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length, 'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'" });
              return response.end(file.body);
            }
          }
          if (method === 'POST') {
            const b = await body(request, 4000);
            if (!b || typeof b !== 'object' || Array.isArray(b)) throw fail('Objet de commande requis.');
            if (route === '/api/autonomy/goals') return json(response, 200, await autonomy.addGoal(b.text));
            if (route === '/api/autonomy/goals/remove') return json(response, 200, await autonomy.removeGoal(b.id));
            if (route === '/api/autonomy/cancel') return json(response, 200, await autonomy.cancel(b.mission));
            if (route === '/api/autonomy/proposals/answer') return json(response, 200, await autonomy.answerProposal(b.proposal, b.yes));
            // 15/11 : depuis la vue en direct (aussi depuis le téléphone, comme les objectifs).
            if (route === '/api/autonomy/mission') return json(response, 200, await autonomy.startMission(b.text));
            if (route === '/api/autonomy/live') return json(response, 200, await autonomy.liveNow(b.what));
            if (route === '/api/autonomy/direction') return json(response, 200, await autonomy.setDirection(b.text));
            if (route === '/api/autonomy/free-time') return json(response, 200, await autonomy.freeTime(b.on, b.seconds));
            // Autoriser un outil qui teste une vraie cible, ouvrir un dossier : depuis ce PC seulement.
            if (['/api/autonomy/approve', '/api/autonomy/open'].includes(route) && remote.kind(host) !== 'local')
              throw fail('Ça se fait depuis ce PC.', 403);
            if (route === '/api/autonomy/approve') return json(response, 200, await autonomy.approve(b.mission, b.request, b.yes));
            if (route === '/api/autonomy/open') return json(response, 200, await autonomy.openFolder(b.mission));
          }
        } catch (e) { throw fail(e.message, e.status || 502); }
        throw fail('Commande inconnue.', 404);
      }
      if (route === '/api/companion' && method === 'GET') return json(response, 200, {
        ...(await companion.status()), local: remote.kind(host) === 'local',
        model_control: !prefs.get().toolsOff.includes('chat:desktop_companion'),
      });
      if (route === '/api/companion/avatar' && method === 'GET') {
        if (!config.companion?.directory) throw fail('Aucun compagnon configuré.', 404);
        const assets = path.join(config.companion.directory, 'assets');
        let image;
        try { image = await fs.readFile(path.join(assets, 'mia-v2-idle.png')); }
        catch { image = await fs.readFile(path.join(assets, 'mia-original-transparent.png')); }
        response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300', 'Content-Length': image.length }); return response.end(image);
      }
      if (route.startsWith('/api/companion/') && method === 'POST') {
        if (remote.kind(host) !== 'local') throw fail('Le compagnon se contrôle depuis ce PC.', 403);
        const b = await body(request, 4000);
        if (!b || typeof b !== 'object' || Array.isArray(b)) throw fail('Objet de commande requis.');
        if (route === '/api/companion/control') return json(response, 200, await companion.control(b.action));
        if (route === '/api/companion/verify') return json(response, 200, await companion.verify());
        if (route === '/api/companion/configure') return json(response, 200, await companion.configure(b));
        if (route === '/api/companion/preview') return json(response, 200, await companion.preview(b.state));
        if (route === '/api/companion/test') return json(response, 200, await companion.act(b));
        if (route === '/api/companion/event') {
          if (prefs.get().toolsOff.includes('chat:desktop_companion')) return json(response, 200, { accepted: false, disabled: true });
          const s = store.get(b.session_id);
          if (!s) throw fail('Conversation introuvable.', 404);
          if (s.mode !== 'chat') throw fail('Le compagnon accompagne la discussion (Discuter).', 400);
          return json(response, 200, companion.audioEvent(b));
        }
        throw fail('Commande du compagnon inconnue.', 404);
      }
      if (route === '/api/voice/voices' && method === 'GET') {
        if (!voice) throw fail('Aucun service de voix configuré.', 404);
        const r = await voiceFetch('/v1/audio/voices'); return json(response, r.status, await r.json().catch(() => ({})));
      }
      if (route === '/api/voice/transcribe' && method === 'POST') {
        if (!voice) throw fail('Aucun service de voix configuré.', 404);
        const type = String(request.headers['content-type'] || '').split(';')[0];
        if (!/^audio\/|^video\/webm$/.test(type)) throw fail('Un enregistrement audio est attendu.', 415);
        const audio = await rawBody(request, 25 * 1024 * 1024);
        if (audio.length < 800) throw fail('Enregistrement trop court.');
        const form = new FormData(); form.append('file', new Blob([audio], { type }), 'micro.' + (type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm'));
        form.append('model', 'whisper-1'); form.append('language', voice.language); form.append('response_format', 'json');
        const r = await voiceFetch('/v1/audio/transcriptions', { method: 'POST', body: form });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw fail(data.detail || data.error || `Transcription refusée (HTTP ${r.status}).`, 502);
        return json(response, 200, { text: String(data.text || '').trim() });
      }
      if (route === '/api/voice/speak' && method === 'POST') {
        if (!voice) throw fail('Aucun service de voix configuré.', 404);
        const b = await body(request, 40_000);
        const input = String(b.text || '').trim().slice(0, 4000); if (!input) throw fail('Rien à lire.');
        const r = await voiceFetch('/v1/audio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'kokoro', input, voice: typeof b.voice === 'string' && /^[\w.-]{1,40}$/.test(b.voice) ? b.voice : voice.voice, response_format: 'mp3', speed: Math.min(1.5, Math.max(0.7, Number(b.speed) || 1)) }) });
        if (!r.ok) throw fail(`Synthèse refusée (HTTP ${r.status}).`, 502);
        const bytes = Buffer.from(await r.arrayBuffer());
        response.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'Content-Length': bytes.length }); return response.end(bytes);
      }
      if (route === '/api/sessions' && method === 'GET') return json(response, 200, store.list());
      if (route === '/api/sessions' && method === 'POST') {
        const b = await body(request);
        if (b.permission !== undefined && (b.mode !== 'work' || !PERMISSIONS.includes(b.permission))) throw fail('Mode de permission invalide pour cette conversation.');
        if (b.call !== undefined && !callLines().some(l => l.id === b.call)) throw fail('Cet appel n’est pas disponible ici.', 400);
        let s; try { s = store.create(b.mode, b.mode === 'work' ? folder(b.folder) : null, { ephemeral: b.ephemeral === true, call: b.call || null }); } catch (e) { throw fail(e.message, 400); }
        if (b.permission !== undefined) { s.permission = b.permission; store.touch(s); }
        if (Array.isArray(b.mcpActive)) { s.mcpActive = b.mcpActive.filter(n => mcp?.servers.has(n)); store.touch(s); }
        return json(response, 201, s);
      }
      // The follow page (/suivi.html): the exchange between the people and agents working on OPPY.
      if (route === '/api/coordination' && method === 'GET') return json(response, 200, coordination.read(path.join(root, 'docs')));
      if (route === '/api/coordination' && method === 'POST') {
        const b = await body(request, 64 * 1024);
        try { return json(response, 201, { file: coordination.append(path.join(root, 'docs'), { from: b.from || 'Moi', to: b.to || 'tous', text: b.text }) }); } catch (e) { throw fail(e.message, 400); }
      }
      if (route === '/api/prefs' && method === 'GET') return json(response, 200, prefs.get());
      // The value of each preference out of the box: the Réglages mark what differs and offer « Rétablir ».
      if (route === '/api/prefs/defaults' && method === 'GET') return json(response, 200, PREF_DEFAULTS);
      // What each part (the assistant in Discuter, the code in Travailler) may use, with its switch.
      if (route === '/api/capabilities' && method === 'GET') {
        const off = new Set(prefs.get().toolsOff);
        const external = mcp ? mcp.status() : [];
        // Disabled definitions are absent from the hub, but should remain
        // visible here so the person can see why the mode switch is blocked.
        const names = new Set(external.map(m => m.name));
        for (const s of customization.view().mcpServers) if (!names.has(s.name)) {
          external.push({ name: s.name, label: s.config.label || s.name, modes: s.config.modes, state: 'off', tools: 0 });
        }
        const part = mode => ({
          builtin: TOOL_SETS[mode].map(name => ({ name, label: TOOL_INFO[name]?.[0] || name, description: TOOL_INFO[name]?.[1] || '', on: !off.has(`${mode}:${name}`) && customization.toolEnabled(name, mode),
            blocked: customization.toolEnabled(name, mode) ? null : 'Désactivé dans « Personnaliser les outils ».',
            missing: name === 'desktop_companion' && !companion.configured ? 'Aucun compagnon configuré.' : name === 'search_memory' && connections.hasMemory === false ? 'Aucune mémoire configurée.' : name === 'web_search' && connections.searxng === null ? 'Aucun moteur de recherche configuré.' : null })),
          mcp: external.filter(m => (m.modes || ['chat', 'work']).includes(mode)).map(m => ({ name: m.name, label: m.label, state: m.state, tools: m.tools,
            on: m.state !== 'off' && !off.has(`${mode}:mcp:${m.name}`), blocked: m.state === 'off' ? 'Serveur désactivé dans « Serveurs MCP ».' : null })),
        });
        return json(response, 200, { chat: part('chat'), work: part('work') });
      }
      if (route === '/api/prefs' && method === 'PATCH') {
        const b = await body(request, 20_000);
        const before = prefs.get().model; let next;
        if (Object.hasOwn(b, 'userToolFiles') && remote.kind(host) !== 'local') throw fail('La lecture des fichiers personnels des autres outils se règle depuis ce PC.', 403);
        try { next = prefs.patch(b); mcp?.setModeOff?.(next.toolsOff); if (next.toolsOff.includes('chat:desktop_companion')) companion.close(); } catch (e) { throw fail(e.message, 400); }
        if (Object.hasOwn(b, 'userToolFiles')) { syncUserServers(); harness.scans.clear(); }
        // Another model, version or context: load it now rather than at the next message (« Automatique » keeps what is loaded).
        if (Object.hasOwn(b, 'model') && next.model !== before) modelLoader.switch(next.model).catch(() => {});
        return json(response, 200, next);
      }
      // « Recharger » in the Réglages: the model in use, loaded now (reload: unload it first, for a fresh start).
      if (route === '/api/model/load' && method === 'POST') {
        const b = await body(request, 2_000);
        const id = await connections.pickModel(prefs.get().model);
        if (!id) throw fail('Aucun modèle à charger : le serveur du modèle n’en propose aucun.', 409);
        await modelLoader.switch(id, { reload: b?.reload === true });
        return json(response, 200, modelLoader.view(await connections.models().catch(() => [])));
      }
      if (route === '/api/challenges' && method === 'GET') return json(response, 200, { items: challenges.list(), tenacity: prefs.get().tenacity });
      const challengeRoute = route.match(/^\/api\/challenges(?:\/([0-9a-f-]{36}))?$/);
      if (challengeRoute && method !== 'GET') {
        const [, challengeId] = challengeRoute;
        // A défi's attempts run without approvals: like the automatic mode, it is set up from this PC only.
        if (remote.kind(host) !== 'local' && method !== 'PATCH') throw fail('Un défi (commandes sans accord) se lance depuis ce PC.', 403);
        try {
          if (!challengeId && method === 'POST') {
            const b = await body(request, 40_000);
            if (b?.session) { const s = typeof b.session === 'string' && /^[a-f0-9-]{36}$/.test(b.session) ? store.get(b.session) : null; if (!s) throw fail('Conversation introuvable.', 404); return json(response, 201, challenges.fromSession(s, b)); }
            return json(response, 201, challenges.create(b));
          }
          if (challengeId && method === 'PATCH') {
            const b = await body(request, 40_000);
            if (remote.kind(host) !== 'local' && !['pause', 'stop'].includes(b?.action)) throw fail('Depuis le téléphone : seulement mettre en pause ou arrêter.', 403);
            return json(response, 200, challenges.update(challengeId, b || {}));
          }
          if (challengeId && method === 'DELETE') { challenges.remove(challengeId); return json(response, 200, { ok: true }); }
        } catch (e) { throw fail(e.message, e.status || 400); }
        throw fail('Route inconnue.', 404);
      }
      if (route === '/api/automations' && method === 'GET') return json(response, 200, automations.list());
      const autoRoute = route.match(/^\/api\/automations(?:\/([0-9a-f-]{36}))?(?:\/(run))?$/);
      if (autoRoute && method !== 'GET') {
        const [, autoId, action] = autoRoute;
        const fromHere = remote.kind(host) === 'local';
        const guard = b => { if (b?.permission === 'auto' && !fromHere) throw fail('Le mode automatique (commandes sans accord) se règle depuis ce PC.', 403); };
        try {
          if (!autoId && method === 'POST') { const b = await body(request, 40_000); guard(b); return json(response, 201, automations.create(b)); }
          if (autoId && action === 'run' && method === 'POST') { const { session } = await automations.runNow(autoId); return json(response, 202, { session }); }
          if (autoId && !action && method === 'PATCH') { const b = await body(request, 40_000); guard(b); return json(response, 200, automations.update(autoId, b)); }
          if (autoId && !action && method === 'DELETE') { automations.remove(autoId); return json(response, 200, { ok: true }); }
        } catch (e) { throw fail(e.message, e.status || 400); }
        throw fail('Route inconnue.', 404);
      }
      if (route === '/api/hooks' && method === 'GET') {
        // The profile's hooks, plus the user's and (with ?folder=) the project's from other harnesses' settings.
        const f = url.searchParams.get('folder'); const projectFolder = f ? folder(f) : null;
        const userFiles = prefs.get().userToolFiles === true;
        const settings = loadToolSettings(projectFolder, { userFiles, mcpServers: projectFolder ? loadProjectMcp(projectFolder).servers : null });
        const trusted = !settings.fingerprint || trust.isTrusted(projectFolder, settings.fingerprint);
        const extra = settings.hooks.map(h => (h.scope === 'project' && !trusted ? { ...h, trusted: false } : h));
        return json(response, 200, { hooks: Hooks.describe(config.hooks, extra), userToolFiles: userFiles, errors: settings.errors });
      }
      // Projects whose own settings (hooks, allow rules, MCP servers…) wait for an approval, and the approved ones.
      if (route === '/api/projects/trust' && method === 'GET') {
        const recent = (store.state.folders || []).slice(0, 30);
        const items = [];
        for (const p of recent) {
          let settings; try { settings = loadToolSettings(p, { mcpServers: loadProjectMcp(p).servers }); } catch { continue; }
          if (!settings.fingerprint) continue;
          const mcpServers = Object.entries(loadProjectMcp(p).servers).map(([name, c]) => ({ name, command: c.command ? [c.command, ...(c.args || [])].join(' ') : c.url }));
          items.push({ folder: p, fingerprint: settings.fingerprint, trusted: trust.isTrusted(p, settings.fingerprint), powers: settings.powers,
            files: settings.files.filter(x => x.scope === 'project').map(x => path.relative(p, x.file).replaceAll('\\', '/')),
            hooks: settings.hooks.filter(h => h.scope === 'project').map(h => ({ event: h.event, match: h.match, command: h.command, source: h.source })),
            allow: settings.rules.allow.filter(r => r.scope === 'project').map(r => r.raw), env: Object.keys(settings.env.project),
            mode: settings.defaultMode.find(m => m.scope === 'project')?.mode || null, mcp: mcpServers });
        }
        return json(response, 200, { projects: items });
      }
      if (route === '/api/projects/trust' && (method === 'POST' || method === 'DELETE')) {
        if (remote.kind(host) !== 'local') throw fail('Un projet s’approuve depuis ce PC.', 403);
        const b = await body(request, 4_000); const p = folder(b.folder);
        if (!p) throw fail('Dossier introuvable.', 404);
        if (method === 'DELETE') { trust.revoke(p); harness.scans.clear(); return json(response, 200, { ok: true }); }
        const current = projectFingerprint(p);
        if (!current) throw fail('Ce projet ne déclare rien à approuver.', 400);
        // The approval covers exactly what the person saw: a file changed since then must be looked at again.
        if (b.fingerprint !== current) throw fail('Les réglages de ce projet ont changé depuis l’affichage : relis-les avant d’approuver.', 409);
        trust.trust(p, current); harness.scans.clear();
        return json(response, 200, { ok: true, fingerprint: current });
      }
      if (route === '/api/commands' && method === 'GET') {
        const id = url.searchParams.get('session'); const f = url.searchParams.get('folder'); const asked = url.searchParams.get('mode');
        if (asked && !['chat', 'work'].includes(asked)) throw fail('Mode inconnu.');
        let s = null;
        if (id) { s = typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) ? store.get(id) : null; if (!s) throw fail('Conversation introuvable.', 404); }
        const mode = s?.mode || asked || (f ? 'work' : null);
        const own = harness.commandsFor(s || { folder: f ? folder(f) : null });
        const builtin = BUILTINS.filter(c => !mode || c.modes.includes(mode)).map(c => ({ name: c.name, description: c.description, hint: c.hint, builtin: true, kind: c.kind, modes: c.modes }));
        const names = new Set(BUILTINS.map(c => c.name));
        return json(response, 200, [...builtin, ...own.filter(c => !names.has(c.name)).map(c => ({ name: c.name, description: c.description, hint: c.hint || '', builtin: false, kind: 'custom' }))]);
      }
      if (route === '/api/files-index' && method === 'GET') {
        const { dir } = await project(url.searchParams.get('session'), url.searchParams.get('folder'));
        return json(response, 200, searchFiles(await fileIndex(dir), String(url.searchParams.get('q') || '').slice(0, 200), 12));
      }
      if (route === '/api/jobs' && method === 'GET') {
        return json(response, 200, [...harness.jobs.jobs.values()].map(j => ({ id: j.id, command: j.command.slice(0, 200), running: j.running, exit_code: j.exit_code,
          session: j.session, title: store.get(j.session)?.title || null, started: j.started, seconds: Math.round((Date.now() - j.started) / 1000) })));
      }
      const jobRoute = route.match(/^\/api\/jobs\/(job\d{1,9})(?:\/(stop))?$/);
      if (jobRoute) {
        const job = harness.jobs.jobs.get(jobRoute[1]); if (!job) throw fail('Processus introuvable.', 404);
        if (!jobRoute[2] && method === 'GET') {
          // Reading here does not consume what the model has yet to read.
          return json(response, 200, { id: job.id, command: job.command.slice(0, 200), running: job.running, exit_code: job.exit_code, session: job.session,
            seconds: Math.round((Date.now() - job.started) / 1000), output: job.output.slice(-12_000).replace(/\r\n/g, '\n'), truncated: job.output.length > 12_000 || job.dropped > 0 || undefined });
        }
        if (jobRoute[2] && method === 'POST') { harness.jobs.stop(job.id); return json(response, 200, { id: job.id, stopped: true }); }
      }
      if (route === '/api/note' && method === 'POST') {
        const b = await body(request, 20_000);
        const { dir, ws } = await project(b.session, b.folder);
        await ws.resolve('AGENTS.md', true); // refuses a link planted in place of the file
        const r = await appendNote(dir, b.text);
        return json(response, 200, { added: r.added, path: r.added ? 'AGENTS.md' : undefined, line: r.line });
      }
      if (route === '/api/open' && method === 'POST') {
        const b = await body(request, 20_000);
        if (!['folder', 'file', 'reveal'].includes(b.kind)) throw fail('Type d’ouverture inconnu.');
        if (b.path !== undefined && typeof b.path !== 'string') throw fail('Chemin invalide.');
        if (b.kind === 'file' && !b.path) throw fail('Chemin du fichier requis.');
        const { dir, ws } = await project(b.session, b.folder);
        const target = b.path && b.path !== '.' ? await ws.resolve(b.path) : dir;
        let stat; try { stat = await fs.stat(target); } catch { throw fail('Ce chemin n’existe pas.', 404); }
        if (b.kind === 'file' && !stat.isFile()) throw fail('Ce chemin n’est pas un fichier.');
        if (b.kind === 'folder' && !stat.isDirectory()) throw fail('Ce chemin n’est pas un dossier.');
        const line = Number.isInteger(b.line) && b.line > 0 && b.line < 10_000_000 ? b.line : undefined;
        const r = await opener(b.kind, b.kind === 'file' && line ? { path: target, line } : target, { spawnImpl: spawnForOpen });
        return json(response, 200, r.ok ? { ok: true } : { ok: false, error: `Impossible d’ouvrir : ${String(r.error?.message || r.error || 'échec').split('\n')[0].slice(0, 160)}` });
      }
      if (route === '/api/git/diff' && method === 'GET') {
        const { dir } = await project(url.searchParams.get('session'), url.searchParams.get('folder'));
        const diff = await gitDiff(dir);
        return json(response, 200, diff === null ? { git: false, diff: '' } : { git: true, diff });
      }
      if (route === '/api/context' && method === 'GET') {
        const id = url.searchParams.get('session'); const f = url.searchParams.get('folder');
        const s = (id && store.get(id)) || { folder: f ? folder(f) : null };
        const scan = harness.scan(s);
        return json(response, 200, { folder: s.folder || null, instructions: scan.instructions.map(i => ({ source: i.source, chars: i.text.length })),
          skills: scan.skills.map(k => ({ name: k.name, description: k.description })), commands: harness.commandsFor(s), jobs: harness.jobs.list() });
      }
      if (route === '/api/media' && ['GET', 'HEAD'].includes(method)) return serveMedia(config.mediaDirs || [], request, response, url);
      if (route === '/api/gpu' && method === 'GET') return json(response, 200, await gpu());
      // Model bench (docs/choisir-modele.md): the campaign runs in its own process, detached from the server.
      if (route === '/api/models-bench' && method === 'GET') return json(response, 200, benchStatus(dataDir));
      if (route === '/api/models-bench/criteria' && method === 'PUT') {
        try { return json(response, 200, await saveCriteria(dataDir, await body(request, 32 * 1024))); } catch (e) { throw fail(e.message, e.status || 400); }
      }
      if (route === '/api/models-bench/start' && method === 'POST') {
        const b = await body(request, 8 * 1024);
        const phase = ['tout', 'decouvrir', 'tester', 'finale'].includes(b.phase) ? b.phase : 'tout';
        if (benchStatus(dataDir).running) throw fail('Une campagne tourne déjà.', 409);
        if (b.criteria) { try { await saveCriteria(dataDir, normalizeCriteria(benchStatus(dataDir).criteria, b.criteria)); } catch (e) { throw fail(e.message); } }
        const child = spawn(process.execPath, [path.join(root, 'scripts', 'choisir-modele.mjs'), phase, ...(b.refresh ? ['--rafraichir'] : [])],
          { cwd: root, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, OPPY_DATA: dataDir } });
        child.unref();
        return json(response, 202, { pid: child.pid, phase });
      }
      if (route === '/api/models-bench/stop' && method === 'POST') { await requestStop(dataDir); return json(response, 202, { stopping: true }); }
      if (route === '/api/users' && method === 'GET') return json(response, 200, { users: store.state.users, levels: USER_LEVELS });
      if (route === '/api/users' && method === 'POST') { const b = await body(request); return json(response, 201, store.addUser(b.name, b.level)); }
      const person = route.match(/^\/api\/users\/([a-f0-9-]{36})$/);
      if (person && method === 'PATCH') { const b = await body(request); return json(response, 200, store.updateUser(person[1], b)); }
      if (person && method === 'DELETE') { store.removeUser(person[1]); return json(response, 200, { ok: true }); }
      if (route === '/api/journal' && method === 'GET') return json(response, 200, store.journal());
      if (route === '/api/settings' && method === 'GET') {
        let bytes = 0; try { bytes = (await fs.stat(path.join(dataDir, 'atelier.json'))).size; } catch {}
        return json(response, 200, { version: VERSION, config: config.source, port: config.port, dataDir, workspaceDir, dataBytes: bytes,
          conversations: store.state.sessions.length, privateFolders: config.privateFolders, remoteHosts: config.remote?.hosts || [], remoteFile: config.remote?.file || null,
          instructions: config.instructions || [], skillDirs: config.skillDirs || [], commandDirs: config.commandDirs || [], hooks: Hooks.describe(config.hooks),
          workPages: workPages(config.workPages) });
      }
      if (route === '/api/export' && method === 'GET') {
        response.setHeader('Content-Disposition', 'attachment; filename="oppy-sauvegarde.json"');
        return json(response, 200, { version: VERSION, exported: Date.now(), users: store.state.users, sessions: store.state.sessions });
      }
      // Full backup (conversations, profiles, recent folders, preferences) and its restoration; /api/export stays for older callers.
      if (route === '/api/backup' && method === 'GET') {
        response.setHeader('Content-Disposition', `attachment; filename="oppy-sauvegarde-${new Date().toISOString().slice(0, 10)}.json"`);
        return json(response, 200, buildBackup({ store, prefs, appVersion: VERSION }));
      }
      if (route === '/api/restore' && method === 'POST') {
        const b = await body(request, MAX_BACKUP_BYTES);
        return json(response, 200, await restoreBackup({ store, prefs, mcp, dataDir, appVersion: VERSION, active: harness.active.size,
          guard: folderGuard({ privateFolders: config.privateFolders, dataDir, check: folder }) }, b.backup, { mode: b.mode, dryRun: b.dryRun === true }));
      }
      if (route === '/api/work/activity' && method === 'GET') return json(response, 200, await workActivity({ fresh: url.searchParams.get('fresh') === '1' }));
      if (route === '/api/git' && method === 'GET') {
        const f = folder(url.searchParams.get('folder')); if (!f) throw fail('Dossier requis.');
        return json(response, 200, (await gitInfo(f)) || { branch: null, dirty: 0 });
      }
      if (route === '/api/search' && method === 'GET') return json(response, 200, store.search(url.searchParams.get('q') || ''));
      if (route === '/api/folders' && method === 'GET') return json(response, 200, { recent: store.state.folders, sandbox: workspaceDir });
      if ((route === '/api/folders/browse' && method === 'GET') || (route === '/api/folders/create' && method === 'POST')) {
        // L'explorateur de dossiers : bac à sable puis racines du profil (dossier personnel sinon), jamais au-dessus.
        const home = process.env.USERPROFILE || process.env.HOME || '';
        const roots = [{ path: workspace.realRoot || workspace.root, label: 'Espace d’essai', kind: 'sandbox' },
          ...(config.folderRoots?.length ? config.folderRoots : home ? [home] : []).map(r => (typeof r === 'string' ? { path: r } : r)),
          ...(config.folderDrives === true ? listDrives() : [])];
        const privateFolders = [...config.privateFolders, dataDir];
        try {
          if (method === 'POST') { const b = await body(request, 4000); return json(response, 200, createFolder({ roots, parent: b.parent, name: b.name, privateFolders, home })); }
          return json(response, 200, browseFolders({ roots, target: url.searchParams.get('path'), privateFolders, home, withFiles: url.searchParams.get('files') === '1' }));
        } catch (e) { throw e.status ? e : fail(e.message); }
      }
      if (route === '/api/folders/check' && method === 'POST') { const b = await body(request); const f = folder(b.path); if (f) store.remember(f); return json(response, 200, { path: f }); }
      if (route === '/api/folders/forget' && method === 'POST') { const b = await body(request); store.forget(b.path); return json(response, 200, { recent: store.state.folders }); }
      if (route === '/api/folders/pick' && method === 'POST') {
        const b = await body(request);
        const picked = await pickFolder({ exe: config.folderPicker, initial: typeof b.initial === 'string' ? b.initial : '', resultDir: path.join(dataDir, 'tmp') });
        if (!picked) return json(response, 200, { path: null });
        const f = folder(picked); store.remember(f); return json(response, 200, { path: f });
      }
      const tool = route.match(/^\/api\/mcp\/([\w-]{1,64})$/);
      if (tool && method === 'POST') {
        if (!mcp?.servers.has(tool[1])) throw fail('Outil externe inconnu.', 404);
        const b = await body(request);
        const off = new Set(store.state.mcpDisabled || []);
        if (b.enabled) off.delete(tool[1]); else off.add(tool[1]);
        store.state.mcpDisabled = [...off]; store.save(); mcp.setDisabled(store.state.mcpDisabled);
        if (b.enabled) mcp.servers.get(tool[1]).start().catch(() => {});
        return json(response, 200, mcp.status());
      }
      const attachment = route.match(/^\/api\/attachments\/([\w.-]+)$/);
      if (attachment && method === 'GET') {
        if (!ATTACHMENT_FILE.test(attachment[1])) throw fail('Pièce jointe introuvable.', 404);
        const memory = ephemeralAttachments.get(attachment[1]);
        if (memory) { response.writeHead(200, { 'Content-Type': memory.mime, 'Cache-Control': 'no-store' }); return response.end(memory.bytes); }
        const bytes = await fs.readFile(path.join(attachmentsDir, attachment[1]));
        const ext = attachment[1].split('.').pop();
        response.writeHead(200, { 'Content-Type': { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext], 'Cache-Control': 'max-age=31536000, immutable' });
        return response.end(bytes);
      }
      const match = route.match(/^\/api\/sessions\/([a-f0-9-]{36})(?:\/(run|stream|cancel|steer|export|approve|answer|undo|rewind|rewind-to|revert|changes|duplicate))?$/);
      if (match) {
        const s = store.get(match[1]); if (!s) throw fail('Conversation introuvable.', 404);
        if (!match[2] && method === 'GET') {
          // Opening a conversation the assistant started reads it: its dot goes away (no touch: the list order stays).
          if (s.unread) { delete s.unread; store.save(); }
          // A conversation at work says where its live stream stands, so the page can follow it from there.
          const live = runs.live(s.id);
          if (live) {
            const last = s.messages.at(-1);
            if (last?.role === 'assistant' && live.text && (last.content || '') === live.text) live.text = '';
            if (last?.role === 'assistant' && live.thought && (last.reasoning || '') === live.thought) live.thought = '';
          }
          return json(response, 200, live ? { ...s, ...(harness.pendingMessages.list(s).length ? { status: 'running' } : {}), live } : s);
        }
        if (!match[2] && method === 'PATCH') {
          const b = await body(request);
          if ('title' in b) {
            const title = String(b.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            if (!title) throw fail('Un titre est requis.');
            s.title = title;
          }
          if (Array.isArray(b.mcpActive)) s.mcpActive = b.mcpActive.filter(n => mcp?.servers.has(n));
          for (const flag of ['pinned', 'archived']) if (flag in b) s[flag] = b[flag] === true;
          if ('permission' in b) {
            if (!PERMISSIONS.includes(b.permission)) b.permission = fromExternalMode(b.permission) || b.permission;
            if (!PERMISSIONS.includes(b.permission)) throw fail('Mode de permission inconnu : ask, plan ou auto.');
            if (s.mode !== 'work') throw fail('Le mode de permission ne concerne que le mode Travailler.');
            if (typeof harness.setPermission === 'function') harness.setPermission(s, b.permission);
            s.permission = b.permission;
          }
          if ('folder' in b) {
            if (harness.active.has(s.id)) throw fail('Attends la fin du travail pour changer de dossier.', 409);
            if (s.mode !== 'work') throw fail('Le dossier ne concerne que le mode Travailler.');
            s.folder = folder(b.folder); s.autoApprove = false; if (s.folder) store.remember(s.folder);
          }
          store.touch(s); return json(response, 200, s);
        }
        if (match[2] === 'approve' && method === 'POST') {
          const b = await body(request);
          if (typeof b.callId !== 'string' || !['allow', 'always', 'deny'].includes(b.decision)) throw fail('Décision invalide.');
          return json(response, 200, { ok: harness.approve(s.id, b.callId, b.decision) });
        }
        if (match[2] === 'answer' && method === 'POST') {
          const b = await body(request);
          if (typeof b.callId !== 'string' || typeof b.answer !== 'string' || !b.answer.trim()) throw fail('Réponse invalide.');
          return json(response, 200, { ok: harness.answer(s.id, b.callId, b.answer.trim()) });
        }
        if (match[2] === 'undo' && method === 'POST') { const b = await body(request); return json(response, 200, await harness.undo(s, String(b.callId || ''))); }
        if (match[2] === 'rewind' && method === 'POST') return json(response, 200, harness.rewind(s));
        if (match[2] === 'rewind-to' && method === 'POST') {
          const b = await body(request, 20_000);
          if (!Number.isInteger(b.index) || b.index < 0 || b.index >= s.messages.length) throw fail('Message introuvable.');
          const m = s.messages[b.index];
          if (m.role !== 'user' || m.synthetic) throw fail('Ce n’est pas un de tes messages.');
          if (harness.active.has(s.id)) throw fail('Attends la fin du travail ou arrête-le avant de revenir en arrière.', 409);
          needEngine('rewindTo', 'Le retour en arrière');
          const r = await harness.rewindTo(s, b.index, { revertFiles: b.revertFiles === true });
          return json(response, 200, { text: r?.text ?? m.shown ?? m.content, attachments: r?.attachments ?? m.attachments ?? [],
            reverted: Number(r?.reverted) || 0, skipped: Number(r?.skipped) || 0 });
        }
        if (match[2] === 'revert' && method === 'POST') {
          const b = await body(request, 20_000);
          if (b.fromIndex !== undefined && (!Number.isInteger(b.fromIndex) || b.fromIndex < 0 || b.fromIndex >= s.messages.length)) throw fail('Message introuvable.');
          if (harness.active.has(s.id)) throw fail('Attends la fin du travail ou arrête-le avant d’annuler des modifications.', 409);
          needEngine('revertAll', 'L’annulation groupée');
          const r = await harness.revertAll(s, b.fromIndex);
          return json(response, 200, { reverted: Number(r?.reverted) || 0, skipped: Number(r?.skipped) || 0 });
        }
        if (match[2] === 'changes' && method === 'GET') return json(response, 200, { files: changedFiles(s), turns: userTurns(s) });
        if (!match[2] && method === 'DELETE') {
          if (s.ephemeral && (harness.active.has(s.id) || runs.running(s.id))) {
            const run = runs.runs.get(s.id);
            if (!run) throw fail('Arrête la réponse avant de supprimer cette conversation.', 409);
            s.pending = []; s.pendingVersion = harness.pendingMessages.version(s) + 1;
            harness.cancel(s.id);
            run.done.then(() => {
              if (store.get(s.id) === s) { harness.releaseEphemeral(s.id); store.remove(s.id); }
              runs.forget(s.id);
            }).catch(() => {});
            return json(response, 202, { ok: true, pending: true });
          }
          if (harness.active.has(s.id)) throw fail('Arrête le travail avant de supprimer cette conversation.', 409);
          if (s.ephemeral) { harness.releaseEphemeral(s.id); runs.forget(s.id); }
          harness.endSession?.(s, 'other');
          store.remove(s.id); return json(response, 200, { ok: true });
        }
        if (match[2] === 'export' && method === 'GET') {
          if (url.searchParams.get('format') === 'md') {
            const md = toMarkdown(s, { assistant: config.assistant.name });
            response.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="atelier-${s.id.slice(0, 8)}.md"`, 'Cache-Control': 'no-store' }); return response.end(md);
          }
          response.setHeader('Content-Disposition', `attachment; filename="atelier-${s.id}.json"`); return json(response, 200, s);
        }
        if (match[2] === 'duplicate' && method === 'POST') {
          const copy = store.duplicate(s.id);
          if (s.ephemeral) harness.retainEphemeralImages(s.id, copy.id);
          return json(response, 201, copy);
        }
        if (match[2] === 'cancel' && method === 'POST') return json(response, 200, { cancelled: harness.cancel(s.id) });
        if (match[2] === 'steer' && method === 'POST') {
          const b = await body(request, 48 * 1024 * 1024);
          if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 24_000) throw fail('Message requis.');
          challengeFromHere(b.text, host);
          if (b.id && harness.pendingMessages.known(s, b.id)) {
            const result = harness.queueMessage(s.id, { id: b.id, text: b.text }, { allowIdle: true });
            if (harness.pendingMessages.list(s).length && !runs.running(s.id) && !harness.active.has(s.id)) startConversation(s);
            return json(response, 200, result);
          }
          if (harness.pendingMessages.list(s).length >= 10) throw fail('10 messages en attente au maximum.', 409);
          const { files } = await attachments(b.attachments, s);
          const result = harness.queueMessage(s.id, { id: b.id, text: b.text, attachments: files, includeLife: b.includeLife, later: b.later }, { allowIdle: true });
          if (!runs.running(s.id) && !harness.active.has(s.id)) startConversation(s);
          return json(response, 200, result);
        }
        if (match[2] === 'steer' && method === 'DELETE') {
          const b = await body(request, 2000);
          const items = harness.pendingMessages.remove(s, b.ids);
          harness.active.get(s.id)?.emitEvent?.('pending', { items: harness.pendingMessages.list(s), version: harness.pendingMessages.version(s) });
          return json(response, 200, { items, pending: harness.pendingMessages.list(s), pendingVersion: harness.pendingMessages.version(s) });
        }
        if (match[2] === 'run' && method === 'POST') {
          mustStart(s);
          const b = await body(request, 48 * 1024 * 1024);
          if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 24_000) throw fail('Message requis.');
          if (b.model !== undefined && (typeof b.model !== 'string' || !b.model || b.model.length > 200)) throw fail('Modèle invalide.');
          if (b.window !== undefined && b.window !== null && !(Number.isInteger(b.window) && b.window >= 1024 && b.window <= 4_000_000)) throw fail('Fenêtre du modèle invalide.');
          // A spoken message of the call screen (src/call.mjs): an ephemeral line only in an ephemeral conversation, never written to disk.
          if (b.call !== undefined && b.call !== null) {
            const line = callLines().find(l => l.id === b.call);
            if (!line) throw fail('Cet appel n’est pas disponible ici.', 400);
            if (line.ephemeral && !s.ephemeral) throw fail('Cette ligne ne s’utilise que dans une discussion éphémère, jamais écrite sur le disque.', 400);
            if (s.mode !== 'chat') throw fail('Un appel se passe dans une discussion.', 400);
          }
          if (!b.call) challengeFromHere(b.text, host);
          // The model and the thinking switch come from the settings, the same for chat and work; a caller may still force them for one message.
          const chosen = prefs.get();
          const model = b.model ?? await connections.pickModel(chosen.model);
          if (!model) throw fail('Aucun modèle disponible. Démarre le serveur du modèle, puis actualise dans Réglages.', 409);
          const { files, added } = await attachments(b.attachments, s);
          try { mustStart(s); } catch (e) { for (const file of added) ephemeralAttachments.delete(file); throw e; }
          // The run lives in the server: this response only follows it. Closing the page, losing the network or a phone
          // going to sleep unsubscribes; the work goes on, and any page picks it up again with GET …/stream?after=N.
          startConversation(s, { text: b.text, model, includeLife: b.includeLife !== false, think: typeof b.think === 'boolean' ? b.think : chosen.think, attachments: files,
            ...(b.window ? { window: b.window } : {}), ...(b.call ? { call: b.call, pickup: b.pickup === true } : {}) });
          pipeRun(runs, s.id, 0, response); return;
        }
        if (match[2] === 'stream' && method === 'GET') {
          const after = Number(url.searchParams.get('after') ?? request.headers['last-event-id'] ?? 0);
          if (!Number.isInteger(after) || after < 0) throw fail('Numéro d’événement invalide.');
          pipeRun(runs, s.id, after, response); return;
        }
      }
      // Files of a conversation's folder (its project, or the sandbox).
      const filesOf = async () => {
        const id = url.searchParams.get('session'); const s = id && store.get(id);
        if (s) return harness.workspaceFor(s);
        const f = url.searchParams.get('folder');
        return f ? harness.workspaceFor({ folder: folder(f) }) : workspace;
      };
      if (route === '/api/files' && method === 'GET') return json(response, 200, await (await filesOf()).list(url.searchParams.get('path') || '.'));
      if (route === '/api/file' && method === 'GET') return json(response, 200, await (await filesOf()).read(url.searchParams.get('path')));
      if (route === '/api/memory' && method === 'GET') return json(response, 200, connections.memory(url.searchParams.get('q') || ''));
      // Images : rien n'est gardé sur le disque, les images reviennent à la page (src/images.mjs).
      if (route === '/api/images' && method === 'GET') return json(response, 200, await images.status());
      if (route === '/api/images/progress' && method === 'GET') return json(response, 200, images.progress());
      if (route === '/api/images/cancel' && method === 'POST') return json(response, 200, await images.cancel());
      if (route === '/api/images/generate' && method === 'POST') {
        const b = await body(request, 20 * 1024 * 1024);
        if (images.gpu && harness.active.size) throw fail('Une réponse est en cours sur la carte graphique : attends sa fin, puis relance l’image.', 409);
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, await images.generate(b));
      }
      if (route === '/api/images/enhance' && method === 'POST') return json(response, 200, await images.enhance(await body(request, 64 * 1024)));
      if (route === '/api/images/describe' && method === 'POST') return json(response, 200, await images.describe(await body(request, 20 * 1024 * 1024)));
      if (route.startsWith('/api/')) throw fail('Route inconnue.', 404);
      // Static files of public/: a flat folder of known types (plus fonts/), nothing else.
      const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', svg: 'image/svg+xml; charset=utf-8', png: 'image/png', ico: 'image/x-icon', webmanifest: 'application/manifest+json; charset=utf-8', ttf: 'font/ttf' };
      const name = route === '/' ? 'index.html' : route.slice(1);
      const ext = /^(?:fonts\/)?[\w.-]+\.([a-z]+)$/.exec(name)?.[1];
      if (!ext || !TYPES[ext] || name.includes('..') || !['GET', 'HEAD'].includes(method)) throw fail('Page introuvable.', 404);
      const bytes = await fs.readFile(path.join(root, 'public', name));
      response.writeHead(200, { 'Content-Type': TYPES[ext], 'Cache-Control': ext === 'ttf' ? 'max-age=604800' : 'no-cache' }); response.end(method === 'HEAD' ? undefined : bytes);
    } catch (e) {
      if (!response.headersSent) json(response, e.status || (e.code === 'ENOENT' ? 404 : 400), { error: e.code === 'ENOENT' ? 'Fichier introuvable.' : e.message });
      else response.end();
    }
  });
  server.requestTimeout = 660_000;
  server.on('close', () => { modelLoader.close(); automations.close(); challenges.close(); clearInterval(inboxTimer); clearInterval(moodTimer); companion.close(); mcp?.close(); harness.close(); runs.close(); release(); });
  return { server, store, harness, runs, workspace, token, release, mcp, companion, setup, customization, images, challenges };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const config = loadConfig(ROOT);
  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port invalide.');
  const mcp = new McpHub(config.mcpServers);
  // OPPY_DATA (ou ses anciens noms) : un autre dossier de données, comme le promet docs/configuration.md.
  const dataDir = envVar(process.env, 'DATA') ? path.resolve(envVar(process.env, 'DATA')) : undefined;
  const app = await createApp({ config, mcp, ...(dataDir ? { dataDir } : {}) });
  app.server.on('error', async e => { mcp.close(); await app.release(); console.error(e.code === 'EADDRINUSE' ? `Le port ${port} est déjà occupé. Choisis OPPY_PORT.` : e.message); process.exitCode = 1; });
  app.server.listen(port, '127.0.0.1', () => {
    console.log(`OPPY ${VERSION} · http://127.0.0.1:${port}\nProfil : ${config.source}\nCtrl+C pour arrêter.`);
    // External tools start in the background so the first message does not wait for them.
    mcp.warm();
  });
  const stop = () => { for (const id of app.harness.active.keys()) app.harness.cancel(id); app.server.close(); app.server.closeIdleConnections(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
