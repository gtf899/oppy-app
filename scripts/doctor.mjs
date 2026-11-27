import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { Connections } from '../src/connections.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
try {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('Node.js 22.13 ou plus récent est requis.');
  const config = loadConfig(root);
  console.log(`Node.js ${process.versions.node} · ${process.platform}/${process.arch}`);
  console.log(`Profil : ${config.source}`);
  if (process.platform !== 'win32') console.log('Installation source : les fonctions natives Windows (compagnon, sélecteur de dossier) ne sont pas disponibles.');
  const status = await Connections.fromConfig(config).status();
  if (!status.router.ok) throw new Error('Le serveur de modèle ne répond pas. Ouvre OPPY : l’aide au démarrage propose les serveurs trouvés sur ce PC ou un service en ligne. Ou règle model.url dans oppy.config.json.');
  console.log(`Serveur de modèle joignable · ${status.models.length} modèle(s).`);
  if (!status.models.length) throw new Error('Aucun modèle proposé. Charge un modèle dans ton serveur puis relance npm run doctor.');
  console.log('Prêt. Lance npm start ou Lancer-OPPY.cmd.');
} catch (error) {
  console.error(`Diagnostic : ${error.message}`);
  process.exitCode = 1;
}
