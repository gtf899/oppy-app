// Réglages : une page de réglages, pas un tableau de bord. Une section à la fois, des lignes
// (nom, explication courte, réglage à droite), le détail replié. Rien ne doit obliger à défiler.
// Conventions reprises des logiciels courants (VS Code, Windows, macOS, navigateurs) : recherche au niveau
// du réglage, réglage changé marqué d'un trait et « Rétablir » à côté, enregistrement immédiat, lien direct
// vers chaque page (#reglages/<page>), Ctrl+F pour chercher, « À propos » avec les informations à copier.

import { voiceChoice, setVoiceChoice, autoRead, setAutoRead, speak } from './voice.js';
import { SHORTCUTS, withSendKey } from './shortcuts.js';
import { appearance, setAppearance, resetAppearance, APPEARANCE_DEFAULTS, APPEARANCE_PAGE_KEYS, shownTheme } from './appearance.js';
import { createNotifier } from './notify.js';
import { parseModel, modelName } from './model-name.js';

export { parseModel, modelName };
import { integrationViews } from './settings-integrations.js';
import { LANGUAGES, t, text as localizedText, localize } from './i18n.js';

const ICONS = {
  home: 'M4 11l8-7 8 7M6 10v9h4v-5h4v5h4v-9',
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12',
  sliders: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6',
  palette: 'M12 3.5a8.5 8.5 0 000 17c1.2 0 1.8-.8 1.8-1.7 0-1-.8-1.4-.8-2.3 0-.9.7-1.5 1.6-1.5h2a3.9 3.9 0 003.9-3.9C20.5 6.9 16.7 3.5 12 3.5zM7.5 12h.01M9.5 8h.01M14.5 8h.01',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chip: 'M8 8h8v8H8zM10 4v4M14 4v4M10 16v4M14 16v4M4 10h4M4 14h4M16 10h4M16 14h4',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 017-2.5A4 4 0 0119 10c0 5.6-7 10-7 10z',
  person: 'M12 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM5 20a7 7 0 0114 0',
  plug: 'M9 4v5M15 4v5M7 9h10v3a5 5 0 01-10 0zM12 17v3',
  users: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3.5 19a5.5 5.5 0 0111 0M16 6a3 3 0 010 5.8M17.5 14a5 5 0 013 5',
  shield: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z',
  phone: 'M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2',
  server: 'M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01',
  database: 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  mic: 'M9 4a3 3 0 016 0v7a3 3 0 01-6 0zM5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5',
  chevron: 'M9 6l6 6-6 6',
  refresh: 'M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5v4h-4',
  plus: 'M12 5v14M5 12h14',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  keyboard: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
  back: 'M15 6l-6 6 6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  type: 'M5 7V5h14v2M12 5v14M9 19h6',
  bell: 'M6.5 16v-5a5.5 5.5 0 0111 0v5l1.5 2h-14zM10 20.5a2 2 0 004 0',
  info: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v5.5M12 7.5h.01',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7.5V12l3 2',
  book: 'M12 6.5c-1.6-1.4-4-2-7.5-2v13c3.5 0 5.9.6 7.5 2 1.6-1.4 4-2 7.5-2v-13c-3.5 0-5.9.6-7.5 2zM12 6.5v13',
  search: 'M11 4.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM20 20l-4.4-4.4',
};
export const icon = name => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICONS[name] || ICONS.grid); s.append(p);
  return s;
};
const h = (tag, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) localizedText(e, text); return e; };

// The categories, in the order and with the names of the usual settings apps (ChatGPT, Claude, Cursor,
// LM Studio, Windows) : a flat list anyone recognises, the detail in pages opened from a row (as in Windows
// or macOS), with a way back above their title. Adding a page is adding an entry here and its view in SECTION_VIEWS.
const SECTIONS = [
  { id: 'general', part: 'harness', label: 'Général', icon: 'sliders' },
  { id: 'appearance', part: 'harness', label: 'Apparence', icon: 'palette' },
  { id: 'notifications', part: 'harness', label: 'Notifications', icon: 'bell' },
  { id: 'mia', part: 'mia', label: 'Personnalisation', icon: 'heart' },
  { id: 'model', part: 'harness', label: 'Modèles', icon: 'chip' },
  { id: 'voice', part: 'mia', label: 'Voix', icon: 'mic' },
  { id: 'agent', part: 'code', label: 'Agent de code', icon: 'code' },
  { id: 'connectors', part: 'harness', label: 'Outils et connecteurs', icon: 'plug' },
  { id: 'automations', part: 'harness', label: 'Automatisations', icon: 'clock' },
  { id: 'challenges', part: 'harness', label: 'Défis', icon: 'check' },
  { id: 'permissions', part: 'harness', label: 'Confidentialité et sécurité', icon: 'shield' },
  { id: 'shortcuts', part: 'harness', label: 'Raccourcis clavier', icon: 'keyboard' },
  { id: 'data', part: 'harness', label: 'Données', icon: 'database' },
  { id: 'advanced', part: 'harness', label: 'Avancé', icon: 'server' },
  { id: 'about', part: 'harness', label: 'À propos', icon: 'info' },
];
const SUBPAGES = [
  { id: 'connections', parent: 'model', label: 'Connexions', icon: 'server' },
  { id: 'system-prompt', parent: 'mia', label: 'Prompt système', icon: 'person' },
  { id: 'memory', parent: 'mia', label: 'Mémoire commune', icon: 'book' },
  { id: 'mcp-servers', parent: 'connectors', label: 'Serveurs MCP', icon: 'plug' },
  { id: 'tool-definitions', parent: 'connectors', label: 'Personnaliser les outils', icon: 'code' },
  { id: 'companion', parent: 'mia', label: 'Compagnon de bureau', icon: 'person' },
  { id: 'work', parent: 'mia', label: 'Son travail en direct', icon: 'list' },
  { id: 'mia-tools', parent: 'connectors', label: 'Outils en discussion', icon: 'plug' },
  { id: 'code-tools', parent: 'connectors', label: 'Outils en travail', icon: 'plug' },
  { id: 'skills', parent: 'agent', label: 'Skills et commandes', icon: 'code' },
  { id: 'hooks', parent: 'agent', label: 'Hooks', icon: 'code' },
  { id: 'devices', parent: 'permissions', label: 'Appareils autorisés', icon: 'phone' },
  { id: 'users', parent: 'permissions', label: 'Profils sur ce PC', icon: 'users' },
  { id: 'journal', parent: 'advanced', label: 'Journal', icon: 'list' },
];
// Former page names, still understood (old links, the page remembered from last time).
const ALIASES = { overview: 'general', appearance: 'general', behavior: 'agent', tools: 'connectors', services: 'advanced' };
const PAGES = [...SECTIONS, ...SUBPAGES];
const resolve = id => PAGES.some(p => p.id === id) ? id : ALIASES[id] || null;
const pageOf = id => PAGES.find(p => p.id === id);
const parentOf = id => SUBPAGES.find(p => p.id === id)?.parent || null;
// Where a page sits, as read in a search result: « Personnalisation › Compagnon de bureau ».
const pathOf = id => { const p = parentOf(id); return named(p ? `${pageOf(p).label} › ${pageOf(id).label}` : pageOf(id).label); };
const named = text => String(text ?? '').replaceAll('{nom}', ctx?.state?.assistant || 'OPPY');
// A row that opens a detail page, with what it holds on the right (as « Bluetooth › » in Windows).
const drill = (id, desc, right = '') => row({ title: named(pageOf(id).label), desc: named(desc), right, onClick: () => open(id) });
// The name arrives with the status, after the navigation is built: relabel what carries a {nom} template.
function relabel() {
  ctx.$$('[data-tpl]').forEach(e => { e.textContent = named(e.dataset.tpl); });
  ctx.$$('.settings-section-picker option').forEach(o => { const s = pageOf(o.value); if (s) localizedText(o, named(s.label)); });
  localize(ctx.$('#settings-nav'));
}

const LEVELS = { owner: 'Propriétaire', work: 'Discussion et travail', chat: 'Discussion seulement', read: 'Lecture seule' };
const fmtGo = mb => (mb / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const fmtBytes = n => n > 1048576 ? `${(n / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`;
const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? 'à l’instant' : s < 5400 ? `il y a ${Math.round(s / 60)} min` : s < 129600 ? `il y a ${Math.round(s / 3600)} h` : `il y a ${Math.round(s / 86400)} j`; };

let ctx; let current = 'general'; let rendering = 0; let refilter = () => {};
// « Essayer une notification » : the same notifier as app.js, forced so that it shows with the window in front.
const notifier = createNotifier({ Notification: globalThis.Notification, AudioContext: globalThis.AudioContext, isHidden: () => true, prefs: () => ctx?.state?.prefs });

