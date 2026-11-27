# Vérification d’OPPY

## Audit complémentaire — 8 novembre 2026

- Sur Windows avec Node 22.23.2, après intégration du suivi détaché : 929 tests réussis sur 932, dont les flux MCP et web bornés, les restaurations et les discussions éphémères. Trois tests ont été ignorés : le moteur Python du compagnon absent de cet espace, et deux essais de liens symboliques de fichiers impossibles à créer sur cette installation Windows.
- Les tests de navigateur contrôlent les brouillons, la file et les messages éphémères, ainsi que la conservation des réglages avancés MCP. La version installable est vérifiée dans une extraction séparée avec un serveur de modèle simulé.
- Ces vérifications ne prouvent pas les comportements des services externes réels, ni la réussite de Linux ou macOS. Les actions explicitement demandées sur des fichiers ou services restent effectives pendant une discussion éphémère.

## Version 1.0.0 — 7 novembre 2026

- Audit complémentaire sous Windows avec Node 22.23.2 : **907 tests réussis**, dont tests de protections MCP, de connexions, de streaming et d’appels d’outils. Les limites d’instructions multilingues ont été vérifiées séparément après cet ensemble.
- Un modèle local déjà chargé a répondu dans une discussion isolée, puis a appelé `read_file` et rendu le contenu attendu d’un fichier dans un projet de test en lecture seule. Aucun historique personnel ni clé externe n’a été utilisé.
- Sur Windows, Node 24.15.0 : 896 tests réussis avec concurrence limitée à deux processus sur le commit `cf21cdd`, et 26 parcours généraux dans Chromium. Les nouveaux formulaires de prompt, connexion et serveur MCP ont également été exercés dans un navigateur sur ordinateur et téléphone.
- L’archive extraite est vérifiée avec un serveur HTTP simulant un modèle : discussion, travail, permissions, historique, sauvegarde et lanceurs Windows. Le rapport généré précise les contrôles de l’archive effectivement testée.
- Ces essais ne démontrent ni la qualité des modèles, ni la compatibilité de comptes réels, ni la réussite de la CI Linux/macOS. Le workflow et le lanceur Unix ont été ajoutés pour permettre ces vérifications ; consulter les résultats de CI avant d’annoncer ces plateformes comme validées.

## Agent de code — 6 novembre 2026

- **323 tests ciblés réussis**, avec réponses de modèle simulées et un seul processus de test à priorité réduite : exploration du projet, suivi des vérifications, permissions, annulations, historique, stockage, sauvegardes et routes HTTP locales.
- Syntaxe des quatre fichiers JavaScript ajoutés ou modifiés contrôlée avec `node --check` ; skill intégré `developpeur-expert` validé avec `quick_validate.py`.
- Aucun modèle réel lancé, aucune inférence, aucun test GPU et aucun service redémarré pendant cette passe. La mise en service est reportée jusqu'à la fin de la partie de l'utilisateur.
- Le classement des commandes de contrôle reste une heuristique et le gain sur le modèle réel reste à mesurer. Détails et limites : [agent de code](docs/agent-code-2026-11-06.md).

## Audit du harnais — 30 octobre 2026

