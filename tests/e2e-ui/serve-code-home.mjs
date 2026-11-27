// Accueil du mode Travailler sur une instance jetable : une année de sessions de travail inventées
// (données synthétiques, aucun dépôt réel lu). Usage : node tests/e2e-ui/serve-code-home.mjs [port]  (défaut 4343).
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startUiServer } from './serve-ui.mjs';

const rand = n => { const x = Math.sin(n * 9301 + 49297) * 233280; return x - Math.floor(x); };
const TITLES = ['Corriger le calcul des totaux', 'Ajouter l’export CSV', 'Réparer les tests du routeur', 'Nettoyer la page des réglages',
  'Écrire le script de sauvegarde', 'Accélérer la recherche de fichiers', 'Refaire le menu du téléphone', 'Mettre à jour la documentation'];

export async function startCodeHomeServer(port = 4343) {
  const s = await startUiServer(port);
  const { store } = s.app; const DAY = 864e5; const today = new Date(); today.setHours(12, 0, 0, 0);
  const call = (id, name) => ({ id, type: 'function', function: { name, arguments: '{}' } });
  for (let d = 330; d >= 1; d--) {
    const r = rand(d); if (r < 0.42 || (d > 200 && r < 0.7)) continue;  // des jours sans rien, plus rares ces derniers mois
    const at = today.getTime() - d * DAY; const w = store.create('work', path.join(path.dirname(store.file), '..', `projet-${d % 3}`));
    w.title = TITLES[d % TITLES.length]; w.created = at; w.updated = at + 3600e3;
    const turns = 1 + Math.floor(rand(d + 1) * 5);
    for (let t = 0; t < turns; t++) {
      const tools = Math.floor(rand(d * 7 + t) ** 2 * 14);
      w.messages.push({ role: 'user', content: 'Avance sur la tâche.', at: at + t * 600e3 },
        { role: 'assistant', content: 'Fait.', at: at + t * 600e3 + 60e3, tool_calls: [...Array(tools)].map((_, i) => call(`c${d}-${t}-${i}`, 'read_file')) });
    }
  }
  store.save();
  return s;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const s = await startCodeHomeServer(Number(process.argv[2]) || 4343);
  console.log('Accueil Travailler (données inventées)', s.url);
  const stop = async () => { await s.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
