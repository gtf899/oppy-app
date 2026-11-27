import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createVad, startRecording, transcribe, createSplitter, createSpeaker, createConversation, createPushToTalk,
  getLevel, micIsLive, getSpeed, setSpeed, getSilenceMs, setSilenceMs, voiceChoice, setVoiceChoice, autoRead, setAutoRead,
  clearSpeechCache, speechCacheSize, VoiceError, createReplyStream, startConversation, stopConversation, conversationActive,
  conversationState,
} from '../public/voice.js';

const tick = () => new Promise(r => setImmediate(r));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

// Fake environment: virtual clock, microphone, recorder, analyser, audio element, fetch.
function makeEnv(options = {}) {
  const w = { now: 1000, amp: 0, intervals: new Map(), nextId: 1, tracksStopped: 0, mics: 0, audios: [], fetches: [], revoked: [], recorders: [], autoEnd: options.autoEnd ?? true, urls: 0 };
  w.transcript = options.transcript ?? 'bonjour';
  w.speakFail = false;
  const mediaDevices = {
    async getUserMedia() {
      if (options.micError) { const e = new Error('x'); e.name = options.micError; throw e; }
      w.mics += 1; return { getTracks: () => [{ stop() { w.tracksStopped += 1; } }] };
    },
  };
  class MediaRecorder {
    static isTypeSupported(t) { return t === 'audio/webm'; }
    constructor(stream, o) { this.state = 'inactive'; this.mimeType = o?.mimeType || ''; w.recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob([new Uint8Array(options.bytes ?? 4000)]) }); this.onstop?.(); }
  }
  class AudioContext {
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { fftSize: 0, getByteTimeDomainData(buf) { for (let i = 0; i < buf.length; i++) buf[i] = 128 + Math.round(w.amp * 128 * (i % 2 ? 1 : -1)); } }; }
    close() {}
  }
  class Audio {
    constructor(url) { this.url = url; this.paused = false; w.audios.push(this); }
    play() { if (w.autoEnd) setImmediate(() => this.onended?.()); return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const URLish = { createObjectURL: () => `blob:${w.urls++}`, revokeObjectURL: u => w.revoked.push(u) };
  const fetch = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    w.fetches.push({ url, init, body });
    if (url === '/api/voice/transcribe') {
      if (options.transcribeError) return { ok: false, json: async () => ({ error: options.transcribeError }) };
      const text = typeof w.transcript === 'function' ? w.transcript() : w.transcript;
      return { ok: true, json: async () => ({ text }) };
    }
    if (url === '/api/voice/speak') {
      if (w.speakFail) return { ok: false, json: async () => ({ error: 'Synthèse refusée (HTTP 502).' }) };
      return { ok: true, blob: async () => new Blob([body.text]) };
    }
    return { ok: false, json: async () => ({}) };
  };
  const deps = {
    fetch, Audio, URL: URLish, AudioContext: options.noAnalyser ? undefined : AudioContext,
    MediaRecorder: options.noRecorder ? undefined : MediaRecorder, mediaDevices, token: () => 'tok',
    now: () => w.now,
    setInterval: f => { const id = w.nextId++; w.intervals.set(id, f); return id; }, clearInterval: id => { w.intervals.delete(id); },
    setTimeout: () => w.nextId++, clearTimeout: () => {},
  };
  // Advance the virtual clock by `ms` in 50 ms steps, letting promises settle between steps.
  w.advance = async (ms, amp) => {
    if (amp !== undefined) w.amp = amp;
    for (let t = 0; t < ms; t += 50) { w.now += 50; for (const f of [...w.intervals.values()]) f(); await tick(); }
  };
  return { w, deps };
}

test('VAD : parole puis silence de 1,5 s', () => {
  const vad = createVad({ silenceMs: 1500 }); let t = 0; const events = [];
  const run = (ms, level) => { for (const end = t + ms; t < end; t += 50) { const e = vad.feed(level, t); if (e) events.push([e, t]); } };
  run(400, 0.02); run(600, 0.5); run(1400, 0.02);
  assert.deepEqual(events.map(e => e[0]), ['speech']);
  run(200, 0.02);
  assert.equal(events.at(-1)[0], 'silence');
});

