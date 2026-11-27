import fs from 'node:fs';

// Messages the assistant writes on its own (« l’assistant écrit le premier ») arrive as unread conversations.
// Another program decides and queues them in a JSON file (for instance a presence service of the installation):
//   [{ id, ts (seconds), texte, livree: null | seconds, chat_id: null | conversation id, perimee? }]
// OPPY only delivers: one at a time, never during the quiet hours, never while the previous one is unread,
// and a message left undelivered too long is marked stale instead (its writer keeps the story for later).
// The writer counts a message as said once `livree` is set without `perimee`.

const TITLE_MAX = 48;

export function readQueue(file) {
  try { const list = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(list) ? list : []; } catch { return []; }
}

// Read again just before writing: the writer may have queued a message in between.
function mark(file, id, fields) {
  const list = readQueue(file);
  for (const item of list) if (item?.id === id) Object.assign(item, fields);
  const temporary = file + '.livraison.tmp';
  fs.writeFileSync(temporary, JSON.stringify(list, null, 1));
  fs.renameSync(temporary, file);
}

export function quietAt(ms, [from, to] = [23, 8], timeZone = 'Europe/Paris') {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(ms)));
  return from > to ? hour >= from || hour < to : hour >= from && hour < to;
}

export function inboxTitle(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length <= TITLE_MAX ? flat : flat.slice(0, TITLE_MAX).replace(/\s+\S*$/, '') + '…';
}

/** Delivers the next queued message as an unread chat conversation. Returns the new conversation, or null. */
export function deliverInbox({ file, store, now = Date.now(), quietHours = [23, 8], staleHours = 12 }) {
  if (!file || !fs.existsSync(file)) return null;
  for (const item of readQueue(file))
    if (item?.id && !item.livree && now - Number(item.ts || 0) * 1000 > staleHours * 3600_000) mark(file, item.id, { livree: Math.floor(now / 1000), perimee: true });
  const list = readQueue(file);
  const next = list.find(i => i?.id && !i.livree && typeof i.texte === 'string' && i.texte.trim());
  if (!next || quietAt(now, quietHours)) return null;
  const previous = list.findLast(i => i?.chat_id);
  if (previous && store.get(previous.chat_id)?.unread) return null;
  const s = store.create('chat');
  s.title = inboxTitle(next.texte);
  s.messages.push({ role: 'assistant', content: next.texte.trim(), at: Number(next.ts) * 1000 || now });
  s.unread = true; s.initiative = true;
  store.touch(s);
  mark(file, next.id, { livree: Math.floor(now / 1000), chat_id: s.id });
  return s;
}
