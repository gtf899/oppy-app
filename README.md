# OPPY

**Version 1.0.0** · application personnelle pour discuter et travailler avec les modèles de son choix. Logiciel libre sous licence Apache 2.0. [English](README.en.md).

![Un projet dans OPPY, avec la discussion et le suivi des actions.](docs/vitrine.png)

OPPY fournit son interface, son moteur d’agent, ses outils et son historique. Il fonctionne de manière autonome : ni OpenCode, ni Open WebUI, ni dépendance npm à installer. Un fournisseur en ligne reçoit les messages que tu lui envoies ; les recherches web et serveurs MCP distants peuvent aussi recevoir les données nécessaires à leur utilisation, même avec un modèle local.

## Installation rapide

**Windows, le plus simple :** double-cliquer sur **Installer-OPPY.cmd**. Sans aucune question, il vérifie Node.js (et en télécharge une copie dans `data\node` si besoin, empreinte vérifiée, sans droits administrateur), installe Ollama et un petit modèle de départ si aucune IA locale ne tourne, crée le raccourci du Bureau puis ouvre OPPY. `Installer-OPPY.cmd -Questions` demande avant chaque installation ; `-Verifier` dit seulement ce qui manque, sans rien changer.

**Linux :** dans un terminal ouvert dans ce dossier, `sh Installer-OPPY.sh`. Il vérifie Node.js (et en télécharge une copie dans `data/node` si besoin, empreinte vérifiée, sans droits administrateur), signale si aucun serveur d'IA ne répond, puis lance OPPY. `--questions` demande avant chaque téléchargement ; `--verifier` dit seulement ce qui manque. Il n'installe pas d'IA lui-même : voir « Brancher une IA ». Ensuite : `sh Lancer-OPPY.sh`.

