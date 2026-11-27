// Line diff for the interface (what the assistant changed), never sent back to the model.
// Plain LCS on trimmed common ends: edits are small, files up to a few thousand lines.
const MAX_CELLS = 4_000_000;

export function lineDiff(before, after, { context = 2, maxChars = 8000 } = {}) {
  const a = before === '' ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const b = after === '' ? [] : after.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  const ops = [];
  if (midA.length * midB.length <= MAX_CELLS) {
    // dp[i][j] = LCS length of midA[i..] and midB[j..]
    const n = midA.length, m = midB.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) { ops.push([' ', midA[i]]); i++; j++; }
      // Removed lines before added ones, as in a usual diff.
      else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) ops.push(['-', midA[i++]]);
      else ops.push(['+', midB[j++]]);
    }
  } else {
    for (const line of midA) ops.push(['-', line]);
    for (const line of midB) ops.push(['+', line]);
  }
  const added = ops.filter(o => o[0] === '+').length;
  const removed = ops.filter(o => o[0] === '-').length;
  const head = a.slice(Math.max(0, start - context), start).map(l => [' ', l]);
  const tail = a.slice(endA, endA + context).map(l => [' ', l]);
  let text = `@@ ligne ${start + 1} @@\n` + [...head, ...ops, ...tail].map(([k, l]) => k + l).join('\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n… (diff tronqué)';
  return { added, removed, text: added || removed ? text : '' };
}
