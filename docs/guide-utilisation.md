# Utiliser OPPY au quotidien

Parcours des premiers pas vérifié le 15 novembre 2026 sur une installation vierge et un modèle simulé local, sur ordinateur et téléphone. Il ne s’agit pas encore d’un essai d’utilisabilité avec des personnes extérieures.

## Commencer sans connaître OPPY

1. Au premier démarrage, choisir une connexion sur cet ordinateur ou en ligne. Un modèle est le programme qui produit les réponses. Si une connexion fonctionne déjà, la garder.
2. Choisir **Commencer à discuter**. Aucun prénom, usage ou réglage avancé n’est obligatoire. **Personnaliser d’abord** reste disponible pour adapter ces choix.
3. Écrire une demande et cliquer sur **Envoyer**. Dans **Aide et premiers pas**, un exemple remplit la saisie sans l’envoyer ; un brouillon déjà présent est conservé.

Pour agir sur ses fichiers, choisir **Travailler**, puis **Choisir un dossier**. **Espace d’essai** permet de commencer dans le dossier dédié d’OPPY, séparé de ses dossiers personnels. Les commandes autorisées ont toutefois les droits du compte : il ne s’agit pas d’une isolation du système.

L’aide est accessible depuis la navigation, aussi sur téléphone. Elle permet de choisir un dossier ou de vérifier la connexion. Les raccourcis clavier et commandes sont dans une section repliée ; ils sont facultatifs.

## Discuter et travailler

**Discuter** ouvre les conversations avec ton modèle, les pièces jointes, la recherche web et les outils branchés. **Travailler** regroupe les conversations par dossier de projet. La bascule ouvre une page vierge, sauf si une conversation de ce mode travaille encore ou attend ton accord.

Le bouton **Nouvelle conversation / Nouvelle session** crée un nouveau fil ; un travail déjà lancé continue. Tu peux consulter un autre fil ou lancer un second travail dans la limite des préférences (deux par défaut). Chaque réponse, demande d’accord et modification reste attachée à sa conversation. En revenant dans un fil actif de cette fenêtre, son texte en cours redevient visible immédiatement. Un fil actif dans une autre fenêtre est actualisé toutes les deux secondes.

Le modèle et la réflexion se choisissent à un seul endroit : **Réglages → Modèle et ressources**. Le choix vaut pour Discuter comme pour Travailler, pour toutes les conversations, et il est gardé par le serveur (il suit donc d’une fenêtre ou d’un appareil à l’autre). Il s’applique dès le message suivant. La saisie montre seulement le modèle utilisé et, si elle est active, la pastille **Réfléchit** : un clic sur l’un ou l’autre ouvre ce réglage. **Automatique** garde le modèle déjà chargé, sinon celui du profil. Si le modèle choisi ne se charge pas, OPPY passe au modèle du profil et le garde dans les réglages. Les groupes **Outils** se chargent pour la conversation choisie. Les réglages s’ouvrent depuis le bas de la barre latérale ou avec `Ctrl+,`.

## Écrire sans perdre son brouillon

Le texte non envoyé est conservé par conversation dans ce navigateur, y compris après rechargement. Chaque nouveau fil possède aussi son brouillon par mode et dossier. Les pièces jointes non envoyées sont retrouvées lors d’une navigation dans la même page ; elles ne sont pas restaurées après rechargement.

`Entrée` envoie ; `Maj+Entrée` ajoute une ligne. `Ctrl+↑` rappelle un ancien message envoyé sans toucher à l’historique de la conversation ; `Ctrl+↓` revient jusqu’au brouillon d’origine. `↑` seul dans une saisie vide reprend le dernier message pour le modifier et retire l’échange suivant, comme auparavant.

Pendant un travail, la saisie reste utilisable si la **File d’attente** est activée. Envoie pour préparer le message suivant : il apparaît au-dessus du champ, avec la possibilité de le retirer. Il part après une fin réussie si tu es toujours dans cette conversation et que le champ est vide. Après une erreur, un arrêt, ou si tu es dans un autre fil, il attend : **Envoyer le suivant** permet de continuer volontairement. Dix messages en attente au maximum, liés à leur conversation. La file texte est conservée dans ce navigateur après rechargement ; son envoi reste volontaire après une interruption.

## Ouvrir un projet et donner du contexte

En mode **Travailler**, la pastille de dossier ouvre le sélecteur Windows, les chemins collés et les dossiers récents. Sans dossier, le travail se fait dans `workspace/`.

