// Task-oriented help. Examples only fill the composer; the person decides when to send.
import { node, button, setMarkdown } from './core.js';

export function helpContent({ shortcuts, commands, onExample, onWork, onConnect }) {
  const guide = node('div', 'help-guide');
  const section = (title, text) => {
    const s = node('section'); s.append(node('h3', '', title), node('p', '', text)); guide.append(s); return s;
  };
  const start = section('Poser une question', 'Écris ta demande dans le champ en bas, puis appuie sur Envoyer. Décris le résultat souhaité avec tes propres mots.');
  const examples = node('div', 'help-actions');
  examples.append(
    button('Rédiger un message', 'btn-secondary', () => onExample('Aide-moi à rédiger un message. Demande-moi à qui il s’adresse et ce que je veux dire.')),
    button('Comprendre un sujet', 'btn-secondary', () => onExample('Explique-moi un sujet simplement. Demande-moi lequel et ce que j’en connais déjà.')),
  );
  start.append(examples);
  section('Joindre un document', 'Le bouton + à côté du message permet de joindre un fichier ou une image. Tu peux aussi les glisser dans la conversation. Écris ensuite ce que tu souhaites en faire.');
  const work = section('Travailler sur ses fichiers', 'Choisis un dossier dans Travailler, puis décris ce qu’il faut faire. Les fichiers peuvent être modifiés ; les commandes demandent ton accord par défaut. Les modifications se consultent dans Activité.');
  work.append(button('Choisir un dossier', 'btn-secondary', onWork));
  const connection = section('Si OPPY ne répond pas', 'Vérifie sa connexion : un modèle est le programme qui produit les réponses. Il peut fonctionner sur ton ordinateur ou chez un service en ligne.');
  connection.append(button('Vérifier la connexion', 'btn-secondary', onConnect));
  section('Pendant une réponse', 'Tu peux continuer à écrire et envoyer. Ton message apparaît dans En attente : tu peux le modifier ou le retirer avant sa lecture. Arrêter interrompt le travail en cours.');
  const advanced = node('details', 'help-shortcuts'); advanced.append(node('summary', '', 'Raccourcis clavier et commandes'));
  const reference = node('div'); setMarkdown(reference, shortcuts + (commands ? '\n### Commandes\n' + commands : ''));
  advanced.append(reference); guide.append(advanced);
  return guide;
}
