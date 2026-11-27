// First start: find a model to talk to, the way current harnesses do it (a server already on this PC, an online
// service with a key, or signing in with an OpenRouter account), then write the choice to oppy.config.json and
// switch the live connection without a restart. Nothing here runs unless the person opens the setup.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { CONFIG_NAMES } from './config.mjs';
import { modelEndpoint, localEndpoint } from './connections.mjs';
import { providerProtocol, providerModels } from './provider-protocol.mjs';
import { recommendedPrompt, ASSISTANT_GENDERS, USER_GENDERS, USES } from './system-prompt.mjs';

// Image servers on this PC. OPPY speaks the protocol of src/images.mjs (GET /models); the others are
// recognised so the first start can say plainly that they were found but cannot be used yet.
export const IMAGE_SERVERS = Object.freeze([
  { id: 'studio', label: 'Serveur d’images local (port 7860)', url: 'http://127.0.0.1:7860', probe: '/models', compatible: true },
  { id: 'a1111', label: 'Stable Diffusion WebUI (A1111 / Forge)', url: 'http://127.0.0.1:7860', probe: '/sdapi/v1/sd-models', compatible: false },
  { id: 'comfyui', label: 'ComfyUI', url: 'http://127.0.0.1:8188', probe: '/system_stats', compatible: false },
]);

// Servers people usually run on their own PC, with the port each one listens on by default.
export const LOCAL_SERVERS = Object.freeze([
  { id: 'ollama', label: 'Ollama', url: 'http://127.0.0.1:11434', site: 'https://ollama.com/download' },
  { id: 'lmstudio', label: 'LM Studio', url: 'http://127.0.0.1:1234', site: 'https://lmstudio.ai' },
  { id: 'llamacpp', label: 'llama.cpp (llama-server)', url: 'http://127.0.0.1:8080', site: 'https://github.com/ggml-org/llama.cpp' },
  { id: 'jan', label: 'Jan', url: 'http://127.0.0.1:1337', site: 'https://jan.ai' },
  { id: 'vllm', label: 'vLLM', url: 'http://127.0.0.1:8000', site: 'https://docs.vllm.ai' },
  { id: 'koboldcpp', label: 'KoboldCpp', url: 'http://127.0.0.1:5001', site: 'https://github.com/LostRuins/koboldcpp' },
]);

