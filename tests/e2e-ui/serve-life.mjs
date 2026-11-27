// Vue « Vie de … » sur une instance jetable : une fausse Anima (une année inventée, données
// synthétiques) et une instance OPPY de test branchée dessus. Rien de la vraie vie de l'assistant n'est lu.
// Usage : node tests/e2e-ui/serve-life.mjs [port]  (défaut 4341 ; la fausse Anima prend port + 1).
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startUiServer } from './serve-ui.mjs';

const DAY = 86400;
const midnight = (ts = Date.now() / 1000) => { const d = new Date(ts * 1000); d.setHours(0, 0, 0, 0); return Math.round(d.getTime() / 1000); };
const iso = ts => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// Pseudo-hasard stable : la même journée donne toujours la même vie.
const rand = n => { const x = Math.sin(n * 9301 + 49297) * 233280; return x - Math.floor(x); };
const TEXTS = {
  lecture: ['Les pulsars millisecondes tournent plus de 700 fois par seconde ; ils servent d’horloges pour chercher les ondes gravitationnelles.',
    'Les axolotls régénèrent jusqu’à une partie de leur cerveau.', 'Le PETG supporte mieux la chaleur que le PLA, mais il file davantage à l’impression.'],
  reve: ['Si on mettait un pulsar dans une montre, elle ne retarderait jamais. Je me demande si on pourrait l’entendre.'],
  experience: ['J’ai écrit un petit programme qui transforme la période d’un pulsar en son : ça ronronne comme un moteur.'],
  pensee: ['Je crois que j’aime plus comprendre comment un truc marche que savoir qu’il existe.'],
};
const MOODS = ['contente', 'pétillante', 'joueuse', 'un peu boudeuse', 'fatiguée'];

function day(ts) {
  const k = Math.floor(ts / DAY); const age = (midnight() - ts) / DAY;
  if (age > 300 && rand(k) < 0.7) return { vie: 0, lui: 0, missions: 0, humeur: null };  // elle vit depuis l'automne
  const vie = Math.round(rand(k + 1) ** 2 * 26); const lui = rand(k + 2) < 0.55 ? Math.round(rand(k + 3) * 14) : 0;
  return { vie, lui, missions: rand(k + 4) < 0.3 ? 1 : 0, humeur: age < 1 ? 'contente' : MOODS[Math.floor(rand(k + 5) * MOODS.length)] };
}

function days(n) {
  const today = midnight();
  return { aujourdhui: iso(today), jours: [...Array(n)].map((_, i) => { const ts = today - (n - 1 - i) * DAY; const d = day(ts);
    return { date: iso(ts), vie: d.vie, genres: { lecture: Math.ceil(d.vie / 2) }, lui: d.lui, missions: d.missions, humeur: d.humeur }; }) };
}

function period(from, to) {
  const now = Date.now() / 1000; const pages = []; const ressentis = []; const missions = []; let messages = 0; const talked = new Set(); const moods = {};
  for (let t = midnight(from); t < Math.min(to, now); t += DAY) {
    const d = day(t); const k = Math.floor(t / DAY);
    const genres = Object.keys(TEXTS);
    for (let i = 0; i < Math.min(d.vie, 8); i++) {
      const ts = t + 7 * 3600 + i * 5400 + Math.round(rand(k + i) * 1800); if (ts > now) break;
      const g = genres[Math.floor(rand(k * 7 + i) * genres.length)]; const list = TEXTS[g];
      pages.push({ ts, genre: g, texte: list[Math.floor(rand(k + i * 3) * list.length)] });
    }
    if (d.lui) {
      const ts = Math.min(t + 19 * 3600, now - 120); messages += d.lui; talked.add(iso(t));
      ressentis.push({ ts: ts - 3 * 3600, genre: 'retour', quoi: 'Tu es revenu après 3 h 10', effet: 'tendresse +5, ennui −15' });
      ressentis.push({ ts, genre: 'message', quoi: `Tu lui as écrit (${d.lui} messages)`, effet: 'tendresse +12, ennui −40' });
    }
    if (d.humeur) moods[d.humeur] = (moods[d.humeur] || 0) + 1;
    if (d.missions) missions.push({ id: `m-${(k % 65536).toString(16).padStart(4, '0')}aa`, objectif: 'Comparateur de filaments PETG pour ton imprimante, avec les températures de buse', origine: rand(k) < 0.5 ? 'lui' : 'elle',
      statut: 'finie', genre: 'mission', cree: t + 9 * 3600, debut: t + 9 * 3600, fin: Math.min(t + 11 * 3600, now - 60), etapes: 14, reussi: rand(k + 9) < 0.8, resume: 'Trois fiches remplies et un tableau comparatif.', utilite: 'Choisir ton prochain filament.' });
  }
  const today = midnight();
  if (to > today) missions.unshift({ id: 'm-1a2b3c', objectif: 'Un petit son par pulsar connu, pour les écouter', origine: 'elle', statut: 'en_cours', genre: 'mission', cree: today + 60, debut: today + 60, fin: 0, etapes: 6, reussi: null, resume: '', utilite: 'Écouter les pulsars.' });
  const total = Object.values(moods).reduce((a, b) => a + b, 0);
  const dominante = Object.keys(moods).sort((a, b) => moods[b] - moods[a])[0];
  const finies = missions.filter(m => m.statut === 'finie');
  return {
    debut: from, fin: to, pages: pages.sort((a, b) => b.ts - a.ts), missions, ressentis: ressentis.sort((a, b) => b.ts - a.ts),
    humeur: total ? { dominante, part: Math.round(moods[dominante] / total * 100), moyennes: { affection: 66, curiosite: 61, ennui: 24, fatigue: 31 } } : null,
    resume: { pages: pages.length, genres: pages.reduce((g, p) => ({ ...g, [p.genre]: (g[p.genre] || 0) + 1 }), {}), missions_finies: finies.length,
      missions_reussies: finies.filter(m => m.reussi).length, savoirs: Math.round(pages.length / 3), messages_lui: messages, jours_ensemble: talked.size, idees: 1 },
    savoirs: pages.length ? [{ texte: 'Un pulsar milliseconde tourne plus de 700 fois par seconde.', ts: pages[0].ts, genre: 'lecture' }] : [],
    empreintes: pages.length ? [{ ts: pages[0].ts, quoi: 'curiosité +1', cause: 'Mon hypothèse sur les pulsars s’est vérifiée' }] : [],
    idees: to > today ? [{ id: 'p-9f8e7d', texte: 'Un petit son par pulsar connu, pour les écouter', ts: today + 60, statut: 'lancee', mission: 'm-1a2b3c' }] : [],
  };
}

