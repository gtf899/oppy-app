# Sécurité

Modèle de menace : OPPY est un outil personnel sur ta machine. Il te protège des **erreurs et des dérives du modèle** et des **pages web hostiles** ; il ne protège pas d'un **programme déjà malveillant** sur ta machine, ni de ce que **tu autorises**.

## Ce qu’OPPY protège

| Risque | Protection | Où |
|---|---|---|
| Un site web ouvert dans ton navigateur parle à OPPY | Écoute sur `127.0.0.1` ; en-tête `Host` vérifié (anti-DNS rebinding) ; `Origin` et `Sec-Fetch-Site` vérifiés ; jeton de session obligatoire sur toute requête qui modifie | `server.mjs` |
| Page d’OPPY détournée (XSS) | Markdown du modèle sans HTML interprété, liens http(s) seulement, CSP stricte (`script-src 'self'`, pas de cadre) | `public/markdown.js`, `server.mjs` |
| Le modèle sort du dossier de projet | Chemins relatifs seulement ; `..`, chemins absolus, noms réservés Windows, flux alternatifs, liens et jonctions refusés | `src/workspace.mjs` |
| Projet trop large ou sensible | Refus : racine de disque, dossier personnel entier, dossiers système, `privateFolders` et leurs parents, `data/` d’OPPY | `src/system.mjs` |
| Le modèle lance n'importe quoi | `run_command` et `start_background` attendent ton accord ; un accord vaut pour une commande, ou pour la conversation (**Toujours**) | `src/harness.mjs` |
| Le modèle casse un fichier | Chaque `write_file` / `edit_file` garde l'ancienne version dans `data/versions/` ; annulation par modification | `src/workspace.mjs` |
| Le modèle lit le réseau local | `web_fetch` refuse `localhost`, `.local`, `.internal`, `.ts.net`, les adresses privées, y compris après résolution DNS ; les redirections ne sont pas suivies automatiquement | `src/system.mjs` |
| Une page ou un fichier donne des ordres au modèle | Le prompt indique que pages, fichiers et résultats d'outils sont des données ; les instructions écrites n'étendent aucune autorisation | `src/harness.mjs` |
| Fuite de la clé du modèle | Elle reste dans le serveur ; elle n'est jamais envoyée au navigateur | `src/connections.mjs` |
| Deux serveurs sur les mêmes données | Verrou `data/server.lock` | `server.mjs` |
| Accès distant | `*.ts.net` en HTTPS seulement ; aucun autre hôte | `src/remote.mjs` |
| Services locaux | Voix, SearXNG : adresses HTTP locales seulement | `src/connections.mjs` |
| Sous-agent | Lecture seule, sans commande | `src/harness.mjs` |

## Ce qu’OPPY ne protège pas

| Limite | Conséquence |
|---|---|
| **Pas de bac à sable système** | Une commande autorisée s'exécute avec tes droits, dans ton PowerShell (`-ExecutionPolicy Bypass`), avec ton environnement (y compris `OPPY_API_KEY` s'il est défini). Elle peut sortir du dossier du projet |
| **« Toujours »** | Autorise toutes les commandes de la conversation, pas seulement celle affichée |
| Écritures sans accord | `write_file` et `edit_file` ne demandent rien : un fichier de script ou de configuration modifié sera exécuté plus tard par toi ou par un outil de build |
| Injection par le contenu | Rien n'empêche un modèle de suivre une consigne cachée dans une page ou un `README`. Le seul rempart est ton accord sur les commandes : lis-les |
| Instructions du projet | Un `AGENTS.md` ou `CLAUDE.md` d'un dépôt cloné entre dans le prompt tel quel |
| Autre programme sur ta machine | `GET /api/bootstrap` donne le jeton à tout appelant local, et les routes de lecture (conversations, fichiers du projet) n'exigent pas de jeton. Un programme déjà lancé sous ta session peut tout faire |
| Autres comptes de la machine | Même chose : le port local est joignable par eux |
| Données au repos | `data/atelier.json`, `data/versions/`, `data/attachments/` en clair, comme `oppy.config.json` (clé API). Pas de chiffrement |
| Contenu envoyé au modèle | Tout ce que le modèle lit (fichiers, sorties de commandes, pages) part vers `model.url`. Avec `allowRemote`, ce sera un serveur distant |
| Résolution DNS de `web_fetch` | Les adresses sont vérifiées, puis la connexion utilise une adresse vérifiée ; une redirection nécessite une nouvelle validation |
| MCP | Un serveur MCP s'exécute avec tes droits ; `approval: false` supprime la demande d'accord |
| Niveaux d'utilisateur | Enregistrés, **n'appliquent rien** pour l'instant |
| Accès par téléphone | Quiconque atteint le relais HTTPS atteint OPPY avec le même jeton : limite l'accès à ton réseau privé |
| Mode « plan », règles `deny`, hooks | Branchés dans le moteur. Ce sont des protections applicatives ; ils ne constituent pas une isolation système. Un hook configuré s'exécute lui-même avec tes droits |

## Conseils

- Garde l'accord par commande ; réserve **Toujours** à un projet jetable.
- Ne mets pas de secrets dans un projet que le modèle lit.
- Ajoute à `privateFolders` ce qui ne doit jamais être ouvert.
- Un modèle distant voit ton code : choisis-le comme tu choisirais un prestataire.
- Pour un vrai cloisonnement, lance OPPY dans une machine virtuelle ou un compte dédié.
