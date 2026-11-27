// Le registre des travaux : un travail lancé vit dans le serveur, plus dans la page qui l'a lancé.
//
// Avant, la boucle de l'agent était attachée à la réponse HTTP de POST /run : fermer l'onglet, mettre le
// téléphone en veille ou perdre le réseau une seconde arrêtait le travail. Ici chaque travail tient un journal
// numéroté de ses événements (1, 2, 3…) ; n'importe quelle page s'y abonne, s'en va, revient et reprend au
// numéro où elle s'était arrêtée. Plusieurs écrans peuvent suivre le même travail en même temps.
//
// Le texte qui s'écrit mot à mot (« delta », « reasoning ») n'est jamais enregistré dans la conversation : le
// registre garde la phrase en cours (depuis la dernière étape) pour qu'une page qui arrive en route la voie.
// Seul l'arrêt explicite (POST /cancel) ou l'arrêt du serveur interrompt un travail.

// Événements après lesquels le texte en cours appartient à une nouvelle bulle (comme dans la page : step, tool_start…).
const BOUNDARIES = new Set(['start', 'step', 'generation_reset', 'tool_start', 'steer', 'done', 'error', 'interrupted']);

export class RunHub {
  constructor({ keepMs = 60_000, maxEvents = 50_000 } = {}) {
    this.keepMs = keepMs; this.maxEvents = maxEvents;
    this.runs = new Map();
  }

  // Démarre `work(send)` sans l'attacher à personne. `work` est appelé tout de suite (pas après une microtâche) :
  // le moteur réserve sa place avant qu'une autre requête puisse demander la même conversation.
  start(sessionId, work) {
    const previous = this.runs.get(sessionId);
    if (previous) { clearTimeout(previous.timer); this.runs.delete(sessionId); }
    const run = { seq: 0, first: 1, events: [], listeners: new Set(), ended: false, timer: null, text: '', thought: '', startedAt: Date.now() };
    this.runs.set(sessionId, run);
    const send = (type, data) => {
      if (run.ended) return;
      const event = { id: ++run.seq, type, data };
      run.events.push(event);
      if (run.events.length > this.maxEvents) { run.events.shift(); run.first = run.events[0].id; }
      if (type === 'delta') run.text += data?.text || '';
      else if (type === 'reasoning') run.thought += data?.text || '';
      else if (BOUNDARIES.has(type)) { run.text = ''; run.thought = ''; }
      for (const listener of [...run.listeners]) { try { listener(event); } catch {} }
    };
    let pending;
    try { pending = Promise.resolve(work(send)); } catch (e) { pending = Promise.reject(e); }
    run.done = pending
      .catch(e => send('error', { type: 'error', text: e?.message || String(e), at: Date.now() }))
      .finally(() => {
        run.ended = true; run.endedAt = Date.now();
        for (const listener of [...run.listeners]) { try { listener(null); } catch {} }
        run.listeners.clear();
        // Gardé un moment : une page qui revient juste après la fin reçoit encore les derniers événements.
        run.timer = setTimeout(() => { if (this.runs.get(sessionId) === run) this.runs.delete(sessionId); }, this.keepMs);
        run.timer.unref?.();
      });
    return run;
  }

  running(sessionId) { const run = this.runs.get(sessionId); return Boolean(run && !run.ended); }

  // An ephemeral conversation must not leave its replay buffer behind.
  forget(sessionId) {
    const run = this.runs.get(sessionId);
    if (!run || !run.ended) return false;
    clearTimeout(run.timer); this.runs.delete(sessionId); return true;
  }

  // Ce qu'une page qui ouvre la conversation en cours de travail doit savoir pour suivre le direct :
  // le dernier numéro déjà compris dans la conversation enregistrée, et la phrase en train de s'écrire.
  live(sessionId) {
    const run = this.runs.get(sessionId);
    if (!run || run.ended) return null;
    return { seq: run.seq, text: run.text, thought: run.thought, startedAt: run.startedAt };
  }

  // Abonne `listener` aux événements de numéro > after. Il reçoit d'abord ce qu'il a manqué, puis le direct,
  // puis null à la fin du travail. Renvoie null s'il n'y a aucun travail connu, { gap: true } si les événements
  // demandés ne sont plus gardés (la page relit alors la conversation enregistrée).
  subscribe(sessionId, after, listener) {
    const run = this.runs.get(sessionId);
    if (!run) return null;
    const from = Math.max(0, Number(after) || 0);
    if (from < run.first - 1) return { gap: true, unsubscribe() {} };
    for (const event of run.events) if (event.id > from) listener(event);
    if (run.ended) { listener(null); return { ended: true, unsubscribe() {} }; }
    run.listeners.add(listener);
    return { unsubscribe: () => run.listeners.delete(listener) };
  }

  close() { for (const run of this.runs.values()) clearTimeout(run.timer); this.runs.clear(); }
}

// Écrit le flux d'un travail en SSE sur `response`, à partir du numéro `after`.
// Fermer la réponse désabonne seulement : le travail continue.
export function pipeRun(hub, sessionId, after, response) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  response.flushHeaders?.();
  const write = text => { if (!response.destroyed && !response.writableEnded) response.write(text); };
  const finish = (type, data = {}) => { write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); if (!response.writableEnded) response.end(); };
  const heartbeat = setInterval(() => write(': heartbeat\n\n'), 15_000);
  let subscription = null;
  const stop = () => { clearInterval(heartbeat); subscription?.unsubscribe(); };
  response.on('close', stop);
  subscription = hub.subscribe(sessionId, after, event => {
    if (!event) { stop(); finish('end'); return; }
    write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data ?? {})}\n\n`);
  });
  if (!subscription) { stop(); finish('idle'); }
  else if (subscription.gap) { stop(); finish('resync'); }
}