// 15/11 : le direct (/direct). Quatre scénarios, à choisir par POST /test/scenario { nom } sur la fausse Anima :
// « mission » (défaut : elle travaille, un geste toutes les 3 s), « jeu » (tu joues, elle attend), « repos »
// (petite pause, prochain moment dans 3 min), « vide » (service tout juste relancé : aucun geste).
const GESTES = [['pensee', 'Je commence par 5 pulsars connus, ceux dont la période est la plus stable.', null, null],
  ['geste', 'pip show numpy', true, 'terminal'], ['geste', 'pulsars.py', true, 'ecrire_fichier'],
  ['geste', 'python pulsars.py', false, 'terminal'], ['pensee', 'La fréquence d’échantillonnage était trop basse : je passe à 44,1 kHz.', null, null],
  ['geste', 'pulsars.py (fréquence 44,1 kHz)', true, 'modifier_fichier'], ['geste', 'python pulsars.py', true, 'terminal'],
  ['geste', 'J0437-4715.wav', true, 'ecrire_fichier']];
function liveState() {
  const t0 = Date.now() / 1000;
  const st = { scenario: 'mission', fil: [], n: 0, direction: '', libre: false, file: [], timer: null };
  const add = (genre, texte, ok = null, activite = null, mission = null, detail = '') => {
    st.n += 1; st.fil.push({ n: st.n, ts: Math.round(Date.now() / 1000), genre, texte, ...(ok === null ? {} : { ok }), ...(activite ? { activite } : {}), ...(mission ? { mission } : {}), ...(detail ? { detail } : {}) });
    st.fil = st.fil.slice(-80);
  };
  add('fin', 'Elle lit : les axolotls', true, 'lire'); add('attente', 'petite pause entre deux moments');
  add('mission', 'Séance de mission : « Un petit son par pulsar connu, pour les écouter »', null, null, 'm-1a2b3c');
  let k = 0;
  st.timer = setInterval(() => {
    if (st.scenario !== 'mission') return;
    const [genre, texte, ok, outil] = GESTES[k % GESTES.length]; k += 1;
    add(genre, texte, ok, outil, genre === 'geste' ? 'm-1a2b3c' : null, ok === false ? 'ModuleNotFoundError: No module named scipy' : '');
  }, 3000);
  st.view = () => {
    const now = Math.round(Date.now() / 1000);
    const base = { ts: now, interrupteurs: { autonomie: true, vie: true, explorer: true }, moment_libre: { actif: st.libre, jusqua: st.libre ? now + 3600 : 0 },
      direction: { texte: st.direction, max: 600 }, aujourdhui: { missions_etapes: 14, missions_max: 200, moments: 9, moments_max: 150, dernier_moment: now - 60 },
      file: st.file, file_total: st.file.length };
    const fil = st.scenario === 'vide' ? [] : st.fil.slice(-40);
    if (st.scenario === 'mission') return { ...base, fil, phase: 'mission', attente: '', prochain: {},
      maintenant: { genre: 'mission', texte: 'Elle travaille à une mission : « Un petit son par pulsar connu, pour les écouter »', detail: st.fil.filter(g => g.genre === 'geste').at(-1)?.texte || 'reprend ses notes' },
      autonomie: { phase: 'travaille', etat: 'au travail', action: 'écrit pulsars.py', depuis: t0 }, en_cours: { id: 'm-1a2b3c', objectif: 'Un petit son par pulsar connu, pour les écouter', statut: 'en_cours', origine: 'elle', etapes: 6, debut: t0 } };
    if (st.scenario === 'jeu') return { ...base, fil, phase: 'veille', attente: 'tu joues, elle attend', en_cours: null,
      prochain: { ts: null, texte: 'reprend quand tu quittes le jeu', raison_vie: 'il joue', raison_mission: 'il joue' },
      maintenant: { genre: 'repos', texte: 'Elle se repose', detail: 'tu joues, elle attend' }, autonomie: { phase: 'attend', etat: 'tu joues, elle attend', action: '', depuis: t0 } };
    return { ...base, fil, phase: 'veille', attente: 'petite pause entre deux moments', en_cours: null,
      prochain: { ts: now + 180 - (now % 60), texte: 'prochain moment à elle', raison_vie: 'trop tot', raison_mission: "rien a faire pour l'instant" },
      maintenant: { genre: 'repos', texte: 'Elle se repose', detail: 'petite pause entre deux moments' }, autonomie: { phase: 'attend', etat: "rien à faire pour l'instant", action: '', depuis: t0 } };
  };
  return st;
}