Tape `@` puis une partie du nom : les fichiers du projet sont proposés. Flèches pour choisir, Tab ou Entrée pour insérer. Les chemins contenant des espaces sont entourés de guillemets. Le serveur relit la mention dans le dossier de travail au moment de l’envoi. Les résultats d’une ancienne recherche ne remplacent pas le menu d’un autre projet.

Le trombone, le collage et le dépôt joignent jusqu’à huit fichiers : texte limité à 200 000 caractères au total côté serveur ou images de 8 Mo. Les instructions du projet, skills et commandes personnelles déjà configurés continuent à être utilisés.

## Choisir les permissions

Cliquer sur la permission ouvre trois choix accompagnés de leur explication. Ouvrir ce choix ne change pas le mode actif. `Maj+Tab` permet aussi de les parcourir rapidement :

| Mode | Comportement |
|---|---|
| Sur accord | Les commandes attendent ton accord, sauf règle d’autorisation déjà enregistrée |
| Lecture seule | Exploration sans écriture ni commande |
| Automatique | Exécution sans accord pour les commandes permises ; les règles d’interdiction restent applicables |

Tu peux choisir le mode avant le premier message : il est enregistré dans la nouvelle session. Les sessions existantes gardent leur choix. Les préférences définissent le défaut des nouvelles sessions.

Une carte d’accord affiche la commande ou l’outil demandé : **Autoriser**, **Toujours pour cette conversation**, **Refuser**. Tu peux aller consulter un autre fil puis revenir répondre. Un échec réseau laisse les boutons disponibles pour réessayer.

## Relire et reprendre

Les lectures, commandes, sorties et différences apparaissent dans le fil et le panneau **Activité**. **Annuler cette modification** restaure un fichier ; les anciennes versions sont conservées. `/diff` affiche le diff git ; `/undo` annule les modifications de fichiers suivies dans la conversation.

**Revenir ici**, à côté d’un de tes messages, ouvre un choix : retirer la suite de la conversation, ou retirer la suite et annuler les fichiers correspondants. Le message choisi revient dans la saisie avec ses pièces jointes. Les commandes shell ne sont pas annulées par cette opération.

Après une erreur ou une interruption, le bouton **Reprendre** envoie `/resume`. S’il y a déjà un brouillon, il te laisse le conserver ou l’envoyer d’abord. `Échap` ferme le menu ou la fenêtre ouverte avant d’interrompre le travail courant ; le bouton **Arrêter** reste disponible.

## Commandes et navigation

| Geste | Effet |
|---|---|
| `/` dans la saisie | Commandes natives et personnelles ; navigation au clavier |
| `/help`, `?` hors saisie | Aide et raccourcis |
| `/clear` | Nouveau fil, sans supprimer le précédent |
| `/rename titre` | Renommer ; sans titre, ouvre le dialogue |
| `/copy`, `Ctrl+Maj+C` | Copier la dernière réponse |
| `/export`, `Ctrl+Maj+E` | Exporter en Markdown |
| `/memory` en travail | Ouvrir le fichier `AGENTS.md` du projet, s’il existe |
| `/status`, `/diff`, `/compact` | État, diff git et résumé de contexte |
| `/plan`, `/auto`, `/ask` | Changer de permission dans un travail |
| `/init` | Demander au modèle de créer ou compléter `AGENTS.md` |
| `/resume`, bouton Reprendre | Continuer un travail |
| `!commande`, `# note` en travail | Commande directe avec permissions, note dans `AGENTS.md` |
| `N` hors saisie | Nouveau fil du mode courant |
| `Ctrl+K` | Recherche dans les conversations |
| `/` hors saisie | Revenir au fil et placer le curseur dans la saisie |

Les commandes d’interface (`/help`, `/rename`, `/copy`, `/export`, `/clear`, `/memory`) n’appellent pas le modèle. `/compact` et `/init` peuvent l’appeler. Export JSON, duplication, épinglage et archivage restent accessibles depuis les actions de conversation.

## Vérification et limites

Cette passe est vérifiée par 464 tests automatisés du projet et 16 parcours dans Chrome/Edge avec un modèle simulé, sur des données jetables. Les captures bureau et mobile sont dans `output/journeys/`. La vue de 375 px ne déborde pas horizontalement.

Le nombre de travaux en parallèle ne garantit pas que le serveur du modèle les traite simultanément. La fermeture ou le rechargement d’une page peut interrompre ses flux actifs. Les notifications système nécessitent une autorisation du navigateur déjà accordée ; le suivi dans la barre latérale et les cartes d’accord restent utilisables sans elles. Aucun transfert d’historique depuis l’ancien environnement, benchmark avec le vrai modèle ou essai Linux/macOS n’a été réalisé pendant cette passe.