test('VAD : seuil adaptatif sur bruit de fond, et fin sur absence de parole', () => {
  const vad = createVad({ silenceMs: 1000, noSpeechMs: 3000 }); let t = 0; const events = [];
  for (; t < 3300; t += 50) { const e = vad.feed(0.1 + (t % 100 ? 0.02 : 0), t); if (e) events.push(e); }
  assert.deepEqual(events, ['nospeech']); // noise at 0.1 is not speech
  const quiet = createVad({ silenceMs: 1000 }); t = 0;
  for (; t < 500; t += 50) quiet.feed(0.02, t);
  assert.equal(quiet.feed(0.05, t), null); // below the floor-based minimum
});

test('dictée : arrêt automatique après le silence et niveau 0 à 1', async () => {
  const { w, deps } = makeEnv();
  const levels = [];
  const rec = await startRecording({ silenceMs: 1500, onLevel: l => levels.push(l) }, deps);
  assert.equal(micIsLive(), true);
  await w.advance(400, 0.003); await w.advance(1000, 0.2);
  assert.ok(getLevel() > 0.5 && getLevel() <= 1);
  await w.advance(1400, 0);
  let settled = false; rec.done.then(() => { settled = true; }); await settle();
  assert.equal(settled, false, 'still recording before 1.5 s of silence');
  await w.advance(400, 0);
  const r = await rec.done;
  assert.equal(r.status, 'ok'); assert.equal(r.reason, 'silence'); assert.ok(r.blob.size >= 800);
  assert.equal(micIsLive(), false); assert.equal(getLevel(), 0); assert.equal(w.tracksStopped, 1);
  assert.ok(levels.every(l => l >= 0 && l <= 1) && levels.length > 20);
});

test('dictée : Échap annule sans transcrire, arrêt manuel garde le fichier', async () => {
  const { w, deps } = makeEnv();
  const rec = await startRecording({}, deps); await w.advance(1000, 0.2); rec.cancel();
  const r = await rec.done;
  assert.equal(r.status, 'cancelled'); assert.equal(r.blob, undefined); assert.equal(w.tracksStopped, 1);
  const rec2 = await startRecording({ silenceMs: 0 }, deps); await w.advance(1000, 0.2); rec2.stop();
  assert.equal((await rec2.done).status, 'ok');
});

test('dictée : fichier trop court ignoré, silence total signalé', async () => {
  const { w, deps } = makeEnv();
  const rec = await startRecording({}, deps); await w.advance(200, 0.2); rec.stop();
  assert.equal((await rec.done).status, 'short');
  const tiny = makeEnv({ bytes: 100 });
  const rec2 = await startRecording({}, tiny.deps); await tiny.w.advance(1000, 0.2); rec2.stop();
  assert.equal((await rec2.done).status, 'short');
  const mute = makeEnv();
  const rec3 = await startRecording({ noSpeechMs: 2000 }, mute.deps); await mute.w.advance(2500, 0.003);
  assert.equal((await rec3.done).status, 'nospeech');
});

test('micro : refus, occupé, absent, navigateur sans MediaRecorder', async () => {
  const cases = [['NotAllowedError', 'denied', /refusé/], ['NotReadableError', 'busy', /déjà utilisé/], ['NotFoundError', 'nomic', /Aucun micro/], ['SecurityError', 'insecure', /sécurisée/]];
  for (const [name, code, re] of cases) {
    const { deps } = makeEnv({ micError: name });
    await assert.rejects(startRecording({}, deps), e => e instanceof VoiceError && e.code === code && re.test(e.message));
  }
  const { deps } = makeEnv({ noRecorder: true });
  await assert.rejects(startRecording({}, deps), e => e.code === 'unsupported' && /ne peut pas enregistrer/.test(e.message));
  assert.equal(micIsLive(), false);
});

