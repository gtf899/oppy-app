// Les fragments SSE ne sont pas des tokens : le direct est une estimation en
// caractères, remplacée par les mesures du modèle dès qu'elles sont disponibles.
export function createGenerationSpeed(now = () => performance.now()) {
  let first = null, last = null, chars = 0, firstChars = 0, sent = 0, measured = false, reportedSpeed = null;
  return chunk => {
    const delta = chunk.choices?.[0]?.delta || {};
    const text = [delta.content, delta.reasoning_content ?? delta.reasoning,
      ...(delta.tool_calls || []).map(call => call.function?.arguments)].filter(v => typeof v === 'string').join('');
    const at = now();
    if (text) {
      chars += text.length; last = at;
      if (first === null) { first = at; firstChars = chars; sent = at; }
    }
    const reported = chunk.timings?.predicted_per_second;
    if (Number.isFinite(reported) && reported > 0) reportedSpeed = reported;
    const seconds = first !== null && last > first ? (last - first) / 1000 : 0;
    const tokens = chunk.usage?.completion_tokens;
    const exact = reportedSpeed !== null ? reportedSpeed
      : seconds > 0 && Number.isFinite(tokens) && tokens > 1 ? (tokens - 1) / seconds : null;
    if (exact !== null) { measured = true; return { tps: exact, estimated: false }; }
    if (measured || !text || seconds < 0.5 || at - sent < 500) return null;
    sent = at;
    return { tps: (chars - firstChars) / 3.5 / seconds, estimated: true };
  };
}
