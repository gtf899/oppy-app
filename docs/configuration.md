# Configuration

Le **profil** (`oppy.config.json`) décrit les services et dossiers au démarrage. Les **préférences** (`data/prefs.json`) ainsi que les connexions et personnalisations ci-dessous sont modifiables dans les réglages. `OPPY_DATA` déplace le dossier `data/` entier.

## Profil

Ordre de lecture, le premier trouvé gagne : `OPPY_CONFIG` (chemin d'un JSON), `oppy.config.json` à côté de `server.mjs` (écrit par l'aide au premier démarrage ; les anciens noms `noeud.config.json` et `atelier.config.json` restent lus), un profil privé de `config/` si le fichier nommé par sa clé `requires` existe, sinon les valeurs intégrées. Un `OPPY_CONFIG` qui pointe vers un fichier absent est ignoré sans message (vérifie `Profil :` au démarrage). Le profil est fusionné sur les valeurs par défaut : tout champ est facultatif. Les chemins relatifs partent du dossier du profil ; `~/` est ton dossier personnel. Un BOM UTF-8 est toléré. Un JSON illisible arrête le démarrage : `Configuration illisible (<fichier>) : …`.

| Clé | Défaut | Rôle |
|---|---|---|
| `port` | `4318` | Entier de 1024 à 65535, sinon « Port invalide. » |
| `assistant.name` | `"OPPY"` | Nom affiché |
| `assistant.personaFile` | `null` | Fichier de personnalité (50 000 caractères lus) ; absent = personnalité neutre |
| `assistant.lifeFile` | `null` | Instantané facultatif (14 000 caractères), interrupteur « Sa vie » |
| `assistant.callLines` | `[]` | Lignes de l’écran d’appel déclarées par le profil : `{ "name", "description", "instructionsFile", "reminderFile", "ephemeral", "color" }` (couleur : `accent`, `rose`, `ok`, `warn`, `info`). Les lignes de l’utilisateur se créent dans Réglages › Voix (`data/call-lines.json`). `{nom}` dans une description devient le nom de l’assistant |
| `model.url` | `http://127.0.0.1:8080` | Serveur compatible OpenAI (`/v1/models`, `/v1/chat/completions`) |
| `model.apiKey` | `null` | Clé envoyée en `Authorization: Bearer`, jamais transmise au navigateur |
| `model.allowRemote` | `false` | `true` : accepte une adresse HTTPS distante (sans identifiant, requête ni fragment) |
| `model.forbiddenUrls` | `[]` | Adresses refusées comme modèle (proxys à éviter) |
| `model.sampling` | `{}` | Champs numériques ajoutés aux requêtes de la Discussion (`min_p`, `temperature`, `presence_penalty`…) |
| `model.workSampling` | `{}` | `{ "thinking": {…}, "direct": {…} }` posés sur l'échantillonnage du mode Travail ; utile pour donner un plancher `min_p` à un modèle très quantifié |
| `memory.sqlite` | `null` | Base SQLite (table `fait`), ouverte en lecture seule ; consultée dans Réglages › Personnalisation › Mémoire commune |
| `images.url` | `null` | Serveur d'images local (`/models`, `/generate`, `/progress`, `/cancel`, `/enhance`, `/describe`) ; avec lui ou `images.generator`, l'entrée « Images » apparaît dans la navigation |
| `images.python`, `images.generator` | `null` | Générateur de secours quand le serveur est fermé : `python generator demande.json sortie/`, lignes `PROGRES {…}` puis `RESULTAT [{fichier, graine, temps, modele}]` |
| `images.gpu` | `null` | Adresse locale qui libère la carte graphique (`POST { "actif": true\|false }`) ; tant qu'une image est en cours, aucune réponse ne démarre, et inversement |
| `images.models` | `[]` | Modèles proposés quand le serveur est fermé (`id`, `label`, `best`, `tag`, `speed`, `edit_only`) |
| `images.ollama`, `images.enhanceModel`, `images.describeModel` | `null` | Ollama local (sur le processeur) pour « Améliorer » et « Décrire » quand le serveur est fermé |
| `search.searxng` | `null` | Instance SearXNG locale (JSON activé) ; sans elle, `web_search` n'est pas proposé |
| `presence.health` | `null` | URL de santé d'un service de présence facultatif |
| `companion.directory` | `null` | Dossier du compagnon de bureau Windows ; `main.py` et `assets/` doivent être présents |
| `companion.python` | `null` | Exécutable Python utilisé pour une session démarrée manuellement |
| `privateFolders` | `[]` | Dossiers fermés aux travaux, ainsi que leurs parents ; `data/` est toujours fermé |
| `folderPicker` | `null` | Exécutable de sélection de dossier (Windows) ; sinon le dialogue système |
| `folderRoots` | `[]` | Racines du sélecteur tactile (téléphone), chemins ou `{ "path", "label" }` : il les parcourt avec le bac à sable, sans jamais remonter au-dessus ; vide = dossier personnel |
| `folderDrives` | `false` | `true` : l'explorateur montre aussi tous les disques du PC (« Ce PC » : C:, D:, clés USB…, avec l'espace libre), Windows seulement ; un disque entier se parcourt mais ne se choisit pas |
| `remote.hosts` | `[]` | Noms privés `*.ts.net` autorisés |
| `remote.file` | `null` | JSON `{ "actif": true, "hote": "machine.tailnet.ts.net" }` tenu par un autre outil |
| `voice.url` | `null` | Service de voix, HTTP local seulement |
| `voice.voice`, `voice.language` | `ff_siwis`, `fr` | Voix et langue de transcription |
| `youtube.ytDlp`, `youtube.ffmpeg` | `yt-dlp`, `ffmpeg` | Outils pour lire les liens YouTube donnés à `web_fetch` (nom dans le PATH ou chemin ; `false` pour s’en passer) |
| `youtube.listen`, `youtube.maxListenMinutes` | `true`, `90` | Sans sous-titres, écouter l’audio par le service de voix, jusqu’à cette durée |
| `youtube.clients` | `[null, "android"]` | Clients yt-dlp essayés pour télécharger l’audio (`null` = celui par défaut) |
| `youtube.enabled` | `true` | `false` : un lien YouTube se lit comme une page ordinaire |
| `instructions` | `[]` | Fichiers d'instructions personnels (`~/.claude/CLAUDE.md`) |
| `skillDirs` | `[]` | Dossiers `<nom>/SKILL.md` |
| `commandDirs` | `[]` | Dossiers `<nom>.md` |
| `mcpServers` | `{}` | Outils externes (voir plus bas) |