- Windows, Node 24.15.0 : `npm run check` et **748 tests** réussis ; **24 parcours navigateur** réussis avec modèle simulé.
- L'archive Windows passe ses 14 contrôles d'installation et d'usage. Sa copie source extraite a aussi été testée : 744 réussites et deux tests facultatifs ignorés avant les derniers ajustements du banc. Une exécution ultérieure a échoué et s'est bloquée sur l'arrêt immédiat d'un processus de fond ; ce cas intermittent reste à diagnostiquer.
- Modèle local réel et comparaison ciblée avec OpenCode : résultats, faux échecs corrigés et limites détaillés dans [l'audit du harnais](docs/audit-harness-v1-2026-10-30.md).
- La version reste une bêta ; cette mesure ponctuelle ne valide ni de longs chantiers ni une parité générale avec un autre outil.

## Distribution Windows 0.5.0-beta.1 — 21 octobre 2026

- `npm run check` : syntaxe de l'ensemble des modules serveur, interface et scripts de distribution vérifiée.
- `npm test` : **537 tests réussis**, zéro échec, ignoré ou annulé, sur Windows avec **Node 24.15.0**, puis avec **Node 22.23.2**.
- `npm run test:ui` : **23 parcours réussis** dans un vrai navigateur Chromium, avec instance et données jetables : discussion, navigation, concurrence, brouillons, file persistante, permissions, modifications, reprise et largeur de 375 px.
- `npm run verify:dist` : **14 contrôles réussis sur le ZIP réel**, extrait avec Windows dans un chemin contenant des espaces. Vérification du manifeste, exclusion des données privées et du profil de la suite, démarrage autonome, interface, modèle HTTP simulé, diagnostic, verrou de seconde instance, discussion, écriture dans un projet, accord et refus de commande, export/sauvegarde, historique après redémarrage, lanceur Windows détaché et arrêt ciblé.
- Depuis la copie source livrée : **536 tests réussis et un test facultatif ignoré**, celui du protocole Python du compagnon absent de cette distribution. Aucun échec. Les 537 tests réussissent dans la suite où cet environnement existe.
- Le test de livraison compare aussi deux archives reconstruites : leurs octets sont identiques pour les mêmes fichiers d'entrée. La licence de la police Inter est jointe.
- Les données utilisées sont propres aux tests. La construction n'emporte ni profil privé, ni la mémoire ou l'historique de la suite, ni ses journaux de coordination, ni les expériences locales non sélectionnées.

Rapports locaux : `dist/verification.json`, `output/journeys/results.json` et les journaux conservés par la session de préparation. Le manifeste et l'empreinte livrés identifient précisément l'archive ; le rapport horodaté reste à côté pour ne pas rendre le ZIP variable.

Limites de cette validation : Windows uniquement ; pas de validation Linux/macOS, d'installation sur un second PC physique, d'intégrations autonomes d’un profil privé ni de nouveaux essais micro/voix/compagnon. Les modèles sont externes : les tests simulés vérifient le protocole, pas leur qualité. Le workflow GitHub est fourni mais n'a pas encore été exécuté sur un dépôt distant. Aucune publication GitHub n'est annoncée à ce stade.

Les sections suivantes sont des comptes rendus historiques ; leurs nombres, interfaces et limites ne décrivent pas nécessairement la bêta actuelle.

## Parcours utilisateur — 16 octobre 2026

- `npm run check` et vérification des espaces dans le diff OPPY réussis. `npm test` : **464 tests réussis**, zéro échec, zéro ignoré.
- `npm run test:ui` : **16 parcours navigateur** sur un serveur jetable, avec modèle simulé : brouillons par fil et après rechargement, file envoyée une fois, historique clavier, deux conversations simultanées, isolation des réponses et restauration du texte en cours, reprise après erreur, permissions persistées, accord retrouvé après navigation, mentions au clavier, aide, `/help` et `/rename` sans appel au modèle, retour à un message précis et absence de débordement horizontal à 375 px.
- Captures bureau 1440 × 900 et mobile 375 × 812 inspectées dans `output/journeys/`. Contrôle mécanique Impeccable des cibles d’interface : aucune alerte sur les cibles contrôlées.
- Les événements historiques sans date ne font plus échouer le rendu. Le choix de permission d’une nouvelle conversation est validé avant création ; les valeurs invalides ne créent pas de conversation parasite.
- Le guide et le tableau de migration reflètent les fonctions réellement branchées. Pièces jointes non envoyées et file restent en mémoire dans la page ; seuls les brouillons texte survivent au rechargement. La file ne repart pas automatiquement après erreur ou interruption.
- Pas de test avec le vrai modèle, de transfert de l’historique ancien, de redémarrage de l’instance existante ou de validation Linux/macOS pendant cette passe.

---

## Renforcement du harness — 16 octobre 2026

`npm run check` réussi. `npm test` : **463 tests réussis**, zéro échec, zéro ignoré, environ 8,4 secondes sous Windows avec Node.js 24.15.0. Les tests couvrent notamment les vrais serveurs HTTP locaux, jonctions temporaires, commandes PowerShell et serveurs MCP simulés. Les premières exécutions restreintes ne permettaient pas toutes ces opérations ; la vérification finale a tourné avec les droits locaux nécessaires.

149 comportements améliorés sont numérotés et associés à un test dans [l’inventaire détaillé](docs/ameliorations-harness-2026-10-16.md). Un test complémentaire préserve les valeurs limites valides, les erreurs HTTP permanentes et les formats de flux déjà acceptés. La suite vocale termine après correction de l’émission répétée des événements de fin et de la mesure du silence sur le niveau lissé. L’ancien test de plan fournit un plan valide ; les erreurs de plan sont désormais testées explicitement au lieu d’être corrigées silencieusement.

Pas d’appel au vrai modèle, de benchmark de parité avec Codex ou de validation sur Linux/macOS pendant cette intervention. Les modifications restent locales, sans redémarrage de l’instance en cours.

---

15 octobre 2026. Node.js 24.15.0, Windows.

- Vérification syntaxique de tous les modules : réussie.
- 15 tests automatisés : réussis, dont intégration HTTP réelle sur un port de test, verrou de serveur unique et jonction Windows vers un dossier extérieur au bac à sable.
- Modèle simulé dans les tests : explicitement identifié ; aucun résultat de ces tests n'est présenté comme une évaluation du modèle local.
- Essai réel dans le navigateur : modèle local de 27 milliards de paramètres déjà chargé, réponse en flux enregistrée dans l'historique propre à OPPY.
- Travail réel : création de `bienvenue.md` par `write_file`, relecture par `read_file`, puis réponse finale. État final `done`, les deux appels figurent dans le journal du prototype.
- Vue desktop et mobile inspectées. Largeurs CSS contrôlées : 1440 et 390 pixels. Aucun débordement horizontal détecté. Le navigateur de capture applique une mise à l'échelle qui réduit la zone peinte dans l'image ; les captures ne sont donc pas des références de taille physique.
- Revue indépendante de finition : activité accessible sur petit écran, navigation hors écran rendue inerte, erreurs annoncées, dialogue de fichier nommé et état du travail synchronisé.

Les services existants n'ont pas été redémarrés, reconfigurés ou modifiés. Les tests prouvent la lecture seule sur une base de mémoire de test ; aucune garantie de disponibilité permanente ou de performance sous charge du modèle partagé n'en est déduite. L'essai réel constitue une validation fonctionnelle courte, pas un banc de fiabilité prolongé.

## Reprise de l'interface dans la DA de Home (15 octobre 2026, soir)

- Interface réécrite (`public/index.html`, `style.css`, `app.js`) avec les tokens de `open-webui/src/liquid-glass.css`. Le serveur, la boucle d'agent et les protections sont inchangés, sauf `tool_start`/`tool_end` qui portent désormais la cible (`target` : fichier ou mots cherchés).
- `npm run check` et les 15 tests : réussis.
- Copie de test sur le port 4319, avec ses propres `data/` et `workspace/`, un profil synthétique et un faux routeur : historique rechargé (lignes d'outils rejouées), flux en direct (attente, outil `write_file`, texte, fin), dialogue de fichier, Travaux, vue 375 px et barre latérale mobile. Aucun débordement horizontal à 375 px.
- Aucun appel au vrai modèle ni lecture des données d’un profil privé pendant cette vérification.

## v0.2 : vrais projets, commandes, web, configuration (15 octobre 2026, nuit)

- `npm run check` et **24 tests** réussis (`tests/harness.test.mjs`, `tests/capabilities.test.mjs`) : outils de projet (recherche de fichiers, recherche dans le code, modification exacte, diff), accords de commande (refus, « toujours », annulation pendant l'attente), vraie commande PowerShell (UTF-8, code de sortie, arrêt au délai), refus des dossiers privés, racines et dossiers système, refus des adresses locales et privées en lecture web (y compris après DNS), compression du contexte, API HTTP complète d'un travail dans un dossier de projet.
- Interface, faux modèle, projet jetable : choix du dossier, recherche → lecture → modification (diff rouge et vert) → carte d'accord → clic sur « Autoriser » → vraie commande `python src/app.py` dans le projet, sortie `Bonjour monde !`. Après rechargement, diff et sortie sont toujours là. Aucun fichier parasite dans le projet, ancienne version gardée dans `data/versions/`.
- **Vrai modèle** local de 27 milliards de paramètres, par le serveur local, mode Travailler, projet Python jetable, demande : « moyenne([]) renvoie 0, ajoute mediane, crée des tests unittest et lance-les ». Séquence réelle : `read_file` → `list_files` → `edit_file` (+13) → `write_file tests/test_calcul.py` (+34) → accord demandé puis donné → `python -m unittest discover -s tests -v` (code 0, 6 tests OK) → réponse qui dit ce qui a été vérifié. **62 s**, chargement du modèle compris. Tests relancés à la main ensuite : 6 OK.
- **Vrai modèle**, mode Discuter : « version LTS actuelle de Node.js, avec la source ». 3 `web_search` (SearXNG), 2 `web_fetch` (nodejs.org), réponse sourcée en 52 s. La justesse du contenu dépend du modèle, pas d’OPPY.
- Sans fichier de configuration : modèle sur `:8080`, nom « OPPY », personnalité neutre, outils sans service non proposés. Un profil privé d’installation n’est jamais livré.
- Non vérifié ici : macOS et Linux (le code prévoit bash et le refus des dossiers système, mais aucun test n'y a tourné) ; le sélecteur de dossier Windows (dialogue natif, à cliquer) ; la cohabitation avec un autre service quand les deux sollicitent le modèle en même temps.

## v0.3 : outils externes, Markdown, pièces jointes, réflexion, plan, annuler (15 octobre 2026, nuit)

- `npm run check` et **46 tests** réussis (dont `tests/v03.test.mjs` et `tests/markdown.test.mjs`) : plan, réflexion jamais renvoyée au modèle, pièces jointes (texte inline, images récentes seulement), annulation d'une modification et d'un fichier créé, reprise du dernier message, recherche, client MCP en stdio et en HTTP (SSE, session), serveur en panne isolé, captures d'outil montrées au modèle et repli sans vision, chargement à la demande (`use_tools`), accès à distance (noms privés en HTTPS seulement, fichier relu à chaud), Markdown sûr (aucun HTML, liens http(s) seuls, tableaux, listes, code en cours de flux).
- Interface, faux modèle et serveur MCP de test : Markdown riche (tableau, listes numérotées et imbriquées, cases, citation, code avec Copier, `<script>` resté texte), réflexion repliable, carte d'accord pour un outil externe puis son résultat, plan 3/3 dans le panneau, annulation d'une modification depuis son diff (fichier vérifié identique à l'original), dépôt d'une image et d'un fichier texte, régénération avec l'image, renommage, recherche dans le contenu. Vues 1440 px et 375 px sans débordement.
- **Profil réel d’une installation** : les 5 serveurs MCP démarrent (12, 23, 25, 1 et 2 outils). Ensemble ils pèsent 53 000 caractères de descriptions (~15 000 tokens) : d'où le chargement à la demande, avec seulement Documents et Context7 par défaut.
- **Vrai modèle** `leger-64k`, Discuter + Réfléchir : appel réel de l'outil Documents (échec renvoyé par markitdown, « Could not fetch the resource »), repli de l’assistant sur `web_fetch`, réponse sourcée en 51 s, 2 456 caractères de réflexion.
- **Vrai modèle**, `use_tools` : l’assistant charge lui-même les 12 outils d’un serveur et les cite, sans s'en servir, en 23 s.
- Non vérifié : pilotage réel d'un PC ou du navigateur par OPPY (aucune action lancée sur tes écrans pendant ces essais) ; un modèle vision sur des captures réelles ; l'accès depuis un vrai téléphone par Tailscale (le relais 4318 est ajouté à `acces-mobile.ps1`, il faut relancer ce script pour l'activer).

## v0.4 : reprise des habitudes (16 octobre 2026, nuit)

- `npm run check` et la suite de tests complète : réussies (nouveaux tests dans `tests/v04.test.mjs` : instructions et skills dans le prompt, `load_skill` confiné au dossier du skill, commandes `/nom` développées avec affichage du texte tapé, sous-agent en lecture seule dont les lectures restent hors de la conversation, processus en arrière-plan avec accord, lecture incrémentale, arrêt et propriétaire unique, résumé automatique et `/compact`, chemins `~` du profil, liste de commandes HTTP).
- Interface, faux modèle : menu `/` au clavier (Tab, flèches, Entrée), commande `/revue src/a.py` envoyée et affichée telle que tapée, ligne « sous-agent » dans le fil, `/compact` sur conversation courte, onglets Home / Code / Settings AI, page Réglages IA avec 24 skills et le `CLAUDE.md` personnel repérés.
- **Vrai modèle** local de 27 milliards de paramètres (déjà chargé), projet jetable avec `AGENTS.md`, un skill et une commande : `/revue src/a.py` → `read_file` → diagnostic correct (division par zéro sur liste vide) et ligne imposée par `AGENTS.md` respectée. 19 s.
- Non vérifié : sous-agent, processus en arrière-plan et résumé automatique avec le vrai modèle (testés avec un modèle simulé) ; un premier essai sur une version plus lourde du même modèle a échoué en HTTP 500 côté routeur, cause non examinée ; coût en contexte des 24 skills + `CLAUDE.md` (≈ 3 000 tokens) sur un petit modèle.

## v0.4 (suite) : Réglages IA, bulle de contexte, voix (16 octobre 2026)

- Suite de tests complète : 62 réussis (nouveaux : `tests/v05.test.mjs` : lecture de nvidia-smi, fenêtre de contexte lue dans le nom du modèle, répartition du contexte rapportée à chaque réponse, utilisateurs et dernier propriétaire protégé, journal, routes HTTP de réglages, dictée et lecture via un faux service de voix, refus d'un service de voix non local).
- Navigateur, vrai routeur et vrai nvidia-smi : les 12 sections de Réglages IA tiennent sans défilement de page à 1200×700 et sans débordement à 375 px ; choix du modèle depuis les réglages ; bulle de contexte avec une vraie réponse du modèle `leger-128k` (553 tokens, 0 % de 128k, répartition affichée).
- **Vrai service de voix** `:4097` : synthèse d'une phrase puis transcription du fichier obtenu par la route d’OPPY : texte identique.
- Non vérifié : l'enregistrement réel au micro dans le navigateur (autorisation du micro à donner, pas de micro dans mes essais), la lecture audio dans la page, le bouton « Résumer » sur une conversation longue, les niveaux d'utilisateurs (ils n'appliquent rien pour l'instant).
