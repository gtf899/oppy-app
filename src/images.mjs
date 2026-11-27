// Génération d'images : la page « Images » d'OPPY parle à un serveur d'images local au protocole de
// a local image server (GET /models, POST /generate, GET /progress, POST /cancel, POST /enhance, POST /describe).
// Quand ce serveur n'est pas ouvert, un générateur de secours (`python generator demande.json sortie/`)
// fait la même image dans un processus qui s'arrête ensuite. Rien n'est gardé sur le disque : les images
// reviennent à la page en base64, comme dans Studio, et le dossier temporaire du secours est effacé.
//
// Profil : images: { url, python, generator, gpu, models, ollama, enhanceModel, describeModel }
//   url        serveur d'images local (http://127.0.0.1:…)
//   python / generator  générateur de secours (facultatif)
//   gpu        adresse locale qui libère la carte graphique : POST { actif: true|false } avant et après
//   models     liste de secours des modèles quand le serveur est fermé ([{ id, label, best, tag, speed, edit_only }])
//   ollama     serveur Ollama local pour améliorer ou décrire un prompt quand le serveur d'images est fermé
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { localEndpoint } from './connections.mjs';

export const IMAGE_FORMATS = { '1:1': [1024, 1024], '4:3': [1152, 864], '3:4': [864, 1152], '16:9': [1344, 768], '9:16': [768, 1344] };
const MAX_PROMPT = 4000; const MAX_NEGATIVE = 1000; const MAX_SOURCE = 16 * 1024 * 1024;
const GENERATE_TIMEOUT = 15 * 60_000;

// La seule limite dure, la même que pour les images de l'assistant : rien de sexuel avec un mineur.
// Bornes de mot Unicode (\b de JavaScript ignore les lettres accentuées : « érotique », « école »).
const SEXUAL = /(?<![\p{L}\p{N}_])(nue?s?|nude|naked|sexe?|sexy|sexual|porn\p{L}*|hentai|nsfw|erotic\p{L}*|érotique|lingerie|seins?|breasts?|topless|orgasm\p{L}*|bite|pénis|penis|vagin\p{L}*|chatte|pussy|fesses|ass)(?![\p{L}\p{N}_])/iu;
const MINOR = /(?<![\p{L}\p{N}_])(enfants?|child(ren)?|kids?|gamine?s?|fillettes?|petite? fille|little girl|little boy|bébés?|baby|bambins?|ados?|adolescente?s?|teen\p{L}*|lolis?|shota|minor|mineure?s?|école primaire|collégien\p{L}*|schoolgirl|young girl|young boy|(?:[1-9]|1[0-7]) ?ans|(?:[1-9]|1[0-7]) ?(?:y\.?o|years? old))(?![\p{L}\p{N}_])/iu;
// Seule la description compte : le champ « à éviter » peut très bien dire « nsfw ».
export function refusal(prompt) {
  const all = typeof prompt === 'string' ? prompt : '';
  return SEXUAL.test(all) && MINOR.test(all) ? 'Refusé : rien de sexuel avec un personnage mineur ou qui en a l’air.' : null;
}

const ENHANCE_SYS = 'You are an expert prompt engineer for AI image generators. Rewrite the user\'s idea into ONE rich, vivid English prompt: subject, details, setting, composition, lighting, camera/lens or art style, mood, quality keywords. Keep every element the user asked for, add nothing that contradicts it. Output ONLY the prompt, no quotes, no explanation, max 120 words.';
const EDIT_SYS = 'You rewrite a user\'s image-editing request into ONE precise English editing instruction for an instruction-based image editor. Be explicit about what to add or change (who, what, where in the image, appearance, clothing) and say to keep everything else unchanged. Output ONLY the instruction, max 60 words.';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const cleanModel = m => (m && typeof m.id === 'string' && /^[\w.-]{1,64}$/.test(m.id) ? {
  id: m.id, label: text(m.label, 80) || m.id, best: text(m.best, 80), tag: text(m.tag, 120), speed: text(m.speed, 40), edit_only: m.edit_only === true } : null);

