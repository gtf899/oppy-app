// Loads the model chosen in the Réglages right away, instead of at the next message.
//
// A llama.cpp router (llama-server --models-preset … --models-max 1) holds one model: asking it for another
// unloads the first, then answers at once while the new one loads (status « loading », then « loaded »).
// Without this, a change of model, version or context only took effect at the next message, which then
// waited for the whole load (~30 s) and felt broken.
//
// Rules: never cut an answer that is being written (the load waits for the end of every turn), never take the
// graphics card from a game (the activity endpoint says so), and a server without these routes (a remote
// OpenAI-style API) simply loads at the first message, as before.
//
//   const loader = new ModelLoader({ connections, busy: () => harness.active.size > 0 });
//   await loader.switch(id)            // after a change in the Réglages
//   await loader.switch(id, { reload: true })   // « Recharger » : unload, then load again
//   loader.view(models)                // { model, phase, message, seconds } for /api/status, or null

// A sleeping model is still held by the router: it wakes at the next request without a full load.
const READY = ['loaded', 'sleeping'];
const PHASES = ['deferred', 'paused', 'unloading', 'loading', 'loaded', 'failed', 'unsupported'];

export class ModelLoader {
  constructor({ connections, busy = () => false, now = Date.now, retryMs = 2000, unloadWaitMs = 60_000, failAfterMs = 20_000 } = {}) {
    this.connections = connections; this.busy = busy; this.now = now;
    this.retryMs = retryMs; this.unloadWaitMs = unloadWaitMs; this.failAfterMs = failAfterMs;
    this.current = null; this.ticket = 0; this.timer = null;
  }
  #set(model, phase, message = '') {
    if (!PHASES.includes(phase)) throw new Error(`Phase inconnue : ${phase}`);
    const since = this.current?.model === model && this.current.phase === phase ? this.current.since : this.now();
    this.current = { model, phase, message, since };
    return this.current;
  }
  #clearTimer() { clearTimeout(this.timer); this.timer = null; }
  close() { this.#clearTimer(); this.ticket++; }

  // What the settings show, refreshed from the router's own list: a load in progress becomes « loaded » or « failed ».
  view(models = []) {
    const c = this.current; if (!c) return null;
    const m = models.find(x => x.id === c.model);
    if (['loading', 'unloading'].includes(c.phase) && m) {
      if (READY.includes(m.state)) this.#set(c.model, 'loaded');
      else if (m.failed) this.#set(c.model, 'failed', 'Le serveur du modèle n’a pas pu le charger (mémoire de la carte graphique, fichier manquant ?). Regarde son journal, ou choisis un contexte plus petit.');
      // The router forgot it without saying why: it stopped loading.
      else if (c.phase === 'loading' && m.state === 'unloaded' && this.now() - c.since > this.failAfterMs) this.#set(c.model, 'failed', 'Le chargement s’est arrêté sans réponse du serveur du modèle.');
    }
    // Another program (another service of the installation, a bench) loaded something else since: what was loaded is no longer.
    if (this.current.phase === 'loaded' && m && !READY.includes(m.state) && m.state !== 'loading') { this.current = null; return null; }
    const v = this.current;
    return { model: v.model, phase: v.phase, message: v.message, seconds: Math.max(0, Math.round((this.now() - v.since) / 1000)) };
  }

  // Asks the router for `id` now. Resolves with the new state; never throws (the state carries the reason).
  async switch(id, { reload = false } = {}) {
    this.#clearTimer(); const ticket = ++this.ticket;
    if (!id) { this.current = null; return null; }
    // An answer is being written with the current model: unloading it would cut it. Try again once every turn is over.
    if (this.busy()) {
      const state = this.#set(id, 'deferred', 'Une réponse est en cours : le modèle se chargera dès qu’elle sera finie.');
      const retry = () => {
        if (ticket !== this.ticket) return;
        if (this.busy()) { this.timer = setTimeout(retry, this.retryMs); this.timer.unref?.(); return; }
        this.switch(id, { reload }).catch(() => {});
      };
      this.timer = setTimeout(retry, this.retryMs); this.timer.unref?.();
      return state;
    }
    let live = null; try { live = await this.connections.ping?.(); } catch {}
    const holder = live?.paused || live?.jeu;
    if (ticket !== this.ticket) return this.current;
    if (holder) return this.#set(id, 'paused', `${String(holder).replace(/\.exe$/i, '').replace(/-Win64-Shipping$/i, '')} occupe la carte graphique : le modèle se chargera à ton prochain message, une fois le jeu fermé.`);
    let models;
    try { models = await this.connections.models(); }
    catch { return ticket === this.ticket ? this.#set(id, 'failed', 'Le serveur du modèle ne répond pas. Démarre-le, puis réessaie.') : this.current; }
    if (ticket !== this.ticket) return this.current;
    const target = models.find(m => m.id === id);
    if (!target) return this.#set(id, 'failed', `« ${id} » n’est pas proposé par le serveur du modèle.`);
    const running = [...READY, 'loading'].includes(target.state);
    if (running && !reload) return this.#set(id, target.state === 'loading' ? 'loading' : 'loaded');
    try {
      if (running) {
        this.#set(id, 'unloading', 'Déchargement avant de recharger…');
        const r = await this.connections.unloadModel(id);
        if (r === 'unsupported') return this.#set(id, 'unsupported', 'Ce serveur ne sait pas recharger un modèle à la demande.');
        // The router unloads in the background: wait until it says so, or loading again is refused.
        const until = this.now() + this.unloadWaitMs;
        for (;;) {
          if (ticket !== this.ticket) return this.current;
          const list = await this.connections.models().catch(() => []);
          const now = list.find(m => m.id === id);
          if (!now || ![...READY, 'loading', 'unloading'].includes(now.state)) break;
          if (this.now() > until) return this.#set(id, 'failed', 'Le modèle ne se décharge pas : réessaie dans un instant.');
          await new Promise(r => setTimeout(r, 500));
        }
      }
      if (ticket !== this.ticket) return this.current;
      const r = await this.connections.loadModel(id);
      if (ticket !== this.ticket) return this.current;
      if (r === 'unsupported') return this.#set(id, 'unsupported', 'Ce serveur charge le modèle au premier message.');
      return this.#set(id, r === 'running' ? 'loaded' : 'loading');
    } catch (e) {
      return ticket === this.ticket ? this.#set(id, 'failed', e.message || 'Chargement refusé par le serveur du modèle.') : this.current;
    }
  }
}
