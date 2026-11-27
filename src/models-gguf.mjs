// What a GGUF file needs on the graphics card, read from its header only: a few megabytes of a local file or of
// a Hugging Face file (HTTP range), never the whole model. Used to choose a quantization before downloading it.
import fs from 'node:fs/promises';

class NeedMore extends Error {}
const SCALARS = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/** Key/values of a GGUF header. Throws NeedMore when `bytes` stops before the keys it needs. */
export function parseGguf(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = n => { if (at + n > b.length) throw new NeedMore(); };
  const u32 = () => { need(4); const v = b.readUInt32LE(at); at += 4; return v; };
  const u64 = () => { need(8); const v = Number(b.readBigUInt64LE(at)); at += 8; return v; };
  const str = () => { const n = u64(); need(n); const v = b.toString('utf8', at, at + n); at += n; return v; };
  const scalar = type => {
    need(SCALARS[type]);
    const v = [() => b.readUInt8(at), () => b.readInt8(at), () => b.readUInt16LE(at), () => b.readInt16LE(at), () => b.readUInt32LE(at),
      () => b.readInt32LE(at), () => b.readFloatLE(at), () => b.readUInt8(at) !== 0, null, null, () => Number(b.readBigUInt64LE(at)),
      () => Number(b.readBigInt64LE(at)), () => b.readDoubleLE(at)][type]();
    at += SCALARS[type]; return v;
  };
  const value = (type, keep) => {
    if (type === 8) return str();
    if (type !== 9) { if (!(type in SCALARS)) throw new Error(`Type GGUF inconnu : ${type}.`); return scalar(type); }
    const inner = u32(); const count = u64();
    // Tokenizer arrays hold hundreds of thousands of entries: walked, not kept.
    if (!keep) { if (inner in SCALARS) { need(count * SCALARS[inner]); at += count * SCALARS[inner]; } else for (let i = 0; i < count; i++) value(inner, false); return null; }
    return Array.from({ length: count }, () => value(inner, true));
  };
  need(4); if (b.toString('latin1', 0, 4) !== 'GGUF') throw new Error('Ce fichier n’est pas un GGUF.');
  at = 4; const version = u32(); const tensors = u64(); const count = u64();
  const kv = {};
  for (let i = 0; i < count; i++) {
    const key = str(); const type = u32();
    // Everything the memory estimate needs comes before the tokenizer: stop there instead of reading its megabytes.
    if (key.startsWith('tokenizer.') && kv['general.architecture'] && Object.keys(kv).some(k => k.endsWith('.block_count'))) break;
    kv[key] = value(type, !key.startsWith('tokenizer.'));
  }
  return { version, tensors, kv };
}

/** The layout that sizes the context cache: layers, key/value heads, head sizes, window. */
export function modelShape(kv) {
  const arch = kv['general.architecture'];
  const get = name => kv[`${arch}.${name}`];
  const layers = Number(get('block_count')) || 0;
  const heads = get('attention.head_count'); const headCount = Array.isArray(heads) ? Math.max(...heads) : Number(heads) || 0;
  const embd = Number(get('embedding_length')) || 0;
  const kvHeads = get('attention.head_count_kv') ?? headCount;
  // Hybrid models list one value per layer, 0 for the layers without attention (no cache there), or name the
  // interval between full attention layers (one in four for Qwen3.5).
  const interval = Number(get('full_attention_interval')) || 1;
  const perLayer = Array.isArray(kvHeads) ? kvHeads.map(Number)
    : Array.from({ length: layers }, (_, i) => ((i + 1) % interval === 0 ? Number(kvHeads) || 0 : 0));
  const sampling = Object.fromEntries([['temperature', 'temp'], ['top_p', 'top_p'], ['top_k', 'top_k'], ['min_p', 'min_p']]
    .filter(([, k]) => Number.isFinite(kv[`general.sampling.${k}`])).map(([name, k]) => [name, Math.round(kv[`general.sampling.${k}`] * 1000) / 1000]));
  const keyLen = Number(get('attention.key_length')) || (headCount ? embd / headCount : 0);
  const valueLen = Number(get('attention.value_length')) || keyLen;
  const lora = Number(get('attention.kv_lora_rank')) || 0;
  return {
    architecture: arch, name: kv['general.name'] || null, sizeLabel: kv['general.size_label'] || null, layers,
    contextLength: Number(get('context_length')) || null, kvHeads: perLayer, keyLen, valueLen,
    // Multi-head latent attention (DeepSeek style) stores one compressed vector per layer and token.
    mla: lora ? lora + (Number(get('rope.dimension_count')) || 64) : 0,
    // Layers that predict the next tokens too (multi-token prediction): llama-server can draft with them.
    mtp: Number(get('nextn_predict_layers')) || 0,
    experts: Number(get('expert_count')) || 0, expertsUsed: Number(get('expert_used_count')) || 0,
    // Settings the author of the model recommends, written in the file by recent converters.
    sampling,
  };
}