const KEYWORDS = {
  connections: 'fournisseur service api clé anthropic claude gemini google xai openai openrouter ollama serveur local',
  'system-prompt': 'prompt système instructions personnalité comportement nom ton rôle',
  memory: 'mémoire commune faits souvenirs préférences projets leçons chercher lecture seule',
  'mcp-servers': 'mcp ajouter modifier supprimer importer serveur stdio http environnement secrets',
  'tool-definitions': 'outils description schéma paramètres activer personnaliser',
  general: 'langue thème apparence affichage taille texte police zoom animations accessibilité écran balayage entrée envoyer saisie titre file attente état accueil',
  notifications: 'alertes prévenir son bip navigateur autorisation', model: 'llm gpu carte graphique matériel réflexion routeur contexte connexion serveur',
  agent: 'travail code permission parallèle résumé étapes skills commandes hooks travailler', connectors: 'outils mcp serveurs extensions intégrations capacités',
  about: 'version informations diagnostic profil signaler bug', automations: 'tâche planifiée répéter heure chaque jour minutes routine programmer automatique',
  challenges: 'défi objectif ténacité réussir boucle essais jusqu’à réussite optimiser score nuit continuer seule',
  mia: 'personnalité mémoire recherche présence profil compagnon', voice: 'micro dictée lecture haute voix', permissions: 'confidentialité sécurité autoriser refuser commandes motifs interdites appareils profils',
  shortcuts: 'clavier touches raccourcis', data: 'sauvegarde export import taille historique réinitialiser rétablir', advanced: 'services dépendances état panne journal développeur diagnostic',
  companion: 'personnage bureau transparent gestes animation', work: 'missions suivi direct regarder autonome écran', skills: 'commandes instructions slash', hooks: 'avant après outil événement script claude code settings.json gemini cursor codex opencode confiance projet approuver',
  devices: 'téléphone distant tailscale réseau', users: 'utilisateurs niveau avatar', 'mia-tools': 'capacités discussion web mémoire activer désactiver',
  'code-tools': 'capacités code fichiers commandes activer désactiver', journal: 'erreurs interruptions annulations logs',
};
const MEMORY_KEY = 'atelier.settings.section';
const DESCRIPTIONS = {
  connections: 'Enregistre tes serveurs locaux et tes services, puis choisis celui à utiliser.',
  'system-prompt': 'Modifie le prompt actif : une base commune et un complément pour chaque mode.',
  memory: 'Les faits pratiques partagés avec {nom}, consultés en lecture seule. Rien n’y est modifié ; les notes privées n’y sont pas.',
  'mcp-servers': 'Ajoute, modifie ou importe des serveurs pour donner de nouveaux outils au modèle.',
  'tool-definitions': 'Les outils intégrés proposés au modèle et leur description.',
  general: 'La langue, l’affichage et la saisie d’OPPY, et ses conversations.',
  notifications: 'Être prévenu quand un travail finit ou attend ta réponse.',
  mia: 'Ce que {nom} est, ce qu’elle sait de toi et sa présence en dehors d’OPPY.',
  model: 'Le modèle utilisé pour Discuter comme pour Travailler, sa réflexion et le matériel. Un autre choix se charge tout de suite.',
  voice: 'Dicter un message et écouter les réponses.',
  agent: 'Comment {nom} travaille sur tes projets (mode Travailler) : accord, étapes, skills et hooks.',
  connectors: 'Les outils que {nom} peut utiliser, intégrés ou apportés par des serveurs MCP.',
  automations: '{nom} fait seule une tâche à l’heure dite, ou toutes les N minutes. Chaque passage arrive comme une nouvelle conversation, marquée non lue.',
  challenges: '{nom} poursuit un objectif seule, essai après essai, jusqu’à ce qu’un juge dise « réussi ». Sans jamais gêner le PC.',
  permissions: 'Ce que {nom} peut faire sans te demander, et qui peut accéder à OPPY.',
  shortcuts: 'Les gestes utiles pour travailler sans quitter le clavier.',
  data: 'Sauvegarder, restaurer ou remettre à zéro ce qu’OPPY garde sur ce PC.',
  advanced: 'L’état des services dont OPPY dépend et le journal des erreurs, pour dépanner.',
  about: 'La version d’OPPY et les informations utiles pour signaler un problème.',
  companion: 'Une présence de {nom} sur ton écran, à démarrer et à arrêter quand tu veux.',
  work: 'Regarder {nom} travailler seule, en direct : ses missions, ses fichiers, son écran.',
  'mia-tools': 'Ce que {nom} peut faire quand vous discutez. Un outil coupé n’est plus proposé au modèle.',
  'code-tools': 'Ce que {nom} peut faire sur tes projets. Un outil coupé n’est plus proposé au modèle.',
  skills: 'Les instructions et les extensions du projet ouvert.',
  hooks: 'Les commandes automatiques de ton profil, de tes fichiers et des projets que tu as approuvés (formats Claude Code, Gemini CLI, Cursor).',
  devices: 'Les adresses qui peuvent accéder à cette installation.',
  users: 'Des profils sur ce PC. Ils ne constituent pas des comptes protégés.',
  journal: 'Les erreurs et les interruptions récentes, avec leur conversation.',
};
// Every setting the search can reach, by page: « Titre|mots-clés ». The titles are the row titles as shown,
// so a result opens its page and lights the row. Rows seen on screen are learned too (`learned`).
const FINDABLE = {
  connections: ['Connexions enregistrées|fournisseurs api anthropic claude gemini google xai openai openrouter ollama clé', 'Ajouter une connexion|serveur service'],
  'system-prompt': ['Comportement de l’assistant|prompt système rôle nom ton instructions personnalité'],
  memory: ['Chercher dans la mémoire|faits préférence projet leçon souvenir'],
  'mcp-servers': ['Serveurs MCP|ajouter modifier supprimer import stdio http secrets'],
  'tool-definitions': ['Personnaliser les outils|description schéma paramètres'],
  general: ['Langue|français language english anglais español espagnol deutsch allemand italiano italien português portugais nederlands néerlandais polski polonais 日本語 japonais 中文 chinois', 'Envoyer avec|entrée ctrl touche envoi nouvelle ligne', 'Titre automatique|nom conversation', 'File d’attente|messages suivants attendre', 'À vérifier|problème panne'],
  appearance: ['Thème|sombre clair couleur mode', 'Couleur d’accent|ambre vert sauge cuivre bleu ardoise rose teinte personnaliser', 'Taille du texte|zoom police grand petit lisibilité',
    'Largeur des conversations|étroite large colonne fil', 'Effet VHS du fond|écran balayage lignes crt moniteur terminal rétro effets enlever retirer', 'Lignes de balayage|vhs scanlines',
    'Coins assombris|vignette vhs', 'Bande qui descend|rafraîchissement vhs défilement', 'Intensité de l’effet|vhs fort léger', 'Réduire les animations|mouvement accessibilité effets',
    'Amorçage à l’ouverture|démarrage lignes boot', 'Accueil animé du mode Travailler|terminal frappe carrés', 'Barre d’état|bas tmux heure touches', 'Tout remettre par défaut|apparence réinitialiser'],
  notifications: ['Notifications|alerte prévenir fin travail', 'Son|bip signal sonore', 'Autorisation du navigateur|permission bloquée accorder', 'Essayer une notification|tester exemple'],
  mia: ['Personnalité|profil caractère', 'Sa vie|instantané', 'Mémoire commune|souvenirs base faits pratique', 'Recherche web|internet searxng', 'Présence|anima sonde',
    'Compagnon de bureau|personnage', 'Son travail en direct|missions suivi'],
  model: ['Connexion au modèle|serveur ollama lm studio llama.cpp clé api openrouter openai mistral en ligne compte', 'Modèle|llm choisir', 'Version|quantification q3 q4 iq3 iq2 mtp', 'Contexte|tokens fenêtre longueur mémoire', 'Réflexion|thinking penser raisonner',
    'Limite de la réflexion|budget tokens penser', 'Utilisé maintenant|charger recharger décharger', 'Cartes graphiques|gpu vram nvidia matériel', 'Tous les modèles du routeur|liste'],
  voice: ['Dictée|micro transcription parler', 'Voix|lecture à voix haute', 'Lire les réponses automatiquement|lecture automatique', 'Essayer|écouter exemple', 'Lignes d’appel|appel téléphone ligne consignes éphémère couleur'],
  agent: ['Mode de permission par défaut|accord automatique lecture seule plan', 'Travaux en parallèle|sessions simultanées', 'Résumé automatique|compacter contexte seuil',
    'Étapes par message|boucle outils actions continuer', 'Skills et commandes|compétences slash', 'Hooks|script événement'],
  connectors: ['Outils en discussion|capacités web mémoire', 'Outils en travail|capacités fichiers commandes', 'Serveurs MCP|outils externes connecteurs extensions'],
  shortcuts: SHORTCUTS.map(s => `${s.label}|${s.keys} raccourci touche`),
  permissions: ['Toujours autorisées|allow liste blanche', 'Toujours refusées|deny liste noire', 'Essayer une commande|tester', 'Commandes interdites d’office|dangereuses',
    'Ce qu’OPPY peut faire|limites dossiers fermés', 'Appareils autorisés|téléphone tailscale distant', 'Profils sur ce PC|utilisateurs personnes'],
  data: ['Conversations|historique taille', 'Sauvegarder l’historique|export backup', 'Restaurer un historique|import', 'Espace d’essai|dossier bac à sable',
    'Réglages modifiés|personnalisés changés différents', 'Rétablir les réglages par défaut|réinitialiser remettre à zéro reset'],
  advanced: ['Serveur du modèle|routeur', 'Mémoire pratique', 'Recherche web', 'Oreille et voix', 'Journal|erreurs logs'],
  about: ['Version|numéro mise à jour', 'Profil de configuration|fichier', 'Copier les informations|diagnostic signaler bug'],
  companion: ['Taille sur le bureau|pixels', 'Sa manière de bouger|calme expressive', 'Se promener entre deux échanges|promenade', 'Laisser {nom} piloter son personnage|contrôle', 'Toutes ses animations|essayer'],
  'mia-tools': ['Intégrées à OPPY|outils'], 'code-tools': ['Intégrées à OPPY|outils fichiers commandes'],
  skills: ['Instructions|agents.md claude.md', 'Skills|compétences', 'Commandes|slash', 'Processus en arrière-plan|jobs'],
  hooks: ['Avant un outil|pretooluse', 'Après un outil|posttooluse', 'À l’envoi d’un message|userpromptsubmit', 'En fin de tour|stop',
    'Début de conversation|sessionstart', 'Avant un résumé|precompact', 'Notification|notification', 'Projets à approuver|confiance claude settings.json codex gemini cursor',
    'Fichiers personnels des autres outils|claude codex gemini opencode cursor'],
  users: ['Profils|utilisateur personne niveau ajouter'], devices: ['Adresse locale|port', 'Noms privés autorisés|tailscale téléphone distant'],
  journal: ['Récent|erreurs interruptions'],
};
// Where each preference lives, to list the changed ones (search « modifiés », Données).
const PREF_PLACES = {
  model: ['model', 'Modèle'], think: ['model', 'Réflexion'], thinkTokens: ['model', 'Limite de la réflexion'], workSteps: ['agent', 'Étapes par message'],
  permission: ['agent', 'Mode de permission par défaut'], parallel: ['agent', 'Travaux en parallèle'], autoCompact: ['agent', 'Résumé automatique'],
  queue: ['general', 'File d’attente'], autoTitle: ['general', 'Titre automatique'], notify: ['notifications', 'Notifications'], sound: ['notifications', 'Son'],
};
const THEMES = [['system', 'Système'], ['dark', 'Sombre'], ['light', 'Clair']];
const LOCAL_PLACES = {
  language: ['general', 'Langue'],
  theme: ['appearance', 'Thème'], accent: ['appearance', 'Couleur d’accent'], textSize: ['appearance', 'Taille du texte'], threadWidth: ['appearance', 'Largeur des conversations'],
  screenEffect: ['appearance', 'Effet VHS du fond'], scanlines: ['appearance', 'Lignes de balayage'], vignette: ['appearance', 'Coins assombris'], screenRoll: ['appearance', 'Bande qui descend'],
  screenStrength: ['appearance', 'Intensité de l’effet'], reduceMotion: ['appearance', 'Réduire les animations'], boot: ['appearance', 'Amorçage à l’ouverture'],
  homeTyping: ['appearance', 'Accueil animé du mode Travailler'], statusbar: ['appearance', 'Barre d’état'], sendKey: ['general', 'Envoyer avec'],
};
const ACCENTS = [['amber', 'Ambre'], ['sage', 'Vert sauge'], ['copper', 'Cuivre'], ['slate', 'Bleu ardoise'], ['rose', 'Rose']];
const WIDTHS = [['narrow', 'Étroite'], ['normal', 'Normale'], ['wide', 'Large']];
const STRENGTHS = [['soft', 'Légère'], ['normal', 'Normale'], ['strong', 'Forte']];
const TEXT_SIZES = [['90', 'Petite · 90 %'], ['100', 'Normale · 100 %'], ['110', 'Grande · 110 %'], ['125', 'Très grande · 125 %']];
const SEND_KEYS = [['enter', 'Entrée'], ['ctrl', 'Ctrl + Entrée']];
let defaults = null;  // /api/prefs/defaults, read once
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// A value as a person reads it, for « Rétablir » and the list of changed settings.
function spoken(key, value) {
  if (key === 'language') return LANGUAGES.find(([v]) => v === value)?.[1] || value;
  if (key === 'permission') return PERMISSION_MODES.find(([v]) => v === value)?.[1] || value;
  if (key === 'model') return value ? modelName(value) : 'Automatique';
  if (key === 'thinkTokens') return value ? `${value} tokens` : 'automatique';
  if (key === 'workSteps') return value ? `${value} étapes` : 'sans limite';
  if (key === 'autoCompact') return `${value} %`;
  if (key === 'textSize') return `${value} %`;
  if (key === 'theme') return THEMES.find(([v]) => v === value)?.[1] || value;
  if (key === 'sendKey') return SEND_KEYS.find(([v]) => v === value)?.[1] || value;
  if (key === 'accent') return ACCENTS.find(([v]) => v === value)?.[1] || value;
  if (key === 'threadWidth') return WIDTHS.find(([v]) => v === value)?.[1] || value;
  if (key === 'screenStrength') return STRENGTHS.find(([v]) => v === value)?.[1] || value;
  if (typeof value === 'boolean') return value ? 'activé' : 'désactivé';
  return String(value);
}
// The settings that differ from their default: server preferences and those of this device.
function changedSettings(prefs = ctx?.state?.prefs) {
  const out = [];
  if (defaults && prefs) for (const [key, [section, title]] of Object.entries(PREF_PLACES)) {
    if (Object.hasOwn(prefs, key) && Object.hasOwn(defaults, key) && !same(prefs[key], defaults[key])) out.push({ key, section, title, value: spoken(key, prefs[key]) });
  }
  const local = appearance();
  for (const [key, [section, title]] of Object.entries(LOCAL_PLACES)) if (local[key] !== APPEARANCE_DEFAULTS[key]) out.push({ key, section, title, value: spoken(key, local[key]), local: true });
  return out;
}
const remember = { get: () => { try { return localStorage.getItem(MEMORY_KEY); } catch { return null; } }, set: v => { try { localStorage.setItem(MEMORY_KEY, v); } catch {} } };
const normalizeText = t => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function initSettings(c) {
  ctx = c;
  document.addEventListener('oppy-language', () => {
    if (!ctx.$('#connections-view').hidden) renderSettings().catch(e => ctx.toast(e.message, 'error'));
  });
  const nav = ctx.$('#settings-nav');
  const saved = resolve(remember.get()); if (saved) current = parentOf(saved) || saved;
  const back = h('button', 'settings-back'); back.type = 'button'; back.append(icon('back'), h('span', '', 'Retour'));
  back.addEventListener('click', () => ctx.back()); nav.append(back, h('p', 'settings-nav-title', 'Réglages'));
  // Search: every setting by its name or a keyword, like the search of the usual settings apps.
  const box = h('div', 'settings-search'); const q = h('input'); q.type = 'search'; q.placeholder = 'Chercher un réglage'; q.setAttribute('aria-label', 'Chercher un réglage'); q.autocomplete = 'off';
  q.setAttribute('aria-controls', 'settings-results'); q.title = 'Chercher un réglage (Ctrl+F)';
  q.dataset.i18nPlaceholder = 'Chercher un réglage'; q.dataset.i18nAriaLabel = 'Chercher un réglage';
  box.append(q); nav.append(box);
  const picker = select(SECTIONS.map(s => [s.id, named(s.label)]), current, open, 'Section des réglages');
  picker.classList.add('settings-section-picker'); nav.append(picker);
  const results = h('div', 'settings-results'); results.id = 'settings-results'; results.hidden = true; results.setAttribute('aria-label', 'Réglages trouvés'); nav.append(results);
  const none = h('p', 'settings-none', 'Aucun réglage ne correspond.'); none.setAttribute('role', 'status'); none.hidden = true; nav.append(none);
  for (const s of SECTIONS) {
    const b = h('button', 'settings-item'); b.type = 'button'; b.dataset.section = s.id; b.dataset.part = s.part; b.tabIndex = -1; b.title = s.label;
    b.append(icon(s.icon), h('span', '', s.label), h('span', 'settings-count'));
    b.addEventListener('click', () => open(s.id));
    nav.append(b);
  }
  const narrow = () => matchMedia('(max-width: 1100px)').matches;
  const pick = r => {
    open(r.section, { find: r.kind === 'setting' ? r.title : null });
    if (narrow()) { q.value = ''; filter(); }  // the list sits above the page on a narrow screen: close it
  };
  const resultButton = r => {
    const s = pageOf(r.section); const top = pageOf(parentOf(r.section) || r.section);
    const b = h('button', 'settings-result'); b.type = 'button'; b.dataset.section = r.section; b.dataset.part = top.part;
    const text = h('span', 'settings-result-text');
    text.append(h('strong', '', r.title), h('small', '', r.kind === 'section' ? (parentOf(r.section) ? named(pageOf(parentOf(r.section)).label) : 'Catégorie') : `${pathOf(r.section)}${r.value ? ' · ' + r.value : ''}`));
    b.append(icon(r.kind === 'section' ? s.icon : 'chevron'), text); b.addEventListener('click', () => pick(r)); return b;
  };
  const filter = () => {
    const query = q.value.trim(); nav.classList.toggle('searching', Boolean(query));
    if (!query) { results.hidden = true; results.replaceChildren(); none.hidden = true; return; }
    const found = findSettings(query);
    results.replaceChildren(...found.map(resultButton)); results.hidden = !found.length;
    none.textContent = /^@?modifi/.test(normalizeText(query)) ? 'Aucun réglage modifié : tout est à sa valeur par défaut.' : 'Aucun réglage ne correspond.';
    none.hidden = found.length > 0;
  };
  showSearch = text => { q.value = text; filter(); q.focus(); };
  const items = () => nav.classList.contains('searching') ? [...results.querySelectorAll('button')] : [...nav.querySelectorAll('.settings-item')];
  q.addEventListener('input', filter);
  refilter = () => { if (!results.contains(document.activeElement)) filter(); };
  q.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); if (q.value) { q.value = ''; filter(); } else ctx.back(); }
    else if (e.key === 'ArrowDown') { items()[0]?.focus(); e.preventDefault(); }
    else if (e.key === 'Enter') { const first = results.querySelector('button'); if (first) { e.preventDefault(); first.click(); } }
  });
  // Arrows move through the list (pages, or results while searching); Enter or Space opens the focused one.
  nav.addEventListener('keydown', e => {
    const list = items(); const i = list.indexOf(document.activeElement); if (i < 0 || e.target === q) return;
    const go = n => { list[n]?.focus(); e.preventDefault(); };
    if (e.key === 'ArrowDown') go(Math.min(list.length - 1, i + 1));
    else if (e.key === 'ArrowUp') { if (i === 0) { q.focus(); e.preventDefault(); } else go(i - 1); }
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Escape' && nav.classList.contains('searching')) { e.stopPropagation(); e.preventDefault(); q.focus(); }
  });
  // Ctrl+F, in the Réglages, searches the settings rather than the page.
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
    if (ctx.$('#connections-view').hidden || document.querySelector('dialog[open]')) return;
    e.preventDefault(); q.focus(); q.select();
  });
}
// The settings matching a search: pages first when their name fits, then settings by how well their title fits.
function findSettings(query) {
  const nq = normalizeText(query.trim());
  if (/^@?modifi/.test(nq)) return changedSettings().map(m => ({ kind: 'setting', section: m.section, title: m.title, value: m.value }));
  const words = nq.split(/\s+/).filter(Boolean); const out = []; const seen = new Set();
  // Each word typed must begin a word of the title or of its keywords (« son » finds « Son », not « personnalité »).
  const split = text => normalizeText(text).split(/[^\p{L}\p{N}@*.]+/u).filter(Boolean);
  const fits = (list, w) => list.some(x => x.startsWith(w));
  const consider = (kind, section, title, extra) => {
    const normalizedTitle = normalizeText(title); const key = `${section}|${normalizedTitle}`; if (seen.has(key) || !title) return;
    // The row that opens a detail page is that page: one result, not two.
    if (kind === 'setting' && SUBPAGES.some(p => p.parent === section && normalizeText(named(p.label)) === normalizedTitle)) return;
    const own = split(`${title} ${t(title)}`); const all = [...own, ...split(extra)];
    if (!words.every(w => fits(all, w))) return;
    seen.add(key);
    const score = (normalizedTitle.startsWith(nq) ? 0 : words.every(w => fits(own, w)) ? 1 : 2) - (kind === 'section' ? 0.5 : 0);
    out.push({ kind, section, title, score, order: out.length });
  };
  for (const s of PAGES) consider('section', s.id, named(s.label), KEYWORDS[s.id] || '');
  for (const [section, list] of Object.entries(FINDABLE)) for (const entry of list) { const [title, keys = ''] = entry.split('|'); consider('setting', section, named(title), keys); }
  for (const [section, titles] of learned) for (const title of titles) consider('setting', section, title, '');
  return out.sort((a, b) => a.score - b.score || a.order - b.order).slice(0, 24);
}
let showSearch = () => {}; let pendingFind = null; const learned = new Map();
export function open(section, { find = null } = {}) {
  section = resolve(section); if (!section) return;
  rememberTyped(); current = section; remember.set(section); pendingFind = find; return renderSettings();
}
// Deep links: the address names the open page (#reglages/model), so it can be shared or bookmarked.
const HASH = '#reglages';
export function sectionFromHash() {
  if (!location.hash.startsWith(HASH)) return null;
  // Links can be truncated or contain an invalid escape. Keep the app usable
  // and open the current settings page rather than failing during bootstrap.
  let id;
  try { id = decodeURIComponent(location.hash.slice(HASH.length + 1)); }
  catch { return current; }
  return resolve(id) || current;
}
function syncHash() {
  if (!ctx || ctx.$('#connections-view').hidden) return;
  const want = `${HASH}/${current}`; if (location.hash !== want) history.replaceState(history.state, '', want);
}
export function clearSettingsHash() {
  if (location.hash.startsWith(HASH)) history.replaceState(history.state, '', location.pathname + location.search);
}
// Shows the row a search result points to: scrolled into view, lit for a moment, its control focused.
function reveal(title) {
  const want = normalizeText(t(title)); const body = ctx.$('#settings-body');
  const pools = [[...body.querySelectorAll('.srow-text strong')], [...body.querySelectorAll('.sgroup-title')], [...body.querySelectorAll('.sfold > summary > span')]];
  let hit = null;
  for (const pool of pools) { hit = pool.find(e => normalizeText(e.textContent) === want) || pool.find(e => normalizeText(e.textContent).startsWith(want)); if (hit) break; }
  if (!hit) return null;
  const fold = hit.closest('details'); if (fold) fold.open = true;
  const target = hit.closest('.srow') || hit.closest('.sgroup') || fold;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce';
  target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  target.classList.remove('is-found'); void target.offsetWidth; target.classList.add('is-found');
  setTimeout(() => target.classList.remove('is-found'), 2400);
  if (matchMedia('(hover: hover)').matches) (target.matches('button') ? target : target.querySelector('input:not([type=hidden]),select,button,summary'))?.focus({ preventScroll: true });
  return target;
}
// After a change that rebuilt the page: the row says it was saved.
function savedOn(title) {
  const target = reveal(title); const state = target?.querySelector?.('.srow-state'); if (!state) return;
  state.replaceChildren(icon('check'), document.createTextNode(t('Enregistré'))); setTimeout(() => state.replaceChildren(), 1800);
}
// Asks before a change that cannot be undone from the page (remove a profile, reset the settings).
function confirmDialog({ title, text, ok = 'Confirmer', danger = false }) {
  return new Promise(resolve => {
    const dlg = h('dialog', 'dialog small-dialog confirm-dialog'); dlg.setAttribute('aria-labelledby', 'confirm-title'); dlg.setAttribute('aria-describedby', 'confirm-text');
    const head = h('header', 'dialog-head'); const stack = h('div', 'stack'); const t = h('h2', '', title); t.id = 'confirm-title'; const p = h('small', '', text); p.id = 'confirm-text';
    stack.append(t, p); head.append(stack);
    const body = h('div', 'folder-body'); const actions = h('div', 'dialog-actions');
    const no = h('button', 'btn-ghost', 'Annuler'); no.type = 'button'; const yes = h('button', `btn-primary${danger ? ' btn-danger' : ''}`, ok); yes.type = 'button';
    actions.append(no, yes); body.append(actions); dlg.append(head, body); document.body.append(dlg);
    const done = v => { if (dlg.open) dlg.close(); dlg.remove(); resolve(v); };
    no.addEventListener('click', () => done(false)); yes.addEventListener('click', () => done(true));
    dlg.addEventListener('cancel', e => { e.preventDefault(); done(false); });
    dlg.showModal(); (danger ? no : yes).focus();
  });
}

// ---------------------------------------------------------------- briques
function row({ title, desc = '', right = null, tone = '', onClick = null, mono = false }) {
  const r = h(onClick ? 'button' : 'div', `srow${onClick ? ' clickable' : ''}`); if (onClick) { r.type = 'button'; r.addEventListener('click', onClick); }
  if (tone) r.append(h('span', `status-dot ${tone}`));
  const t = h('div', 'srow-text'); const heading = h('strong', mono ? 'mono' : '', title); heading.title = title; t.append(heading); if (desc) t.append(h('small', '', desc));
  r.append(t);
  if (right != null) { const control = typeof right === 'string' ? h('span', 'srow-value', right) : right; if (typeof right === 'string') control.title = right; r.append(control); }
  if (onClick) r.append(icon('chevron'));
  return r;
}
const group = (title, rows) => { const g = h('section', 'sgroup'); if (title) g.append(h('h2', 'sgroup-title', title)); const box = h('div', 'sbox'); box.append(...rows.filter(Boolean)); g.append(box); return g; };
const integrations = () => integrationViews({ ctx, h, row, group, fold, toggle, select, refresh: refreshIntegrations, confirm: confirmDialog });
// A successful save must not restore an older draft over the newly saved value.
function refreshIntegrations() {
  for (const key of typed.keys()) if (key.startsWith(`${current}|`)) typed.delete(key);
  shown = null; // skip the outgoing form when renderSettings remembers drafts
  return renderSettings();
}
// Le détail reste replié : on ne l'ouvre que si on le veut.
function fold(title, count, children, { open = false } = {}) {
  const d = h('details', 'sfold'); d.open = open;
  const s = h('summary'); s.append(icon('chevron'), h('span', '', title)); if (count != null) s.append(h('em', '', String(count)));
  d.append(s); const body = h('div', 'sfold-body'); body.append(...children); d.append(body); return d;
}
function toggle({ checked, disabled = false, label, onChange }) {
  const l = h('label', 'chip toggle-chip'); const i = h('input'); i.type = 'checkbox'; i.checked = checked; i.disabled = disabled;
  i.addEventListener('change', async () => {
    const next = i.checked; i.disabled = true;
    try { await onChange(next); }
    catch (e) { i.checked = !next; ctx.toast(e.message, 'error'); }
    finally { i.disabled = disabled; }
  });
  l.append(i, h('span', 'switch'), h('span', 'sr-only', label)); return l;
}
function select(options, value, onChange, label) {
  const l = h('label', 'sselect'); const s = h('select'); s.setAttribute('aria-label', t(label)); s.dataset.settingLabel = label;
  // Le navigateur synchronise ce libellé avec l'option choisie ; son conteneur
  // permet de tronquer un nom long sans recouvrir le chevron.
  if (globalThis.CSS?.supports('appearance', 'base-select')) {
    const face = h('button'); face.type = 'button'; face.append(h('selectedcontent')); s.append(face);
  }
  for (const [v, text] of options) { const o = h('option', '', text); o.value = v; s.append(o); }
  s.value = value; s.addEventListener('change', () => onChange(s.value)); l.append(s); return l;
}
const gpuBar = g => { const b = h('div', 'sbar'); const i = h('i'); i.style.width = `${Math.min(100, Math.round(g.usedMb / g.totalMb * 100))}%`; b.append(i); return b; };

