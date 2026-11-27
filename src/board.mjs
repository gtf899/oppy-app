// Le tableau des travaux : ce qu'un service local de travaux en arrière-plan (des « chantiers » menés par un
// agent de code) fait en ce moment, pour que la bulle au-dessus de la saisie le montre en direct et laisse
// accepter ou refuser ce qu'ils demandent. OPPY ne fait que relayer : le service garde la vérité.
// Contrat du service (JSON) :
//   GET  /chantiers          -> { chantiers: [{ session, objectif, statut, activite, accord, question, fichiers, resume, erreur, … }] }
//   POST /chantiers/accord   -> { session, demande, reponse: 'once' | 'always' | 'reject' }
//   POST /chantiers/arreter  -> { session }
import { localEndpoint } from './connections.mjs';

const REPLIES = new Set(['once', 'always', 'reject']);
const id = (value, what) => {
  const text = String(value ?? '');
  if (!text || text.length > 200 || /[\r\n]/.test(text)) throw Object.assign(new Error(`${what} invalide.`), { status: 400 });
  return text;
};

export function createBoard(url, { fetchImpl = fetch } = {}) {
  const base = localEndpoint(url);
  const call = async (route, init = {}) => {
    let response;
    try { response = await fetchImpl(base + route, { redirect: 'error', signal: AbortSignal.timeout(8000), ...init }); }
    catch { throw Object.assign(new Error('Le service des travaux ne répond pas.'), { status: 502 }); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.error) throw Object.assign(new Error(data?.error || `Le service des travaux a répondu ${response.status}.`), { status: 502 });
    return data;
  };
  const post = (route, body) => call(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    async list() {
      const data = await call('/chantiers');
      return { jobs: Array.isArray(data.chantiers) ? data.chantiers : [], folder: data.dossierMia || '', enabled: data.chantierActif !== false };
    },
    async answer(session, request, reply) {
      if (!REPLIES.has(reply)) throw Object.assign(new Error('Réponse inconnue.'), { status: 400 });
      return post('/chantiers/accord', { session: id(session, 'Travail'), demande: id(request, 'Demande'), reponse: reply });
    },
    // « Finis maintenant » : un message à l'agent qui travaille, sans couper ce qu'il fait.
    async rush(session) { return post('/chantiers/presser', { session: id(session, 'Travail') }); },
    // L'interrupteur « je veux un chantier » : coupé, l'assistante fait elle-même ce qu'on lui demande.
    async enable(on) { return post('/dossier-mia', { chantier: Boolean(on) }); },
    async stop(session) { return post('/chantiers/arreter', { session: id(session, 'Travail') }); },
    // Vitesse de génération en direct (le service relaie un compteur qu'il a déjà : appel léger, une fois par seconde).
    async speed() {
      const data = await call('/vitesse');
      return { tps: Number.isFinite(data.tps) ? Math.max(0, Math.round(data.tps * 10) / 10) : 0, busy: Boolean(data.busy) };
    },
  };
}