// Online services with an OpenAI-compatible API (/v1/models and /v1/chat/completions under `url`).
export const PROVIDERS = Object.freeze([
  { id: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api', keyPage: 'https://openrouter.ai/settings/keys', signIn: true,
    hint: 'Un seul compte pour des centaines de modèles, dont certains gratuits.' },
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com', keyPage: 'https://platform.openai.com/api-keys', hint: 'Les modèles GPT.' },
  { id: 'mistral', label: 'Mistral AI', url: 'https://api.mistral.ai', keyPage: 'https://console.mistral.ai/api-keys', hint: 'Modèles français, hébergés en Europe.' },
  { id: 'groq', label: 'Groq', url: 'https://api.groq.com/openai', keyPage: 'https://console.groq.com/keys', hint: 'Très rapide, offre gratuite limitée.' },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com', keyPage: 'https://platform.deepseek.com/api_keys', hint: 'Peu cher, bon en code.' },
  { id: 'anthropic', label: 'Anthropic · Claude', url: 'https://api.anthropic.com', protocol: 'anthropic', keyPage: 'https://console.anthropic.com/settings/keys', hint: 'Connexion directe à l’API Claude, avec les outils et les réponses en continu.' },
  { id: 'gemini', label: 'Google · Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyPage: 'https://aistudio.google.com/apikey', hint: 'Connexion à Gemini avec une clé Google AI Studio.' },
  { id: 'xai', label: 'xAI · Grok', url: 'https://api.x.ai', keyPage: 'https://console.x.ai', hint: 'Connexion directe aux modèles Grok.' },
]);

// What an online list holds besides chat models (OpenAI lists its voices, images and embeddings too).
const NOT_CHAT = /(embed|tts|whisper|transcribe|dall-e|image|moderation|davinci|babbage|realtime|audio|search|rerank|guard)/i;
const OPENROUTER_AUTH = 'https://openrouter.ai/auth';
const OPENROUTER_KEYS = 'https://openrouter.ai/api/v1/auth/keys';
const FLOW_TTL = 10 * 60_000;  // OpenRouter codes expire after 10 minutes

const providerOf = url => PROVIDERS.find(p => p.url === url) || null;
const localOf = url => LOCAL_SERVERS.find(s => s.url === url) || null;

// One request to <url>/v1/models; never follows a redirect, never waits long.
async function listModels(fetchImpl, url, key, timeout, protocol = providerProtocol(url)) {
  const models = await providerModels(fetchImpl, url, key, protocol, timeout);
  return models.filter(m => m && typeof m.id === 'string').map(m => {
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : null;
    const price = m.pricing && typeof m.pricing === 'object' ? m.pricing : null;
    return { id: m.id.slice(0, 200), name: typeof (m.name || m.display_name) === 'string' ? (m.name || m.display_name).slice(0, 120) : null,
      // Only known when the service says it (OpenRouter does): null means « not stated ».
      tools: params ? params.includes('tools') : null,
      free: price ? Number(price.prompt) === 0 && Number(price.completion) === 0 : null,
      context: Number.isFinite(m.context_length) ? m.context_length : null };
  });
}

// Chat models first, those that can call tools (needed to work on files) before the others.
export function rankModels(models, remote) {
  const list = remote ? models.filter(m => !NOT_CHAT.test(m.id)) : models;
  const score = m => (m.tools === true ? 0 : m.tools === null ? 1 : 2);
  return [...list].sort((a, b) => score(a) - score(b)).slice(0, 1000);
}

export class Setup {
  constructor({ root, dataDir = path.join(root, 'data'), config, connections, fetchImpl = fetch, now = () => Date.now() }) {
    this.root = root; this.config = config; this.connections = connections; this.fetch = fetchImpl; this.now = now;
    this.flows = new Map();  // OpenRouter sign-ins under way, by state
    this.registryFile = path.join(dataDir, 'connections.json'); this.registry = { activeId: null, connections: [] }; this.registryError = null;
    // Written when the person reaches the end of the first start: the guide no longer opens by itself.
    this.onboardingFile = path.join(dataDir, 'onboarding.json');
    this.#loadConnections();
  }

  // The file a first start may write: the personal config next to server.mjs (or named by OPPY_CONFIG with one of
  // the usual names). A profile of another installation (config/suite-mia.json) is never rewritten from the page.
  target() {
    const source = this.config.source;
    if (!source || source === 'défauts intégrés') return path.join(this.root, CONFIG_NAMES[0]);
    return CONFIG_NAMES.includes(path.basename(source)) ? source : null;
  }

  view() {
    const url = this.connections.router;
    const target = this.target();
    return {
      current: { url, remote: !/^http:\/\//.test(url), provider: providerOf(url)?.id || localOf(url)?.id || null, hasKey: Boolean(this.connections.key),
        model: this.connections.defaultModel, protocol: this.connections.protocol || 'openai' },
      writable: Boolean(target), file: target ? path.basename(target) : null, source: this.config.source,
      local: LOCAL_SERVERS, providers: PROVIDERS.map(({ id, label, url: u, keyPage, hint, signIn, protocol = 'openai' }) => ({ id, label, url: u, keyPage, hint, signIn: Boolean(signIn), protocol })),
      // First start: only where the guide can write, and until it was finished once.
      firstRun: Boolean(target) && !fs.existsSync(this.onboardingFile),
      uses: Object.entries(USES).map(([id, u]) => ({ id, label: u.label })),
    };
  }

  // ---------------------------------------------------------------- first start: images, identity, the end
  async detectImages() {
    const answers = await Promise.all(IMAGE_SERVERS.map(async server => {
      try {
        const r = await this.fetch(server.url + server.probe, { redirect: 'error', signal: AbortSignal.timeout(1500) });
        if (!r.ok) return null;
        const data = await r.json().catch(() => null);
        if (server.id === 'studio' && !(data?.models && typeof data.models === 'object' && !Array.isArray(data.models))) return null;
        const models = server.id === 'studio' ? Object.keys(data.models).slice(0, 200) : server.id === 'a1111' && Array.isArray(data) ? data.map(m => String(m?.model_name || m?.title || '')).filter(Boolean).slice(0, 200) : [];
        return { id: server.id, label: server.label, url: server.url, compatible: server.compatible, models };
      } catch { return null; }
    }));
    // The same port answers for one program only: Studio wins over the WebUI probe.
    const found = answers.filter(Boolean);
    return found.filter(s => !(s.id === 'a1111' && found.some(o => o.id === 'studio')));
  }

  // Writes images.url in the personal config (the rest is kept). The server swaps its Images at once.
  saveImages(url) {
    const file = this.target();
    if (!file) throw new Error(`La configuration vient de ${this.config.source} : modifie-la là.`);
    const endpoint = localEndpoint(String(url || ''));
    const raw = this.#readTarget(file);
    raw.images = { ...(raw.images && typeof raw.images === 'object' ? raw.images : {}), url: endpoint };
    this.#writeTarget(file, raw);
    this.config.images = { ...(this.config.images || {}), url: endpoint };
    this.config.source = file;
    return { ok: true, url: endpoint, file: path.basename(file) };
  }

  // The answers of the first start become the assistant's identity and system prompt (data/customization.json, via
  // the server) and a small marker so the guide does not come back.
  finish(input = {}) {
    if (!this.target()) throw new Error(`La configuration vient de ${this.config.source} : l’aide au démarrage ne la modifie pas.`);
    const line = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');
    const name = line(input.assistant?.name, 80) || 'OPPY';
    const gender = ASSISTANT_GENDERS.includes(input.assistant?.gender) ? input.assistant.gender : null;
    const userName = line(input.user?.name, 80);
    const userGender = USER_GENDERS.includes(input.user?.gender) ? input.user.gender : null;
    // In the order of the list, whatever order they were ticked in.
    const uses = Object.keys(USES).filter(id => Array.isArray(input.uses) && input.uses.includes(id));
    const life = input.life === true;
    const prompt = recommendedPrompt(name, { gender, user: userName || userGender ? { name: userName, gender: userGender } : null, uses });
    const marker = { version: 1, finishedAt: new Date(this.now()).toISOString(), assistant: { name, gender }, user: { name: userName || null, gender: userGender }, uses, life };
    fs.mkdirSync(path.dirname(this.onboardingFile), { recursive: true });
    fs.writeFileSync(this.onboardingFile, JSON.stringify(marker, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    return { assistant: { name, ...prompt }, marker };
  }

  #readTarget(file) {
    if (!fs.existsSync(file)) return {};
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
    catch { throw new Error(`${path.basename(file)} est illisible : corrige-le ou supprime-le, puis recommence.`); }
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }
  #writeTarget(file, raw) {
    const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(raw, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
  }

  #loadConnections() {
    if (!fs.existsSync(this.registryFile)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.registryFile, 'utf8').replace(/^\uFEFF/, ''));
      if (!data || !Array.isArray(data.connections) || data.connections.length > 50) throw new Error();
      const ids = new Set();
      const connections = data.connections.map(saved => {
        if (!saved || typeof saved !== 'object' || !/^[a-zA-Z0-9_-]{1,80}$/.test(saved.id) || ids.has(saved.id)) throw new Error();
        ids.add(saved.id);
        const resolved = this.#resolve(saved, saved);
        return { id: saved.id, label: typeof saved.label === 'string' ? saved.label.slice(0, 100) : resolved.endpoint,
          url: resolved.endpoint, apiKey: resolved.key, protocol: resolved.protocol, model: typeof saved.model === 'string' ? saved.model.slice(0, 200) : null };
      });
      const activeId = typeof data.activeId === 'string' ? data.activeId : null;
      if (activeId && !ids.has(activeId)) throw new Error();
      this.registry = { activeId, connections };
      const active = connections.find(c => c.id === activeId);
      if (active) this.#applyConnection(active);
    } catch {
      this.registryError = 'Le fichier de connexions est illisible. Corrige data/connections.json avant de modifier les connexions.';
    }
  }

  #writeConnections(registry = this.registry) {
    if (this.registryError) throw new Error(this.registryError);
    fs.mkdirSync(path.dirname(this.registryFile), { recursive: true });
    const temp = `${this.registryFile}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(registry, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temp, this.registryFile);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    this.registry = registry;
  }

  #applyConnection(saved) {
    this.connections.reconfigure({ router: saved.url, apiKey: saved.apiKey, allowRemote: saved.url.startsWith('https:'), defaultModel: saved.model, protocol: saved.protocol });
  }

  listConnections() {
    return { activeId: this.registry.activeId, error: this.registryError,
      connections: this.registry.connections.map(saved => ({ id: saved.id, label: saved.label, url: saved.url, protocol: saved.protocol,
        model: saved.model, provider: providerOf(saved.url)?.id || localOf(saved.url)?.id || null, hasKey: Boolean(saved.apiKey), active: saved.id === this.registry.activeId })) };
  }

  saveConnection(input = {}) {
    if (this.registryError) throw new Error(this.registryError);
    const id = input.id || randomBytes(12).toString('hex');
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('Identifiant de connexion invalide.');
    const previous = this.registry.connections.find(c => c.id === id);
    if (input.id && !previous) throw new Error('Connexion introuvable.');
    if (!previous && this.registry.connections.length >= 50) throw new Error('Tu peux enregistrer jusqu’à 50 connexions.');
    const { endpoint, key, protocol } = this.#resolve(input, previous || null);
    const label = typeof input.label === 'string' ? input.label.trim() : previous?.label;
    if (label?.length > 100) throw new Error('Le nom de connexion est limité à 100 caractères.');
    const saved = { id, label: label || providerOf(endpoint)?.label || localOf(endpoint)?.label || new URL(endpoint).host,
      url: endpoint, apiKey: key, protocol, model: input.model === undefined ? previous?.model || null : typeof input.model === 'string' && input.model.trim() ? input.model.trim().slice(0, 200) : null };
    const activate = input.activate !== false || this.registry.activeId === id;
    const list = this.registry.connections.filter(c => c.id !== id); list.push(saved);
    this.#writeConnections({ activeId: activate ? id : this.registry.activeId, connections: list });
    if (activate) this.#applyConnection(saved);
    return { ok: true, ...this.listConnections(), current: this.view().current };
  }

  activateConnection(id) {
    const saved = this.registry.connections.find(c => c.id === id);
    if (!saved) throw new Error('Connexion introuvable.');
    this.#writeConnections({ ...this.registry, activeId: id });
    this.#applyConnection(saved);
    return { ok: true, ...this.listConnections(), current: this.view().current };
  }

  deleteConnection(id) {
    if (!this.registry.connections.some(c => c.id === id)) throw new Error('Connexion introuvable.');
    if (this.registry.activeId === id) throw new Error('Active une autre connexion avant de supprimer celle-ci.');
    this.#writeConnections({ ...this.registry, connections: this.registry.connections.filter(c => c.id !== id) });
    return { ok: true, ...this.listConnections(), current: this.view().current };
  }

  // Every usual local port at once, plus the address already configured if it is another one.
  async detect() {
    const list = [...LOCAL_SERVERS];
    const now = this.connections.router;
    if (/^http:\/\//.test(now) && !localOf(now)) list.unshift({ id: 'configured', label: 'Adresse configurée', url: now, site: null });
    return Promise.all(list.map(async server => {
      try {
        const models = await listModels(this.fetch, server.url, null, 1500);
        return { ...server, ok: true, models: rankModels(models, false) };
      } catch { return { ...server, ok: false, models: [] }; }
    }));
  }

  // Resolves what the page sent into an address the connection accepts: a known provider, or an address typed by hand
  // (local HTTP, or HTTPS for an online one). A key left empty keeps the current one when the address does not change.
  #resolve({ provider, url, apiKey, protocol, id }, previous = undefined) {
    if (id && previous === undefined) previous = this.registry.connections.find(c => c.id === id);
    const known = provider ? PROVIDERS.find(p => p.id === provider) : null;
    if (provider && !known) throw new Error('Service inconnu.');
    const raw = String(known ? known.url : url || previous?.url || '').trim();
    if (!raw) throw new Error('Indique l’adresse du serveur.');
    let parsed;
    try { parsed = new URL(raw); } catch { throw new Error('Adresse invalide : écris par exemple http://127.0.0.1:11434.'); }
    const remote = parsed.protocol === 'https:';
    let endpoint;
    try { endpoint = modelEndpoint(raw, remote); } catch (e) { throw new Error(e.message === 'Seules les adresses HTTP locales sont admises.' ? 'Une adresse en http:// doit être sur ce PC (127.0.0.1 ou localhost). Un service en ligne doit être en https://.' : e.message); }
    if ((this.connections.forbiddenUrls || []).some(f => new URL(f).origin === new URL(endpoint).origin)) throw new Error('Cette adresse est un proxy de production : utilise le routeur du modèle directement.');
    let key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (key.length > 400 || /\s/.test(key)) throw new Error('Clé invalide.');
    if (!key && previous && endpoint === previous.url) key = previous.apiKey || '';
    else if (!key && previous === undefined && endpoint === this.connections.router) key = this.connections.key || '';
    if (remote && !key) throw new Error('Ce service demande une clé.');
    return { endpoint, remote, key: key || null, protocol: providerProtocol(endpoint, known?.protocol || protocol || (previous?.url === endpoint ? previous.protocol : null)) };
  }

  async test(input) {
    const { endpoint, remote, key, protocol } = this.#resolve(input || {});
    try {
      const models = rankModels(await listModels(this.fetch, endpoint, key, remote ? 8000 : 3000, protocol), remote);
      if (!models.length) return { ok: false, url: endpoint, models: [], error: 'Le serveur répond, mais ne propose aucun modèle. Charge-en un (Ollama : ollama pull qwen3), puis réessaie.' };
      return { ok: true, url: endpoint, models };
    } catch (e) {
      const why = e.code === 'key' ? e.message : e.name === 'TimeoutError' ? 'Pas de réponse à temps.' : /fetch failed|ECONNREFUSED/.test(String(e.message) + String(e.cause?.code)) ? 'Rien n’écoute à cette adresse.' : e.message;
      return { ok: false, url: endpoint, models: [], error: why };
    }
  }

  // Writes the model section of the personal config (the rest of the file is kept), then switches the live connection.
  async save(input) {
    const file = this.target();
    if (!file) throw new Error(`La configuration vient de ${this.config.source} : modifie-la là, l’aide au démarrage ne la réécrit pas.`);
    const { endpoint, remote, key, protocol } = this.#resolve(input || {});
    const model = typeof input?.model === 'string' && input.model.trim() ? input.model.trim().slice(0, 200) : null;
    let raw = {};
    if (fs.existsSync(file)) {
      try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
      catch { throw new Error(`${path.basename(file)} est illisible : corrige-le ou supprime-le, puis recommence.`); }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
    }
    raw.model = { ...(raw.model && typeof raw.model === 'object' ? raw.model : {}), url: endpoint, apiKey: key, allowRemote: remote, default: model };
    if (protocol !== 'openai') raw.model.protocol = protocol; else delete raw.model.protocol;
    const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(raw, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
    this.connections.reconfigure({ router: endpoint, apiKey: key, allowRemote: remote, defaultModel: model, protocol });
    Object.assign(this.config.model, { url: endpoint, apiKey: key, allowRemote: remote, default: model, protocol });
    if (this.registry.activeId) { this.registry.activeId = null; this.#writeConnections(); }
    this.config.source = file;
    return { ok: true, file: path.basename(file), current: this.view().current };
  }

  // Sign in with an OpenRouter account (OAuth PKCE): the page opens `url`; OpenRouter sends the person back to
  // `callback` with a one-time code, exchanged here for a key that never reaches the page.
  startSignIn({ port, returnTo }) {
    if (!this.target()) throw new Error(`La configuration vient de ${this.config.source} : modifie-la là.`);
    for (const [id, flow] of this.flows) if (this.now() - flow.created > FLOW_TTL) this.flows.delete(id);
    if (this.flows.size > 20) throw new Error('Trop de connexions en attente. Réessaie dans quelques minutes.');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(16).toString('hex');
    // OpenRouter documents localhost callbacks on any port (not 127.0.0.1).
    const callback = `http://localhost:${port}/connexion/openrouter`;
    this.flows.set(state, { verifier, created: this.now(), status: 'waiting', error: null, returnTo });
    const url = `${OPENROUTER_AUTH}?${new URLSearchParams({ callback_url: callback, code_challenge: challenge, code_challenge_method: 'S256', state, key_label: 'OPPY' })}`;
    return { state, url };
  }

  flow(state) {
    const flow = this.flows.get(String(state));
    return flow ? { status: flow.status, error: flow.error } : { status: 'unknown', error: 'Connexion inconnue ou expirée.' };
  }

  // The callback: only a state this server handed out, within its lifetime, once.
  async finishSignIn({ state, code, error }) {
    const flow = this.flows.get(String(state || ''));
    if (!flow || flow.status !== 'waiting') return { ok: false, error: 'Connexion inconnue ou déjà terminée. Recommence depuis OPPY.' };
    if (this.now() - flow.created > FLOW_TTL) { flow.status = 'error'; flow.error = 'Connexion expirée. Recommence.'; return { ok: false, error: flow.error, returnTo: flow.returnTo }; }
    if (error || !code) { flow.status = 'error'; flow.error = 'Connexion annulée sur OpenRouter.'; return { ok: false, error: flow.error, returnTo: flow.returnTo }; }
    try {
      const response = await this.fetch(OPENROUTER_KEYS, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: String(code).slice(0, 500), code_verifier: flow.verifier, code_challenge_method: 'S256' }) });
      const body = await response.json().catch(() => null);
      if (!response.ok || typeof body?.key !== 'string' || !body.key) throw new Error(response.status === 403 ? 'Code refusé ou expiré.' : `OpenRouter a répondu ${response.status}.`);
      await this.save({ provider: 'openrouter', apiKey: body.key, model: null });
      flow.status = 'done';
      return { ok: true, returnTo: flow.returnTo };
    } catch (e) {
      flow.status = 'error'; flow.error = `La connexion n’a pas abouti : ${e.message}`;
      return { ok: false, error: flow.error, returnTo: flow.returnTo };
    }
  }
}