// ---------------------------------------------------------------- données
async function gather() {
  const { api, state } = ctx;
  const [gpu, users, settings, context, journal] = await Promise.all([
    api('/api/gpu').catch(() => []), api('/api/users').catch(() => ({ users: [], levels: [] })), api('/api/settings').catch(() => null),
    api(`/api/context${state.session ? '?session=' + state.session.id : state.mode === 'work' && state.folder ? '?folder=' + encodeURIComponent(state.folder) : ''}`).catch(() => ({ instructions: [], skills: [], commands: [], jobs: [] })),
    api('/api/journal').catch(() => []),
  ]);
  if (!settings) throw new Error('OPPY n’a pas pu charger sa configuration. Vérifie que le serveur répond, puis réessaie.');
  const voices = state.status?.voice?.ok && current === 'voice' ? (await api('/api/voice/voices').catch(() => ({ voices: [] }))).voices || [] : [];
  // Routes written by the server agent: a missing one (404) just means an empty state, never an error.
  const maybe = (when, url) => when ? api(url).catch(() => null) : null;
  const caps = await api('/api/capabilities').catch(() => null);
  const [prefs, perm, hooks, trusts] = await Promise.all([
    maybe(true, '/api/prefs'), maybe(current === 'permissions', '/api/permissions'), maybe(['hooks', 'agent'].includes(current), '/api/hooks'),
    maybe(current === 'hooks', '/api/projects/trust')]);
  const companion = await maybe(current === 'companion', '/api/companion');
  const callLines = await maybe(current === 'voice', '/api/call/lines');
  if (!defaults) defaults = await api('/api/prefs/defaults').catch(() => null);
  const [automations, folders, challenges] = await Promise.all([maybe(current === 'automations', '/api/automations'), maybe(['automations', 'challenges'].includes(current), '/api/folders'),
    maybe(current === 'challenges', '/api/challenges')]);
  const [customization, connections, setup] = await Promise.all([
    maybe(['system-prompt', 'mcp-servers', 'tool-definitions'].includes(current), '/api/customization'),
    maybe(current === 'connections', '/api/connections'), maybe(current === 'connections', '/api/setup'),
  ]);
  return { callLines, customization, connections, setup, automations, challenges, folders: folders?.recent || [], gpu, users: users.users, settings, context, journal, voices, status: state.status, prefs, perm, caps, companion, hooks: Array.isArray(hooks) ? hooks : hooks?.hooks ?? null, trusts: trusts?.projects || [] };
}
function attention(d) {
  const s = d.status; const items = [];
  if (!s) return [['À vérifier', 'Connexions pas encore vérifiées.']];
  if (!s.router.ok) items.push(['Modèle', 'Le serveur du modèle ne répond pas.']);
  for (const m of s.mcp || []) if (m.state === 'error') items.push([m.label, 'Outil externe en panne.']);
  if (s.anima?.configured && !s.anima.ok) items.push(['Présence', `La sonde de présence de ${ctx.state.assistant} ne répond pas.`]);
  const day = Date.now() - 86_400_000; const errors = d.journal.filter(e => e.type === 'error' && e.at > day).length;
  if (errors) items.push(['Journal', `${errors} erreur${errors > 1 ? 's' : ''} dans les dernières 24 h.`]);
  return items;
}

// ---------------------------------------------------------------- préférences et règles
const PERMISSION_MODES = [['ask', 'Sur accord'], ['plan', 'Lecture seule'], ['auto', 'Automatique']];
// Mirror of DEFAULT_DENY (src/permissions.mjs), used only while /api/permissions is missing.
const FALLBACK_DENY = ['rm -rf /*', 'rm -rf ~*', 'rm -rf .', 'format *', 'del /s /q c:*', 'git push --force*', 'git push -f*', 'git reset --hard origin*', 'Remove-Item -Recurse -Force C:*', 'shutdown*', 'mkfs*', 'dd if=*of=/dev/*'];
const emptyState = (title, desc) => group('', [row({ title, desc })]);

// A preference row: the change is saved at once; the server's message appears on the row itself.
// A value other than the default marks the row (trait à gauche) and offers « Rétablir », as in VS Code.
// `track: false` for a row that shares its key with another one (the model is chosen in three rows).
function prefRow(d, key, title, desc, build, { track = true } = {}) {
  const r = row({ title, desc }); const err = h('small', 'srow-err'); err.hidden = true; r.querySelector('.srow-text').append(err);
  const state = h('span', 'srow-state'); state.setAttribute('role', 'status'); let timer;
  const reset = h('button', 'btn-link srow-reset', 'Rétablir'); reset.type = 'button'; reset.hidden = true;
  const sync = () => {
    const known = track && defaults && Object.hasOwn(defaults, key);
    const changed = known && !same(d.prefs[key], defaults[key]);
    r.classList.toggle('is-modified', Boolean(changed)); reset.hidden = !changed;
    if (known) { reset.title = `Revenir à la valeur par défaut : ${spoken(key, defaults[key])}`; reset.setAttribute('aria-label', `Rétablir « ${title} » (${spoken(key, defaults[key])})`); }
  };
  reset.addEventListener('click', async () => {
    await commit(structuredClone(defaults[key]));
    if (!r.classList.contains('has-error')) { await renderSettings(); savedOn(title); }
  });
  const commit = async (value, revert) => {
    err.hidden = true; r.classList.remove('has-error');
    const controls = [...r.querySelectorAll('input,select,button')]; controls.forEach(c => { c.disabled = true; });
    r.setAttribute('aria-busy', 'true'); state.textContent = t('Enregistrement…');
    try {
      d.prefs = await ctx.api('/api/prefs', { method: 'PATCH', body: JSON.stringify({ [key]: value }) });
      ctx.state.prefs = { ...ctx.state.prefs, [key]: d.prefs[key] };
      document.dispatchEvent(new Event('atelier-prefs'));
      if (key === 'model' && d.prefs.model) watchLoad(3);
      state.replaceChildren(icon('check'), document.createTextNode(t('Enregistré'))); clearTimeout(timer); timer = setTimeout(() => state.replaceChildren(), 1800);
      sync();
    } catch (e) { state.replaceChildren(); err.textContent = e.message; err.hidden = false; r.classList.add('has-error'); revert?.(); }
    finally { controls.forEach(c => { c.disabled = false; }); r.removeAttribute('aria-busy'); }
  };
  r.append(state, reset, build(d.prefs[key], commit)); sync(); return r;
}
// The same row for a setting of this device only (appearance.js): saved in the browser, applied at once.
function localRow(key, title, desc, build) {
  const r = row({ title, desc }); const state = h('span', 'srow-state'); state.setAttribute('role', 'status');
  const value = appearance()[key]; const fallback = APPEARANCE_DEFAULTS[key];
  const save = async v => {
    try { setAppearance({ [key]: v }); } catch (e) {
      const control = r.querySelector('select'); if (control) control.value = String(value);
      ctx.toast(e.message, 'error'); return;
    }
    await renderSettings(); savedOn(title);
    if (key === 'language') ctx.$('select[data-setting-label="Langue"]')?.focus({ preventScroll: true });
  };
  const reset = h('button', 'btn-link srow-reset', 'Rétablir'); reset.type = 'button'; reset.hidden = value === fallback;
  reset.title = `Revenir à la valeur par défaut : ${spoken(key, fallback)}`; reset.setAttribute('aria-label', `Rétablir « ${title} » (${spoken(key, fallback)})`);
  reset.addEventListener('click', async () => { await save(fallback); });
  r.classList.toggle('is-modified', value !== fallback);
  r.append(state, reset, build(value, save)); return r;
}
const prefToggle = (label, d, key) => (value, commit) => { const t = toggle({ checked: value, label, onChange: v => commit(v, () => { t.querySelector('input').checked = !v; }) }); return t; };
const prefSelect = (label, options, parse = x => x) => (value, commit) => {
  let last = String(value);
  const s = select(options, last, v => commit(parse(v), () => { s.querySelector('select').value = last; }).then(() => { if (!s.closest('.has-error')) last = s.querySelector('select').value; }), label); return s;
};
function prefNumber(label, min, max, step, unit) {
  return (value, commit) => {
    const w = h('label', 'snum'); const i = h('input'); i.type = 'number'; i.min = min; i.max = max; i.step = step; i.value = value; i.setAttribute('aria-label', label);
    let last = value;
    i.addEventListener('change', () => {
      const v = i.value === '' ? NaN : Number(i.value);
      if (!Number.isFinite(v) || !i.checkValidity()) {
        const err = w.closest('.srow').querySelector('.srow-err');
        err.textContent = `Choisis une valeur entre ${min} et ${max}${unit === '%' ? ' %' : ''}.`;
        err.hidden = false; w.closest('.srow').classList.add('has-error'); i.setAttribute('aria-invalid', 'true'); return;
      }
      i.removeAttribute('aria-invalid');
      commit(v, () => { i.value = last; }).then(() => { if (!w.closest('.has-error')) last = v; });
    });
    w.append(i, h('span', '', unit)); return w;
  };
}

