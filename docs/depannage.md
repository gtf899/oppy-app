# Dépannage

Les messages sont ceux du code (relevés dans `server.mjs`, `src/harness.mjs`, `src/connections.mjs`, `src/system.mjs`, `src/workspace.mjs`, `src/mcp.mjs`).

## Démarrage

| Message | Cause | Remède |
|---|---|---|
| `Le port 4318 est déjà occupé. Choisis OPPY_PORT.` | Un autre OPPY (ou programme) écoute déjà | `$env:OPPY_PORT=4320; npm start`, ou fermer l'autre |
| `OPPY utilise déjà ces données. Ouvre son adresse existante ; un second serveur ne peut pas modifier son historique.` | `data/server.lock` appartient à un processus vivant | Ouvrir l'adresse du premier serveur. Deux serveurs sur les mêmes données sont refusés par conception |
| `Verrou OPPY illisible. Vérifie que le serveur est arrêté avant de retirer data/server.lock.` | Fichier de verrou corrompu | Arrêter tout OPPY, supprimer `data/server.lock` |
| Verrou d'un processus mort | Le serveur est tombé | Rien à faire : le verrou orphelin est repris tout seul |
| `Configuration illisible (<fichier>) : …` | JSON invalide dans le profil | Corriger la syntaxe (la position est donnée) |
| `Port invalide.` | `port` hors de 1024 à 65535 | Corriger `port` ou `OPPY_PORT` |
| `Format de données OPPY inconnu.` | `data/atelier.json` d'une autre version | Ne pas modifier le fichier ; restaurer une sauvegarde (`/api/export`) |
| `Seules les adresses HTTP locales sont admises.` | `model.url`, `search.searxng` ou `voice.url` non local | Utiliser `127.0.0.1`, ou `model.allowRemote: true` avec une URL HTTPS pour le modèle seulement |
| `Un modèle distant doit être en HTTPS.` | `allowRemote` avec un autre schéma | Utiliser `https://` |
| `Adresse du modèle invalide.` | URL avec identifiant, requête ou fragment | Mettre la clé dans `model.apiKey` |
| `Cette adresse est un proxy de production : utilise le routeur du modèle directement.` | `model.url` figure dans `forbiddenUrls` | Pointer le routeur, pas le proxy |
| Profil non pris en compte | `OPPY_CONFIG` vers un fichier absent : ignoré | Lire la ligne `Profil :` au démarrage |

## Modèle

| Symptôme | Cause | Remède |
|---|---|---|
| `Serveur du modèle inaccessible. Démarre-le, puis actualise.` | Rien n'écoute sur `model.url` | Lancer le serveur du modèle ; vérifier `http://127.0.0.1:8080/v1/models` |
| Liste de modèles vide | Le serveur ne répond pas à `/v1/models` en moins de 3,5 s | Attendre le chargement, **Actualiser** |
| `Le modèle a refusé la requête (HTTP 500). …` | Le serveur du modèle a échoué (mémoire, modèle non chargé) | Lire le corps du message ; essayer un autre modèle |
| `Le flux du modèle a été interrompu avant sa fin. Tu peux réessayer.` | Coupure en cours de réponse | Renvoyer le message |
| `La réponse a atteint la limite de génération. Réessaie avec une demande plus courte.` | 4 096 tokens en discussion, 8 192 en travail, 16 384 avec **Réfléchir** | Découper la demande |
| `Le modèle a terminé sans réponse visible. Réessaie ou choisis un autre modèle.` | Réponse vide | Réessayer |
| `Ce modèle ne lit pas les images : elles lui sont seulement nommées. …` | Modèle sans vision | Choisir un modèle « vision » |
| `Cette conversation dépasse ce que le modèle peut relire, même résumée. Ouvre une nouvelle conversation.` | Historique trop gros même après résumé | Nouvelle conversation (ou **Dupliquer** puis couper) |
| `Limite de 30 étapes atteinte. Ce qui est fait est conservé ; dis « continue » pour reprendre.` | Plafond d'étapes (8 en discussion) : la dernière étape se fait sans outils et finit en général par une réponse ; l'erreur n'apparaît que si le modèle réclame encore un outil | Écrire « continue » |
| `Déjà fait.` sur une ligne d'outil | Le modèle refaisait exactement la même recherche dans le tour : elle n'est pas relancée | Normal |
| `Délai de 30 minutes atteint.` (10 en discussion) | Plafond de durée | Écrire « continue » |
| `Trop d'outils demandés en une étape (maximum 12).` | Le modèle s'emballe | Réessayer, reformuler |
| `Arguments JSON illisibles : renvoie l'appel avec un JSON valide.` | Modèle faible sur les appels d'outils | Modèle plus capable, ou demande plus simple |
| `Texte introuvable dans le fichier. Relis le fichier et recopie le passage exactement.` | `edit_file` : passage inexact | Normal : le modèle relit et réessaie |

