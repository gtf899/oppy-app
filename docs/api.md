# API locale d’OPPY

Adresse par défaut : `http://127.0.0.1:4318`. Les routes sont destinées à
l'interface locale, sans garantie de stabilité entre versions.
Il ne s'agit pas d'un service multi-utilisateur ni d'une API publique Internet.

`GET /api/bootstrap` fournit version, nom de l'assistant, préférences et jeton.
Les requêtes de modification exigent `X-Atelier-Token: <jeton>` et un corps
JSON avec `Content-Type: application/json`, sauf l'audio brut de transcription.
Les contrôles Host/Origin restent applicables. Les lectures peuvent exposer
du contenu privé aux programmes locaux : voir [sécurité](securite.md).

| Route | Usage |
|---|---|
| `GET /api/status` | Disponibilité du modèle et des services facultatifs ; `load` donne l'état du chargement en cours (`loading`, `loaded`, `deferred`, `paused`, `failed`) |
| `GET /api/settings` | Informations de configuration destinées à l'interface |
| `GET /api/setup` | Aide au démarrage : connexion actuelle (sans la clé), `needed` quand aucun modèle ne répond, fichier qui sera écrit, serveurs locaux et services en ligne connus |
| `GET /api/connections` | Connexions enregistrées et active ; les clés ne sont jamais retournées |
| `POST /api/connections` | Enregistrer `{label, provider ou url, apiKey, model, protocol}` et activer ; `id` modifie une entrée. La clé omise conserve celle de l’entrée si son adresse ne change pas |
| `POST /api/connections/:id/activate`, `DELETE /api/connections/:id` | Activer ou retirer une connexion ; la connexion active ne peut pas être supprimée |
| `GET /api/customization` | Instructions, aperçu et outils intégrés ; définitions MCP avec valeurs de secrets masquées |
| `PATCH /api/customization/assistant` | Mettre à jour `{name, systemPrompt, promptMode, chatInstructions, workInstructions}` ; `null` rétablit le profil |
| `PUT`, `DELETE /api/customization/mcp/:name` | Enregistrer ou retirer une définition MCP. Les valeurs vides d’environnement ou d’en-tête conservent les secrets masqués ; `null` retire la valeur |
| `POST /api/customization/mcp/import` | Importer `{mcpServers: {...}}`, `{mcp: {...}}` ou `{servers: {...}}` après validation de tout le lot |
| `PATCH /api/customization/tools/:name` | Modifier `{enabled, modes, description}` pour un outil intégré ; `null` rétablit ses valeurs par défaut |
| `POST /api/setup/detect` | Interroge les ports habituels des serveurs locaux et renvoie ceux qui répondent avec leurs modèles |
| `POST /api/setup/test` | `{ provider }` ou `{ url }`, avec `apiKey` facultative : liste les modèles proposés, sans rien enregistrer |
| `POST /api/setup/save` | Même corps plus `model` : écrit la section `model` du fichier personnel et bascule la connexion sans redémarrer (refusé pendant un travail) |
| `POST /api/setup/openrouter`, `GET /api/setup/openrouter?state=` | Démarre la connexion à un compte OpenRouter (adresse d'autorisation à ouvrir) puis suit son état (`waiting`, `done`, `error`) |
| `GET /connexion/openrouter` | Retour d'OpenRouter : seulement sur ce PC, avec un `state` distribué par ce serveur, une fois ; redirige vers `/connexion.html` |
| `GET`, `PATCH /api/prefs` | Préférences persistantes ; changer `model` charge aussitôt ce modèle sur un routeur llama.cpp, après la réponse en cours s'il y en a une |
| `POST /api/model/load` | Charge maintenant le modèle utilisé ; `{ "reload": true }` le décharge d'abord (bouton « Recharger ») |
| `GET`, `POST /api/automations` | Liste ou crée une automatisation : `{ name, prompt, mode, folder, permission, schedule }`, avec `schedule` = `{ kind: "every", minutes }` (15 min au moins) ou `{ kind: "daily", time: "HH:MM", days: [0-6] }` ; `permission: "auto"` seulement depuis ce PC |
| `PATCH`, `DELETE /api/automations/{id}` | Modifie (dont `enabled`) ou supprime une automatisation ; ses conversations restent |
| `POST /api/automations/{id}/run` | La lance tout de suite (refusé pendant une autre réponse) ; renvoie `{ session }` |
| `GET`, `POST /api/sessions` | Lister ou créer une conversation |
| `GET`, `PATCH`, `DELETE /api/sessions/:id` | Lire, modifier ou supprimer un fil inactif |
| `POST /api/sessions/:id/run` | Envoyer `{text}` ; réponse en événements SSE |
| `POST /api/sessions/:id/cancel` | Arrêter le tour en cours |
| `POST /api/sessions/:id/approve` | Décision `{callId, decision}` : `allow`, `always`, `deny` |
| `GET /api/sessions/:id/export?format=md` | Export Markdown du fil |
| `GET /api/backup` | Sauvegarde portable des données prises en charge |
| `POST /api/restore` | Prévisualiser ou restaurer une sauvegarde selon les options de l'interface |
| `GET /api/files?session=:id` | Fichiers du dossier de travail du fil |
| `GET /api/git?folder=...` | Branche et nombre de changements si Git est installé |
| `GET /api/folders/browse[?path=...&files=1]` | Explorateur de dossiers : sans `path`, les racines (`bac à sable` puis `folderRoots`) ; avec, ses sous-dossiers (`selectable`, `reason`, `modified`, `parent`) et, avec `files=1`, ses fichiers ; refusé hors des racines ou dans un dossier privé |
| `POST /api/folders/create` | `{parent, name}` : nouveau dossier vide sous une racine (mêmes règles), nom Windows valide |
| `GET /api/models-bench` | Campagne du banc des modèles : état, critères, rapport ([guide](choisir-modele.md)) |
| `PUT /api/models-bench/criteria` | Enregistrer les critères (vérifiés) |
| `POST /api/models-bench/start`, `/stop` | Lancer `{phase, criteria, refresh}` dans un processus à part, ou demander l'arrêt |

Les identifiants de conversation sont des UUID. Créer avec `{mode: "chat"}`
ou `{mode: "work", folder: "C:\\projets\\exemple", permission: "ask"}`.
Le dossier doit exister et satisfaire les protections de chemins.
Le serveur résout le modèle depuis les Réglages ; le paramètre `model` de
`run` permet une sélection explicite pour ce message.

Les erreurs renvoient du JSON `{error: "..."}` avec un code HTTP adapté.
Les routes de connexions et de personnalisation sont réservées à l’accès
local ; leurs changements sont refusés pendant un travail ou une autre
modification de configuration. Elles ne renvoient pas les clés enregistrées.
Une réponse SSE commencée rapporte ses événements et erreurs dans le flux.
Les tests `server-routes.test.mjs`, `engine.test.mjs` et `backup.test.mjs`
illustrent des appels sur des serveurs jetables.