test('transcribe : envoie le jeton et le type, remonte les erreurs', async () => {
  const { w, deps } = makeEnv({ transcript: '  salut  ' });
  assert.equal(await transcribe(new Blob(['x'], { type: 'audio/webm;codecs=opus' }), deps), 'salut');
  assert.equal(w.fetches[0].init.headers['Content-Type'], 'audio/webm'); assert.equal(w.fetches[0].init.headers['X-Atelier-Token'], 'tok');
  const bad = makeEnv({ transcribeError: 'Enregistrement trop court.' });
  await assert.rejects(transcribe(new Blob(['x']), bad.deps), /trop court/);
});

test('découpage : phrases, Markdown nettoyé, blocs de code sautés même coupés', () => {
  const sp = createSplitter(); const got = [];
  const feed = s => got.push(...sp.push(s));
  feed('Voici **la réponse** : elle vaut 3.5 au total. Deux'); // "3.5" must not split
  feed('ième phrase ici ! ```js\nconst a = 1.\n``'); feed('`\n# Titre de section\n- un point de liste\n');
  feed('Voir [la doc](https://x.y/z) et `npm test`.');
  got.push(...sp.flush());
  assert.deepEqual(got, ['Voici la réponse : elle vaut 3.5 au total.', 'Deuxième phrase ici !', 'Titre de section', 'un point de liste', 'Voir la doc et npm test.']);
  assert.ok(!got.join(' ').includes('const'));
});

test('découpage : phrase incomplète gardée, fusion des phrases courtes, longues coupées', () => {
  const sp = createSplitter();
  assert.deepEqual(sp.push('Bonjour tout le mon'), []);
  assert.deepEqual(sp.push('de. Oui. Et voici la suite de la réponse.'), ['Bonjour tout le monde.']);
  assert.deepEqual(sp.flush(), ['Oui. Et voici la suite de la réponse.']);
  const long = createSplitter(); const out = long.push('mot '.repeat(200)); out.push(...long.flush());
  assert.ok(out.length >= 3 && out.every(s => s.length <= 320));
  const none = createSplitter(); assert.deepEqual([...none.push('```\ncode\n```'), ...none.flush()], []);
});

test('lecture : ordre, préchargement de la suivante, nettoyage des URL', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv({ autoEnd: false });
  const states = []; const sp = createSpeaker({ voice: () => 'ff_siwis', speed: () => 1.2, onState: s => states.push(s) }, deps);
  sp.push('Première phrase de test. Deuxième phrase de test. '); sp.push('Troisième phrase de test.');
  const finished = sp.end(); await settle();
  assert.equal(w.audios.length, 1, 'first audio playing');
  assert.equal(w.fetches.filter(f => f.url === '/api/voice/speak').length, 3, 'next sentences preloaded during playback');
  assert.deepEqual(w.fetches[0].body, { text: 'Première phrase de test.', voice: 'ff_siwis', speed: 1.2 });
  for (let i = 0; i < 3; i++) { await settle(); w.audios[i].onended(); }
  assert.equal(await finished, true);
  assert.equal(w.audios.length, 3); assert.equal(w.revoked.length, 3);
  assert.deepEqual(w.fetches.map(f => f.body.text), ['Première phrase de test.', 'Deuxième phrase de test.', 'Troisième phrase de test.']);
  assert.equal(sp.state, 'idle'); assert.ok(states.includes('speaking'));
});

test('lecture : arrêt immédiat vide la file et rend la main', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv({ autoEnd: false });
  const sp = createSpeaker({}, deps);
  sp.push('Une première phrase assez longue. Une seconde phrase assez longue.'); const finished = sp.end(); await settle();
  assert.equal(sp.speaking, true);
  sp.stop();
  assert.equal(await finished, false); assert.equal(w.audios[0].paused, true); assert.equal(sp.state, 'idle');
  await settle(); assert.equal(w.audios.length, 1, 'nothing plays after stop');
  sp.push('Et on reprend proprement ici.'); const again = sp.end(); await settle(); w.audios[1].onended(); assert.equal(await again, true);
});