Variables d'environnement (les anciens noms `NOEUD_*` et `ATELIER_*` restent acceptés) : `OPPY_CONFIG`, `OPPY_PORT`, `OPPY_ROUTER` (remplace `model.url`), `OPPY_API_KEY`, `OPPY_DATA` (dossier de données), `OPPY_ADDONS` et `OPPY_PROFILES` (dossiers d'add-ons et de profils en plus, voir [modules.md](modules.md)).

La clé `hooks` du profil est lue au démarrage et appliquée dans le moteur : voir [extensions](extensions.md). Les réglages des autres harness (`.claude/settings.json`, `.gemini/settings.json`, `.codex/config.toml`, `.cursor/hooks.json`…) et la préférence `userToolFiles` sont décrits dans [la compatibilité](migration-claude-code.md).

### Exemples

Le profil de la suite configure déjà le compagnon. Pour une autre installation, les deux chemins sont nécessaires ; configurer ces chemins ne lance rien :

```json
{ "companion": { "directory": "../mon-compagnon", "python": "C:/Python312/python.exe" } }
```

Le compagnon est un composant séparé, absent de cette archive : son guide reste dans le dépôt de la suite.

Modèle local (Ollama, `/v1` géré par OPPY) :

```json
{ "model": { "url": "http://127.0.0.1:11434" } }
```

