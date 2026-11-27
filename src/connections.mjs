import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { providerProtocol, providerUrl, providerHeaders, providerModels, compatibleRequest, anthropicRequest, anthropicResponse } from './provider-protocol.mjs';
import { recommendedPrompt } from './system-prompt.mjs';

export function localEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash)
    throw new Error('Seules les adresses HTTP locales sont admises.');
  return url.origin;
}
// A remote OpenAI-compatible API is allowed only when the profile says so, and only over HTTPS.
export function modelEndpoint(value, allowRemote) {
  const url = new URL(value);
  // A local gateway can expose the compatible API below a prefix, e.g.
  // /proxy/openai/v1. Validate the host as before but keep that prefix.
  if (!allowRemote || url.protocol === 'http:') {
    const origin = localEndpoint(value);
    return origin + url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('Adresse du modèle invalide.');
  if (url.protocol !== 'https:') throw new Error('Un modèle distant doit être en HTTPS.');
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
}

// The routers of the suite name their context size ('…-128k'); anything else is unknown.
export function contextWindow(id) {
  const m = /(?:^|[-_])(\d{2,3})k(?:$|[-_])/i.exec(String(id)); return m ? Number(m[1]) * 1024 : null;
}

// The model a turn uses: the one chosen in the settings while the router still offers it, else the one already
// loaded (switching can force a reload), else the profile default, else the first one. Null when none is offered.
export function pickModel(models, preferred = '', fallback = null) {
  const by = id => (id ? models.find(m => m.id === id) : undefined);
  return (by(preferred) || models.find(m => m.loaded) || by(fallback) || models[0])?.id ?? null;
}

// Words worth searching: no duplicates, no tiny or filler words (they match every fact), at most 8.
const FILLER = new Set(['les', 'des', 'une', 'que', 'qui', 'est', 'pas', 'pour', 'dans', 'avec', 'sur', 'par', 'mon', 'ton', 'son', 'ses', 'mes', 'tes', 'aux', 'ces', 'cet', 'cette', 'plus', 'tout', 'tous', 'the', 'and']);
export function searchWords(query) {
  const all = [...new Set(String(query).trim().split(/\s+/).filter(Boolean).map(w => w.toLowerCase()))];
  const useful = all.filter(w => w.length >= 3 && !FILLER.has(w));
  return (useful.length ? useful : all).slice(0, 8);
}

const GENERIC_PERSONA = name => recommendedPrompt(name).systemPrompt;

export class Connections {
  // Everything comes from the profile (src/config.mjs); with nothing given, a neutral assistant on a local server.
  constructor({ router, anima, personaFile, lifeFile, memoryDb, searxng = null, name = 'OPPY',
    allowRemote = false, forbiddenUrls = [], apiKey = process.env.OPPY_API_KEY ?? process.env.NOEUD_API_KEY ?? process.env.ATELIER_API_KEY, protocol = null, fetchImpl = fetch, defaultModel = null, activity = null, context = null, emotions = null, addendumFile = null, reminderFile = null, sampling = {}, workSampling = {}, timeNotes = false } = {}) {
    // The day, hour and silence before each message the person writes, in chat (see timeNote in harness.mjs).
    this.timeNotes = timeNotes === true;
    this.addendumFile = addendumFile || null; this.reminderFile = reminderFile || null;
    // Extra sampling fields for the model request (min_p, presence_penalty…): plain numbers only.
    const numbers = o => Object.fromEntries(Object.entries(o && typeof o === 'object' && !Array.isArray(o) ? o : {}).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && typeof v === 'number' && Number.isFinite(v)));
    this.sampling = numbers(sampling);
    // The same for the work mode, per kind of step ({ thinking, direct }), laid over WORK_SAMPLING (harness.mjs).
    this.workSampling = { thinking: numbers(workSampling?.thinking), direct: numbers(workSampling?.direct) };
    // profileName : le nom que donne le profil (et son fichier de personnalité) ; this.name suit les Réglages.
    this.name = name; this.profileName = name; this.defaultModel = typeof defaultModel === 'string' && defaultModel ? defaultModel : null;
    this.router = modelEndpoint(router || 'http://127.0.0.1:8080', allowRemote);
    this.protocol = providerProtocol(this.router, protocol);
    this.providerScope = {};
    this.anima = anima ? new URL(anima).href : null;
    this.personaFile = personaFile || null;
    this.lifeFile = lifeFile || null;
    this.memoryDb = memoryDb || null;
    this.searxng = searxng ? localEndpoint(searxng) : null;
    this.fetch = fetchImpl; this.key = apiKey || null;
    this.activityUrl = activity ? localEndpoint(activity) + new URL(activity).pathname : null;
    this.contextUrl = context ? localEndpoint(context) + new URL(context).pathname : null;
    this.emotionsUrl = emotions ? localEndpoint(emotions) + new URL(emotions).pathname : null;
    // Never send model requests through a proxy that would record them elsewhere (the suite's Home proxy).
    this.forbiddenUrls = forbiddenUrls;
    if (forbiddenUrls.some(f => new URL(f).origin === new URL(this.router).origin)) throw new Error('Cette adresse est un proxy de production : utilise le routeur du modèle directement.');
  }
  // A new model server chosen at the first start (src/setup.mjs): every turn after this one uses it, no restart.
  reconfigure({ router, apiKey = null, allowRemote = false, defaultModel = null, protocol = null }) {
    const next = modelEndpoint(router, allowRemote);
    const nextProtocol = providerProtocol(next, protocol);
    if (this.forbiddenUrls.some(f => new URL(f).origin === new URL(next).origin)) throw new Error('Cette adresse est un proxy de production : utilise le routeur du modèle directement.');
    this.router = next; this.key = apiKey || null;
    this.protocol = nextProtocol;
    this.providerScope = {};
    this.defaultModel = typeof defaultModel === 'string' && defaultModel ? defaultModel : null;
  }
  static fromConfig(config) {
    return new Connections({ name: config.assistant.name, router: config.model.url, apiKey: config.model.apiKey, allowRemote: config.model.allowRemote, protocol: config.model.protocol,
      forbiddenUrls: config.model.forbiddenUrls || [], anima: config.presence?.health, personaFile: config.assistant.personaFile || '',
      lifeFile: config.assistant.lifeFile || '', memoryDb: config.memory.sqlite || '', searxng: config.search.searxng, defaultModel: config.model.default, activity: config.presence?.activity, context: config.presence?.context, emotions: config.presence?.emotions,
      addendumFile: config.assistant.addendumFile, reminderFile: config.assistant.reminderFile,
      sampling: config.model.sampling, workSampling: config.model.workSampling, timeNotes: config.assistant.timeNotes });
  }
  // Tells the suite's proxy that a model request is under way, so its idle timer does not unload the
  // model in the middle of a OPPY answer, and learns whether a game holds the GPU (mode jeu).
  // Never blocks a turn: no proxy, no answer, no change.
  async ping() {
    if (!this.activityUrl) return null;
    try {
      const r = await this.fetch(this.activityUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(1500), redirect: 'error' });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  }
  // What the assistant should know right now: `text` (mood, machine, news of its tasks) for the person's last message
  // only, and `reminder`, which replaces the profile's reminder while it is set (a role-play game under way).
  // Asked once per turn; no service, no answer in time: nothing, the turn goes on.
  async liveContext(last = '') {
    const none = { text: '', reminder: '' };
    if (!this.contextUrl) return none;
    try {
      const r = await this.fetch(this.contextUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dernier: String(last) }), signal: AbortSignal.timeout(1500), redirect: 'error' });
      const body = r.ok ? await r.json() : null;
      const pick = v => (typeof v === 'string' ? v.slice(0, 4000) : '');
      return { text: pick(body?.texte), reminder: pick(body?.rappel).trim() };
    } catch { return none; }
  }
  // The assistant's mood right now, for the context window: names and percentages only, nothing else passes.
  async emotions() {
    if (!this.emotionsUrl) return null;
    try {
      const r = await this.fetch(this.emotionsUrl, { signal: AbortSignal.timeout(1500), redirect: 'error' });
      const body = r.ok ? await r.json() : null;
      if (!body || typeof body !== 'object') return null;
      const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
      const pct = v => (Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
      const emotions = (Array.isArray(body.emotions) ? body.emotions : []).slice(0, 12)
        .map(e => ({ name: text(e?.nom, 40), value: pct(e?.valeur), usual: pct(e?.normale) }))
        .filter(e => e.name && e.value !== null);
      return { mood: text(body.humeur, 60), reason: text(body.raison, 200), intensity: pct(body.intensite), emotions };
    } catch { return null; }
  }
  headers() { return providerHeaders(this.key, this.protocol); }
  async json(url) {
    const response = await this.fetch(url, { headers: this.headers(), signal: AbortSignal.timeout(3500), redirect: 'error' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
  async models() {
    const models = await providerModels(this.fetch, this.router, this.key, this.protocol, 3500);
    // `state` is the router's own word (loaded, loading, unloaded, sleeping…), `failed` when its last load crashed.
    return models.filter(m => m && typeof m.id === 'string').map(m => { const state = typeof m.status === 'string' ? m.status : m.status?.value || null;
      return { id: m.id, loaded: state === 'loaded', state, failed: m.status?.failed === true, context: m.meta?.n_ctx_train || null, window: contextWindow(m.id) }; });
  }
  // Load / unload one model of a llama.cpp router (llama-server --models-preset). 'unsupported' when the server
  // has no such route (a plain llama-server or a remote API: it loads at the first message), 'running' when the
  // router says it is already there. The router answers once the old model is gone and the new one is starting.
  async loadModel(id) { return this.#routerCall('/models/load', id, 'model is already running', 'running'); }
  async unloadModel(id) { return this.#routerCall('/models/unload', id, 'model is not running', 'stopped'); }
  async #routerCall(route, id, known, word) {
    const r = await this.fetch(this.router + route, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', ...this.headers() },
      body: JSON.stringify({ model: String(id) }), signal: AbortSignal.timeout(120_000) });
    if (r.ok) return 'ok';
    const text = await r.text().catch(() => '');
    if (text.includes(known)) return word;
    if ([404, 405, 501].includes(r.status) && !/model is not found/i.test(text)) return 'unsupported';
    let message = ''; try { message = JSON.parse(text)?.error?.message || ''; } catch {}
    throw new Error(message ? `Le serveur du modèle refuse : ${message}` : `Le serveur du modèle a répondu ${r.status}.`);
  }
  get hasMemory() { return Boolean(this.memoryDb && fs.existsSync(this.memoryDb)); }
  get hasPersona() { return Boolean(this.personaFile && fs.existsSync(this.personaFile)); }
  // The model to use for the next message, given the one chosen in the settings (empty: automatic).
  // When the router cannot be reached the choice is kept as it is: the turn then reports the router's own error.
  selectModel(list, preferred = '') {
    // Hosted APIs may not expose every model through discovery. An explicit ID
    // must remain authoritative rather than silently switching the user's model.
    if (this.router.startsWith('https:') && (preferred || this.defaultModel)) return preferred || this.defaultModel;
    return pickModel(list, preferred, this.defaultModel);
  }
  async pickModel(preferred = '') {
    try { return this.selectModel(await this.models(), preferred); } catch { return preferred || this.defaultModel || null; }
  }
  async status(preferred = '') {
    const [models, presence] = await Promise.allSettled([this.models(), this.anima ? this.json(this.anima) : Promise.reject(new Error('absent'))]);
    const list = models.status === 'fulfilled' ? models.value : [];
    return {
      assistant: this.name,
      router: { ok: models.status === 'fulfilled', url: this.router, error: models.status === 'rejected' ? 'Serveur du modèle inaccessible. Démarre-le, puis actualise.' : null },
      anima: { ok: presence.status === 'fulfilled', url: this.anima, configured: Boolean(this.anima) },
      models: list,
      defaultModel: this.defaultModel,
      selectedModel: this.selectModel(list, preferred),
      persona: this.hasPersona,
      memory: this.hasMemory,
      search: Boolean(this.searxng),
    };
  }
  persona(includeLife) {
    let text = this.hasPersona ? fs.readFileSync(this.personaFile, 'utf8').slice(0, 50_000) : GENERIC_PERSONA(this.name);
    if (includeLife && this.lifeFile && fs.existsSync(this.lifeFile))
      text += '\n\n[Instantané de ta vie, lu sans modification]\n' + fs.readFileSync(this.lifeFile, 'utf8').slice(0, 14_000);
    // Renommée dans les Réglages alors que le fichier de personnalité dit l'ancien nom : on le lui dit, en une ligne.
    if (this.hasPersona && this.name && this.profileName && this.name !== this.profileName)
      text += `\n\n[Ton nom] L’utilisateur t’a donné un nouveau nom : tu t’appelles maintenant ${this.name}, plus ${this.profileName}. Garde tout le reste de ta personnalité.`;
    const extra = this.#read(this.addendumFile, 4000); if (extra) text += '\n\n' + extra;
    return text;
  }
  // Short reminder stuck to the person's messages in the model's copy of the conversation (empty when none is configured).
  reminder() { return this.#read(this.reminderFile, 4000); }
  #read(file, max) { try { return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().slice(0, max) : ''; } catch { return ''; } }
  // Facts holding the most of the query's words come first (then the most recent), so a long query does not
  // bury the right fact under the facts that only share « stage » or « ordi ». `maxChars` cuts each long fact.
  memory(query = '', { limit = 30, maxChars = 0 } = {}) {
    if (!this.hasMemory) return [];
    const db = new DatabaseSync(this.memoryDb, { readOnly: true });
    try {
      db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1500;');
      const words = searchWords(query);
      const like = '(texte LIKE ? ESCAPE \'\\\' OR sujet LIKE ? ESCAPE \'\\\')';
      const params = words.flatMap(w => { const p = '%' + w.replace(/[\\%_]/g, '\\$&') + '%'; return [p, p]; });
      const score = words.length ? words.map(() => `(${like})`).join(' + ') + ' DESC, ' : '';
      const where = words.length ? 'AND (' + words.map(() => like).join(' OR ') + ')' : '';
      const rows = db.prepare(`SELECT id, rubrique, sujet, texte, source, maj FROM fait WHERE statut = 'actif' ${where} ORDER BY ${score}maj DESC LIMIT ?`)
        .all(...params, ...params, Math.max(1, Math.min(100, limit)));
      return maxChars > 0 ? rows.map(r => (r.texte.length > maxChars ? { ...r, texte: r.texte.slice(0, maxChars) + `… (fait n° ${r.id} coupé : ${r.texte.length} caractères)` } : r)) : rows;
    } finally { db.close(); }
  }
  async complete(body, signal) {
    // Capture the protocol for this request; a settings change only affects later turns.
    const anthropic = this.protocol === 'anthropic';
    const clean = anthropic ? anthropicRequest(body) : compatibleRequest(body, this.router);
    const response = await this.fetch(providerUrl(this.router, anthropic ? 'messages' : 'chat/completions'), {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', ...this.headers() }, body: JSON.stringify(clean), signal,
    });
    return anthropic ? anthropicResponse(response, body.stream === true, signal) : response;
  }
}