test('lecture : cache mémoire et vitesse dans la clé', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv();
  const a = createSpeaker({ speed: () => 1 }, deps); a.push('Cette phrase sera mise en cache.'); await a.end();
  const b = createSpeaker({ speed: () => 1 }, deps); b.push('Cette phrase sera mise en cache.'); await b.end();
  assert.equal(w.fetches.length, 1); assert.equal(speechCacheSize(), 1);
  const c = createSpeaker({ speed: () => 1.3 }, deps); c.push('Cette phrase sera mise en cache.'); await c.end();
  assert.equal(w.fetches.length, 2); assert.equal(w.fetches[1].body.speed, 1.3);
  const d = createSpeaker({}, deps); d.setSpeed(9); d.push('Autre phrase pour la vitesse.'); await d.end();
  assert.equal(w.fetches.at(-1).body.speed, 1.5);
});

test('lecture : erreur du service signalée une fois, fin propre', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv(); w.speakFail = true; const errors = [];
  const sp = createSpeaker({ onError: m => errors.push(m) }, deps);
  sp.push('Phrase qui ne sera pas lue. Seconde phrase non lue.');
  assert.equal(await sp.end(), false);
  assert.deepEqual(errors, ['Synthèse refusée (HTTP 502).']); assert.equal(sp.state, 'idle'); assert.equal(w.audios.length, 0);
});

test('compagnon : lecture signalée après play et arrêt signalé avec la même identité', async () => {
  clearSpeechCache();
  const { deps } = makeEnv({ autoEnd: false }); const events = [];
  let allowPlay;
  deps.Audio = class { play() { return new Promise(resolve => { allowPlay = resolve; }); } pause() {} };
  const sp = createSpeaker({ sessionId: 'chat-1', turnId: 'turn-1', onPlayback: e => events.push(e) }, deps);
  sp.push('Cette phrase attend vraiment le lecteur.'); const done = sp.end(); await settle();
  assert.equal(events.length, 0, 'ne parle pas pendant la synthèse ou une lecture bloquée');
  allowPlay(); await settle();
  assert.equal(events[0].name, 'speech_start'); assert.equal(events[0].turn_id, 'turn-1');
  sp.stop(); assert.equal(await done, false);
  assert.equal(events[1].name, 'speech_end'); assert.equal(events[1].playback_id, events[0].playback_id);
});

test('compagnon : lecture refusée par le navigateur ne crée aucun événement de parole', async () => {
  clearSpeechCache(); const { deps } = makeEnv(); const events = [];
  deps.Audio = class { play() { return Promise.reject(new Error('blocked')); } pause() {} };
  const sp = createSpeaker({ onPlayback: e => events.push(e) }, deps);
  sp.push('Cette phrase ne sera pas lue.'); assert.equal(await sp.end(), false);
  assert.deepEqual(events, []);
});

test('conversation : écoute, envoi, lecture, ré-écoute, arrêt', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv({ transcript: 'quelle heure est-il' });
  const sent = []; const states = []; const events = [];
  const conv = createConversation({ deps, bargeIn: false, send: async text => { sent.push(text); return 'Il est midi pile, bonne journée.'; } });
  conv.on('state', s => states.push(s)); conv.on('transcript', t => events.push(['t', t])); conv.on('end', r => events.push(['end', r]));
  conv.start(); await settle();
  assert.equal(conv.state, 'listening');
  await w.advance(400, 0.003); await w.advance(800, 0.25); await w.advance(1700, 0); await settle(12);
  assert.deepEqual(sent, ['quelle heure est-il']);
  assert.equal(w.audios.length, 1);
  assert.equal(conv.state, 'listening', 'back to listening after the reply');
  assert.deepEqual(states.slice(0, 5), ['listening', 'transcribing', 'thinking', 'speaking', 'listening']);
  conv.stop(); await settle();
  assert.equal(conv.state, 'idle'); assert.deepEqual(events.at(-1), ['end', 'stopped']); assert.equal(micIsLive(), false);
});