API distante en HTTPS :

```json
{ "model": { "url": "https://api.exemple.org", "apiKey": "sk-…", "allowRemote": true } }
```

Reprendre tes habitudes Claude Code :

```json
{
  "instructions": ["~/.claude/CLAUDE.md"],
  "skillDirs": ["~/.claude/skills"],
  "commandDirs": ["~/.claude/commands"]
}
```

Fermer des dossiers :

```json
{ "privateFolders": ["D:\\Perso", "~/Documents/Banque"] }
```

### Outils externes (MCP)

```json
"mcpServers": {
  "navigateur": { "label": "Navigateur", "command": "npx", "args": ["-y", "@playwright/mcp@0.0.83"], "approval": false },
  "fichiers":   { "url": "http://127.0.0.1:9000/mcp", "headers": { "Authorization": "Bearer …" }, "modes": ["work"] }
}
```

| Option | Rôle |
|---|---|
| `command`, `args`, `env`, `cwd` | Serveur stdio (`./` et `../` partent du profil ; `.cmd` et `.bat` passent par `cmd.exe`) |
| `url`, `headers` | Serveur HTTP (réponses JSON ou SSE, `Mcp-Session-Id` géré) |
| `label`, `description` | Nom et phrase montrés au modèle pour qu'il charge le groupe |
| `modes` | `["chat"]`, `["work"]` ou les deux (défaut) |
| `approval` | Accord avant chaque appel (`true` par défaut) |
| `default` | Chargé d'office dans une nouvelle conversation ; sinon seulement si le groupe a 4 outils ou moins |
| `timeout` | Millisecondes par appel (60 000 par défaut) ; `startTimeout` pour le démarrage (120 000) |
| `enabled` | `false` retire le serveur |

Les outils, ressources et prompts exposés par les serveurs compatibles peuvent être utilisés. Les demandes du serveur d’échantillonnage ou de racines reçoivent une erreur.

### Accès depuis un téléphone

OPPY n'écoute que `127.0.0.1`. Relais HTTPS par un réseau privé, par exemple `tailscale serve --https=4318 http://127.0.0.1:4318`, puis `"remote": { "hosts": ["machine.tailnet.ts.net"] }`. Tout autre hôte reçoit `Hôte non autorisé.`

### Profil d’une installation particulière

Un profil privé peut être placé dans `config/` à côté du code ; il ne s’applique que si le fichier nommé par sa clé `requires` existe. Il n’est jamais livré dans l’archive publique, qui démarre neutre.

## Aide au premier démarrage

Quand le modèle configuré ne répond pas (ou ne propose aucun modèle), l'interface ouvre l'aide au démarrage (`public/setup.js`, `src/setup.mjs`). Elle se rouvre depuis Réglages › Modèles › Connexion au modèle.

- **Sur ce PC** : interroge `/v1/models` sur les ports habituels (Ollama 11434, LM Studio 1234, llama.cpp 8080, Jan 1337, vLLM 8000, KoboldCpp 5001), toutes les 5 secondes tant que rien ne répond.
- **En ligne** : OpenRouter, OpenAI, Mistral AI, Groq, DeepSeek, xAI, Google Gemini et Anthropic avec une clé ; ou **Se connecter avec OpenRouter** (OAuth PKCE S256, retour sur `http://localhost:<port>/connexion/openrouter`, code valable 10 minutes, échangé par le serveur : la clé ne passe jamais par la page).
- **Une autre adresse** : HTTP sur ce PC seulement, HTTPS pour un serveur distant.

Le choix écrit la section `model` (`url`, `apiKey`, `allowRemote`, `default`) du fichier de configuration personnel, sans toucher au reste, puis bascule la connexion sans redémarrer ; le modèle choisi devient aussi la préférence `model`. Fichier écrit : celui qui est lu (`oppy.config.json`, ou ses anciens noms), ou `oppy.config.json` s'il n'y en a aucun. Un profil privé d'installation (dans `config/`) n'est jamais réécrit. Ces réglages ne se changent que depuis le PC où tourne OPPY, pas depuis un téléphone relayé.