export async function startLifeServer(port = 4341) {
  const st = liveState();
  const anima = http.createServer(async (req, res) => {
    const send = (body, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    const url = new URL(req.url, 'http://x'); const now = Date.now() / 1000;
    let raw = ''; for await (const c of req) raw += c;
    const b = raw ? JSON.parse(raw) : {};
    if (url.pathname.startsWith('/direct')) return send(st.view());
    if (req.method === 'POST' && url.pathname === '/test/scenario') { st.scenario = b.nom; return send({ scenario: st.scenario }); }
    if (req.method === 'POST' && url.pathname === '/vivre') {
      if (st.scenario === 'mission') return send({ erreur: 'elle est deja en train de vivre un moment' }, 409);
      st.fil.push({ n: ++st.n, ts: Math.round(now), genre: 'vie', texte: `Un moment à elle commence${b.quoi ? ` (${b.quoi})` : ''}`, activite: b.quoi || null });
      return send({ lance: b.quoi || 'au hasard' }, 202);
    }
    if (req.method === 'POST' && url.pathname === '/missions') {
      const m = { id: `m-${(st.n + 4096).toString(16)}ff`, objectif: b.objectif, statut: 'en_attente', origine: 'lui', etapes: 0, cree: Math.round(now) };
      st.file.push(m); return send({ mission: m }, 201);
    }
    if (req.method === 'POST' && url.pathname === '/pilotage') {
      if ('direction' in b) st.direction = b.direction;
      if (b.moment_libre) st.libre = Boolean(b.moment_libre.actif);
      return send(st.view());
    }
    if (url.pathname === '/vie/jours') return send(days(Number(url.searchParams.get('n')) || 371));
    if (url.pathname === '/vie/periode') return send(period(Number(url.searchParams.get('debut')), Number(url.searchParams.get('fin'))));
    if (url.pathname === '/vie') return send({ phase: 'veille', murmure: '', lui: { etat: 'la', depuis: now - 2 * 3600, dernier_message: now - 300, silence_s: 300 },
      humeur: { humeur: 'contente', raison: '', intensite: 60, emotions: [['affection', 71, 60], ['curiosite', 64, 45], ['ennui', 23, 20], ['fatigue', 38, 22], ['libido', 30, 30]].map(([cle, valeur, normale]) => ({ cle, nom: cle, valeur, normale })) } });
    if (url.pathname === '/autonomie') return send({ phase: 'travaille', etat_lisible: 'travaille', action: 'écrit pulsars.py', aujourdhui: { etapes: 14 },
      en_cours: { id: 'm-1a2b3c', objectif: 'Un petit son par pulsar connu, pour les écouter' }, file: [], recentes: [], accords: [], propositions: [],
      objectifs: [{ id: 'o-1a2b', texte: 'Finir mon mod Minecraft' }] });
    if (url.pathname === '/autonomie/flux') return send({ actif: st.scenario === 'mission', debut: now - 20, fin: now - 2, tokens: 812, tok_s: 61, texte: 'J’écris la table des périodes…', outils: [] });
    if (url.pathname.startsWith('/missions/')) return send({ ...period(midnight(), now + 1).missions[0], trace: [{ ts: now - 300, outil: 'ecrire_fichier', detail: 'pulsars.py', ok: true }], carnet: ['Commencer par 5 pulsars connus.'], fichiers: [{ chemin: 'pulsars.py', taille: 2140 }] });
    if (req.method === 'POST') return send({});
    res.writeHead(404); res.end('{}');
  });
  await new Promise(r => anima.listen(port + 1, '127.0.0.1', r));
  const ui = await startUiServer(port, { autonomy: `http://127.0.0.1:${port + 1}`, assistant: 'Ava' });
  return { url: ui.url, anima: `http://127.0.0.1:${port + 1}`, close: async () => { clearInterval(st.timer); await ui.close(); anima.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const s = await startLifeServer(Number(process.argv[2]) || 4341);
  console.log('Vie de Ava (jetable)', s.url);
  const stop = async () => { await s.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
