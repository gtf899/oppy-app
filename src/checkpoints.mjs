// Pure helpers over a OPPY session: file changes, user turns, revert plans.

const PREVIEW_LENGTH = 120;

function isRealUser(message) {
  return message?.role === 'user' && !message.synthetic;
}

function isUndoable(event) {
  return event?.type === 'tool_end' && event.ok === true && event.undo != null;
}

// Message lookup; anything that is not a valid index yields undefined.
function messageAt(session, messageIndex) {
  const messages = session?.messages ?? [];
  return Number.isInteger(messageIndex) ? messages[messageIndex] : undefined;
}

// Successful, undoable file modifications, in journal order.
export function fileChanges(session) {
  const events = session?.events ?? [];
  return events.filter(isUndoable).map((e) => ({
    callId: e.callId,
    path: e.path ?? e.undo.path,
    created: e.undo.created === true,
    added: e.diff?.added ?? 0,
    removed: e.diff?.removed ?? 0,
    at: e.at,
    undone: e.undone != null,
  }));
}

// Per-file aggregate, ignoring undone modifications, sorted by path.
export function changedFiles(session) {
  const byPath = new Map();
  for (const change of fileChanges(session)) {
    if (change.undone) continue;
    let entry = byPath.get(change.path);
    if (!entry) {
      entry = { path: change.path, added: 0, removed: 0, edits: 0, created: change.created };
      byPath.set(change.path, entry);
    }
    entry.added += change.added;
    entry.removed += change.removed;
    entry.edits += 1;
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// Real (non-synthetic) user messages with a short preview.
export function userTurns(session) {
  const messages = session?.messages ?? [];
  const turns = [];
  messages.forEach((m, index) => {
    if (!isRealUser(m)) return;
    const raw = m.shown ?? m.content ?? '';
    turns.push({ index, text: String(raw).slice(0, PREVIEW_LENGTH), at: m.at });
  });
  return turns;
}

// Active modifications made at or after the given message, chronological.
export function changesSince(session, messageIndex) {
  const message = messageAt(session, messageIndex);
  if (!message || typeof message.at !== 'number') return [];
  return fileChanges(session)
    .filter((c) => !c.undone && typeof c.at === 'number' && c.at >= message.at)
    .sort((a, b) => a.at - b.at);
}

// callIds to undo to get back to the state before the message, newest first.
export function revertPlan(session, messageIndex) {
  return changesSince(session, messageIndex).reverse().map((c) => c.callId);
}

// Copy of the session cut just before the given real user message.
export function truncateAt(session, messageIndex) {
  const messages = session?.messages ?? [];
  const events = session?.events ?? [];
  const message = messageAt(session, messageIndex);
  if (!message) {
    return { messages: messages.slice(), events: events.slice() };
  }
  if (!isRealUser(message)) {
    throw new Error("Impossible de revenir à ce message : ce n'est pas un message utilisateur.");
  }
  const cut = typeof message.at === 'number' ? message.at : null;
  return {
    messages: messages.slice(0, messageIndex),
    events: events.filter((e) => cut === null || typeof e.at !== 'number' || e.at < cut),
  };
}