test('conversation : réponse poussée par morceaux (feed/endReply) et interruption par la voix', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv({ transcript: 'raconte-moi une histoire', autoEnd: false });
  const events = []; let conv;
  conv = createConversation({ deps, send: async () => { setImmediate(() => { conv.feed('Il était une fois un très '); conv.feed('long récit sans fin. Suite de l’histoire ici.'); }); } });
  conv.on('interrupt', () => events.push('interrupt')); conv.on('state', s => events.push(s));
  conv.start(); await settle();
  await w.advance(400, 0.003); await w.advance(800, 0.25); await w.advance(1700, 0); await settle(12);
  assert.equal(conv.state, 'speaking'); const micsBefore = w.mics;
  await w.advance(400, 0.003); // monitor calibrates on the background noise
  await w.advance(500, 0.4); await settle(12);
  assert.ok(events.includes('interrupt')); assert.equal(w.audios[0].paused, true);
  assert.equal(conv.state, 'listening'); assert.ok(w.mics > micsBefore);
  conv.feed('ignoré après interruption.'); await settle(); assert.equal(w.audios.length, 1);
  conv.stop();
});

test('conversation : s’arrête seule après deux silences, et sur refus du micro', async () => {
  const { w, deps } = makeEnv({ transcript: '' });
  const ends = []; const conv = createConversation({ deps, send: async () => 'x', noSpeechMs: 1000 });
  conv.on('end', r => ends.push(r)); conv.start(); await settle();
  await w.advance(1500, 0.003); await settle(); await w.advance(1500, 0.003); await settle(8);
  assert.deepEqual(ends, ['silence']);
  const denied = makeEnv({ micError: 'NotAllowedError' }); const errs = []; const ends2 = [];
  const c2 = createConversation({ deps: denied.deps, send: async () => '' });
  c2.on('error', m => errs.push(m)); c2.on('end', r => ends2.push(r)); c2.start(); await settle();
  assert.match(errs[0], /Micro refusé/); assert.deepEqual(ends2, ['error']);
});

// Unlocked output (conversation): a fake audio context whose sources end on their own unless `hold`.
function fakeOutput({ hold = false } = {}) {
  const sources = [];
  const ac = {
    decodeAudioData: async bytes => ({ length: bytes.byteLength }),
    createBufferSource() {
      const s = { started: false, stopped: false, connect() {}, disconnect() {},
        start() { s.started = true; if (!hold) setImmediate(() => s.onended?.()); }, stop() { s.stopped = true; } };
      sources.push(s); return s;
    },
  };
  return { out: { ac, analyser: {}, buf: new Uint8Array(4), playing: 0 }, sources };
}

test('lecture déverrouillée : les phrases passent par le contexte audio ouvert au clic, sans élément audio', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv(); const { out, sources } = fakeOutput(); const states = [];
  const sp = createSpeaker({ output: out, onState: s => states.push(s) }, deps);
  sp.push('Première phrase lue ici. Deuxième phrase lue ensuite.');
  assert.equal(await sp.end(), true);
  assert.equal(w.audios.length, 0, 'no <audio> element, which the browser could block');
  assert.equal(sources.length, 2); assert.ok(sources.every(s => s.started));
  assert.ok(states.includes('speaking')); assert.equal(out.playing, 0, 'nothing marked as playing once over');
});

test('lecture déverrouillée : l’arrêt coupe la phrase en cours tout de suite', async () => {
  clearSpeechCache();
  const { deps } = makeEnv(); const { out, sources } = fakeOutput({ hold: true });
  const sp = createSpeaker({ output: out }, deps);
  sp.push('Une phrase assez longue pour être coupée. '); const finished = sp.end(); await settle(8);
  assert.equal(sources.length, 1); assert.equal(out.playing, 1);
  sp.stop(); assert.equal(await finished, false);
  assert.equal(sources[0].stopped, true); assert.equal(out.playing, 0); assert.equal(sp.state, 'idle');
});