## Travail et commandes

| Message | Remède |
|---|---|
| `Un travail est déjà en cours.` (HTTP 409) | Un seul travail à la fois : attendre ou **Arrêter** |
| `Attends la fin du travail pour changer de dossier.` / `Arrête le travail avant de supprimer cette conversation.` | Arrêter d'abord |
| `Attends la fin du travail pour annuler une modification.` | Arrêter ou attendre |
| `Chemin absolu du dossier requis.`, `Ce dossier n'existe pas.`, `Ce chemin n'est pas un dossier.` | Donner un chemin absolu existant |
| `Une racine de disque est trop large : choisis un dossier de projet.` | Choisir un sous-dossier |
| `Ton dossier personnel entier est trop large : choisis un dossier de projet.` | Idem |
| `Les dossiers système sont exclus.` | Choisir un dossier hors Windows, Program Files, ProgramData |
| `Ce dossier contient des données privées (assistant, profils d'application) : il reste fermé à OPPY.` | Le dossier, ou un de ses enfants, est dans `privateFolders` (ou est `data/`) |
| `Le dossier de travail ne peut pas être un lien.` / `Les liens ne sont pas autorisés.` | Utiliser le vrai dossier |
| `Chemin interdit hors du dossier de travail.`, `Nom de fichier réservé.` | Le modèle a visé hors du projet : refus voulu |
| `Fichier texte de 400 Ko maximum.`, `Ce fichier est binaire.` | Lire par plages de lignes ; un binaire ne se lit pas |
| `Délai de 120 s dépassé : commande arrêtée.` | Plafond 600 s ; serveur de développement : `start_background` |
| `4 processus en arrière-plan au plus : arrête-en un (stop_background).` | Arrêter un processus |
| `Ce processus appartient à une autre conversation.` | Un processus ne se lit que depuis sa conversation |
| `Le sélecteur de dossier a échoué : tape le chemin.` | Coller le chemin à la main |
| Réponse « Refusé. » dans une ligne d'outil | Tu as refusé, ou 15 minutes sans réponse à la carte d'accord |

## Outils externes (MCP)

| Symptôme | Remède |
|---|---|
| Groupe en erreur dans **Connexions** : `Serveur arrêté (code N). …` | Lancer la commande du profil à la main, lire l'erreur (chemin, `npx` absent) |
| `<Groupe> : délai de N s dépassé.` | Augmenter `timeout` (premier démarrage de `npx` : `startTimeout`) |
| `Outil externe inconnu.` (HTTP 404) | Nom absent de `mcpServers` |
| `Outil indisponible ici : mcp__…` | Groupe non chargé dans cette conversation : pastille **Outils** |
| `HTTP 401` | `headers.Authorization` du profil |

## Voix

| Message | Remède |
|---|---|
| `Aucun service de voix configuré.` | Renseigner `voice.url` |
| `Le service de voix ne répond pas.` | Démarrer le service (`/health`) |
| `Un enregistrement audio est attendu.`, `Enregistrement trop court.` | Maintenir l'enregistrement plus longtemps |
| `Transcription refusée (HTTP N).`, `Synthèse refusée (HTTP N).` | Journal du service de voix |
| Micro refusé par le navigateur | Autoriser le micro pour `127.0.0.1` dans les réglages du site. Hors `127.0.0.1` ou HTTPS, le navigateur le bloque |

## Navigateur et accès distant

| Message | Remède |
|---|---|
| `Session navigateur expirée. Recharge la page.` (403) | Le serveur a redémarré : recharger |
| `Hôte non autorisé.` / `Origine refusée.` (403) | Adresse autre que `127.0.0.1`/`localhost` : déclarer le nom `*.ts.net` dans `remote.hosts` |
| `Requête trop volumineuse.` (413) | Pièces jointes trop lourdes (8 Mo par image) |
| `8 pièces jointes au plus.`, `Pièces jointes texte limitées à 200 000 caractères au total.` | Réduire |
| `Format d'image non pris en charge : … (PNG, JPEG, WebP ou GIF).` | Convertir |

## Données

- Tout est dans `data/` : `atelier.json` (conversations), `versions/`, `attachments/`. Sauvegarde : `GET /api/export` ou copie du dossier serveur arrêté.
- Un travail en cours quand le serveur s'arrête est marqué « interrompu » au redémarrage ; l'écrire « continue ».
- `npm run check` vérifie la syntaxe, `npm test` la suite complète.
