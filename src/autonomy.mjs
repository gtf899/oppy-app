// La vie autonome de l'assistant : ce qu'il vit, pense et fait seul quand on ne lui parle pas (lectures,
// expériences, missions), suivi en direct dans la vue « Vie de … ». OPPY ne fait que relayer un service
// local qui garde la vérité (par exemple un service de présence local). Contrat du service (JSON) :
//   GET  /autonomie            -> { phase, etat_lisible, action, en_cours, file, recentes, aujourdhui, objectifs, accords, propositions }
//   GET  /autonomie/flux       -> { actif, quoi, texte, reflexion, outils: [{ nom, args }], tokens, tok_s, debut, fin }
//   GET  /direct?apres=N       -> { maintenant: { genre, texte, detail }, attente, prochain: { ts, texte }, autonomie: { phase, etat, action },
//                                   en_cours, file, file_total, aujourdhui, interrupteurs, moment_libre, direction: { texte, max },
//                                   fil: [{ n, ts, genre: vie|pensee|geste|mission|attente|fin, texte, detail, ok, mission, activite }] }
//                                 (15/11 : la vue en direct ; jamais vide : quand il ne fait rien, pourquoi et jusqu'à quand)
//   GET  /vie                  -> { pensees, journal, gouts, curiosites, question, traits, phase, murmure, aujourdhui,
//                                   savoirs: [{ texte, source, genre, ts }], savoirs_total, questions: [{ texte, depuis }],
//                                   portrait, evolution: { trait: delta sur 7 jours }, empreintes: [{ ts, quoi, cause }],
//                                   changements: [{ ts, quoi, pourquoi }], avis: [{ sujet, avis, avant }], seule: [{ ts, texte }],
//                                   humeur: { humeur, raison, intensite, emotions: [{ cle, nom, valeur, normale }] },
//                                   lui: { etat: 'la'|'parti'|'joue'|'inconnu', depuis, dernier_message, silence_s },
//                                   ressentis: [{ ts, genre, quoi, effet }]  (ce que la personne fait et ce que ça lui fait, sans contenu) }
//   GET  /vie/jours?n=371      -> { aujourdhui, jours: [{ date, vie, genres, lui, missions, humeur }] }  (un carré par jour)
//   GET  /vie/periode?debut&fin -> { resume, humeur: { dominante, part, moyennes }, pages, missions, ressentis, savoirs, empreintes, idees }
//   GET  /missions/<id>        -> { …, trace, carnet, fichiers: [{ chemin, taille }] }
//   GET  /missions/<id>/fichier?chemin=…  -> le fichier (texte ou image)
//   POST /objectifs { texte }, /objectifs/retirer { id }, /missions/annuler { id },
//        /missions/accord { id, accord, oui }, /missions/ouvrir { id },
//        /propositions/repondre { id, oui }  (une idée acceptée devient une mission pour la personne)
//   POST /missions { objectif }  (une mission confiée tout de suite), /vivre { quoi }  (un moment maintenant),
//        /pilotage { direction } | { moment_libre: { actif, duree_s } }
import { localEndpoint } from './connections.mjs';

const id = (value, what) => {
  const text = String(value ?? '');
  if (!/^[a-z]-[0-9a-f]{4,16}$/i.test(text)) throw Object.assign(new Error(`${what} invalide.`), { status: 400 });
  return text;
};

// Ce qu'on peut lui demander de vivre tout de suite (POST /vivre d'Anima).
export const LIVE_KINDS = ['lire', 'rever', 'explorer', 'bricoler', 'experimenter', 'evoluer'];

export function createAutonomy(url, { fetchImpl = fetch } = {}) {
  const base = localEndpoint(url);
  const ask = async (route, init = {}) => {
    try { return await fetchImpl(base + route, { redirect: 'error', signal: AbortSignal.timeout(8000), ...init }); }
    catch { throw Object.assign(new Error('Le service de vie autonome ne répond pas.'), { status: 502 }); }
  };
  const call = async (route, init) => {
    const response = await ask(route, init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data?.erreur || data?.error || `Le service de vie autonome a répondu ${response.status}.`),
      { status: response.status === 404 ? 404 : response.status === 400 || response.status === 409 ? response.status : 502 });
    return data;
  };
  const post = (route, body) => call(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    status: () => call('/autonomie'),
    flux: () => call('/autonomie/flux'),
    direct: async after => call(`/direct?apres=${Math.max(0, Number.parseInt(after, 10) || 0)}`),
    life: () => call('/vie'),
    // 06/11 : un carré par jour (GitHub) et la vue d'ensemble d'une période, en secondes.
    days: async n => call(`/vie/jours?n=${Math.max(7, Math.min(400, Number.parseInt(n, 10) || 371))}`),
    async period(from, to) {
      const a = Number.parseInt(from, 10); const b = Number.parseInt(to, 10);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || b - a > 400 * 86400) throw Object.assign(new Error('Période invalide.'), { status: 400 });
      return call(`/vie/periode?debut=${a}&fin=${b}`);
    },
    // async : un identifiant refusé rejette la promesse, comme une panne du service.
    mission: async mission => call(`/missions/${id(mission, 'Mission')}`),
    async file(mission, filePath) {
      const chemin = String(filePath ?? '');
      if (!chemin || chemin.length > 400 || /[\r\n\0]/.test(chemin)) throw Object.assign(new Error('Chemin invalide.'), { status: 400 });
      const response = await ask(`/missions/${id(mission, 'Mission')}/fichier?chemin=${encodeURIComponent(chemin)}`);
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(new Error(data?.erreur || 'Fichier illisible.'), { status: response.status === 404 ? 404 : 400 });
      }
      return { body: Buffer.from(await response.arrayBuffer()), type: response.headers.get('content-type') || 'application/octet-stream' };
    },
    addGoal: async text => post('/objectifs', { texte: String(text ?? '').slice(0, 400) }),
    removeGoal: async goal => post('/objectifs/retirer', { id: id(goal, 'Objectif') }),
    cancel: async mission => post('/missions/annuler', { id: id(mission, 'Mission') }),
    approve: async (mission, request, yes) => post('/missions/accord', { id: id(mission, 'Mission'), accord: id(request, 'Demande'), oui: yes === true }),
    openFolder: async mission => post('/missions/ouvrir', { id: id(mission, 'Mission') }),
    answerProposal: async (proposal, yes) => post('/propositions/repondre', { id: id(proposal, 'Proposition'), oui: yes === true }),
    // 15/11 : agir depuis la vue en direct.
    async startMission(text) {
      const objectif = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (objectif.length < 4 || objectif.length > 400) throw Object.assign(new Error('Une mission en une phrase (4 à 400 caractères).'), { status: 400 });
      return post('/missions', { objectif });
    },
    async liveNow(what) {
      const quoi = what == null || what === '' ? undefined : String(what);
      if (quoi !== undefined && !LIVE_KINDS.includes(quoi)) throw Object.assign(new Error('Activité inconnue.'), { status: 400 });
      return post('/vivre', quoi ? { quoi } : {});
    },
    async setDirection(text) {
      const direction = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (direction.length > 600) throw Object.assign(new Error('Direction trop longue.'), { status: 400 });
      return post('/pilotage', { direction });
    },
    async freeTime(on, seconds) {
      const duree = Math.max(0, Math.min(86400, Number.parseInt(seconds, 10) || 0));
      return post('/pilotage', { moment_libre: { actif: on === true, duree_s: duree } });
    },
  };
}