test('flux de réponse : morceaux dans l’ordre, attente puis fin après close', async () => {
  const reply = createReplyStream(); const got = [];
  const reading = (async () => { for await (const part of reply) got.push(part); })();
  reply.push('Bonjour, '); await tick(); reply.push(''); reply.push('je suis là.'); await tick();
  assert.deepEqual(got, ['Bonjour, ', 'je suis là.']);
  reply.close(); reply.push('ignoré'); await reading;
  assert.deepEqual(got, ['Bonjour, ', 'je suis là.']);
});

test('conversation globale : réponse lue au fil de l’eau, puis arrêt par stopConversation', async () => {
  clearSpeechCache();
  const { w, deps } = makeEnv({ transcript: 'tu m’entends ?' });
  const sent = []; let reply;
  startConversation({ deps, bargeIn: false, send: text => {
    sent.push(text); reply = createReplyStream();
    setImmediate(() => { reply.push('Oui, je t’entends très bien. '); reply.push('Que veux-tu faire ?'); reply.close(); });
    return reply;
  } });
  await settle();
  assert.equal(conversationActive(), true); assert.equal(conversationState(), 'listening');
  await w.advance(400, 0.003); await w.advance(800, 0.25); await w.advance(1700, 0); await settle(16);
  assert.deepEqual(sent, ['tu m’entends ?']);
  const spoken = w.fetches.filter(f => f.url === '/api/voice/speak').map(f => f.body.text);
  assert.deepEqual(spoken, ['Oui, je t’entends très bien.', 'Que veux-tu faire ?']);
  assert.equal(conversationState(), 'listening', 'back to listening after the reply');
  stopConversation(); await settle();
  assert.equal(conversationActive(), false); assert.equal(conversationState(), 'idle'); assert.equal(micIsLive(), false);
});

test('appui long : enregistre pendant la pression, ignore un tap et les répétitions', async () => {
  const { w, deps } = makeEnv({ transcript: 'note rapide' });
  const results = []; const errors = [];
  const ptt = createPushToTalk({ onResult: t => results.push(t), onError: m => errors.push(m) }, deps);
  const p = ptt.keydown({ repeat: false }); ptt.keydown({ repeat: true }); await settle();
  assert.equal(w.recorders.length, 1);
  await w.advance(800, 0.2); ptt.keyup();
  assert.equal((await p).status, 'ok'); assert.deepEqual(results, ['note rapide']);
  const before = w.fetches.length;
  const q = ptt.keydown({}); await settle(); await w.advance(100, 0.2); ptt.keyup();
  assert.equal((await q).status, 'cancelled'); assert.equal(w.fetches.length, before, 'a tap sends nothing');
  const r = ptt.keydown({}); ptt.keyup(); assert.equal((await r).status, 'tap'); assert.equal(w.fetches.length, before);
});

test('préférences : vitesse bornée, silence, voix, lecture auto', () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  try {
    assert.equal(getSpeed(), 1); setSpeed(1.25); assert.equal(getSpeed(), 1.25); setSpeed(5); assert.equal(getSpeed(), 1.5); setSpeed(0.1); assert.equal(getSpeed(), 0.7); setSpeed('abc'); assert.equal(getSpeed(), 0.7);
    assert.equal(getSilenceMs(), 1500); setSilenceMs(2000); assert.equal(getSilenceMs(), 2000); setSilenceMs(0); assert.equal(getSilenceMs(), 0); setSilenceMs(100); assert.equal(getSilenceMs(), 500);
    assert.equal(voiceChoice(), ''); setVoiceChoice('ff_siwis'); assert.equal(voiceChoice(), 'ff_siwis');
    assert.equal(autoRead(), false); setAutoRead(true); assert.equal(autoRead(), true);
  } finally { delete globalThis.localStorage; }
});
