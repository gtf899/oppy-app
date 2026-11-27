// Finds the local model that suits this machine: `npm run choisir-modele` (see docs/choisir-modele.md).
//   node scripts/choisir-modele.mjs [tout|decouvrir|tester|finale|rapport|etat|arreter|criteres] [--contexte 65536] [--vitesse 40] ...
// Uses the graphics card and downloads models: run it when the machine is free, or with --heures 1-7.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, envVar } from '../src/config.mjs';
import { Campaign, benchStatus, requestStop, saveCriteria, normalizeCriteria, CRITERIA } from '../src/models-bench.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PHASES = ['tout', 'decouvrir', 'tester', 'finale', 'rapport', 'etat', 'arreter', 'criteres'];
// Command-line names → criteria keys (the same names as in criteres.json work too, e.g. --vitesseMin).
const ALIASES = { vitesse: 'vitesseMin', vram: 'vramGo', max: 'maxCandidats', recherche: 'recherches', mots: 'motsCles', local: 'locaux', taille: 'telechargementMaxGo' };
const HELP = `Choisir un modèle local : cherche des modèles sur Hugging Face, les essaie sur cette machine et les classe.

  npm run choisir-modele -- [étape] [options]

Étapes : tout (par défaut), decouvrir, tester, finale, rapport, etat, arreter, criteres
Options courantes :
  --contexte 32768      tokens que le modèle doit tenir
  --vitesse 20          tokens/s voulus à ce contexte
  --vram 15             Go de mémoire graphique permis (sinon : la carte moins ${CRITERIA.margeGo} Go)
  --max 8               nombre de modèles à essayer
  --recherche qwen,mistral   recherches Hugging Face en plus des tendances
  --local D:\\modeles    essayer aussi les GGUF déjà présents dans ce dossier
  --heures 1-7          n'utiliser la carte qu'entre 1 h et 7 h
  --serveur URL         essayer les modèles d'un serveur déjà lancé (Ollama, LM Studio…) au lieu de llama-server
  --modeles a,b         avec --serveur : seulement ces modèles
  --rafraichir          refaire la recherche de candidats
  --enregistrer         garder ces critères pour les prochaines fois (data/banc-modeles/criteres.json)
Tous les critères : docs/choisir-modele.md.`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
const phase = argv[0] && !argv[0].startsWith('--') ? argv.shift() : 'tout';
if (!PHASES.includes(phase)) { console.error(`Étape inconnue : ${phase}.\n\n${HELP}`); process.exit(1); }
const flags = new Set(['rafraichir', 'enregistrer']);
const criteria = {}; const options = {};
for (let i = 0; i < argv.length; i++) {
  const name = argv[i].replace(/^--/, '');
  if (!argv[i].startsWith('--')) { console.error(`Argument inattendu : ${argv[i]}.`); process.exit(1); }
  if (flags.has(name)) { options[name] = true; continue; }
  const value = argv[++i];
  if (value === undefined) { console.error(`Valeur manquante : --${name}.`); process.exit(1); }
  if (name === 'serveur') { options.server = value; continue; }
  if (name === 'modeles') { options.models = value.split(',').map(v => v.trim()).filter(Boolean); continue; }
  const key = ALIASES[name] || name;
  if (!(key in CRITERIA)) { console.error(`Option inconnue : --${name}.`); process.exit(1); }
  criteria[key] = value;
}

const config = loadConfig(ROOT);
const dataDir = envVar(process.env, 'DATA') ? path.resolve(envVar(process.env, 'DATA')) : path.join(ROOT, 'data');
try { normalizeCriteria(criteria); } catch (e) { console.error(e.message); process.exit(1); }

if (phase === 'etat' || phase === 'rapport') {
  const s = benchStatus(dataDir);
  if (phase === 'rapport') console.log(s.report || 'Pas encore de rapport : lancer une campagne.');
  else console.log(s.running ? `Campagne en cours (processus ${s.pid})${s.state?.current ? ` : ${s.state.current.id} — ${s.state.current.status}` : ''}.` : 'Aucune campagne en cours.',
    s.state ? `\n${s.state.candidates.filter(c => c.status === 'testé').length} testés, ${s.state.candidates.filter(c => c.status === 'à tester').length} à tester, ${s.state.candidates.filter(c => c.status === 'écarté').length} écartés.` : '');
  process.exit(0);
}
if (phase === 'arreter') { await requestStop(dataDir); console.log('Arrêt demandé : la campagne s’arrête après l’épreuve en cours et reprendra au prochain lancement.'); process.exit(0); }
if (phase === 'criteres') {
  const c = new Campaign({ config, dataDir, root: ROOT, criteria, log: () => {} }).criteria;
  if (options.enregistrer) await saveCriteria(dataDir, c);
  console.log(JSON.stringify(c, null, 2)); process.exit(0);
}
if (options.server) config.modelBench = { ...(config.modelBench || {}), server: options.server.replace(/\/+$/, ''), serverModels: options.models || null };
const campaign = new Campaign({ config, dataDir, root: ROOT, criteria });
if (options.enregistrer) await saveCriteria(dataDir, campaign.criteria);
let stopping = false;
process.on('SIGINT', () => { if (stopping) process.exit(130); stopping = true; console.log('\nArrêt après l’épreuve en cours (Ctrl+C encore pour couper net).'); requestStop(dataDir); });
try { await campaign.run(phase === 'tout' ? 'tout' : phase, { refresh: options.rafraichir }); }
catch (e) { console.error(`\n${e.message}`); process.exit(1); }