À la main : il faut [Node.js 22.13 ou plus récent](https://nodejs.org/) et un navigateur récent. Le serveur écoute uniquement sur `127.0.0.1`.

**Depuis une archive de livraison :** extraire tout le ZIP dans un dossier personnel accessible en écriture. Sous Windows, double-cliquer sur **Lancer-OPPY.cmd**. Sous Linux ou macOS, ouvrir un terminal dans le dossier extrait et lancer `sh Lancer-OPPY.sh`.

**Depuis le dépôt source :** ouvrir le dossier `atelier/` (ou la racine d’une distribution autonome), puis :

```sh
npm start
```

Ouvrir [OPPY sur cet ordinateur](http://127.0.0.1:4318). Aucun `npm install`, compte OPPY ou droit administrateur n’est nécessaire. `npm run preflight` vérifie Node et l’accès aux données ; `npm run doctor` vérifie aussi la connexion au modèle.

Windows est la plateforme vérifiée localement. Le démarrage depuis les sources et le test d’installation sont portables ; les workflows fournis vérifient aussi Linux et macOS lorsqu’ils s’exécutent sur GitHub. Leur présence ne prouve pas leur exécution distante. Le compagnon de bureau et certains sélecteurs natifs restent propres à Windows.

## Brancher une IA

Au premier démarrage, choisis une connexion, puis **Commencer à discuter**.
Le prénom et les préférences sont facultatifs : **Personnaliser d’abord** ouvre
le parcours complet. Si une connexion fonctionne déjà, tu peux la garder.
**Aide et premiers pas**, dans la navigation, propose des exemples à modifier
avant envoi et les actions pour choisir un dossier ou vérifier la connexion.
Tout ce parcours s’utilise avec les boutons, y compris sur téléphone.

Au premier démarrage, l’assistant de connexion propose les serveurs locaux usuels : **Ollama, LM Studio, llama.cpp, Jan, vLLM et KoboldCpp**. Un modèle doit déjà être installé et servi par l’un d’eux ; OPPY n’embarque ni poids ni runtime d’inférence.

Pour utiliser un fournisseur en ligne, ouvrir **Réglages › Modèles › Connexion au modèle**, choisir le service, saisir sa clé API et choisir un modèle. OpenRouter propose également une connexion par navigateur. Une adresse personnalisée permet de connecter une API compatible OpenAI. Les détails des formats et fournisseurs pris en charge sont dans les [notes V1](docs/v1-release.md).

La liste des modèles vient du service. Le travail sur des fichiers demande un modèle qui sait appeler des outils. Les abonnements de chat d’un fournisseur et son API ne sont pas interchangeables : les tarifs et accès sont ceux du fournisseur.

## Personnaliser et étendre

Dans les Réglages, personnaliser les instructions de l’assistant, gérer ses outils et ses connexions MCP. Les outils intégrés offrent lecture, recherche, édition, commandes, plans et sous-agents. Un outil externe s’ajoute via un serveur **MCP stdio ou HTTP** ; chaque serveur peut demander une autorisation avant ses appels. Voir [les extensions](docs/extensions.md), [les modules](docs/modules.md) et [les notes V1](docs/v1-release.md).

Pour un profil géré à la main, copier `oppy.config.example.json` en `oppy.config.json`. Tous les champs sont facultatifs. Les chemins relatifs partent du dossier du profil. [Référence de configuration](docs/configuration.md).

## Discuter et travailler

**Discuter** conserve tes échanges et peut travailler dans un espace dédié. **Travailler** agit dans le dossier de projet choisi. Les modifications sont présentées en diff et peuvent être annulées. Le mode **plan** est en lecture seule ; par défaut les commandes attendent ton accord. Le mode **auto** suit les règles configurées.

Une commande autorisée s’exécute avec les droits de ton compte. OPPY ne fournit pas d’isolation système ni d’authentification multi-utilisateur. Lire [les permissions et limites](docs/securite.md).

## Données et mises à jour

L’historique et les préférences sont dans `data/`, les versions de fichiers dans `data/versions/` et les fichiers du bac à sable dans `workspace/`. Les profils, clés API et réglages privés restent sur cet ordinateur, sans chiffrement applicatif. Ne pas les publier. Avec un fournisseur distant, les messages, extraits de fichiers et résultats d’outils envoyés au modèle quittent l’ordinateur.

Pour arrêter un serveur lancé avec `npm start` ou le script shell : **Ctrl+C**. Le lanceur Windows démarre un serveur détaché ; utiliser `Arreter-OPPY.ps1` pour l’arrêter.

Avant une mise à jour, arrêter OPPY puis sauvegarder `data/`, `workspace/` et le fichier de profil privé s’il existe (`oppy.config.json`, `noeud.config.json`, `atelier.config.json` ou le fichier indiqué par `OPPY_CONFIG`). Si `OPPY_DATA` est défini, sauvegarder le dossier qu’il désigne. Extraire la nouvelle version à part et recopier ces éléments. [Livraison et retour arrière](docs/distribution.md).

## Documentation et développement

- [Guide d’utilisation](docs/guide-utilisation.md), [dépannage](docs/depannage.md) et [sécurité](docs/securite.md).
- [Compatibilité avec Claude Code, Codex, Gemini CLI, OpenCode, Cursor et Copilot](docs/migration-claude-code.md) : leurs fichiers (AGENTS.md, settings.json, hooks, commandes, skills, agents, MCP) servent tels quels.
- [Choisir un modèle](docs/choisir-modele.md), [configuration](docs/configuration.md) et [extensions](docs/extensions.md).
- [API locale](docs/api.md), [notes V1 et comparatif](docs/v1-release.md), [journal des versions](CHANGELOG.md).
- [Contribuer](CONTRIBUTING.md), [vérifications](VERIFICATION.md) et [publication GitHub](docs/publication.md).

```sh
npm run check
npm test
npm run test:ui
npm run verify:dist
```

Les tests utilisent des données jetables et des modèles simulés. `verify:dist` construit le ZIP et teste son installation propre, ses empreintes, la discussion, les fichiers, les permissions et la reprise après redémarrage. Ces contrôles ne démontrent pas la qualité d’un modèle réel.

Le code propre à OPPY est distribué sous [licence Apache 2.0](LICENSE). OPPY a été créé par [gtf899](https://github.com/gtf899) : toute redistribution, modifiée ou non, conserve le fichier [NOTICE](NOTICE) et cette mention. Les composants tiers, modèles et services conservent leurs licences : [mentions tierces](THIRD_PARTY_NOTICES.md).
