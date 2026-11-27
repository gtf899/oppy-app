// Character estimates are deliberately conservative. Actual provider usage can
// tighten them for token-dense files, but never expands the initial estimate.
export function contextBudget({ windowTokens, tools = [], desiredOutput = 8192, observed, scale = 1 } = {}) {
  const known = Number.isSafeInteger(windowTokens) && windowTokens >= 2048;
  const maxTokens = Math.max(1, Math.floor(Math.min(desiredOutput, known ? windowTokens / (windowTokens <= 16384 ? 6 : 4) : desiredOutput) * scale));
  let ratio = 3;
  if (observed?.tokens > 0) {
    const chars = ['system', 'tools', 'summary', 'messages'].reduce((sum, key) => sum + (Number(observed[key]) || 0), 0);
    if (chars > 0) ratio = Math.max(1, Math.min(ratio, chars / observed.tokens * 0.9));
  }
  const schema = JSON.stringify(tools, (key, value) => ['nonblank', 'noNul'].includes(key) ? undefined : value).length;
  const available = known ? (windowTokens - maxTokens - Math.max(512, Math.ceil(windowTokens * 0.03))) * ratio - schema - 1200 : 240_000;
  return { maxTokens, characters: Math.max(0, Math.floor(available * scale)), ratio };
}

export function contextOverflow(status, body) {
  return [400, 413, 422, 500].includes(status) && /context.{0,35}(?:exceed|too (?:long|large)|maximum)|(?:exceed|maximum).{0,35}context|too many tokens|prompt.{0,25}too (?:long|large)|n_ctx.{0,20}(?:exceed|small)/i.test(body);
}

// Compaction must not turn an acknowledged effect into an invitation to replay
// it. Retain small receipts, and keep long retained results addressable.
export function reducedToolResult(content) {
  let source;
  try { source = JSON.parse(content); } catch { source = null; }
  const receipt = {};
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    for (const key of ['saved', 'path', 'created', 'revision', 'ok', 'error', 'refused', 'blocked', 'not_executed', 'already_done', 'exit_code', 'stopped', 'id', 'running', 'result_id', 'retained', 'source_incomplete', 'source_note']) {
      const value = source[key];
      if (typeof value === 'string') receipt[key] = value.slice(0, key === 'path' ? 500 : 240);
      else if (typeof value === 'boolean' || typeof value === 'number' || value === null) receipt[key] = value;
    }
  }
  return JSON.stringify({ ...receipt, compacted: true, characters: content.length,
    note: 'Résultat ancien retiré en partie pour gagner de la place. Ne rejoue pas une action pour retrouver sa sortie : elle peut avoir déjà eu des effets. ' +
      (receipt.result_id ? 'Relis le résultat complet avec read_tool_result et result_id.' : 'Si nécessaire, vérifie l’état actuel avec un outil de lecture.'),
    preview: content.slice(0, 240) });
}