// Same rules as src/permissions.mjs, only for when the server has no test route.
function localCheck(command, { allow = [], deny = [] }, defaults) {
  const re = p => new RegExp(`^${p.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'is');
  const text = command.replace(/\s+/g, ' ').trim(); if (!text) return { decision: 'ask', reason: 'Commande vide.', rule: null };
  const parts = [text, ...text.split(/&&|\|\||;|\|/).map(x => x.trim()).filter(Boolean)];
  const hit = list => list.find(p => parts.some(x => re(p).test(x)));
  const denied = hit([...defaults, ...deny]); if (denied) return { decision: 'deny', reason: `Elle correspond au motif interdit « ${denied} ».`, rule: denied };
  const ok = parts.slice(1).length ? parts.slice(1) : parts;
  const rules = ok.map(x => allow.find(p => re(p).test(x) || (p.endsWith(' *') && re(p.slice(0, -2)).test(x))));
  if (allow.length && rules.every(Boolean)) return { decision: 'allow', reason: 'Toutes les sous-commandes sont couvertes.', rule: [...new Set(rules)].join(' | ') };
  return { decision: 'ask', reason: 'Aucune règle ne couvre cette commande.', rule: null };
}

// An editable list of patterns (allow or deny), saved at once.
function listEditor(d, key, { title, hint, placeholder, example, tone }) {
  const build = () => {
    const box = h('section', 'sgroup slist'); const list = d.prefs[key] || [];
    box.append(h('h2', 'sgroup-title', `${title} · ${list.length}`));
    const sbox = h('div', 'sbox'); const rows = h('div', 'slist-rows');
    const err = h('p', 'sform-err'); err.hidden = true;
    const save = async next => {
      err.hidden = true;
      try { d.prefs = await ctx.api('/api/prefs', { method: 'PATCH', body: JSON.stringify({ [key]: next }) }); box.replaceWith(build()); }
      catch (e) { err.textContent = e.message; err.hidden = false; return false; }
      return true;
    };
    if (!list.length) rows.append(row({ title: 'Aucun motif', desc: hint }));
    for (const p of list) {
      const del = h('button', 'icon-btn'); del.type = 'button'; del.setAttribute('aria-label', `Retirer ${p}`); del.append(icon('trash'));
      del.addEventListener('click', () => save(list.filter(x => x !== p)));
      rows.append(row({ title: p, mono: true, tone, right: del }));
    }
    const form = h('form', 'sadd'); const input = h('input', 'mono'); input.placeholder = placeholder; input.maxLength = 200; input.setAttribute('aria-label', `Nouveau motif : ${title.toLowerCase()}`);
    const add = h('button', 'btn-secondary', 'Ajouter'); add.type = 'submit';
    const ex = h('button', 'btn-link', 'Exemple'); ex.type = 'button'; ex.title = `Insérer « ${example} »`; ex.addEventListener('click', () => { input.value = example; input.focus(); });
    form.append(input, ex, add);
    form.addEventListener('submit', async e => {
      e.preventDefault(); const v = input.value.trim(); if (!v) { err.textContent = 'Écris un motif, par exemple « ' + example + ' ».'; err.hidden = false; return; }
      if (list.includes(v)) { err.textContent = 'Ce motif est déjà dans la liste.'; err.hidden = false; return; }
      if (await save([...list, v])) setTimeout(() => ctx.$$('.slist input')[key === 'allow' ? 0 : 1]?.focus(), 0);
    });
    sbox.append(rows, form, err); box.append(sbox); return box;
  };
  return build();
}

function commandTester(d) {
  const form = h('form', 'sadd stest'); const input = h('input', 'mono'); input.placeholder = 'Une commande à essayer, par exemple git push --force'; input.setAttribute('aria-label', 'Commande à tester');
  const go = h('button', 'btn-secondary', 'Tester'); go.type = 'submit'; form.append(input, go);
  const out = h('div', 'stest-out'); out.setAttribute('role', 'status');
  const LABEL = { allow: ['ok', 'Autorisée sans demander'], deny: ['error', 'Refusée'], ask: ['warn', 'Demande ton accord'] };
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (!input.value.trim()) { out.replaceChildren(h('span', 'hint', 'Écris une commande à essayer.')); return; }
    let res; const defaults = d.perm?.defaultDeny || FALLBACK_DENY;
    try { res = await ctx.api('/api/permissions/check', { method: 'POST', body: JSON.stringify({ command: input.value }) }); }
    catch { res = localCheck(input.value, d.prefs || {}, defaults); }
    const [tone, text] = LABEL[res.decision] || ['', res.decision];
    out.replaceChildren(h('span', `status-dot ${tone}`), h('strong', '', text), h('span', 'stest-why', [res.reason, res.rule ? `Règle : ${res.rule}` : ''].filter(Boolean).join(' ')));
  });
  const box = h('div', 'sbox stest'); box.append(form, out); return group('Essayer une commande', [box]);
}

const KEY_NAMES = { 'Échap': 'Échap' };
function keyCaps(spec) {
  const w = h('span', 'kbds');
  spec.split(' / ').forEach((combo, i) => {
    if (i) w.append(h('span', 'kbd-or', 'ou'));
    combo.split('+').forEach((k, j, all) => { w.append(h('kbd', '', KEY_NAMES[k] || k)); if (j < all.length - 1) w.append(h('span', 'kbd-plus', '+')); });
  });
  return w;
}
const EVENT_INFO = {
  PreToolUse: ['Avant un outil', 'Peut bloquer l’outil, l’autoriser ou réécrire ses arguments.'],
  PostToolUse: ['Après un outil', 'Son message est ajouté au résultat.'],
  UserPromptSubmit: ['À l’envoi d’un message', 'Peut empêcher le tour ou ajouter du contexte.'],
  Stop: ['En fin de tour', 'Peut demander de continuer (trois fois au plus).'],
  SubagentStop: ['Fin d’un sous-agent', 'Peut lui demander de continuer.'],
  SessionStart: ['Début de conversation', 'Sa sortie est donnée au modèle comme contexte.'],
  SessionEnd: ['Fin de conversation', 'À la suppression d’une conversation.'],
  PreCompact: ['Avant un résumé', 'Avant que l’ancienne partie soit résumée.'],
  Notification: ['Notification', 'Quand une décision ou une réponse t’est demandée.'],
};
const SCOPE_LABEL = { user: 'tes fichiers', project: 'ce projet' };
function trustSummary(p) {
  const parts = [];
  if (p.hooks.length) parts.push(`${p.hooks.length} hook${p.hooks.length > 1 ? 's' : ''} : ${p.hooks.slice(0, 3).map(x => x.command).join(' · ')}`);
  if (p.mcp.length) parts.push(`MCP : ${p.mcp.map(x => `${x.name} (${x.command})`).join(' · ')}`);
  if (p.allow.length) parts.push(`autorise sans demander : ${p.allow.join(', ')}`);
  if (p.env.length) parts.push(`variables : ${p.env.join(', ')}`);
  if (p.mode) parts.push(`mode par défaut : ${p.mode}`);
  return parts.join(' — ');
}

function restoreHistory() {
  const box = h('section', 'sgroup'); box.append(h('h2', 'sgroup-title', 'Restaurer un historique'));
  const body = h('div', 'sbox srestore');
  body.append(h('p', 'hint', 'Choisis une sauvegarde JSON. Un aperçu précède toute modification ; seules les conversations et les personnes absentes seront ajoutées.'));
  const label = h('label', 'sfile'); label.append(h('span', '', 'Fichier de sauvegarde JSON'));
  const file = h('input'); file.type = 'file'; file.accept = '.json,application/json'; file.setAttribute('aria-label', 'Fichier de sauvegarde JSON'); label.append(file);
  const feedback = h('div', 'restore-feedback'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
  const apply = h('button', 'btn-secondary', 'Ajouter ce qui manque'); apply.type = 'button'; apply.hidden = true;
  let candidate = null; let revision = 0;
  file.addEventListener('change', async () => {
    const ticket = ++revision; candidate = null; apply.hidden = true; feedback.replaceChildren();
    const selected = file.files?.[0]; if (!selected) return;
    if (selected.size > 50 * 1024 * 1024) { feedback.append(h('p', 'sform-err', 'Ce fichier dépasse 50 Mo. Choisis une sauvegarde plus petite.')); return; }
    feedback.append(h('p', 'hint', 'Lecture et vérification de la sauvegarde…')); file.disabled = true;
    try {
      let backup; try { backup = JSON.parse(await selected.text()); } catch { throw new Error('Ce fichier n’est pas un JSON valide. Choisis une sauvegarde exportée par OPPY.'); }
      const preview = await ctx.api('/api/restore', { method: 'POST', body: JSON.stringify({ backup, mode: 'merge', dryRun: true }) });
      if (ticket !== revision) return;
      candidate = backup; feedback.replaceChildren();
      const count = preview.sessions.added;
      feedback.append(h('strong', '', `${count} conversation${count > 1 ? 's' : ''} à ajouter`), h('p', 'hint', `${preview.sessions.skipped} déjà présente${preview.sessions.skipped > 1 ? 's' : ''} · ${preview.users.added} profil${preview.users.added > 1 ? 's' : ''} à ajouter. Tes conversations et réglages actuels sont conservés.`));
      if (preview.invalid) feedback.append(h('p', 'hint', `${preview.invalid} entrée${preview.invalid > 1 ? 's' : ''} illisible${preview.invalid > 1 ? 's' : ''} sera ignorée.`));
      if (preview.sessions.refused) feedback.append(h('p', 'hint', `${preview.sessions.refused} conversation${preview.sessions.refused > 1 ? 's' : ''} non importée${preview.sessions.refused > 1 ? 's' : ''} : leur dossier est privé, système ou inaccessible.`));
      if (preview.source.legacy) feedback.append(h('p', 'hint', 'Ancien format Atelier reconnu.'));
      apply.hidden = !(count || preview.users.added || preview.folders); apply.disabled = false;
      if (apply.hidden) feedback.append(h('p', 'hint', 'Cet historique est déjà présent. Rien à ajouter.'));
    } catch (e) { if (ticket === revision) feedback.replaceChildren(h('p', 'sform-err', e.message)); }
    finally { if (ticket === revision) file.disabled = false; }
  });
  apply.addEventListener('click', async () => {
    if (!candidate || apply.disabled) return;
    apply.disabled = true; file.disabled = true; apply.textContent = 'Restauration…';
    try {
      const result = await ctx.api('/api/restore', { method: 'POST', body: JSON.stringify({ backup: candidate, mode: 'merge', dryRun: false }) });
      candidate = null; apply.hidden = true;
      feedback.replaceChildren(h('strong', '', 'Historique restauré'), h('p', 'hint', `${result.sessions.added} conversation${result.sessions.added > 1 ? 's' : ''} ajoutée${result.sessions.added > 1 ? 's' : ''}. Les conversations déjà présentes sont conservées.`));
      document.dispatchEvent(new Event('atelier-restored'));
    } catch (e) { feedback.replaceChildren(h('p', 'sform-err', e.message)); }
    finally { apply.disabled = false; file.disabled = false; apply.textContent = 'Ajouter ce qui manque'; }
  });
  body.append(label, feedback, apply); box.append(body); return box;
}

// ---------------------------------------------------------------- modèles et capacités
// While the chosen model loads (src/model-loader.mjs), the status is asked again every 1.5 s so the row
// « Utilisé maintenant » counts the seconds, then says « Chargé ». `atLeast`: ticks to wait for a load just asked.
const LOADING = ['loading', 'unloading', 'deferred'];
let loadWatch = null;
function watchLoad(atLeast = 0) {
  if (loadWatch) { loadWatch.atLeast = Math.max(loadWatch.atLeast, atLeast); return; }
  loadWatch = { atLeast, until: Date.now() + 10 * 60_000 };
  const tick = async () => {
    try {
      const latest = await ctx.api('/api/status'); ctx.state.status = latest;
      if (['model', 'general'].includes(current)) await renderSettings();
      const going = LOADING.includes(latest.load?.phase) || loadWatch.atLeast-- > 0;
      if (going && Date.now() < loadWatch.until) { loadWatch.timer = setTimeout(tick, 1500); return; }
    } catch { /* the next refresh says what is wrong */ }
    loadWatch = null; ctx.refreshStatus?.().catch(() => {});
  };
  loadWatch.timer = setTimeout(tick, 600);
}
const LOAD_WORDS = { loading: 'Chargement…', unloading: 'Déchargement…', deferred: 'En attente', paused: 'En pause', failed: 'Échec', loaded: 'Chargé' };
function usedRow(s, chosen) {
  const used = (s?.models || []).find(m => m.id === s?.selectedModel);
  const missing = chosen && s?.router.ok && !(s?.models || []).some(m => m.id === chosen);
  const load = s?.load && s.load.model === s?.selectedModel && s.load.phase !== 'unsupported' ? s.load : null;
  if (load && LOADING.includes(load.phase)) watchLoad();
  const busy = load && LOADING.includes(load.phase);
  const tone = missing || load?.phase === 'failed' ? (load?.phase === 'failed' ? 'error' : 'warn') : busy || load?.phase === 'paused' ? 'warn' : used?.loaded ? 'ok' : '';
  const word = load && load.phase !== 'loaded' ? LOAD_WORDS[load.phase] + (busy && load.seconds ? ` ${load.seconds} s` : '') : used?.loaded ? 'chargé' : '';
  const value = s?.selectedModel ? modelName(s.selectedModel) + (word ? ` · ${word}` : '') : s?.router.ok ? 'Aucun modèle' : 'Serveur inaccessible';
  const right = h('div', 'sload'); const v = h('span', 'srow-value', value); v.title = value; v.setAttribute('role', 'status'); right.append(v);
  // Load it now, or start it again from scratch (a slow or confused model, after a crash of its server).
  if (s?.router.ok && s?.selectedModel && !missing && !busy) {
    const b = h('button', 'btn-secondary', used?.loaded ? 'Recharger' : 'Charger'); b.type = 'button';
    b.title = used?.loaded ? 'Décharge le modèle puis le recharge à neuf.' : 'Charge le modèle maintenant, sans attendre ton prochain message.';
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { const r = await ctx.api('/api/model/load', { method: 'POST', body: JSON.stringify({ reload: Boolean(used?.loaded) }) }); ctx.state.status = { ...ctx.state.status, load: r }; watchLoad(2); await renderSettings(); }
      catch (e) { ctx.toast(e.message, 'error'); b.disabled = false; }
    });
    right.append(b);
  }
  return row({ title: 'Utilisé maintenant', desc: missing ? `« ${chosen} » n’est plus proposé par le routeur : choisis-en un autre.` : load?.message || s?.selectedModel || '', tone, right });
}
const onCount = part => part ? `${part.builtin.filter(t => t.on).length + part.mcp.filter(m => m.on).length}/${part.builtin.length + part.mcp.length}` : '';
// One page per part (assistant, code): every built-in tool and every external server, each with its own switch.
function capabilities(d, mode) {
  const part = d.caps?.[mode];
  if (!part || !d.prefs) return [emptyState('Capacités indisponibles', 'Le serveur ne répond pas. Réessaie dans un instant.')];
  const switchRow = (key, title, desc, on, missing, blocked, page) => {
    const right = h('div', 'sactions');
    right.append(toggle({ checked: on, disabled: Boolean(blocked), label: `${on ? 'Couper' : 'Activer'} ${title}`, onChange: async v => {
      const off = new Set(d.prefs.toolsOff || []); if (v) off.delete(key); else off.add(key);
      d.prefs = await ctx.api('/api/prefs', { method: 'PATCH', body: JSON.stringify({ toolsOff: [...off] }) });
      ctx.state.prefs = { ...ctx.state.prefs, toolsOff: d.prefs.toolsOff }; return renderSettings();
    } }));
    if (blocked) {
      const configure = h('button', 'btn-secondary', 'Configurer'); configure.type = 'button';
      configure.setAttribute('aria-label', `Configurer ${title}`); configure.addEventListener('click', () => open(page)); right.append(configure);
    }
    return row({ title, desc: blocked || missing || desc, tone: blocked || missing ? 'warn' : on ? 'ok' : '', right });
  };
  const who = ctx.state.assistant;
  return [
    h('p', 'settings-explanation', `${who} n’a que ce qui est allumé ici, et ${mode === 'chat' ? 'seulement en Discuter' : 'seulement en Travailler'}. ${onCount(part)} capacités actives.`),
    group('Intégrées à OPPY', part.builtin.map(t => switchRow(`${mode}:${t.name}`, t.label, t.description, t.on, t.missing, t.blocked, 'tool-definitions'))),
    group('Serveurs MCP', part.mcp.length ? part.mcp.map(m => switchRow(`${mode}:mcp:${m.name}`, m.label, m.state === 'ready' ? `${m.tools} outil${m.tools > 1 ? 's' : ''}` : 'Démarre à la demande.', m.on, null, m.blocked, 'mcp-servers'))
      : [row({ title: 'Aucun serveur pour cette partie', desc: 'Ajoute un serveur MCP et choisis les modes où il sera disponible.' })]),
    h('p', 'hint', 'Ajoute un serveur dans Outils et connecteurs › Serveurs MCP' + (mode === 'work' ? ', ou un skill dans .claude/skills du projet.' : '.')),
  ];
}

// ---------------------------------------------------------------- automatisations
// A task the assistant does alone, on a schedule (src/automations.mjs). The list, and one form open at a time.
let autoEditing = null; // null, 'new' or the id of the automation being edited
let callEditing = null; // null, {} for a new call line, or the line being edited
const AUTO_PERMS = [['ask', 'Sur accord'], ['plan', 'Lecture seule'], ['auto', 'Automatique']];
const AUTO_DAYS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mer'], [4, 'Jeu'], [5, 'Ven'], [6, 'Sam'], [0, 'Dim']];
const AUTO_STATUS = { ok: ['ok', 'Réussi'], error: ['error', 'Échec'], paused: ['warn', 'Reporté'], running: ['warn', 'En cours'] };
const when = ms => {
  if (!ms) return '—';
  const d = new Date(ms); const today = new Date(); const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  const hour = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `aujourd’hui à ${hour}`;
  if (d.toDateString() === tomorrow.toDateString()) return `demain à ${hour}`;
  return `${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à ${hour}`;
};
function automationsView(d) {
  const list = d.automations;
  if (!Array.isArray(list)) return [emptyState('Automatisations indisponibles', 'Le serveur ne répond pas. Réessaie dans un instant.')];
  const who = ctx.state.assistant;
  const rows = list.map(a => {
    const [tone, word] = a.running ? AUTO_STATUS.running : AUTO_STATUS[a.lastStatus] || ['', ''];
    const last = a.lastRun ? `Dernier passage ${when(a.lastRun)}${word ? ` : ${word.toLowerCase()}` : ''}${a.lastMessage ? ` — ${a.lastMessage}` : ''}` : 'Jamais lancée.';
    const right = h('div', 'sauto-actions');
    right.append(toggle({ checked: a.enabled, label: `${a.enabled ? 'Mettre en pause' : 'Activer'} ${a.name}`, onChange: async on => {
      await ctx.api(`/api/automations/${a.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: on }) }); await renderSettings();
    } }));
    if (a.lastSession) { const see = h('button', 'btn-secondary', 'Voir'); see.type = 'button'; see.title = 'Ouvrir la conversation du dernier passage';
      see.addEventListener('click', e => { e.stopPropagation(); ctx.openSession?.(a.lastSession); }); right.append(see); }
    const go = h('button', 'btn-secondary', a.running ? 'En cours…' : 'Lancer'); go.type = 'button'; go.disabled = a.running; go.title = 'Lancer maintenant, sans attendre l’heure prévue';
    go.addEventListener('click', async e => {
      e.stopPropagation(); go.disabled = true; go.textContent = 'Lancement…';
      try { await ctx.api(`/api/automations/${a.id}/run`, { method: 'POST', body: '{}' }); ctx.toast(`« ${a.name} » est lancée : le résultat arrivera comme une nouvelle conversation.`, 'info'); ctx.refreshSessions?.(); }
      catch (err) { ctx.toast(err.message, 'error'); }
      await renderSettings();
    });
    const edit = h('button', 'btn-secondary', 'Modifier'); edit.type = 'button';
    edit.addEventListener('click', () => { autoEditing = a.id; renderSettings(); });
    right.append(go, edit);
    return row({ title: a.name, desc: `${a.describe}${a.enabled ? ` · prochain passage ${when(a.nextRun)}` : ' · en pause'}. ${last}`, tone: a.enabled ? tone || 'ok' : '', right });
  });
  const add = h('button', 'btn-primary', 'Nouvelle automatisation'); add.type = 'button';
  add.addEventListener('click', () => { autoEditing = 'new'; renderSettings(); });
  const editing = autoEditing === 'new' ? {} : list.find(a => a.id === autoEditing);
  return [
    h('p', 'settings-explanation', `${who} fait la tâche seule, au moment prévu, comme si tu lui écrivais la consigne. Jamais pendant une autre réponse, ni quand un jeu occupe la carte graphique : elle réessaie un peu plus tard.`),
    editing ? autoForm(d, editing) : null,
    group('Tes automatisations', rows.length ? rows : [row({ title: 'Aucune automatisation', desc: 'Par exemple : chaque matin à 9 h, « regarde les nouveautés de mes projets et fais-moi un résumé court ».' })]),
    editing ? null : add,
    h('p', 'hint', 'Sur accord : une commande attend ton OK dans la conversation. Lecture seule : elle regarde sans rien modifier. Automatique : elle lance les commandes autorisées sans demander (se règle depuis ce PC).'),
  ];
}
// ---------------------------------------------------------------- lignes d'appel (Réglages › Voix, src/call.mjs)
const LINE_TONES = [['accent', 'Couleur d’accent'], ['rose', 'Rose'], ['ok', 'Vert'], ['warn', 'Ambre'], ['info', 'Bleu']];
function callLinesView(d) {
  const data = d.callLines || { lines: [], profile: [] };
  const who = ctx.state.assistant || 'OPPY';
  const tone = c => (LINE_TONES.find(([k]) => k === c) || LINE_TONES[0])[1];
  const rows = [
    row({ title: 'appel', desc: 'Ligne 1, toujours là : l’appel dans la conversation ouverte, ce qui se dit s’écrit en dessous.' }),
    ...data.profile.map(l => row({ title: l.name, desc: ['définie par le profil', l.ephemeral ? 'éphémère' : 'dans la conversation', l.description.replaceAll('{nom}', who)].filter(Boolean).join(' · ') })),
    ...data.lines.map(l => {
      const edit = h('button', 'btn-secondary', 'Modifier'); edit.type = 'button';
      edit.addEventListener('click', () => { callEditing = l; renderSettings(); });
      return row({ title: l.name, desc: [l.ephemeral ? 'éphémère' : 'dans la conversation', tone(l.color), l.description.replaceAll('{nom}', who)].filter(Boolean).join(' · '), right: edit });
    }),
  ];
  const add = h('button', 'btn-primary', 'Nouvelle ligne'); add.type = 'button';
  add.addEventListener('click', () => { callEditing = {}; renderSettings(); });
  return [group('Lignes d’appel', rows), callEditing ? callLineForm(callEditing) : add,
    h('p', 'hint', `Une ligne donne à ${who} des consignes pendant l’appel : un ton, un rôle, un sujet. Elle apparaît à côté de « appel » quand tu appelles. Éphémère : la discussion n’est jamais écrite sur le disque et s’efface quand tu la quittes.`)];
}
function callLineForm(l) {
  const isNew = !l.id; const form = h('form', 'sgroup sauto-form'); form.noValidate = true;
  const box = h('div', 'sbox sauto-box'); form.append(h('h2', 'sgroup-title', isNew ? 'Nouvelle ligne' : `Modifier « ${l.name} »`), box);
  const field = (label, control, hint = '') => { const f = h('label', 'sauto-field'); f.append(h('span', '', label), control); if (hint) f.append(h('small', '', hint)); return f; };
  const name = h('input'); name.type = 'text'; name.value = l.name || ''; name.maxLength = 40; name.placeholder = 'détente'; name.setAttribute('aria-label', 'Nom de la ligne');
  const desc = h('input'); desc.type = 'text'; desc.value = l.description || ''; desc.maxLength = 300; desc.placeholder = '{nom} répond calmement, pour faire le point sur la journée.'; desc.setAttribute('aria-label', 'Description de la ligne');
  const instructions = h('textarea'); instructions.rows = 5; instructions.maxLength = 8000; instructions.value = l.instructions || ''; instructions.setAttribute('aria-label', 'Consignes de la ligne');
  instructions.placeholder = 'Parle doucement, pose une question à la fois, aide-moi à faire le point sur ma journée.';
  const reminder = h('textarea'); reminder.rows = 2; reminder.maxLength = 2000; reminder.value = l.reminder || ''; reminder.setAttribute('aria-label', 'Rappel de la ligne');
  const eph = h('input'); eph.type = 'checkbox'; eph.checked = l.ephemeral !== false; eph.setAttribute('aria-label', 'Discussion éphémère');
  const ephBox = h('label', 'chip'); ephBox.append(eph, h('span', '', 'Discussion éphémère, jamais écrite sur le disque'));
  let color = l.color || 'accent';
  const colorPick = select(LINE_TONES, color, v => { color = v; }, 'Couleur de la ligne');
  const err = h('p', 'sform-err'); err.hidden = true; err.setAttribute('role', 'alert');
  const actions = h('div', 'sauto-buttons');
  const save = h('button', 'btn-primary', isNew ? 'Créer' : 'Enregistrer'); save.type = 'submit';
  const cancel = h('button', 'btn-secondary', 'Annuler'); cancel.type = 'button';
  cancel.addEventListener('click', () => { callEditing = null; renderSettings(); });
  actions.append(save, cancel);
  if (!isNew) {
    const del = h('button', 'btn-ghost sauto-delete', 'Supprimer'); del.type = 'button';
    del.addEventListener('click', async () => {
      if (!await confirmDialog({ title: `Supprimer la ligne « ${l.name} » ?`, text: 'Elle disparaît de l’écran d’appel. Ses consignes sont effacées.', ok: 'Supprimer', danger: true })) return;
      try { await ctx.api(`/api/call/lines/${l.id}`, { method: 'DELETE' }); callEditing = null; await ctx.refreshStatus?.().catch(() => {}); await renderSettings(); }
      catch (e) { err.textContent = e.message; err.hidden = false; }
    });
    actions.append(del);
  }
  box.append(field('Nom', name, 'Affiché sur l’écran d’appel.'), field('Description', desc, 'Une phrase sous les lignes ; « {nom} » devient le nom de l’assistant.'),
    field('Consignes pendant l’appel', instructions, 'Ajoutées à sa personnalité, seulement sur cette ligne.'), field('Rappel', reminder, 'Facultatif : quelques mots redonnés à chaque phrase que tu dis.'),
    field('Discussion', ephBox), field('Couleur', colorPick), err, actions);
  form.addEventListener('submit', async e => {
    e.preventDefault(); err.hidden = true;
    if (!name.value.trim()) { err.textContent = 'Donne un nom à la ligne.'; err.hidden = false; name.focus(); return; }
    const payload = { name: name.value, description: desc.value, instructions: instructions.value, reminder: reminder.value, ephemeral: eph.checked, color };
    save.disabled = true;
    try {
      await ctx.api(isNew ? '/api/call/lines' : `/api/call/lines/${l.id}`, { method: isNew ? 'POST' : 'PATCH', body: JSON.stringify(payload) });
      callEditing = null; await ctx.refreshStatus?.().catch(() => {}); await renderSettings(); savedOn('Lignes d’appel');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    finally { save.disabled = false; }
  });
  return form;
}

function autoForm(d, a) {
  const isNew = !a.id; const form = h('form', 'sgroup sauto-form'); form.noValidate = true;
  const box = h('div', 'sbox sauto-box'); form.append(h('h2', 'sgroup-title', isNew ? 'Nouvelle automatisation' : `Modifier « ${a.name} »`), box);
  const field = (label, control, hint = '') => { const l = h('label', 'sauto-field'); l.append(h('span', '', label), control); if (hint) l.append(h('small', '', hint)); return l; };
  const input = (value, aria, type = 'text') => { const i = h('input'); i.type = type; i.value = value ?? ''; i.setAttribute('aria-label', aria); return i; };
  const pick = (options, value, aria) => { const s = select(options, value, () => sync(), aria); return s; };
  const name = input(a.name, 'Nom de l’automatisation'); name.maxLength = 60; name.placeholder = 'Point du matin';
  const prompt = h('textarea'); prompt.value = a.prompt || ''; prompt.rows = 4; prompt.maxLength = 8000; prompt.setAttribute('aria-label', 'Consigne de l’automatisation');
  prompt.placeholder = 'Regarde les nouveautés de mes projets et fais-moi un résumé court.';
  const mode = pick([['chat', 'Discuter'], ['work', 'Travailler dans un dossier']], a.mode || 'chat', 'Où elle travaille');
  const folder = input(a.folder || '', 'Dossier du projet'); folder.placeholder = 'D:\\mon-projet'; folder.setAttribute('list', 'sauto-folders');
  const known = h('datalist'); known.id = 'sauto-folders'; for (const f of d.folders) { const o = h('option'); o.value = f; known.append(o); }
  const s = a.schedule || { kind: 'daily', time: '09:00', days: [] };
  const kindOf = s.kind === 'every' ? (s.minutes % 60 === 0 ? 'hours' : 'minutes') : s.days?.length ? 'days' : 'daily';
  const kind = pick([['daily', 'Chaque jour'], ['days', 'Certains jours'], ['hours', 'Toutes les X heures'], ['minutes', 'Toutes les X minutes']], kindOf, 'Fréquence');
  const time = input(s.time || '09:00', 'Heure', 'time');
  const amount = input(s.kind === 'every' ? (kindOf === 'hours' ? s.minutes / 60 : s.minutes) : 2, 'Intervalle', 'number'); amount.min = 1; amount.max = 10080;
  const days = h('div', 'sauto-days'); const chosen = new Set(s.days?.length ? s.days : [1, 2, 3, 4, 5]);
  for (const [n, label] of AUTO_DAYS) { const l = h('label', 'chip sauto-day'); const c = h('input'); c.type = 'checkbox'; c.checked = chosen.has(n); c.value = n; l.append(c, h('span', '', label)); days.append(l); }
  const perm = pick(AUTO_PERMS, a.permission || 'ask', 'Permission de l’automatisation');
  const folderField = field('Dossier', folder, 'Le projet sur lequel elle travaille. Ses fichiers peuvent être modifiés selon la permission.');
  const timeField = field('Heure', time); const amountField = field('Intervalle', amount, 'Au moins 15 minutes.'); const daysField = field('Jours', days);
  const sync = () => {
    folderField.hidden = mode.querySelector('select').value !== 'work';
    const k = kind.querySelector('select').value;
    timeField.hidden = !['daily', 'days'].includes(k); daysField.hidden = k !== 'days'; amountField.hidden = !['hours', 'minutes'].includes(k);
    amountField.querySelector('span').textContent = k === 'hours' ? 'Toutes les … heures' : 'Toutes les … minutes';
  };
  const err = h('p', 'sform-err'); err.hidden = true; err.setAttribute('role', 'alert');
  const actions = h('div', 'sauto-buttons');
  const save = h('button', 'btn-primary', isNew ? 'Créer' : 'Enregistrer'); save.type = 'submit';
  const cancel = h('button', 'btn-secondary', 'Annuler'); cancel.type = 'button';
  const forget = () => { for (const k2 of [...typed.keys()]) if (k2.startsWith('automations|')) typed.delete(k2); };
  cancel.addEventListener('click', () => { forget(); autoEditing = null; renderSettings(); });
  actions.append(save, cancel);
  if (!isNew) {
    const del = h('button', 'btn-ghost sauto-delete', 'Supprimer'); del.type = 'button';
    del.addEventListener('click', async () => {
      if (!await confirmDialog({ title: `Supprimer « ${a.name} » ?`, text: 'L’automatisation ne repassera plus. Les conversations déjà créées restent.', ok: 'Supprimer', danger: true })) return;
      try { await ctx.api(`/api/automations/${a.id}`, { method: 'DELETE' }); autoEditing = null; await renderSettings(); } catch (e) { err.textContent = e.message; err.hidden = false; }
    });
    actions.append(del);
  }
  box.append(field('Nom', name), field('Ce qu’elle doit faire', prompt, 'Écris-le comme un message que tu lui enverrais.'), field('Où', mode), folderField, known,
    field('Quand', kind), timeField, daysField, amountField, field('Permission', perm), err, actions);
  form.addEventListener('submit', async e => {
    e.preventDefault(); err.hidden = true;
    const k = kind.querySelector('select').value; const n = Number(amount.value);
    const schedule = k === 'hours' ? { kind: 'every', minutes: Math.round(n * 60) } : k === 'minutes' ? { kind: 'every', minutes: Math.round(n) }
      : { kind: 'daily', time: time.value, days: k === 'days' ? [...days.querySelectorAll('input:checked')].map(c => Number(c.value)) : [] };
    if (k === 'days' && !schedule.days.length) { err.textContent = 'Choisis au moins un jour.'; err.hidden = false; return; }
    const payload = { name: name.value, prompt: prompt.value, mode: mode.querySelector('select').value, folder: folder.value.trim() || null, permission: perm.querySelector('select').value, schedule };
    save.disabled = true;
    try {
      await ctx.api(isNew ? '/api/automations' : `/api/automations/${a.id}`, { method: isNew ? 'POST' : 'PATCH', body: JSON.stringify(payload) });
      forget(); autoEditing = null; ctx.toast(isNew ? `Automatisation « ${payload.name.trim()} » créée.` : 'Automatisation enregistrée.', 'info'); await renderSettings();
    } catch (e2) { err.textContent = e2.message; err.hidden = false; save.disabled = false; }
  });
  sync(); setTimeout(() => (isNew ? name : prompt).focus(), 0);
  return form;
}

// Défis (src/challenges.mjs): an objective pursued alone until a judge says it is reached. The list, the ténacité choice,
// and one form open at a time.
let chEditing = false; const chOpenLog = new Set();
const CH_STATE = { preparing: ['warn', 'Préparation du juge'], active: ['ok', 'En cours'], running: ['warn', 'Essai en cours'], paused: ['', 'En pause'], won: ['ok', 'Réussi'], exhausted: ['', 'Budget épuisé'], stopped: ['', 'Arrêté'] };
const CH_VERDICT = { 'départ': 'Départ', 'mieux': 'Mieux', 'pareil': 'Pareil', 'pire': 'Pire (défait)', 'raté': 'Raté (défait)', 'réussi': 'Réussi', 'triche': 'Triche (annulé)', 'régression': 'Régression (défait)', 'erreur': 'Erreur', 'interrompu': 'Interrompu' };
const CH_STRATEGY = { exploration: 'exploration (5 pistes nouvelles)', rupture: 'rupture (remettre l’approche en cause)' };
const chScore = (c, v, partial = null) => v == null ? '—' : c.target.kind === 'pass'
  ? (v === 1 ? 'réussi' : `raté${Number.isFinite(partial) && partial > 0 ? ` (${partial} échec${partial > 1 ? 's' : ''})` : ''}`) : String(v);
function challengesView(d) {
  const data = d.challenges;
  if (!data || !Array.isArray(data.items)) return [emptyState('Défis indisponibles', 'Le serveur ne répond pas. Réessaie dans un instant.')];
  const who = ctx.state.assistant;
  const tenacity = select([['toujours', 'Continuer seule (mode automatique)'], ['partout', 'Continuer seule, partout'], ['proposer', 'Me proposer de continuer'], ['jamais', 'Ne rien proposer']], data.tenacity || 'toujours', async value => {
    try { d.prefs = await ctx.api('/api/prefs', { method: 'PATCH', body: JSON.stringify({ tenacity: value }) }); ctx.state.prefs = { ...ctx.state.prefs, tenacity: value }; ctx.toast('Ténacité enregistrée.', 'info'); }
    catch (e) { ctx.toast(e.message, 'error'); }
  }, 'Ténacité');
  const act = async (c, body, done) => { try { await ctx.api(`/api/challenges/${c.id}`, { method: 'PATCH', body: JSON.stringify(body) }); if (done) ctx.toast(done, 'info'); } catch (e) { ctx.toast(e.message, 'error'); } await renderSettings(); };
  const btn = (label, title, onClick, cls = 'btn-secondary') => { const b = h('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', e => { e.stopPropagation(); onClick(b); }); return b; };
  const ended = c => ['won', 'stopped'].includes(c.state) ? 1 : 0;
  const items = [...data.items].sort((a, b) => (ended(a) - ended(b)) || b.created - a.created);
  const blocks = items.map(c => {
    const [tone, word] = c.running ? CH_STATE.running : CH_STATE[c.state] || ['', c.state];
    const best = c.best ? `meilleur : ${chScore(c, c.best.score, c.best.partial)}${c.best.attempt ? ` (essai ${c.best.attempt})` : ' (départ)'}` : 'pas encore mesuré';
    const target = c.target.kind === 'pass' ? '' : Number.isFinite(c.target.value) ? ` · cible ${c.target.value}` : ' · sans plafond';
    const status = c.running ? 'Un essai tourne en ce moment.' : c.waiting || c.note || (c.state === 'active' ? `Prochain essai ${when(c.nextAt)}.` : '');
    const right = h('div', 'sauto-actions');
    if (['active', 'running', 'preparing'].includes(c.state)) right.append(btn('Pause', 'Mettre le défi en pause : l’essai en cours est défait', () => act(c, { action: 'pause' }, 'Défi en pause.')));
    if (['paused', 'exhausted'].includes(c.state)) right.append(btn('Reprendre', c.state === 'exhausted' ? 'Reprendre sans limite de budget' : 'Reprendre le défi', () => act(c, { action: 'resume', ...(c.state === 'exhausted' ? { budget: {} } : {}) }, 'Défi repris.')));
    const bestEntry = c.best && c.log.find(e => e.attempt === c.best.attempt && e.session);
    if (bestEntry) right.append(btn('Voir', 'Ouvrir la conversation du meilleur essai', () => ctx.openSession?.(bestEntry.session)));
    right.append(btn(chOpenLog.has(c.id) ? 'Masquer le carnet' : 'Carnet', 'Ce que chaque essai a tenté et appris', () => { if (chOpenLog.has(c.id)) chOpenLog.delete(c.id); else chOpenLog.add(c.id); renderSettings(); }));
    if (!ended(c)) right.append(btn('Arrêter', 'Arrêter pour de bon : la meilleure version reste dans le dossier', async () => {
      if (await confirmDialog({ title: `Arrêter « ${c.name} » ?`, text: 'Plus aucun essai. La meilleure version trouvée reste dans le dossier.', ok: 'Arrêter', danger: true })) act(c, { action: 'stop' }, 'Défi arrêté.');
    }, 'btn-ghost'));
    else right.append(btn('Retirer', 'Retirer ce défi de la liste (les fichiers du dossier ne changent pas)', async () => {
      if (!await confirmDialog({ title: `Retirer « ${c.name} » ?`, text: 'Le défi et son carnet disparaissent. Les fichiers du dossier ne changent pas.', ok: 'Retirer', danger: true })) return;
      try { await ctx.api(`/api/challenges/${c.id}`, { method: 'DELETE' }); } catch (e) { ctx.toast(e.message, 'error'); } await renderSettings();
    }, 'btn-ghost'));
    const out = [row({ title: c.name, desc: `${word} · ${c.attempts} essai${c.attempts > 1 ? 's' : ''} · ${best}${target} · rythme ${String(c.pace_label || c.pace).toLowerCase()}. ${status}${c.check ? ` Juge : ${c.check}` : ""}`, tone, right })];
    if (chOpenLog.has(c.id)) out.push(fold('Carnet', c.log.length, [...c.log].reverse().map(e => row({
      title: e.attempt ? `Essai ${e.attempt} · ${CH_VERDICT[e.verdict] || e.verdict}${e.score != null && c.target.kind !== 'pass' ? ` · ${e.score}` : Number.isFinite(e.partial) && e.partial > 0 ? ` · ${e.partial} échec${e.partial > 1 ? 's' : ''}` : ''}` : `Départ · ${chScore(c, e.score, e.partial)}`,
      desc: [e.idea && `Piste : ${e.idea}`, e.lesson && `Leçon : ${e.lesson}`, CH_STRATEGY[e.strategy] && `Stratégie : ${CH_STRATEGY[e.strategy]}`].filter(Boolean).join(' — ') || when(e.at),
      tone: ['réussi', 'mieux'].includes(e.verdict) ? 'ok' : ['triche', 'régression', 'erreur'].includes(e.verdict) ? 'error' : '' })), { open: true }));
    return out;
  }).flat();
  const add = h('button', 'btn-primary', 'Nouveau défi'); add.type = 'button';
  add.addEventListener('click', () => { chEditing = true; renderSettings(); });
  const refresh = h('button', 'btn-secondary', 'Actualiser'); refresh.type = 'button'; refresh.addEventListener('click', () => renderSettings());
  const buttons = h('div', 'sauto-buttons'); buttons.append(add, refresh);
  return [
    h('p', 'settings-explanation', `Dis juste l’objectif, ici ou dans le chat avec /defi. ${who} écrit le juge qui vérifie, puis essaie, mesure, garde la meilleure version, défait ce qui est pire et change de piste quand ça stagne, jusqu’à réussir. Chaque réussite est relue avant d’être gardée.`),
    group('Le PC passe avant', [
      row({ title: 'Un seul modèle, une chose à la fois', desc: 'Toujours le modèle déjà chargé, jamais un deuxième. Un seul essai à la fois.', tone: 'ok' }),
      row({ title: 'Tu as la priorité', desc: 'Dès que tu écris à OPPY, l’essai en cours s’arrête et il est défait. Le défi reprend 5 minutes après ta dernière activité.', tone: 'ok' }),
      row({ title: 'Jamais pendant un jeu', desc: 'Quand un jeu tourne (Steam, Epic, Riot…), le défi attend, même si le mode jeu de la suite est éteint.', tone: 'ok' }),
      row({ title: 'Pas de tourner pour rien', desc: 'Après 8 essais d’affilée sans progrès, le défi s’arrête seul ; la meilleure version reste.', tone: 'ok' }),
    ]),
    group('Ténacité', [row({ title: 'Quand un travail n’est pas fini', desc: 'Test qui échoue, changement non vérifié, limite d’étapes ou abandon : elle continue seule et te tient au courant dans la conversation. « Mode automatique » : seulement là où les commandes passent sans ton accord ; « partout » : aussi ailleurs (ses essais lancent alors des commandes sans demander, dans le dossier du travail seulement).', right: tenacity })]),
    chEditing ? challengeForm(d) : null,
    group('Tes défis', blocks.length ? blocks : [row({ title: 'Aucun défi', desc: 'Par exemple, dans une conversation Travailler : « /defi fais passer tous les tests » ou « /defi rends le calcul le plus rapide possible sans changer son résultat ».' })]),
    chEditing ? null : buttons,
    h('p', 'hint', 'Garde-fous : le défi ne travaille que dans son dossier. Les fichiers du juge sont verrouillés : un essai qui les modifie est annulé et ils sont remis en place. Les essais lancent leurs commandes sans demander, sauf les commandes interdites (un défi se crée depuis ce PC).'),
  ];
}
function challengeForm(d) {
  const form = h('form', 'sgroup sauto-form'); form.noValidate = true;
  const box = h('div', 'sbox sauto-box'); form.append(h('h2', 'sgroup-title', 'Nouveau défi'), box);
  const field = (label, control, hint = '') => { const l = h('label', 'sauto-field'); l.append(h('span', '', label), control); if (hint) l.append(h('small', '', hint)); return l; };
  const input = (aria, placeholder = '', type = 'text') => { const i = h('input'); i.type = type; i.setAttribute('aria-label', aria); i.placeholder = placeholder; return i; };
  const goal = h('textarea'); goal.rows = 3; goal.maxLength = 4000; goal.setAttribute('aria-label', 'Objectif du défi'); goal.placeholder = 'Fais passer tous les tests du projet.';
  const folder = input('Dossier du défi', 'D:\\mon-projet'); folder.setAttribute('list', 'sch-folders');
  const known = h('datalist'); known.id = 'sch-folders'; for (const f of d.folders) { const o = h('option'); o.value = f; known.append(o); }
  const check = input('Commande-juge', 'vide : OPPY l’écrit');
  const kind = select([['auto', 'Deviner d’après l’objectif'], ['pass', 'Réussir (la commande finit sans erreur)'], ['score', 'Améliorer un score (un nombre affiché)']], 'auto', () => sync(), 'Type d’objectif');
  const direction = select([['haut', 'Plus haut = mieux'], ['bas', 'Plus bas = mieux']], 'haut', () => {}, 'Sens du score');
  const value = input('Cible du score', 'vide = améliorer sans fin', 'number'); value.step = 'any';
  const pace = select([['doux', 'Doux : un essai, puis 15 min de repos'], ['continu', 'Continu : un essai après l’autre']], 'doux', () => {}, 'Rythme');
  const attempts = input('Essais au plus', 'sans limite', 'number'); attempts.min = 1;
  const hours = input('Heures au plus', 'sans limite', 'number'); hours.min = 1;
  const scoreFields = [field('Sens', direction), field('Cible', value, 'Le défi s’arrête quand elle est atteinte. Vide : il améliore sans fin, jusqu’à ce que tu l’arrêtes.')];
  const sync = () => { for (const f of scoreFields) f.hidden = kind.querySelector('select').value !== 'score'; };
  const err = h('p', 'sform-err'); err.hidden = true; err.setAttribute('role', 'alert');
  const actions = h('div', 'sauto-buttons');
  const save = h('button', 'btn-primary', 'Lancer le défi'); save.type = 'submit';
  const cancel = h('button', 'btn-secondary', 'Annuler'); cancel.type = 'button';
  cancel.addEventListener('click', () => { chEditing = false; renderSettings(); });
  actions.append(save, cancel);
  // Only the objective and the folder: OPPY writes the judge and guesses the kind. The rest is folded away.
  const advanced = h('details', 'sfold sch-advanced'); advanced.append(h('summary', '', 'Réglages avancés (facultatif)'));
  advanced.append(field('Juge', check, 'La commande qui dit si c’est réussi (code 0) ou qui affiche le score (« SCORE: 42 »). Vide : OPPY regarde le projet et l’écrit lui-même.'),
    field('Type', kind), ...scoreFields, field('Rythme', pace), field('Essais au plus', attempts), field('Heures au plus', hours));
  box.append(field('Objectif', goal, 'Ce qu’il faut obtenir, comme tu le dirais. Par exemple « rends le calcul le plus rapide possible sans changer son résultat ».'),
    field('Dossier', folder, 'Le seul endroit où le défi travaille.'), known, advanced, err, actions);
  form.addEventListener('submit', async e => {
    e.preventDefault(); err.hidden = true;
    const k = kind.querySelector('select').value;
    const payload = { goal: goal.value, folder: folder.value.trim() || null, check: check.value.trim(), pace: pace.querySelector('select').value,
      target: k === 'score' ? { kind: 'score', direction: direction.querySelector('select').value, value: value.value } : { kind: k },
      budget: { attempts: attempts.value, hours: hours.value } };
    save.disabled = true;
    try { await ctx.api('/api/challenges', { method: 'POST', body: JSON.stringify(payload) }); chEditing = false; ctx.toast('Défi lancé : il avance quand le PC est libre.', 'info'); await renderSettings(); }
    catch (e2) { err.textContent = e2.message; err.hidden = false; save.disabled = false; }
  });
  sync(); setTimeout(() => goal.focus(), 0);
  return form;
}

// ---------------------------------------------------------------- sections
// Réglages › Personnalisation › Mémoire commune : la recherche qui était dans la barre de gauche. La dernière recherche
// et ses résultats restent tant que la page est ouverte : un nouvel affichage des réglages ne les efface pas.
const memoryView = { query: '', items: null, error: '', ticket: 0 };
const RUBRIQUES = { profil: 'Préférence', projet: 'Projet', lecon: 'Leçon' };
async function searchMemory(query, show) {
  const ticket = ++memoryView.ticket; memoryView.query = query; memoryView.error = ''; show(true);
  try { const items = await ctx.api('/api/memory?q=' + encodeURIComponent(query)); if (ticket === memoryView.ticket) memoryView.items = items; }
  catch (e) { if (ticket === memoryView.ticket) { memoryView.items = []; memoryView.error = e.message; } }
  if (ticket === memoryView.ticket) show(false);
}
function memoryPage(d) {
  if (!d.status?.memory) return [emptyState('Aucune mémoire commune', 'Ajoute « memory.sqlite » au profil de configuration pour la consulter ici.')];
  const form = h('form', 'search smemory-search'); const input = h('input'); input.type = 'search'; input.maxLength = 200;
  input.placeholder = 'Un projet, une préférence, une leçon…'; input.setAttribute('aria-label', 'Rechercher dans la mémoire'); input.value = memoryView.query;
  const go = h('button', 'btn-primary', 'Chercher'); go.type = 'submit';
  form.append(icon('search'), input, go);
  const list = h('div', 'list smemory-results'); list.setAttribute('aria-live', 'polite');
  const show = (busy = false) => {
    list.setAttribute('aria-busy', String(busy));
    if (busy && !memoryView.items) return list.replaceChildren(h('p', 'list-empty', 'Lecture de la mémoire…'));
    if (memoryView.error) return list.replaceChildren(h('p', 'list-empty', 'Mémoire indisponible : ' + memoryView.error));
    const items = memoryView.items || [];
    if (!items.length) return list.replaceChildren(h('p', 'list-empty', 'Aucun fait actif trouvé. Essaie d’autres mots.'));
    list.replaceChildren(...items.map(item => {
      const r = h('article', 'list-row top'); const text = h('div', 'main-text'); const meta = h('div', 'meta');
      meta.append(h('span', 'tag-chip accent', RUBRIQUES[item.rubrique] || item.rubrique));
      if (item.source) meta.append(h('span', 'tag-chip', item.source));
      text.append(meta, h('strong', '', item.sujet), h('p', '', item.texte)); r.append(text); return r;
    }));
  };
  form.addEventListener('submit', e => { e.preventDefault(); searchMemory(input.value.trim(), show); });
  if (memoryView.items === null) searchMemory(memoryView.query, show); else show();
  return [group('Chercher dans la mémoire', [form]), h('p', 'hint', 'Recherche par mots dans les faits actifs, les plus récents d’abord quand le champ est vide.'), list];
}

const SECTION_VIEWS = {
  memory: d => memoryPage(d),
  connections: d => integrations().connections(d.connections, d.setup),
  'system-prompt': d => integrations().assistant(d.customization),
  'mcp-servers': d => integrations().servers(d.customization),
  'tool-definitions': d => integrations().tools(d.customization),
  work(d) {
    const pages = d.settings.workPages || [];
    if (!pages.length) return [emptyState('Aucune page de travail', 'Le profil de configuration n’en déclare pas (workPages).')];
    // Une page en 127.0.0.1 ne s’ouvre que depuis ce PC : on le dit depuis le téléphone.
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    return [group('', pages.map(p => {
      const ici = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(p.url).hostname);
      return row({ title: p.label, desc: [p.desc, ici && !local ? 'S’ouvre seulement depuis le PC.' : ''].filter(Boolean).join(' '),
        onClick: () => window.open(p.url, '_blank', 'noopener') });
    }))];
  },
  companion(d) {
    const s = d.companion;
    if (!s) return [emptyState('Compagnon indisponible', 'Le serveur ne répond pas. Actualise les réglages.')];
    const states = { stopped: 'Arrêté', idle: 'Au repos', walking: 'Se déplace', speaking: 'Parle', listening: 'Écoute', thinking: 'Réfléchit', presenting: 'Présente', agree: 'Acquiesce', refuse: 'Réagit', happy: 'Se réjouit', greeting: 'Salue', farewell: 'Dit au revoir' };
    const canStart = s.local && s.available && s.supported;
    const control = (label, route, data, disabled = false) => {
      const b = h('button', route === 'control' && data.action === 'start' ? 'btn-primary' : 'btn-secondary', label);
      b.type = 'button'; b.disabled = disabled;
      b.addEventListener('click', async () => {
        b.disabled = true; b.setAttribute('aria-busy', 'true');
        try {
          const result = await ctx.api(`/api/companion/${route}`, { method: 'POST', body: JSON.stringify(data) });
          if (result.accepted === false) throw new Error(result.reason || result.note || 'Le compagnon est arrêté.');
          if (route === 'verify') ctx.toast('Fichiers vérifiés, sans nouveau démarrage.', 'ok');
          else if (route === 'test') ctx.toast('Test envoyé au personnage.', 'ok');
          if (route !== 'verify') await new Promise(resolve => setTimeout(resolve, 450));
          if (current === 'companion') await renderSettings();
        } catch (e) { ctx.toast(e.message, 'error'); }
        finally { b.disabled = disabled; b.removeAttribute('aria-busy'); }
      });
      return b;
    };
    const image = h('img', 'companion-avatar'); image.src = '/api/companion/avatar'; image.alt = `Personnage de ${ctx.state.assistant}`; image.width = 80; image.height = 120;
    image.addEventListener('error', () => image.hidden = true);
    const rows = [row({ title: `${ctx.state.assistant} sur ton bureau`, desc: 'Son personnage apparaît au premier plan, sur un fond transparent.', right: s.available ? image : null }),
      row({ title: states[s.state] || 'Présente', desc: s.running ? s.paused ? 'Les mouvements sont en pause.' : s.visible ? 'Présente sur ce PC.' : 'Masquée sur ce PC.' : 'Aucun personnage n’est affiché.', tone: s.running ? 'ok' : '',
        right: control(s.running ? 'Arrêter' : 'Afficher sur mon bureau', 'control', { action: s.running ? 'quit' : 'start' }, s.running ? !s.local : !canStart) }),
      row({ title: 'Préparer le premier essai', desc: `Vérifie les fichiers sans afficher ${ctx.state.assistant}.`, right: control('Vérifier', 'verify', {}, !s.local || !s.available) })];
    if (s.running) rows.push(
      row({ title: 'Visibilité', desc: 'Le personnage continue sa session lorsqu’il est masqué.', right: control(s.visible ? 'Masquer' : 'Afficher', 'control', { action: s.visible ? 'hide' : 'show' }, !s.local) }),
      row({ title: 'Mouvements', desc: `Fais une pause sans fermer ${ctx.state.assistant}.`, right: control(s.paused ? 'Reprendre' : 'Mettre en pause', 'control', { action: s.paused ? 'resume' : 'pause' }, !s.local) }));
    const nodes = [group('Présence', rows)];
    const settings = s.settings || { height: 500, ambient: true, motion: 1 };
    const saveAppearance = async values => {
      const result = await ctx.api('/api/companion/configure', { method: 'POST', body: JSON.stringify(values) });
      Object.assign(settings, result.settings);
      ctx.toast(s.running ? 'Présence mise à jour.' : 'Réglage enregistré pour le prochain affichage.', 'ok');
      return result;
    };
    const sizing = h('div', 'companion-size');
    const size = h('input'); size.type = 'range'; size.min = '180'; size.max = '900'; size.step = '10'; size.value = settings.height;
    size.setAttribute('aria-label', `Taille de ${ctx.state.assistant} sur le bureau`); size.disabled = !s.local || !s.available;
    const amount = h('output', '', `${settings.height} px`); amount.setAttribute('aria-live', 'polite');
    size.addEventListener('input', () => { amount.textContent = `${size.value} px`; });
    size.addEventListener('change', async () => {
      const previous = settings.height; size.disabled = true; sizing.setAttribute('aria-busy', 'true');
      try { await saveAppearance({ height: Number(size.value) }); }
      catch (e) { size.value = previous; amount.textContent = `${previous} px`; ctx.toast(e.message, 'error'); }
      finally { size.disabled = !s.local || !s.available; sizing.removeAttribute('aria-busy'); }
    });
    sizing.append(size, amount);
    nodes.push(group('À ta façon', [
      row({ title: 'Taille sur le bureau', desc: 'De 180 à 900 pixels, mémorisée et appliquée directement. La taille s’adapte si ton écran est plus petit.', right: sizing }),
      row({ title: 'Sa manière de bouger', desc: 'Des réactions plus discrètes ou plus expressives.', right: select([['0.5', 'Calme'], ['1', 'Naturelle'], ['1.4', 'Expressive']], String(settings.motion), ctx.action(v => saveAppearance({ motion: Number(v) })), `Manière de bouger de ${ctx.state.assistant}`) }),
      row({ title: 'Se promener entre deux échanges', desc: 'Désactive pour qu’elle reste à sa place. Les gestes et les déplacements que tu demandes restent possibles.', right: toggle({ checked: settings.ambient, label: 'Promenades au repos', onChange: ctx.action(v => saveAppearance({ ambient: v })) }) }),
    ]));
    if (!s.local) nodes.push(h('p', 'hint', `Le démarrage et les commandes sont disponibles depuis le PC qui héberge ${ctx.state.assistant}.`));
    else if (!s.available) nodes.push(h('p', 'hint', 'Le compagnon n’est pas configuré sur cette installation.'));
    else if (!s.supported) nodes.push(h('p', 'hint', 'L’affichage du compagnon nécessite Windows.'));
    if (d.prefs) nodes.push(group(`Lien avec ${ctx.state.assistant}`, [row({ title: `Laisser ${ctx.state.assistant} piloter son personnage`, desc: 'Elle peut demander un geste, se déplacer et afficher une bulle en discussion. Le démarrage reste manuel.',
      right: toggle({ checked: s.model_control, label: `Laisser ${ctx.state.assistant} piloter son personnage`, onChange: async on => {
        const off = new Set(d.prefs.toolsOff); on ? off.delete('chat:desktop_companion') : off.add('chat:desktop_companion');
        d.prefs = await ctx.api('/api/prefs', { method: 'PATCH', body: JSON.stringify({ toolsOff: [...off] }) });
        ctx.state.prefs = { ...ctx.state.prefs, toolsOff: d.prefs.toolsOff };
        await renderSettings();
      } }) })]));
    const animations = [['idle', 'Au repos'], ['greeting', 'Te saluer'], ['listening', 'Écouter'], ['thinking', 'Réfléchir'], ['speaking', 'Parler'], ['presenting', 'Présenter'], ['agree', 'Acquiescer'], ['refuse', 'Dire non'], ['happy', 'Se réjouir'], ['farewell', 'Dire au revoir'], ['walking', 'Marcher']];
    let animation = 'greeting';
    const player = h('div', 'sactions');
    const play = h('button', 'btn-secondary', 'Jouer'); play.type = 'button'; play.disabled = !s.local || !s.running || s.paused;
    play.addEventListener('click', ctx.action(async () => {
      play.disabled = true;
      try { const r = await ctx.api('/api/companion/preview', { method: 'POST', body: JSON.stringify({ state: animation }) }); if (!r.accepted) throw new Error(r.reason || r.note || 'Le personnage est arrêté.'); }
      finally { play.disabled = !s.local || !s.running || s.paused; }
    }));
    player.append(select(animations, animation, v => { animation = v; }, 'Animation à essayer'), play);
    nodes.push(group('Essayer', [
      row({ title: 'Toutes ses animations', desc: 'Choisis un mouvement pour le voir sur ton bureau pendant trois secondes.', right: player }),
      row({ title: 'Un geste', desc: 'Un petit mouvement pour vérifier la réaction du personnage.', right: control('Tester le geste', 'test', { action: 'express', state: 'agree', duration_ms: 1000 }, !s.local || !s.running || s.paused) }),
      row({ title: 'Un déplacement', desc: `${ctx.state.assistant} rejoint doucement un autre endroit en bas de l’écran.`, right: control(`Déplacer ${ctx.state.assistant}`, 'test', { action: 'move_to', x: s.x > .5 ? 25 : 75, y: 100, duration_ms: 3000 }, !s.local || !s.running || s.paused) }),
      row({ title: 'Une bulle', desc: 'Quelques mots au-dessus du personnage.', right: control('Afficher une bulle', 'test', { action: 'bubble', text: 'Je suis là.', duration_ms: 3000 }, !s.local || !s.running) }),
    ]));
    nodes.push(h('p', 'hint', s.missing_clips?.length ? 'Les nouveaux visuels sont en préparation. Chaque état disposera de sa pose et la marche de sa séquence de pas.' : 'Chaque état a son propre visuel. La marche utilise une séquence de pas ; les autres poses sont accompagnées de mouvements doux. L’écoute, la réflexion et la parole suivent vos échanges automatiquement.'));
    nodes.push(h('p', 'hint', `Ctrl + glisser déplace ${ctx.state.assistant}. Ctrl Alt M la masque. Son menu près de l’horloge permet aussi de la fermer. Aucun démarrage automatique.`));
    return nodes;
  },
  // Général, as in every settings app: language, appearance, typing, conversations; what needs a look comes first.
  general(d) {
    const a = appearance();
    const choose = (label, options, parse = x => x) => (value, save) => select(options, String(value), v => save(parse(v)), label);
    const todo = attention(d);
    return [
      todo.length ? (() => { const g = group('À vérifier', todo.map(([t, x]) => row({ title: t, desc: x, tone: 'warn', onClick: () => open(t === 'Journal' ? 'journal' : t === 'Modèle' ? 'model' : 'advanced') }))); g.classList.add('warn'); return g; })() : null,
      group('Langue', [
        localRow('language', 'Langue', 'La langue est enregistrée sur cet appareil et s’applique immédiatement.', choose('Langue', LANGUAGES)),
        a.language !== 'fr' ? h('p', 'hint pad', 'Certaines pages avancées restent en français. La langue des messages et des réponses ne change pas.') : null,
      ]),
      group('Apparence', [drill('appearance', `${ACCENTS.find(([v]) => v === a.accent)?.[1] || 'Ambre'} · thème ${(THEMES.find(([v]) => v === a.theme)?.[1] || 'Sombre').toLowerCase()} · effet VHS ${a.screenEffect ? 'activé' : 'coupé'}`)]),
      group('Saisie', [
        localRow('sendKey', 'Envoyer avec', a.sendKey === 'ctrl' ? 'Ctrl+Entrée envoie le message ; Entrée passe à la ligne.' : 'Entrée envoie le message ; Maj+Entrée passe à la ligne.', choose('Touche d’envoi', SEND_KEYS)),
      ]),
      d.prefs ? group('Conversations', [
        prefRow(d, 'autoTitle', 'Titre automatique', 'Donne un titre à la conversation après le premier échange.', prefToggle('Titre automatique', d, 'autoTitle')),
        prefRow(d, 'queue', 'File d’attente', 'Garde tes prochains messages pendant une réponse. Ils partent ensuite, quand ce fil est ouvert.', prefToggle('File d’attente', d, 'queue')),
      ]) : null,
      h('p', 'hint', 'L’apparence et la saisie restent sur cet appareil : ton PC et ton téléphone peuvent avoir chacun les leurs.'),
    ];
  },
  // Apparence : tout ce qui se voit, réglé sur cet appareil (appearance.js), appliqué sans recharger.
  appearance() {
    const a = appearance(); const phone = matchMedia('(max-width: 720px)').matches;
    const choose = (label, options, parse = x => x) => (value, save) => select(options, String(value), v => save(parse(v)), label);
    const flag = label => (value, save) => toggle({ checked: value, label, onChange: save });
    const vhs = a.screenEffect;
    const reset = h('button', 'btn', 'Tout remettre par défaut'); reset.type = 'button';
    reset.disabled = APPEARANCE_PAGE_KEYS.every(k => a[k] === APPEARANCE_DEFAULTS[k]);
    reset.addEventListener('click', async () => {
      if (!await confirmDialog({ title: 'Remettre l’apparence par défaut ?', text: 'Thème, couleur, taille, effet VHS et animations reviennent à ceux d’origine sur cet appareil. La touche d’envoi et les autres réglages ne changent pas.', ok: 'Remettre par défaut' })) return;
      try { setAppearance(Object.fromEntries(APPEARANCE_PAGE_KEYS.map(k => [k, APPEARANCE_DEFAULTS[k]]))); } catch (e) { ctx.toast(e.message, 'error'); return; }
      await renderSettings(); ctx.toast('Apparence remise par défaut.', 'ok');
    });
    return [
      group('Couleurs et texte', [
        localRow('theme', 'Thème', a.theme === 'system' ? `Suit Windows : ${shownTheme(a) === 'light' ? 'clair' : 'sombre'} en ce moment.` : 'Sombre : l’atelier de nuit, l’identité d’OPPY. Clair : papier et encre, pour le jour.', choose('Thème', THEMES)),
        localRow('accent', 'Couleur d’accent', 'La couleur des boutons principaux, du mode actif, des noms de l’assistant et de ce qui t’attend. L’ambre est celle d’OPPY.', choose('Couleur d’accent', ACCENTS)),
        localRow('textSize', 'Taille du texte', phone ? 'Sur téléphone, OPPY suit la taille de texte du système. Ce réglage vaut pour les écrans plus larges.' : 'Agrandit ou réduit toute l’interface sur cet appareil, comme le zoom d’un navigateur.', choose('Taille du texte', TEXT_SIZES, Number)),
        localRow('threadWidth', 'Largeur des conversations', 'La largeur du fil et de la saisie au centre de l’écran. Large : plus de code visible d’un coup sur un grand écran.', choose('Largeur des conversations', WIDTHS)),
      ]),
      group('Effet VHS', [
        localRow('screenEffect', 'Effet VHS du fond', vhs ? 'Le vieux moniteur par-dessus l’écran : lignes de balayage, coins assombris et une bande claire qui descend. Désactive-le pour un fond net.' : 'Coupé : le fond est net. Réactive-le pour retrouver le vieux moniteur.', flag('Effet VHS du fond')),
        vhs ? localRow('scanlines', 'Lignes de balayage', 'Une fine ligne sombre tous les 3 pixels.', flag('Lignes de balayage')) : null,
        vhs ? localRow('vignette', 'Coins assombris', 'Les bords de l’écran un peu plus sombres, comme un tube cathodique.', flag('Coins assombris')) : null,
        vhs ? localRow('screenRoll', 'Bande qui descend', 'Une bande à peine plus claire qui traverse l’écran toutes les 11 secondes. Elle s’arrête quand les animations sont réduites.', flag('Bande qui descend')) : null,
        vhs ? localRow('screenStrength', 'Intensité de l’effet', 'Légère : à peine visible. Forte : un vrai écran des années 80.', choose('Intensité de l’effet', STRENGTHS)) : null,
      ]),
      group('Animations', [
        localRow('reduceMotion', 'Réduire les animations', 'Coupe les fondus et les déplacements. Ils sont déjà réduits quand Windows le demande.', flag('Réduire les animations')),
        localRow('boot', 'Amorçage à l’ouverture', 'Les quatre lignes « interface, modèle, sessions, permissions » au premier chargement d’un onglet.', flag('Amorçage à l’ouverture')),
        localRow('homeTyping', 'Accueil animé du mode Travailler', 'Le terminal qui se tape tout seul et les carrés de l’année qui s’allument. Coupé : tout s’affiche d’un coup.', flag('Accueil animé du mode Travailler')),
      ]),
      group('Interface', [
        localRow('statusbar', 'Barre d’état', 'La ligne du bas façon tmux : ce qui t’attend, le mode, les touches utiles, le modèle et l’heure.', flag('Barre d’état')),
      ]),
      h('div', 'sactions', reset),
      h('p', 'hint', 'Ces réglages restent sur cet appareil : ton PC et ton téléphone peuvent avoir chacun les leurs.'),
    ];
  },
  // Agent de code (Cursor « Agents », Claude Code) : how the work sessions behave, then their extensions.
  agent(d) {
    if (!d.prefs) return [emptyState('Préférences indisponibles', 'Le serveur ne répond pas. Réessaie dans un instant.')];
    const c = d.context; const hooks = (d.hooks || []).length;
    return [
      group('Sessions de travail', [
        prefRow(d, 'permission', 'Mode de permission par défaut', 'Pour les nouvelles sessions de travail. Chaque session peut en changer avec Maj+Tab.', prefSelect('Mode de permission par défaut', PERMISSION_MODES)),
        prefRow(d, 'parallel', 'Travaux en parallèle', 'Combien de sessions peuvent travailler en même temps. Le modèle local est partagé : plus, c’est plus lent.', prefSelect('Travaux en parallèle', [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], Number)),
        prefRow(d, 'workSteps', 'Étapes par message', 'Combien d’actions le modèle peut enchaîner pour un seul message, en Discuter comme en Travailler. 0 : sans limite (par défaut), Échap l’arrête quand tu veux. Avec une limite, dis « continue » pour qu’il reprenne.', prefNumber('Étapes par message', 0, 500, 10, 'étapes')),
        prefRow(d, 'autoCompact', 'Résumé automatique', 'À partir de ce pourcentage de contexte, résume les anciens échanges. L’historique complet reste conservé.', prefNumber('Seuil de résumé automatique', 50, 95, 1, '%')),
      ]),
      group('Extensions', [
        drill('skills', `${c.skills.length} skills · ${c.commands.length} commandes · ${c.instructions.length} fichier${c.instructions.length > 1 ? 's' : ''} d’instructions`),
        drill('hooks', hooks ? `${hooks} commande${hooks > 1 ? 's' : ''} automatique${hooks > 1 ? 's' : ''}` : 'Aucun hook configuré'),
      ]),
      h('p', 'hint', 'Ce qui est autorisé sans demander se règle dans Confidentialité et sécurité.'),
    ];
  },
  // Outils et connecteurs (Claude « Connecteurs », ChatGPT « Applications ») : the tools per mode, then the MCP servers.
  connectors(d) {
    return [
      group('Outils par mode', [
        drill('mia-tools', `Ce que ${ctx.state.assistant} peut faire quand vous discutez.`, onCount(d.caps?.chat) ? `${onCount(d.caps.chat)} actifs` : ''),
        drill('code-tools', `Ce que ${ctx.state.assistant} peut faire sur tes projets.`, onCount(d.caps?.work) ? `${onCount(d.caps.work)} actifs` : ''),
      ]),
      ...SECTION_VIEWS.tools(d),
      group('Configurer les outils', [
        drill('mcp-servers', 'Ajouter, modifier ou importer un serveur MCP.'),
        drill('tool-definitions', 'Activer les outils intégrés, modifier leurs descriptions et consulter leurs paramètres.'),
      ]),
    ];
  },
  // Avancé (LM Studio « Développeur », Windows « Système › Dépannage ») : the services and the error log.
  advanced(d) {
    const errors = d.journal.filter(e => e.type === 'error').length;
    return [...SECTION_VIEWS.services(d), group('Dépannage', [drill('journal', d.journal.length ? `${d.journal.length} évènement${d.journal.length > 1 ? 's' : ''} récent${d.journal.length > 1 ? 's' : ''}, dont ${errors} erreur${errors > 1 ? 's' : ''}` : 'Rien à signaler')])];
  },
  notifications(d) {
    if (!d.prefs) return [emptyState('Préférences indisponibles', 'Le serveur ne répond pas. Réessaie dans un instant.')];
    const supported = typeof globalThis.Notification === 'function';
    const perm = supported ? Notification.permission : 'unsupported';
    const PERM = {
      granted: ['ok', 'Autorisées', 'Ce navigateur peut afficher les notifications d’OPPY.'],
      denied: ['error', 'Bloquées', 'Le navigateur les refuse. Pour les rétablir : clique sur le cadenas à gauche de l’adresse, puis autorise les notifications.'],
      default: ['warn', 'À autoriser', 'Le navigateur demandera ton accord une seule fois.'],
      unsupported: ['', 'Indisponibles', 'Ce navigateur, ou une adresse non sécurisée, ne permet pas les notifications.'],
    };
    const [tone, word, why] = PERM[perm] || PERM.unsupported;
    let right = word;
    if (perm === 'default') {
      right = h('button', 'btn-secondary', 'Autoriser'); right.type = 'button';
      right.addEventListener('click', ctx.action(async () => { await Notification.requestPermission(); await renderSettings(); }));
    }
    const test = h('button', 'btn-secondary', 'Essayer'); test.type = 'button'; test.disabled = perm !== 'granted' || !d.prefs.notify;
    test.addEventListener('click', ctx.action(async () => {
      const sent = await notifier.notify('OPPY', `Voilà à quoi ressemble une notification de ${ctx.state.assistant}.`, { tag: `essai-${Date.now()}`, force: true });
      ctx.toast(sent ? 'Notification envoyée.' : 'Le navigateur n’a pas affiché la notification.', sent ? 'ok' : 'error');
    }));
    const notifyToggle = (value, commit) => { const t = toggle({ checked: value, label: 'Notifications', onChange: async v => {
      await commit(v, () => { t.querySelector('input').checked = !v; });
      if (d.prefs.notify !== v) return;  // refused: the row shows why
      if (v && supported && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
      if (current === 'notifications') { await renderSettings(); savedOn('Notifications'); }
    } }); return t; };
    return [
      group('Quand prévenir', [
        prefRow(d, 'notify', 'Notifications', `Quand un travail se termine, attend ton accord ou te pose une question, et quand ${ctx.state.assistant} t’écrit. Seulement si la fenêtre est en arrière-plan.`, notifyToggle),
        prefRow(d, 'sound', 'Son', 'Un court signal sonore avec chaque notification.', prefToggle('Son', d, 'sound')),
      ]),
      group('Navigateur', [
        row({ title: 'Autorisation du navigateur', desc: why, tone, right }),
        row({ title: 'Essayer une notification', desc: test.disabled ? 'Active les notifications et autorise-les pour envoyer un exemple.' : 'Envoie un exemple tout de suite, même fenêtre au premier plan.', right: test }),
      ]),
    ];
  },
  about(d) {
    const st = d.settings; const s = d.status; if (!st) return [];
    const copy = h('button', 'btn-secondary', 'Copier'); copy.type = 'button';
    copy.addEventListener('click', ctx.action(async () => {
      const mcp = (s?.mcp || []).map(m => `${m.label} ${m.state}`).join(', ') || 'aucun';
      const lines = [`OPPY ${st.version}`, `Profil : ${String(st.config).split(/[\\/]/).pop()}`, `Modèle : ${s?.selectedModel || 'aucun'} (routeur ${s?.router.ok ? 'répond' : 'ne répond pas'})`,
        `Cartes graphiques : ${d.gpu.map(g => `${g.name} ${fmtGo(g.usedMb)}/${fmtGo(g.totalMb)} Go`).join(' · ') || 'aucune'}`, `Outils externes : ${mcp}`,
        `Voix : ${s?.voice?.configured ? (s.voice.ok ? 'répond' : 'ne répond pas') : 'non configurée'}`, `Réglages modifiés : ${changedSettings(d.prefs || undefined).map(m => `${m.title} = ${m.value}`).join(' · ') || 'aucun'}`,
        `Navigateur : ${navigator.userAgent}`, `Écran : ${innerWidth}×${innerHeight}, densité ${devicePixelRatio}`];
      await navigator.clipboard.writeText(lines.join('\n'));
      ctx.toast('Informations copiées.', 'ok');
    }));
    return [
      group('OPPY', [
        row({ title: 'Version', desc: 'Application libre, historique local et connexion au service de ton choix.', right: `OPPY ${st.version}` }),
        row({ title: 'Profil de configuration', desc: st.config, mono: false }),
        row({ title: 'Adresse', desc: 'Seul ce PC y accède, sauf les noms privés déclarés (Appareils).', right: `127.0.0.1:${st.port}` }),
      ]),
      group('Signaler un problème', [
        row({ title: 'Copier les informations', desc: 'Version, profil, modèle, état des services et réglages modifiés, à coller dans un signalement. Aucun message ni contenu de conversation.', right: copy }),
      ]),
    ];
  },
  hooks(d) {
    const list = d.hooks || [];
    const files = group('Formats des autres outils', [
      prefRow(d, 'userToolFiles', 'Fichiers personnels des autres outils', 'Lit aussi ~/.claude, ~/.codex, ~/.gemini, ~/.config/opencode et ~/.cursor : instructions, skills, commandes, agents, réglages et serveurs MCP. Ils ont été écrits pour un autre outil.', prefToggle('Fichiers personnels des autres outils', d, 'userToolFiles')),
    ]);
    const trustRows = (d.trusts || []).map(p => {
      const button = h('button', p.trusted ? 'btn-ghost' : 'btn-primary', p.trusted ? 'Retirer' : 'Approuver'); button.type = 'button';
      button.addEventListener('click', async () => {
        if (!p.trusted && !await confirmDialog({ title: `Approuver ${p.folder.split(/[\\/]/).pop()} ?`, text: `Ces réglages pourront lancer des commandes sans te demander : ${trustSummary(p)}. Approuve seulement un projet que tu connais.`, ok: 'Approuver' })) return;
        try {
          await ctx.api('/api/projects/trust', { method: p.trusted ? 'DELETE' : 'POST', body: JSON.stringify({ folder: p.folder, fingerprint: p.fingerprint }) });
          ctx.toast(p.trusted ? 'Approbation retirée.' : 'Projet approuvé.'); await renderSettings();
        } catch (e) { ctx.toast(e.message, 'error'); }
      });
      return row({ title: p.folder, mono: true, tone: p.trusted ? 'ok' : 'warn', desc: `${p.trusted ? 'Approuvé' : 'En attente'} · ${p.files.join(', ')} · ${trustSummary(p)}`, right: button });
    });
    const trust = trustRows.length ? group('Projets à approuver', trustRows) : null;
    const nodes = Object.keys(EVENT_INFO).map(ev => {
      const items = list.filter(x => x.event === ev); if (!items.length) return null;
      return group(`${EVENT_INFO[ev][0]} · ${items.length}`, items.map(x => row({ title: x.command, mono: true, tone: x.trusted === false ? 'warn' : '',
        desc: [ev.endsWith('ToolUse') ? (x.match === '*' ? 'Tous les outils' : `Outils : ${x.match}`) : EVENT_INFO[ev][1],
          x.source ? `${SCOPE_LABEL[x.scope] || x.scope} · ${x.source}` : 'profil', x.trusted === false ? 'en attente d’approbation' : ''].filter(Boolean).join(' · ') })));
    });
    const hint = h('p', 'hint', 'OPPY lit les hooks au format de Claude Code (« hooks » de .claude/settings.json : matcher, type command, timeout), de Gemini CLI (.gemini/settings.json) et de Cursor (.cursor/hooks.json), ainsi que ceux du profil. ' +
      'La commande reçoit l’événement en JSON sur son entrée (tool_name, tool_input, prompt…). Code 2 : bloque, avec son message d’erreur. Code 0 : sa sortie peut être une réponse JSON (decision, permissionDecision, additionalContext). ' +
      'Les hooks, autorisations et serveurs d’un projet ne s’appliquent qu’après ton approbation ; ses interdictions s’appliquent tout de suite.');
    if (!list.length) return [files, trust, emptyState(trust ? 'Aucun autre hook' : 'Aucun hook configuré', 'Un hook lance ta commande avant ou après un outil, à l’envoi d’un message, en fin de tour ou au début d’une conversation.'), hint].filter(Boolean);
    return [files, trust, ...nodes, hint].filter(Boolean);
  },
  shortcuts() {
    const list = withSendKey(SHORTCUTS, appearance().sendKey); const groups = [...new Set(list.map(s => s.group))];
    const wrap = h('div', 'skeys');
    for (const g of groups) wrap.append(group(g, list.filter(s => s.group === g).map(s => row({ title: s.label, right: keyCaps(s.keys) }))));
    return [wrap, h('p', 'hint', 'La touche d’envoi se choisit dans Général › Saisie.')];
  },

  model(d) {
    const s = d.status; const models = (s?.models || []).filter(m => !parseModel(m.id).direct);
    if (!d.prefs) return [emptyState('Réglages du modèle indisponibles', 'Ce serveur ne propose pas encore les préférences.')];
    // The model id is built from three choices: the model, its version (quantisation) and the context size.
    const chosen = d.prefs.model; const now = parseModel(chosen || s?.selectedModel || '');
    const parsed = models.map(m => parseModel(m.id));
    const bases = [...new Map(parsed.map(p => [p.base, p])).values()].sort((a, b) => a.baseLabel.localeCompare(b.baseLabel));
    const base = now.base && bases.some(b => b.base === now.base) ? now.base : bases[0]?.base;
    const families = [...new Map(parsed.filter(p => p.base === base).map(p => [p.family, p])).values()].sort((a, b) => a.order - b.order);
    const sizes = fam => parsed.filter(p => p.family === fam && p.ctx).sort((a, b) => a.tokens - b.tokens);
    const compose = (fam, ctxSize) => { const list = sizes(fam); const pick = list.find(p => p.ctx === ctxSize) || list.find(p => p.ctx === '64k') || list[0]; return pick?.id || models.find(m => parseModel(m.id).family === fam)?.id || ''; };
    // Another model keeps the same version and context when it has them, else its first version at 64k.
    const composeBase = b => { const fams = [...new Map(parsed.filter(p => p.base === b).map(p => [p.family, p])).values()].sort((x, y) => x.order - y.order);
      const same = fams.find(p => p.label === now.label); return compose((same || fams[0])?.family, now.ctx); };
    const baseRow = bases.length > 1 ? prefRow(d, 'model', 'Modèle', 'Le modèle lui-même, tel que le serveur le nomme. « Automatique » garde le modèle déjà chargé.',
      (value, commit) => select([['', 'Automatique'], ...bases.map(b => [b.base, b.baseLabel])], chosen ? now.base : '',
        b => commit(b ? composeBase(b) : ''), 'Modèle')) : null;
    const familyRow = prefRow(d, 'model', 'Version', 'Q3 léger : le plus rapide. IQ3 compact : plus petit en mémoire. Q4 : le plus précis, plus lourd. IQ2 + MTP : le plus petit, avec prédiction de plusieurs jetons. « Automatique » garde le modèle déjà chargé.',
      (value, commit) => select([['', 'Automatique'], ...families.map(f => [f.family, f.label])], chosen ? now.family : '',
        fam => commit(fam ? compose(fam, now.ctx) : ''), 'Version du modèle'), { track: !baseRow });
    const ctxList = chosen ? sizes(now.family) : [];
    const contextRow = prefRow(d, 'model', 'Contexte', chosen ? 'Ce que le modèle peut relire d’une conversation. Plus grand : plus de mémoire vive et de carte graphique, plus lent.' : 'Choisis d’abord un modèle : en automatique, le contexte est celui du modèle chargé.',
      (value, commit) => ctxList.length ? select(ctxList.map(p => [p.ctx, `${p.ctx} · ${p.tokens.toLocaleString('fr-FR')} tokens`]), now.ctx, c => commit(compose(now.family, c)), 'Contexte') : h('span', 'srow-value', now.ctx || '—'), { track: false });
    // D'où vient le modèle : un serveur de ce PC ou un service en ligne, changé par l'aide au démarrage (setup.js).
    const where = s?.router?.url || '';
    const remoteModel = /^https:\/\//i.test(where);
    // A remote catalogue contains arbitrary model IDs, not the local router's quantisations.
    const remoteOptions = [...new Set([...(chosen ? [chosen] : []), ...(s?.models || []).map(m => m.id)])];
    const remoteRow = prefRow(d, 'model', 'Modèle', 'Choisis un modèle proposé par le service. « Automatique » utilise le modèle par défaut de la connexion.',
      (value, commit) => select([['', 'Automatique'], ...remoteOptions.map(id => [id, id])], chosen || '', commit, 'Modèle'));
    const offered = (s?.models || []).length;
    const place = /^https:/.test(where) ? `En ligne, ${where.replace(/^https:\/\//, '')}` : `Sur ce PC, ${where.replace(/^http:\/\//, '')}`;
    const connection = group('Connexion', [row({ title: 'Connexion au modèle',
      desc: s?.router?.ok ? `${place} · ${offered} modèle${offered > 1 ? 's' : ''}. Changer : un autre serveur, un service avec une clé ou un compte OpenRouter.` : `${place} · ne répond pas. Démarre le serveur, ou choisis une autre connexion.`,
      tone: s?.router?.ok ? 'ok' : 'error', onClick: () => ctx.openSetup?.() })]);
    return [
      connection,
      group('Services', [drill('connections', 'Enregistrer plusieurs connexions : modèles locaux, OpenAI, Anthropic, Gemini et autres services.')]),
      group('Modèle', [ ...(remoteModel ? [remoteRow] : [baseRow, familyRow, contextRow]),
        prefRow(d, 'think', 'Réflexion', 'Le modèle réfléchit avant de répondre, en discussion comme pour le code. Souvent plus juste, plus lent.', prefToggle('Réflexion', d, 'think')),
        prefRow(d, 'thinkTokens', 'Limite de la réflexion', 'Combien de tokens le modèle peut réfléchir avant de devoir agir. La réponse et les appels d’outils ne sont pas comptés. 0 : automatique.', prefNumber('Limite de la réflexion', 0, 32768, 512, 'tokens')),
        remoteModel ? row({ title: 'Utilisé maintenant', desc: 'Le service charge le modèle lors de la prochaine demande.', right: s?.selectedModel || 'Aucun modèle choisi' }) : usedRow(s, chosen),
      ]),
      !remoteModel ? group('Cartes graphiques', d.gpu.length ? d.gpu.map(g => row({ title: g.name, desc: `${g.temperature} °C · ${g.utilization} % d’activité`, right: (() => { const w = h('div', 'sgauge'); const mem = h('span', 'srow-value', `${fmtGo(g.usedMb)} / ${fmtGo(g.totalMb)} Go`); mem.title = mem.textContent; w.append(gpuBar(g), mem); return w; })() }))
        : [row({ title: 'Aucune carte détectée', desc: 'nvidia-smi ne répond pas sur cette machine.' })]) : null,
      (s?.models || []).length ? fold(remoteModel ? 'Modèles du service' : 'Tous les modèles du routeur', s.models.length, s.models.map(m => row({ title: modelName(m.id), desc: m.id, tone: m.loaded ? 'ok' : '', right: m.loaded ? 'Chargé' : '' }))) : null,
    ];
  },
  automations(d) { return automationsView(d); },
  challenges(d) { return challengesView(d); },
  'mia-tools'(d) { return capabilities(d, 'chat'); },
  'code-tools'(d) { return capabilities(d, 'work'); },
  mia(d) {
    const { state, $ } = ctx; const s = d.status; const life = $('#include-life');
    // Son nom se change ici directement, sans ouvrir le prompt système (et depuis sa page de vie).
    const nameForm = h('form', 'sadd sname'); const nameInput = h('input'); nameInput.value = state.assistant; nameInput.maxLength = 60; nameInput.required = true;
    nameInput.setAttribute('aria-label', 'Son nom'); nameInput.autocomplete = 'off'; nameInput.spellcheck = false;
    const nameSave = h('button', 'btn-secondary', 'Renommer'); nameSave.type = 'submit'; nameForm.append(nameInput, nameSave);
    nameForm.addEventListener('submit', ctx.action(async e => {
      e.preventDefault(); const wanted = nameInput.value.trim();
      if (!wanted || wanted === state.assistant) return;
      const r = await ctx.api('/api/customization/assistant', { method: 'PATCH', body: JSON.stringify({ name: wanted }) });
      state.assistant = r.assistant?.name || wanted; await ctx.refreshStatus?.(); ctx.toast(`Elle s’appelle maintenant ${state.assistant}.`, 'ok'); await renderSettings();
    }));
    return [group(`Qui est ${state.assistant}`, [
      row({ title: 'Nom', desc: 'Le nom de son personnage, partout dans OPPY.', right: nameForm }),
      drill('system-prompt', 'Modifier le nom, le prompt système et les instructions de discussion ou de travail.'),
      row({ title: 'Personnalité', desc: s?.persona ? 'Profil relu au début de chaque réponse, jamais modifié.' : 'Aucun profil configuré : personnalité neutre intégrée.', tone: s?.persona ? 'ok' : '', right: s?.persona ? 'Actif' : 'Neutre' }),
      !$('#life-row').hidden ? row({ title: 'Sa vie', desc: 'Joint son instantané de vie à chaque réponse.', right: toggle({ checked: life.checked, label: 'Inclure sa vie', onChange: v => { life.checked = v; } }) }) : null,
      s?.memory ? drill('memory', 'Les faits pratiques partagés : les chercher et les lire. Base ouverte en lecture seule, aucune note ajoutée.', 'Lecture seule')
        : row({ title: 'Mémoire commune', desc: 'Non configurée (facultative).' }),
      row({ title: 'Recherche web', desc: s?.search ? 'SearXNG local. La lecture de pages refuse les adresses locales et privées.' : 'Non configurée : seule la lecture d’une adresse donnée reste possible.', tone: s?.search ? 'ok' : '', right: s?.search ? 'Disponible' : '' }),
      s?.anima?.configured ? row({ title: 'Présence', desc: 'Sonde de disponibilité uniquement, aucun réglage modifié.', tone: s.anima.ok ? 'ok' : 'error', right: s.anima.ok ? 'Répond' : 'Ne répond pas' }) : null,
    ]), group('En dehors d’OPPY', [
      drill('companion', 'Son personnage sur ton bureau, à afficher quand tu veux.'),
      drill('work', 'La regarder travailler seule : missions, fichiers, écran.', (d.settings?.workPages || []).length ? `${d.settings.workPages.length} page${d.settings.workPages.length > 1 ? 's' : ''}` : ''),
    ])];
  },
  skills(d) {
    const c = d.context;
    return [
      h('p', 'hint top', c.folder ? `Pour le dossier ${c.folder}, plus tes fichiers personnels.` : 'Sans projet ouvert : seuls tes fichiers personnels comptent.'),
      fold('Instructions', c.instructions.length, c.instructions.length ? c.instructions.map(i => row({ title: i.source, right: `${i.chars.toLocaleString('fr-FR')} car.` })) : [row({ title: 'Aucun AGENTS.md ni CLAUDE.md trouvé' })]),
      fold('Skills', c.skills.length, c.skills.length ? c.skills.map(k => row({ title: k.name, desc: k.description })) : [row({ title: 'Aucun skill', desc: 'Ajoute « skillDirs » au profil, ou un dossier .claude/skills dans un projet.' })], { open: true }),
      fold('Commandes', c.commands.length, c.commands.length ? c.commands.map(k => row({ title: '/' + k.name, desc: k.description })) : [row({ title: 'Aucune commande', desc: 'Un fichier .claude/commands/nom.md devient /nom. /compact est toujours là.' })]),
      c.jobs.length ? fold('Processus en arrière-plan', c.jobs.length, c.jobs.map(j => row({ title: `${j.id} · ${j.command}`, tone: j.running ? 'ok' : '', right: j.running ? 'En cours' : 'Terminé' }))) : null,
    ];
  },
  voice(d) {
    const v = d.status?.voice;
    if (!v?.configured) return [group('', [row({ title: 'Aucun service de voix', desc: 'Ajoute « voice.url » au profil (API compatible OpenAI : transcriptions et speech).' })])];
    const test = h('button', 'btn-secondary', 'Écouter'); test.type = 'button';
    test.addEventListener('click', ctx.action(() => speak('Bonjour, je suis là. Voilà à quoi ressemble ma voix.')));
    return [
      group('Micro', [row({ title: 'Dictée', desc: 'Le bouton micro dans la saisie enregistre, transcrit en local et écrit le texte dans ton message.', tone: v.ok ? 'ok' : 'error', right: v.ok ? 'Prête' : 'Ne répond pas' })]),
      group('Lecture à voix haute', [
        row({ title: 'Voix', desc: 'Utilisée par le bouton « Écouter » sous chaque réponse.', right: d.voices.length ? select(d.voices.map(x => [x.id, x.name]), voiceChoice() || v.voice, setVoiceChoice, 'Voix') : v.voice }),
        row({ title: 'Lire les réponses automatiquement', desc: 'Chaque réponse terminée est lue à voix haute.', right: toggle({ checked: autoRead(), label: 'Lecture automatique', onChange: setAutoRead }) }),
        row({ title: 'Essayer', desc: 'Une phrase d’exemple avec la voix choisie.', right: test }),
      ]),
      ...callLinesView(d),
    ];
  },
  tools(d) {
    const { api, state, toast, action, refreshStatus } = ctx; const list = d.status?.mcp || [];
    if (!list.length) return [group('Serveurs MCP', [row({ title: 'Aucun serveur MCP', desc: 'Ajoute des serveurs dans « mcpServers » du profil.' })])];
    const STATE = { ready: ['ok', 'Prêt'], starting: ['warn', 'Démarrage'], idle: ['', 'En attente'], error: ['error', 'En panne'], off: ['', 'Coupé'], closed: ['', 'Arrêté'] };
    return [group('Serveurs MCP', list.map(m => {
      const [tone, label] = STATE[m.state] || ['', m.state];
      const facts = [m.state === 'ready' ? `${m.tools} outil${m.tools > 1 ? 's' : ''}` : label, m.approval ? 'accord à chaque appel' : 'sans accord', m.modes.length === 2 ? 'discussion et travail' : m.modes[0] === 'work' ? 'travail' : 'discussion'].join(' · ');
      return row({ title: m.label, desc: m.error || facts, tone, right: toggle({ checked: m.state !== 'off', label: `Activer ${m.label}`, onChange: async v => {
        state.status.mcp = await api(`/api/mcp/${encodeURIComponent(m.name)}`, { method: 'POST', body: JSON.stringify({ enabled: v }) });
        renderSettings(); setTimeout(() => refreshStatus().catch(() => {}), 2500);
      } }) });
    }))];
  },
  users(d) {
    const { api, action, toast } = ctx;
    const refresh = () => renderSettings();
    const rows = d.users.map(u => {
      const right = h('div', 'sactions');
      right.append(select(Object.entries(LEVELS), u.level, action(async v => { await api(`/api/users/${u.id}`, { method: 'PATCH', body: JSON.stringify({ level: v }) }); refresh(); }), `Niveau de ${u.name}`));
      const del = h('button', 'icon-btn'); del.type = 'button'; del.setAttribute('aria-label', `Retirer ${u.name}`); del.append(icon('trash'));
      del.addEventListener('click', action(async () => {
        if (!await confirmDialog({ title: `Retirer ${u.name} ?`, text: 'Son profil disparaît de ce PC. Ses conversations restent dans l’historique.', ok: 'Retirer', danger: true })) return;
        await api(`/api/users/${u.id}`, { method: 'DELETE' }); refresh();
      }));
      right.append(del);
      const r = row({ title: u.name, desc: LEVELS[u.level], right });
      const av = h('span', 'savatar', u.name.slice(0, 2).toUpperCase()); r.prepend(av); return r;
    });
    const form = h('form', 'sadd'); const name = h('input'); name.placeholder = 'Prénom'; name.maxLength = 40; name.setAttribute('aria-label', 'Nom du nouvel utilisateur');
    const none = !d.users.length;
    const level = select(Object.entries(LEVELS).filter(([k]) => none || k !== 'owner'), none ? 'owner' : 'chat', () => {}, 'Niveau du nouvel utilisateur');
    const add = h('button', 'btn-secondary', 'Ajouter'); add.type = 'submit';
    form.append(name, level, add);
    const error = h('p', 'sform-err'); error.hidden = true; error.setAttribute('role', 'alert');
    form.addEventListener('submit', async e => {
      e.preventDefault(); error.hidden = true;
      if (!name.value.trim()) { error.textContent = 'Écris un prénom pour créer le profil.'; error.hidden = false; name.focus(); return; }
      add.disabled = true; add.textContent = 'Ajout…';
      try {
        await api('/api/users', { method: 'POST', body: JSON.stringify({ name: name.value, level: level.querySelector('select').value }) });
        name.value = ''; typed.delete('users|Nom du nouvel utilisateur'); await refresh();
      } catch (e) { error.textContent = e.message; error.hidden = false; }
      finally { add.disabled = false; add.textContent = 'Ajouter'; }
    });
    return [h('p', 'settings-explanation', 'Ces profils servent à nommer les personnes sur ce PC. Les niveaux affichés ne limitent pas encore les accès : toute personne qui atteint OPPY dispose des mêmes fonctions.'), group('Profils', rows.length ? rows : [row({ title: 'Aucun profil', desc: 'Ajoute le premier : il sera le propriétaire.' })]), form, error,
      h('p', 'hint', 'Le niveau décidera de ce que chaque profil pourra faire quand OPPY sera ouvert à d’autres appareils. Aujourd’hui, tout se passe sur ce PC : les niveaux ne bloquent encore rien.')];
  },
  permissions(d) {
    const st = d.settings; const out = [];
    if (st) out.push(group('Accès à OPPY', [
      drill('devices', st.remoteHosts.length || st.remoteFile ? 'Ton téléphone ou un autre appareil peut ouvrir OPPY.' : 'Seul ce PC ouvre OPPY.', st.remoteHosts.length || st.remoteFile ? 'Ouvert' : 'Fermé'),
      drill('users', d.users.length ? d.users.map(u => u.name).join(', ') : 'Aucun profil', String(d.users.length)),
    ]));
    if (d.prefs) {
      const lists = h('div', 'slists');
      lists.append(
        listEditor(d, 'allow', { title: 'Toujours autorisées', hint: 'Ces commandes partent sans demander. Ajoute-en avec « Toujours » ou ici.', placeholder: 'npm test *', example: 'git status *', tone: 'ok' }),
        listEditor(d, 'deny', { title: 'Toujours refusées', hint: 'Refusées dans tous les modes, même en automatique.', placeholder: 'git push *', example: 'npm publish *', tone: 'error' }));
      out.push(lists, commandTester(d));
    } else out.push(emptyState('Règles indisponibles', 'Ce serveur ne propose pas encore les règles de commandes.'));
    const defaults = d.perm?.defaultDeny || FALLBACK_DENY;
    out.push(fold('Commandes interdites d’office', defaults.length, [...defaults.map(p => row({ title: p, mono: true, tone: 'error' })), h('p', 'hint pad', 'Ces motifs sont refusés quoi qu’il arrive. Le signe * remplace n’importe quelle suite de caractères.')]));
    if (st) out.push(fold('Ce qu’OPPY peut faire', 4, [
      row({ title: 'Commandes', desc: 'Selon le mode : accord demandé, plan en lecture seule ou automatique.', right: 'Voir Agent de code' }),
      row({ title: 'Modifications de fichiers', desc: 'Chaque modification garde l’ancienne version et s’annule d’un clic.', right: 'Réversible' }),
      row({ title: 'Pages web', desc: 'Les adresses locales et privées sont refusées, même après résolution DNS.', right: 'Publiques seulement' }),
      row({ title: 'Dossiers fermés', desc: st.privateFolders.length ? st.privateFolders.join(' · ') : 'Aucun dossier fermé dans le profil.', right: String(st.privateFolders.length) }),
    ]));
    return out;
  },
  devices(d) {
    const st = d.settings; if (!st) return [];
    return [group('Accès depuis un autre appareil', [
      row({ title: 'Adresse locale', desc: 'OPPY n’écoute que sur ce PC.', right: `127.0.0.1:${st.port}` }),
      row({ title: 'Noms privés autorisés', desc: st.remoteHosts.length ? st.remoteHosts.join(', ') : st.remoteFile ? 'Lus depuis le fichier d’accès distant (remote.file).' : 'Aucun : téléphone fermé.', tone: st.remoteHosts.length || st.remoteFile ? 'ok' : '', right: st.remoteHosts.length || st.remoteFile ? 'Ouvert' : 'Fermé' }),
    ]), h('p', 'hint', 'Pour l’ouvrir sur un téléphone : relayer le port en HTTPS dans un réseau privé (Tailscale) et déclarer le nom *.ts.net dans « remote.hosts ». Seuls les noms *.ts.net en HTTPS sont acceptés.')];
  },
  services(d) {
    const s = d.status; if (!s) return [];
    const rows = [row({ title: 'Serveur du modèle', desc: s.router.url, tone: s.router.ok ? 'ok' : 'error', right: s.router.ok ? 'Répond' : 'Ne répond pas' })];
    if (s.anima?.configured) rows.push(row({ title: 'Présence', desc: s.anima.url, tone: s.anima.ok ? 'ok' : 'error', right: s.anima.ok ? 'Répond' : 'Ne répond pas' }));
    rows.push(row({ title: 'Mémoire pratique', tone: s.memory ? 'ok' : '', right: s.memory ? 'Ouverte' : 'Non configurée' }), row({ title: 'Recherche web', tone: s.search ? 'ok' : '', right: s.search ? 'Configurée' : 'Non configurée' }));
    if (s.voice?.configured) rows.push(row({ title: 'Oreille et voix', tone: s.voice.ok ? 'ok' : 'error', right: s.voice.ok ? 'Répond' : 'Ne répond pas' }));
    for (const m of s.mcp || []) rows.push(row({ title: m.label, tone: m.state === 'ready' ? 'ok' : m.state === 'error' ? 'error' : '', right: m.state === 'ready' ? 'Prêt' : m.state === 'error' ? 'En panne' : 'En attente' }));
    return [group('Ce dont OPPY dépend', rows)];
  },
  data(d) {
    const st = d.settings; if (!st) return [];
    const a = h('a', 'btn-secondary', 'Sauvegarder'); a.href = '/api/backup'; a.setAttribute('download', 'oppy-sauvegarde.json');
    return [group('Historique', [
      row({ title: 'Conversations', desc: st.dataDir, right: `${st.conversations} · ${fmtBytes(st.dataBytes)}` }),
      row({ title: 'Sauvegarder l’historique', desc: 'Conversations, profils et préférences en JSON. Pièces jointes, versions de fichiers et résultats longs exclus.', right: a }),
    ]), restoreHistory(), group('Fichiers', [row({ title: 'Espace d’essai', desc: st.workspaceDir })]), resetZone(d)];
  },
  journal(d) {
    const items = d.journal; const NAMES = { error: 'Erreur', interrupted: 'Interrompu', undo: 'Annulation', compact: 'Résumé' };
    const mk = e => row({ title: e.text || NAMES[e.type], desc: `${NAMES[e.type]} · ${e.title}`, tone: e.type === 'error' ? 'error' : '', right: ago(e.at) });
    if (!items.length) return [group('', [row({ title: 'Rien à signaler', desc: 'Aucune erreur ni interruption dans l’historique.' })])];
    return [group('Récent', items.slice(0, 6).map(mk)), items.length > 6 ? fold('Voir le reste', items.length - 6, items.slice(6).map(mk)) : null];
  },
};

// Données › Réinitialiser : comme « Rétablir les paramètres par défaut » des navigateurs.
function resetZone(d) {
  const go = h('button', 'btn-secondary', 'Rétablir…'); go.type = 'button';
  go.addEventListener('click', ctx.action(async () => {
    if (!await confirmDialog({ title: 'Rétablir les réglages par défaut ?', text: 'Modèle, comportement, notifications et apparence de cet appareil reviennent à leur valeur d’origine. Conversations, profils, règles de commandes et capacités sont gardés.', ok: 'Rétablir', danger: true })) return;
    const back = defaults ? Object.fromEntries(Object.keys(PREF_PLACES).filter(k => Object.hasOwn(defaults, k)).map(k => [k, defaults[k]])) : {};
    d.prefs = await ctx.api('/api/prefs', { method: 'PATCH', body: JSON.stringify(back) }); ctx.state.prefs = { ...ctx.state.prefs, ...d.prefs };
    resetAppearance(); document.dispatchEvent(new Event('atelier-prefs')); ctx.toast('Réglages rétablis par défaut.', 'ok'); await renderSettings();
  }));
  const n = changedSettings(d.prefs || undefined).length;
  const changed = changedSettings(d.prefs || undefined);
  const g = group('Réinitialiser', [changed.length ? row({ title: 'Réglages modifiés', desc: changed.map(m => m.title).join(' · '), right: String(changed.length), onClick: () => showSearch('@modifiés') }) : null, row({ title: 'Rétablir les réglages par défaut', desc: n ? `${n} réglage${n > 1 ? 's' : ''} modifié${n > 1 ? 's' : ''}. Tes conversations, profils, règles et capacités sont gardés.` : 'Tout est déjà à sa valeur par défaut.', right: go })]);
  g.classList.add('danger'); return g;
}

// ---------------------------------------------------------------- rendu
export async function renderSettings() {
  if (!ctx) return;
  const token = ++rendering; const { $, $$ } = ctx;
  rememberTyped();
  const top = parentOf(current) || current;
  $('#settings-nav .settings-section-picker select').value = top;
  $$('.settings-item').forEach(b => {
    const active = b.dataset.section === top; b.tabIndex = active ? 0 : -1;
    if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const body = $('#settings-body');
  const switched = current !== shown;
  if (switched) $('#settings-nav .settings-item[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  relabel(); refilter(); syncHash();
  localizedText($('#settings-title'), named(pageOf(current)?.label || 'Réglages'));
  // A detail page shows the way back to its category above its title, as in Windows or macOS.
  let up = $('#settings-up');
  if (!up) { up = h('button', 'settings-up'); up.id = 'settings-up'; up.type = 'button'; up.addEventListener('click', () => open(up.dataset.to)); $('#connections-heading').before(up); }
  const parent = parentOf(current); up.hidden = !parent;
  if (parent) { up.dataset.to = parent; up.replaceChildren(icon('back'), h('span', '', named(pageOf(parent).label))); }
  localizedText($('#settings-sub'), named(DESCRIPTIONS[current]));
  $('#settings-sub').className = 'settings-sub'; body.setAttribute('aria-busy', 'true');
  if (switched) {
    const loading = h('div', 'settings-loading'); loading.setAttribute('role', 'status');
    loading.append(h('span', 'settings-loading-line'), h('span', 'settings-loading-line'), h('span', 'sr-only', 'Chargement des réglages…'));
    body.replaceChildren(loading);
  }
  let d;
  try { d = await gather(); }
  catch (e) {
    if (token !== rendering) return;
    const retry = h('button', 'btn-secondary', 'Réessayer'); retry.type = 'button'; retry.addEventListener('click', renderSettings);
    body.replaceChildren(emptyState('Impossible de charger les réglages', e.message), retry); body.removeAttribute('aria-busy'); return;
  }
  if (token !== rendering) return;
  const counts = { connectors: (d.status?.mcp || []).length || '' };
  $$('.settings-item').forEach(b => { b.querySelector('.settings-count').textContent = counts[b.dataset.section] || ''; });
  // Leaving a page keeps what was typed in its text fields; coming back restores it (a save re-renders the same page and clears them).
  let nodes;
  try { nodes = (SECTION_VIEWS[current] || SECTION_VIEWS.general)(d).filter(Boolean); }
  catch (e) { nodes = [emptyState('Cette section n’a pas pu s’afficher', 'Réessaie ou ouvre une autre section. Les réglages existants sont conservés.')]; console.error(e); }
  body.replaceChildren(...nodes);
  if (body.querySelector('.is-modified')) body.append(h('p', 'hint', 'Un trait ambre à gauche marque un réglage changé ; « Rétablir » le remet à sa valeur par défaut.'));
  body.removeAttribute('aria-busy'); body.dataset.section = current; shown = current;
  if (current !== 'journal') learned.set(current, new Set([...body.querySelectorAll('.srow-text strong')].map(e => e.textContent.trim()).filter(t => t && t.length < 60)));
  if (pendingFind) { const want = pendingFind; pendingFind = null; reveal(want); }
  for (const i of body.querySelectorAll('input[type=text],input:not([type]),textarea')) { const v = typed.get(`${current}|${i.getAttribute('aria-label')}`); if (v && !i.value) i.value = v; }
  localize(ctx.$('#connections-view'));
}
let shown = null; const typed = new Map();
function rememberTyped() {
  if (!ctx || !shown || ctx.$('#settings-body').getAttribute('aria-busy') === 'true') return;
  for (const i of ctx.$('#settings-body').querySelectorAll('input[type=text]:not([data-sensitive]),input:not([type]):not([data-sensitive]),textarea:not([data-sensitive])')) {
    const label = i.getAttribute('aria-label'); if (!label) continue;
    const key = `${shown}|${label}`; if (i.value) typed.set(key, i.value); else typed.delete(key);
  }
}