## Réglages personnalisés et connexions multiples

**Réglages › Modèles › Connexions** permet d’enregistrer plusieurs services, tester leurs modèles et activer une connexion pour les prochains échanges. Les connexions et leurs clés sont enregistrées dans `data/connections.json`, distinctement du profil initial.

**Personnalisation › Prompt système** charge directement la base commune active dans un grand champ modifiable. Deux compléments facultatifs s’ajoutent respectivement dans Discuter et Travailler. Les aperçus suivent le texte de l’éditeur ; seul **Enregistrer le comportement** applique les modifications, dès le prochain message, y compris dans un fil existant. **Charger la base recommandée** prépare une base concise favorisant l’autonomie, la clarté et la vérification, avec ses deux compléments. **Reprendre le profil d’origine** recharge son texte dans le brouillon ; **Rétablir le profil** efface les personnalisations après confirmation.

Une base modifiée remplace le profil ; une base inchangée conserve son héritage et son contexte dynamique. Une base vidée reste vide, sans réinjecter le profil d’origine. Le fichier du profil n’est jamais réécrit. Pour l’API, `promptMode: "append"` reste pris en charge ; `replace` utilise exactement le texte fourni. L’éditeur accepte 100 000 caractères pour la base et 30 000 par complément ; la capacité réelle du modèle reste sa fenêtre de contexte. OPPY ajoute séparément les informations d’environnement, les outils et les instructions du projet. Les permissions de l’agent et les limites du fournisseur se règlent indépendamment du prompt.

La base recommandée privilégie un français idiomatique, avec une grammaire correcte même dans un registre oral. Son complément de discussion autorise le vocabulaire familier et vulgaire adapté à la situation, sans astérisques ni jurons systématiques. Ce réglage de style ne garantit pas la qualité linguistique du modèle : elle se vérifie sur ses réponses réelles.

**Outils et connecteurs › Serveurs MCP** permet d’ajouter des commandes stdio ou des adresses HTTP et d’importer les formats de configuration courants. **Personnaliser les outils** règle les outils intégrés. Ces personnalisations sont dans `data/customization.json` ; les modifications ne réécrivent pas le profil source et prennent effet pour les prochains tours. Les clés et secrets de ces deux fichiers sont stockés en clair : protège le dossier de données et ne le publie pas. Leurs valeurs ne sont pas renvoyées à l’interface.

## Préférences

Fichier `data/prefs.json`, écrit de façon atomique. Une valeur invalide dans le fichier est ignorée (défaut conservé) ; une valeur invalide envoyée par l'interface est refusée avec `Valeur invalide pour « <clé> » : attendu …`.

| Clé | Défaut | Valeurs |
|---|---|---|
| `permission` | `ask` | `ask`, `plan`, `auto` |
| `parallel` | `2` | entier de 1 à 4 |
| `autoCompact` | `80` | entier de 50 à 95 (% de la fenêtre) |
| `notify` | `true` | booléen |
| `sound` | `false` | booléen |
| `autoTitle` | `true` | booléen |
| `allow` | `[]` | 50 motifs au plus, 200 caractères chacun |
| `deny` | `[]` | idem |
| `queue` | `true` | booléen |

```json
{ "permission": "ask", "allow": ["npm test *", "git status", "git diff *"], "deny": ["git push *"] }
```

Les motifs sont des jokers (`*` = n'importe quoi), insensibles à la casse, comparés à la commande entière et à chacune de ses sous-commandes (`&&`, `||`, `;`, `|`). Un `deny` l'emporte toujours ; une commande avec `$(`, backtick, `>` ou `iex` n'est jamais autorisée automatiquement.

Ces préférences sont enregistrées dans `data/prefs.json`, exposées par `GET/PATCH /api/prefs` et appliquées dans le moteur. Les permissions restent propres à chaque conversation quand un choix explicite y a été enregistré. Les travaux parallèles respectent la limite configurée.
