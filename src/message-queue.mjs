import { randomUUID } from 'node:crypto';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// Waiting messages belong to the conversation, not to the page following it.
// Consumption and transcript insertion happen synchronously before store.touch.
export class MessageQueue {
  constructor(store) { this.store = store; }
  list(session) { return Array.isArray(session.pending) ? session.pending : []; }
  version(session) { return Number.isSafeInteger(session.pendingVersion) ? session.pendingVersion : 0; }
  known(session, id) {
    return this.list(session).find(item => item.id === id) || session.messages.find(item => item.queued_id === id);
  }
  add(session, { id = randomUUID(), text, attachments = [], includeLife = true, later = false }) {
    if (!ID.test(id)) throw fail('Identifiant de message invalide.');
    if (typeof text !== 'string' || !text.trim() || text.length > 24_000) throw fail('Message requis, limité à 24 000 caractères.');
    const known = this.known(session, id);
    if (known) {
      if ((known.text ?? known.shown ?? known.content) !== text.trim()) throw fail('Ce message a déjà été envoyé avec un autre texte.', 409);
      return { id, duplicate: true };
    }
    if (this.list(session).length >= 10) throw fail('10 messages en attente au maximum.', 409);
    const item = { id, text: text.trim(), attachments, includeLife: includeLife !== false, later: later === true || /^[!/#]/.test(text.trim()), at: Date.now() };
    session.pending = [...this.list(session), item]; session.pendingVersion = this.version(session) + 1; this.store.touch(session);
    return { id, duplicate: false };
  }
  consume(session, id) {
    const item = this.list(session).find(item => item.id === id);
    session.pending = this.list(session).filter(item => item.id !== id);
    if (item) session.pendingVersion = this.version(session) + 1;
    return item;
  }
  betweenTools(session) {
    const items = [];
    for (const item of this.list(session)) { if (item.later) break; items.push(item); }
    return items;
  }
  remove(session, ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 10 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !ID.test(id))) throw fail('Identifiants de messages invalides.');
    const items = this.list(session).filter(item => ids.includes(item.id));
    if (items.length !== ids.length) throw fail('Un de ces messages a déjà été lu. La file a été actualisée.', 409);
    session.pending = this.list(session).filter(item => !ids.includes(item.id)); session.pendingVersion = this.version(session) + 1; this.store.touch(session);
    return items;
  }
}