const CACHE_BYTES = { f16: 2, bf16: 2, q8_0: 34 / 32, q4_0: 18 / 32, f32: 4 };
/** Bytes of context cache for `tokens` (sliding windows ignored: the estimate errs on the large side). */
export function cacheBytes(shape, tokens, cacheType = 'q8_0') {
  const each = CACHE_BYTES[cacheType] ?? 2;
  if (shape.mla) return tokens * shape.layers * shape.mla * each;
  const sum = shape.kvHeads.reduce((s, h) => s + h, 0);
  return tokens * sum * (shape.keyLen + shape.valueLen) * each;
}

/** Header of a local file, read in growing slices. */
export async function readLocalGguf(file) {
  const handle = await fs.open(file, 'r');
  try {
    for (let size = 2 << 20; ; size *= 4) {
      const buffer = Buffer.alloc(size); const { bytesRead } = await handle.read(buffer, 0, size, 0);
      try { return parseGguf(buffer.subarray(0, bytesRead)); }
      catch (e) { if (!(e instanceof NeedMore) || bytesRead < size || size > 256 << 20) throw e instanceof NeedMore ? new Error('En-tête GGUF incomplet.') : e; }
    }
  } finally { await handle.close(); }
}

/** Header of a remote file through HTTP ranges (Hugging Face answers 206). */
export async function readRemoteGguf(url, { fetchImpl = fetch, headers = {} } = {}) {
  for (let size = 2 << 20; size <= 64 << 20; size *= 4) {
    const response = await fetchImpl(url, { headers: { ...headers, Range: `bytes=0-${size - 1}` }, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`En-tête GGUF : HTTP ${response.status}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    try { return parseGguf(bytes); }
    catch (e) { if (!(e instanceof NeedMore) || bytes.length < size) throw e instanceof NeedMore ? new Error('En-tête GGUF incomplet.') : e; }
  }
  throw new Error('En-tête GGUF trop long.');
}

// Approximate bits per weight, to order the quantizations of one model and refuse the ones that ruin it.
const BITS = { IQ1_S: 1.6, IQ1_M: 1.8, IQ2_XXS: 2.1, IQ2_XS: 2.3, IQ2_S: 2.5, IQ2_M: 2.7, Q2_K: 2.9, Q2_K_S: 2.8, Q2_K_L: 3.0,
  IQ3_XXS: 3.1, IQ3_XS: 3.3, IQ3_S: 3.4, Q3_K_S: 3.5, IQ3_M: 3.7, Q3_K_M: 3.9, Q3_K_L: 4.3, Q3_K_XL: 4.2, IQ4_XS: 4.25,
  IQ4_NL: 4.5, Q4_0: 4.5, Q4_1: 5.0, Q4_K_S: 4.6, Q4_K_M: 4.85, Q4_K_L: 5.0, Q4_K_XL: 5.0, MXFP4: 4.25, MXFP4_MOE: 4.25,
  Q5_0: 5.5, Q5_1: 6.0, Q5_K_S: 5.5, Q5_K_M: 5.7, Q5_K_L: 5.9, Q5_K_XL: 5.9, Q6_K: 6.6, Q6_K_L: 6.8, Q6_K_XL: 6.8,
  Q8_0: 8.5, Q8_K_XL: 9, BF16: 16, F16: 16, F32: 32 };
/** Quantization named in a file name (`Model-UD-Q4_K_XL-00001-of-00002.gguf` → Q4_K_XL), with its bits per weight. */
export function quantOf(file) {
  const name = String(file).split('/').pop().toUpperCase().replace(/-\d{5}-OF-\d{5}/, '');
  const match = /(?:^|[-_.])(I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4(?:_MOE)?)(?=\.GGUF$|[-.])/.exec(name);
  if (!match) return null;
  const label = match[1];
  const bits = BITS[label] ?? BITS[label.replace(/_[A-Z]+$/, '')] ?? null;
  return bits ? { label, bits } : null;
}
export const quantBits = label => BITS[String(label).toUpperCase()] ?? null;
