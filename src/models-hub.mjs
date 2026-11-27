// Candidates from Hugging Face: popular and recent GGUF repositories, one per base model, with the largest
// quantization that leaves room for the wanted context on this machine. Downloads resume after a cut.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { quantOf, quantBits, modelShape, cacheBytes, readRemoteGguf } from './models-gguf.mjs';

export const HUB = 'https://huggingface.co';
const GiB = 2 ** 30;
// Repositories of people who convert many models carefully: preferred when several repos quantize the same base.
const QUANTIZERS = ['unsloth', 'bartowski', 'lmstudio-community', 'ggml-org', 'Qwen', 'mistralai', 'google', 'microsoft', 'mradermacher'];
// Embedders, vision projectors, speech, and the small drafters used for speculative decoding (DFlash, EAGLE…).
const NOT_CHAT = /embed|rerank|mmproj|vision-only|clip|whisper|tts|-draft|speculator|dflash|eagle|\bMTP\b/i;

const auth = token => (token ? { Authorization: `Bearer ${token}` } : {});
async function getJson(url, { fetchImpl = fetch, token } = {}) {
  const response = await fetchImpl(url, { headers: { Accept: 'application/json', ...auth(token) }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Hugging Face : HTTP ${response.status} pour ${url.replace(HUB, '')}.`);
  return response.json();
}

const baseOf = repo => {
  const declared = repo.cardData?.base_model ?? repo.tags?.find(t => t.startsWith('base_model:') && !/:(quantized|finetune|adapter|merge):/.test(t))?.slice(11);
  const base = Array.isArray(declared) ? declared[0] : declared;
  return String(base || repo.id.split('/')[1].replace(/[-_.]?(i1-)?GGUF$/i, '')).toLowerCase();
};
const monthsSince = date => (Date.now() - new Date(date).getTime()) / (30.4 * 86_400_000);

/** Prior interest of a repository before any test: popularity, recency, and the words of the wanted uses. */
export function prior(repo, criteria) {
  const words = (criteria.motsCles || []).map(w => w.toLowerCase());
  const text = `${repo.id} ${(repo.tags || []).join(' ')}`.toLowerCase();
  const age = repo.createdAt ? monthsSince(repo.createdAt) : 24;
  return Math.log10(1 + (repo.downloads || 0)) + 0.6 * Math.log10(1 + (repo.likes || 0)) + Math.max(0, 2 - age / 6)
    + words.filter(w => text.includes(w)).length * 0.8 + (QUANTIZERS.includes(repo.id.split('/')[0]) ? 0.5 : 0);
}

/** GGUF files of a repository grouped by quantization; split models (-00001-of-00003) become one entry. */
export function quantFiles(tree) {
  const groups = new Map();
  for (const entry of tree) {
    if (entry.type !== 'file' || !/\.gguf$/i.test(entry.path) || NOT_CHAT.test(entry.path.split('/').pop())) continue;
    const quant = quantOf(entry.path); if (!quant) continue;
    const key = entry.path.replace(/-\d{5}-of-\d{5}\.gguf$/i, '');
    const group = groups.get(key) || { quant: quant.label, bits: quant.bits, files: [], bytes: 0 };
    group.files.push({ path: entry.path, bytes: entry.size, sha256: entry.lfs?.oid || null });
    group.bytes += entry.size; groups.set(key, group);
  }
  for (const g of groups.values()) g.files.sort((a, b) => a.path.localeCompare(b.path));
  return [...groups.values()].sort((a, b) => a.bytes - b.bytes);
}

/** Memory a quantization needs with the wanted context, from the measured shape when known, else from its size. */
export function needBytes(group, shape, criteria) {
  const cache = shape ? cacheBytes(shape, criteria.contexte, criteria.cache) : group.bytes * 0.25 * (criteria.contexte / 32768);
  return group.bytes + cache + 0.6 * GiB + 0.03 * group.bytes;
}

/** Largest quantization that fits the budget and is not below the floor, or null. */
export function pickQuant(groups, shape, criteria, budgetBytes) {
  const floor = quantBits(criteria.quantMin) ?? 3;
  const fits = groups.filter(g => g.bits >= floor && g.bits <= (quantBits(criteria.quantMax) ?? 9) && needBytes(g, shape, criteria) <= budgetBytes
    && g.bytes <= criteria.telechargementMaxGo * GiB);
  // Speed target: when a measure already tells how fast this card reads weights, skip quantizations too big to reach it.
  const fast = criteria.debitGo && criteria.vitesseMin ? fits.filter(g => criteria.debitGo / (activeBytes(g, shape) / GiB) >= criteria.vitesseMin) : fits;
  return (fast.length ? fast : fits).at(-1) || null;
}
/** Weights read for each token: all of them, or the active experts' share for a mixture of experts. */
export function activeBytes(group, shape) {
  if (!shape?.experts || !shape.expertsUsed) return group.bytes;
  return group.bytes * Math.min(1, 0.15 + 0.85 * shape.expertsUsed / shape.experts);
}

/** Candidate list: Hugging Face searches, one repository per base model, a quantization that fits, best prior first. */
export async function discover(criteria, { budgetBytes, fetchImpl = fetch, token, skipArchitectures = [], log = () => {} } = {}) {
  const expand = ['downloads', 'likes', 'tags', 'createdAt', 'lastModified', 'cardData', 'gguf', 'gated'].map(e => `expand[]=${e}`).join('&');
  const searches = [...(criteria.recherches || []).map(q => `search=${encodeURIComponent(q)}&sort=downloads`), 'sort=trendingScore', 'sort=downloads', 'sort=likes'];
  const seen = new Map();
  for (const query of searches) {
    let list = [];
    try { list = await getJson(`${HUB}/api/models?filter=gguf&pipeline_tag=text-generation&${query}&direction=-1&limit=100&${expand}`, { fetchImpl, token }); }
    catch (e) { log(`  recherche ignorée (${e.message})`); continue; }
    for (const repo of list) if (!seen.has(repo.id)) seen.set(repo.id, repo);
  }
  // Repositories asked for by name are read directly: they may be in no list.
  for (const id of criteria.inclure || []) {
    if (seen.has(id)) continue;
    try { seen.set(id, await getJson(`${HUB}/api/models/${id}?${expand}`, { fetchImpl, token })); }
    catch (e) { log(`  ${id} : introuvable (${e.message})`); }
  }
  const exclude = (criteria.exclure || []).map(p => new RegExp(p, 'i'));
  const include = new Set(criteria.inclure || []);
  const licenses = criteria.licences?.length ? new Set(criteria.licences.map(l => l.toLowerCase())) : null;
  const byBase = new Map();
  for (const repo of seen.values()) {
    const why = include.has(repo.id) ? null
      : NOT_CHAT.test(repo.id) ? 'pas un modèle de discussion'
      : exclude.some(r => r.test(repo.id)) ? 'exclu par les critères'
      : repo.gated && !token ? 'accès restreint (jeton Hugging Face requis)'
      : licenses && !licenses.has(String(repo.cardData?.license || '').toLowerCase()) ? 'licence hors critères'
      : repo.createdAt && monthsSince(repo.createdAt) > criteria.ageMaxMois ? 'trop ancien'
      : skipArchitectures.includes(repo.gguf?.architecture) ? `architecture ${repo.gguf.architecture} refusée par llama-server`
      : repo.gguf?.total && repo.gguf.total * (quantBits(criteria.quantMin) ?? 3) / 8 > budgetBytes ? 'trop gros pour cette carte'
      : null;
    if (why) continue;
    const base = baseOf(repo); const score = prior(repo, criteria);
    const known = byBase.get(base);
    // A repository asked for by name always represents its base model.
    if (!known || (!include.has(known.repo.id) && (include.has(repo.id) || score > known.score))) byBase.set(base, { repo, score, base });
  }
  const ranked = [...byBase.values()].sort((a, b) => (include.has(b.repo.id) - include.has(a.repo.id)) || b.score - a.score);
  const out = [];
  for (const { repo, score, base } of ranked) {
    if (out.length >= criteria.maxCandidats) break;
    let tree;
    try { tree = await getJson(`${HUB}/api/models/${repo.id}/tree/main?recursive=true`, { fetchImpl, token }); }
    catch (e) { log(`  ${repo.id} : liste des fichiers illisible (${e.message})`); continue; }
    const groups = quantFiles(tree); if (!groups.length) continue;
    // The header of the smallest file tells the real cache size; without it the estimate stays coarse but usable.
    let shape = null;
    try { shape = modelShape((await readRemoteGguf(fileUrl(repo.id, groups[0].files[0].path), { fetchImpl, headers: auth(token) })).kv); }
    catch (e) { log(`  ${repo.id} : en-tête non lu (${e.message}), estimation grossière`); }
    if (shape?.architecture && skipArchitectures.includes(shape.architecture)) continue;
    const quant = pickQuant(groups, shape, criteria, budgetBytes);
    if (!quant) { log(`  ${repo.id} : aucune quantification ne tient avec ${criteria.contexte} tokens`); continue; }
    out.push({
      id: `${repo.id}:${quant.quant}`, source: 'hub', repo: repo.id, base, quant: quant.quant, bits: quant.bits, files: quant.files,
      bytes: quant.bytes, needBytes: Math.round(needBytes(quant, shape, criteria)), prior: Math.round(score * 100) / 100,
      params: repo.gguf?.total || null, architecture: shape?.architecture || repo.gguf?.architecture || null,
      license: repo.cardData?.license || null, downloads: repo.downloads || 0, likes: repo.likes || 0, created: repo.createdAt || null,
      shape: shape && { layers: shape.layers, mtp: shape.mtp, experts: shape.experts, expertsUsed: shape.expertsUsed, contextLength: shape.contextLength }, sampling: shape?.sampling || {},
      // Kept to choose another quantization later, once the speed of this card is measured.
      shapeFull: shape, options: groups,
    });
    log(`  + ${repo.id} ${quant.quant} (${(quant.bytes / GiB).toFixed(1)} Go)`);
  }
  return out;
}

export const fileUrl = (repo, file) => `${HUB}/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}`;

/** Downloads every file of a candidate into `dir`, resuming a `.part` file; checks size and SHA-256 when known. */
export async function download(candidate, dir, { fetchImpl = fetch, token, onProgress = () => {}, signal, verify = true } = {}) {
  const folder = path.join(dir, candidate.repo.replace('/', '__')); await fsp.mkdir(folder, { recursive: true });
  const total = candidate.files.reduce((s, f) => s + f.bytes, 0); let before = 0; const paths = [];
  for (const file of candidate.files) {
    const target = path.join(folder, path.basename(file.path)); const part = `${target}.part`; paths.push(target);
    if (fs.existsSync(target) && fs.statSync(target).size === file.bytes) { before += file.bytes; continue; }
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (have > file.bytes) { await fsp.rm(part); have = 0; }
    if (have < file.bytes) {
      const response = await fetchImpl(fileUrl(candidate.repo, file.path), { headers: { ...auth(token), ...(have ? { Range: `bytes=${have}-` } : {}) }, signal });
      if (!response.ok) throw new Error(`Téléchargement de ${file.path} : HTTP ${response.status}.`);
      if (have && response.status !== 206) have = 0; // the server ignored the range: start over
      const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
      let done = have; let last = 0;
      try {
        for await (const chunk of response.body) {
          if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
          done += chunk.length;
          if (Date.now() - last > 1000) { last = Date.now(); onProgress({ bytes: before + done, total }); }
        }
      } finally { await new Promise(r => out.end(r)); }
    }
    if (fs.statSync(part).size !== file.bytes) throw new Error(`${file.path} : taille inattendue après téléchargement.`);
    if (verify && file.sha256) {
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(part, { highWaterMark: 8 << 20 })) hash.update(chunk);
      if (hash.digest('hex') !== file.sha256) { await fsp.rm(part); throw new Error(`${file.path} : empreinte SHA-256 différente, fichier supprimé.`); }
    }
    await fsp.rename(part, target); before += file.bytes; onProgress({ bytes: before, total });
  }
  // llama-server opens the first part of a split model and finds the others next to it.
  return { file: paths[0], folder, bytes: total };
}

/** GGUF models already on disk (a folder of models), as candidates that need no download. */
export async function localCandidates(dirs, { readHeader }) {
  const out = [];
  for (const dir of dirs) {
    let names = [];
    try { names = await fsp.readdir(dir); } catch { continue; }
    for (const name of names) {
      // A split model is its first part plus the others next to it.
      if (!/\.gguf$/i.test(name) || NOT_CHAT.test(name) || (/-\d{5}-of-\d{5}\.gguf$/i.test(name) && !/-00001-of-/i.test(name))) continue;
      const file = path.join(dir, name); const quant = quantOf(name);
      let shape = null; try { shape = modelShape((await readHeader(file)).kv); } catch { continue; }
      const stem = name.replace(/-00001-of-\d{5}\.gguf$/i, '');
      const parts = stem === name ? [name] : names.filter(n => n.startsWith(stem) && /-\d{5}-of-\d{5}\.gguf$/i.test(n));
      let bytes = 0; for (const p of parts) bytes += (await fsp.stat(path.join(dir, p))).size;
      out.push({ id: `local:${name}`, source: 'local', repo: null, base: (shape.name || name).toLowerCase(), quant: quant?.label || '?', bits: quant?.bits || null,
        files: [{ path: file, bytes }], bytes, file, prior: 0, architecture: shape.architecture, params: null,
        shape: { layers: shape.layers, mtp: shape.mtp, experts: shape.experts, expertsUsed: shape.expertsUsed, contextLength: shape.contextLength }, sampling: shape.sampling, shapeFull: shape });
    }
  }
  return out;
}