export class Images {
  constructor(config = {}, { fetchImpl = globalThis.fetch, spawnImpl = spawn, tmpDir = os.tmpdir() } = {}) {
    this.url = config.url ? localEndpoint(config.url) : null;
    this.gpu = config.gpu ? new URL(config.gpu).href : null;
    if (this.gpu) localEndpoint(this.gpu);
    this.ollama = config.ollama ? localEndpoint(config.ollama) : null;
    this.enhanceModel = text(config.enhanceModel, 120) || null;
    this.describeModel = text(config.describeModel, 120) || null;
    this.python = typeof config.python === 'string' && config.python ? config.python : null;
    this.generator = typeof config.generator === 'string' && config.generator ? config.generator : null;
    this.fallbackModels = (Array.isArray(config.models) ? config.models : []).map(cleanModel).filter(Boolean);
    this.fetch = fetchImpl; this.spawn = spawnImpl; this.tmpDir = tmpDir;
    this.job = null;  // { startedAt, via, child, phase, step, total, cancelled }
  }
  get configured() { return Boolean(this.url || (this.python && this.generator)); }
  get busy() { return Boolean(this.job); }

  async #call(route, { method = 'GET', body, timeout = 2500 } = {}) {
    const r = await this.fetch(this.url + route, { method, redirect: 'error', signal: AbortSignal.timeout(timeout),
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw fail(data?.detail || data?.error || `Le serveur d’images a répondu ${r.status}.`, r.status === 499 ? 409 : 502);
    return data;
  }
  async #studio() {
    if (!this.url) return null;
    try { return await this.#call('/models'); } catch { return null; }
  }

  /** What the page needs to draw its controls: models, where the image will be made, whether one is under way. */
  async status() {
    if (!this.configured) return { configured: false };
    const live = await this.#studio();
    const models = live?.models && typeof live.models === 'object'
      ? Object.entries(live.models).map(([id, m]) => cleanModel({ id, ...m })).filter(Boolean)
      : this.fallbackModels;
    return { configured: true, server: Boolean(live), runner: Boolean(this.python && this.generator), gpu: live?.gpu ? text(live.gpu, 80) : null,
      models, formats: IMAGE_FORMATS, busy: this.busy, helper: Boolean(live || this.ollama) };
  }

  progress() {
    if (!this.job) return { busy: false };
    const j = this.job;
    return { busy: true, via: j.via, phase: j.phase, step: j.step, total: j.total, elapsed: Math.round((Date.now() - j.startedAt) / 1000) };
  }

  /** Checks a request from the page and turns it into the generator's own request. */
  request(b = {}) {
    const prompt = text(b.prompt, MAX_PROMPT);
    if (!prompt) throw fail('Décris l’image voulue.');
    const negative = text(b.negative, MAX_NEGATIVE);
    const refused = refusal(prompt); if (refused) throw fail(refused, 422);
    const model = typeof b.model === 'string' && /^[\w.-]{1,64}$/.test(b.model) ? b.model : null;
    if (!model) throw fail('Modèle d’image invalide.');
    const [width, height] = IMAGE_FORMATS[b.format] || IMAGE_FORMATS['1:1'];
    const count = Math.max(1, Math.min(4, Number.parseInt(b.count, 10) || 1));
    const seed = Number.isInteger(b.seed) && b.seed >= 0 && b.seed <= 0xffffffff ? b.seed : -1;
    const out = { prompt, negative, model, width, height, count, seed };
    if (Number.isInteger(b.steps) && b.steps >= 1 && b.steps <= 80) out.steps = b.steps;
    if (b.image !== undefined && b.image !== null) {
      if (typeof b.image !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image)) throw fail('Image de départ illisible (PNG, JPEG ou WebP).');
      if (b.image.length > MAX_SOURCE) throw fail('Image de départ trop lourde (12 Mo au plus).', 413);
      out.image = b.image;
      const strength = Number(b.strength);
      out.strength = Number.isFinite(strength) ? Math.max(0.05, Math.min(1, strength)) : 0.6;
    }
    return out;
  }

