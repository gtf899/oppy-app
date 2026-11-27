// Shared by the browser composer and the server's file index.
export function parseMention(text, caret) {
  const pos = Math.max(0, Math.min(caret, text.length));
  let start = pos;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  if (pos === start || text[start] !== '@') return null;
  return { start, end: pos, query: text.slice(start + 1, pos) };
}

export function applyMention(text, mention, filePath) {
  const ref = /\s/.test(filePath) ? `@"${filePath}" ` : `@${filePath} `;
  return { text: text.slice(0, mention.start) + ref + text.slice(mention.end), caret: mention.start + ref.length };
}
