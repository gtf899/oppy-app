// How a model is shown: read from its identifier only, never from a list of names written in the code.
// Identifiers ending in a version and a context (« …-leger-64k », « …-compact-80k », « …-iq2-96k », « …-128k »,
// « …-vision ») are shown by version and context (« Q3 léger · 64k »); any other identifier is shown as the server gives it.

const FAMILIES = { leger: ['Q3 léger', 1], compact: ['IQ3 compact', 2], q4: ['Q4', 3], vision: ['Q4 vision', 4], iq2: ['IQ2 + MTP', 5] };

export function parseModel(id) {
  const m = /^(.+?)(?:-(compact|leger|iq2))?-(\d+k|vision)(-direct)?$/i.exec(String(id || ''));
  if (!m) return { id, base: id, baseLabel: id, family: id, label: id, order: 9, ctx: null, tokens: 0, direct: false, parsed: false };
  const kind = m[3] === 'vision' ? 'vision' : (m[2] || 'q4').toLowerCase(); const [label, order] = FAMILIES[kind];
  const ctx = m[3] === 'vision' ? null : m[3].toLowerCase();
  return { id, base: m[1], baseLabel: m[1].replace(/[-_]+/g, ' '), family: `${m[1]}|${kind}`, label, order, ctx, tokens: ctx ? parseInt(ctx, 10) * 1024 : 0, direct: Boolean(m[4]), parsed: true };
}

/** Short name: version and context for a recognised identifier, else the identifier itself. */
export function modelName(id) {
  const p = parseModel(id);
  if (!p.parsed) return String(id || '');
  return p.ctx ? `${p.label} · ${p.ctx}` : p.label;
}