  async #gpu(actif) {
    if (!this.gpu) return;
    const r = await this.fetch(this.gpu, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ actif }) });
    if (!r.ok && actif) { const d = await r.json().catch(() => null); throw fail(`La carte graphique n’a pas pu être libérée : ${d?.error || r.status}.`, 503); }
  }

  /** Makes the images. One at a time; the person's text work must not run at the same time (the caller checks). */
  async generate(b) {
    if (!this.configured) throw fail('Aucun serveur d’images configuré.', 404);
    if (this.job) throw fail('Une image est déjà en cours : attends sa fin ou arrête-la.', 409);
    const req = this.request(b);
    const job = this.job = { startedAt: Date.now(), via: null, child: null, phase: 'Préparation de la carte graphique…', step: 0, total: 0, cancelled: false };
    let poll = null;
    try {
      await this.#gpu(true);
      if (job.cancelled) throw fail('Génération annulée.', 409);
      const live = await this.#studio();
      let images;
      if (live) {
        job.via = 'server'; job.phase = 'Envoi au serveur d’images…';
        poll = setInterval(async () => {
          try { const p = await this.#call('/progress', { timeout: 1500 }); if (p && this.job === job) Object.assign(job, { phase: text(p.phase, 120) || job.phase, step: Number(p.step) || 0, total: Number(p.total) || 0 }); } catch {}
        }, 700);
        poll.unref?.();
        images = await this.#call('/generate', { method: 'POST', body: req, timeout: GENERATE_TIMEOUT });
      } else if (this.python && this.generator) {
        job.via = 'runner'; job.phase = 'Démarrage du générateur…';
        images = await this.#runner(req, job);
      } else throw fail('Le serveur d’images ne répond pas. Ouvre-le, puis réessaie.', 503);
      if (!Array.isArray(images) || !images.length) throw fail('Aucune image n’est revenue.', 502);
      return { via: job.via, images: images.map(i => ({ name: text(i.name, 160) || 'image.png', seed: Number(i.seed), time: Number(i.time) || 0,
        model: text(i.model, 80), data: typeof i.data === 'string' ? i.data : '' })).filter(i => /^[A-Za-z0-9+/=]+$/.test(i.data)) };
    } finally {
      clearInterval(poll);
      this.job = null;
      try { await this.#gpu(false); } catch {}  // the GPU lock also lets go by itself after a while
    }
  }

  async #runner(req, job) {
    const dir = await fs.mkdtemp(path.join(this.tmpDir, 'oppy-images-'));
    try {
      await fs.writeFile(path.join(dir, 'demande.json'), JSON.stringify(req), 'utf8');
      const out = path.join(dir, 'sortie');
      const result = await new Promise((resolve, reject) => {
        const child = this.spawn(this.python, [this.generator, path.join(dir, 'demande.json'), out], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        job.child = child;
        let buffer = ''; let tail = ''; let found = null;
        child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
        child.stdout.on('data', chunk => {
          buffer += chunk; const lines = buffer.split(/\r?\n/); buffer = lines.pop();
          for (const line of lines) {
            if (line.startsWith('RESULTAT ')) { try { found = JSON.parse(line.slice(9)); } catch {} }
            else if (line.startsWith('PROGRES ')) { try { const p = JSON.parse(line.slice(8)); Object.assign(job, { phase: text(p.phase, 120) || job.phase, step: Number(p.step) || 0, total: Number(p.total) || 0 }); } catch {} }
          }
        });
        child.stderr.on('data', chunk => { tail = (tail + chunk).slice(-4000); });
        const timer = setTimeout(() => child.kill(), GENERATE_TIMEOUT); timer.unref?.();
        child.on('error', e => { clearTimeout(timer); reject(fail(`Le générateur n’a pas démarré : ${e.message}`, 502)); });
        child.on('close', code => {
          clearTimeout(timer);
          if (job.cancelled) return reject(fail('Génération annulée.', 409));
          if (code !== 0 || !found) return reject(fail(`Le générateur a échoué : ${tail.trim().split(/\r?\n/).slice(-2).join(' | ') || `code ${code}`}`, 502));
          resolve(found);
        });
      });
      const images = [];
      for (const r of Array.isArray(result) ? result : []) {
        const file = path.resolve(String(r.fichier || ''));
        if (!file.startsWith(path.resolve(out) + path.sep)) continue;  // only what the generator wrote in its own folder
        images.push({ name: path.basename(file), seed: r.graine, time: r.temps, model: r.modele, data: (await fs.readFile(file)).toString('base64') });
      }
      return images;
    } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }

  async cancel() {
    const job = this.job; if (!job) return { cancelled: false };
    job.cancelled = true; job.phase = 'Arrêt en cours…';
    if (job.child) job.child.kill();
    else if (job.via === 'server') { try { await this.#call('/cancel', { method: 'POST', body: {} }); } catch {} }
    return { cancelled: true };
  }

  async #ollama(messages, model) {
    const r = await this.fetch(this.ollama + '/api/chat', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300_000), headers: { 'Content-Type': 'application/json' },
      // CPU only (num_gpu 0) so the GPU stays free, and no thinking (else the answer is cut).
      body: JSON.stringify({ model, stream: false, think: false, keep_alive: '30m', options: { num_gpu: 0, num_ctx: 4096, num_predict: 250, temperature: 0.8 }, messages }) });
    const d = await r.json().catch(() => null);
    if (!r.ok || typeof d?.message?.content !== 'string') throw fail(`Le modèle d’aide ne répond pas (${d?.error || r.status}).`, 502);
    return d.message.content.split('</think>').at(-1).trim().replace(/^"|"$/g, '');
  }

  /** Rewrites a short idea into a detailed English prompt (Studio's « Améliorer »). */
  async enhance(b = {}) {
    const prompt = text(b.prompt, MAX_PROMPT); if (!prompt) throw fail('Écris d’abord une idée.');
    const refused = refusal(prompt); if (refused) throw fail(refused, 422);
    const model = typeof b.model === 'string' ? b.model.slice(0, 64) : '';
    const edit = b.edit === true;
    let out;
    if (await this.#studio()) out = (await this.#call('/enhance', { method: 'POST', body: { prompt, model, edit }, timeout: 300_000 }))?.prompt;
    else if (this.ollama && this.enhanceModel) {
      const style = model === 'wai' ? ' Use booru-style comma-separated tags (masterpiece, best quality, ...).' : '';
      out = await this.#ollama([{ role: 'system', content: edit ? EDIT_SYS : ENHANCE_SYS + style }, { role: 'user', content: prompt }], this.enhanceModel);
    } else throw fail('Aucun modèle d’aide disponible : ouvre le serveur d’images.', 503);
    out = text(out, MAX_PROMPT); if (!out) throw fail('Le modèle d’aide n’a rien proposé.', 502);
    return { prompt: out };
  }

  /** Describes an image as a prompt (Studio's « Décrire »). */
  async describe(b = {}) {
    if (typeof b.image !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image) || b.image.length > MAX_SOURCE) throw fail('Image illisible.');
    const model = typeof b.model === 'string' ? b.model.slice(0, 64) : '';
    let out;
    if (await this.#studio()) out = (await this.#call('/describe', { method: 'POST', body: { image: b.image, model }, timeout: 300_000 }))?.prompt;
    else if (this.ollama && this.describeModel) {
      const style = model === 'wai' ? 'comma-separated booru tags' : 'one detailed English image-generation prompt';
      out = await this.#ollama([{ role: 'user', images: [b.image.split(',').at(-1)], content: `Describe this image precisely as ${style}: subject, appearance, clothing, pose, setting, lighting, style, camera. Output only the description.` }], this.describeModel);
    } else throw fail('Aucun modèle d’aide disponible : ouvre le serveur d’images.', 503);
    return { prompt: text(out, MAX_PROMPT) };
  }
}
