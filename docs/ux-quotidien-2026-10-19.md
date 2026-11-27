# OPPY au quotidien — passe du 19 octobre 2026

## Retrouver les réglages

Ouvre **Réglages IA** en bas de la navigation, ou utilise **Ctrl+,**. Chaque section explique ce qu’elle règle. Sur téléphone et tablette, le sélecteur de section remplace la longue liste latérale ; la recherche reste disponible.

- **Modèle et ressources** : le modèle sélectionné sert au prochain message de la conversation ouverte. Le modèle de démarrage vient de `model.default` dans le profil de configuration ; le menu de cette page ne modifie pas ce fichier. La réflexion est conservée dans ce navigateur.
- **Comportement** : permissions des nouveaux travaux, nombre de travaux simultanés, seuil de résumé, file d’attente, titres et notifications. Les changements sont enregistrés immédiatement ; la ligne affiche l’enregistrement ou l’erreur. Une valeur numérique vide ou hors limites reste signalée dans la page.
- **Permissions** : règles de commandes et test sans exécution. Le mode de chaque travail reste accessible par sa pastille ou **Maj+Tab**.
- **Personnalité et mémoire** : disponibilité du profil, de la mémoire, de la recherche et, si elle existe, de l’option « Sa vie ».
- **Profils locaux** : noms et niveaux préparatoires. Les niveaux ne constituent pas encore un contrôle d’accès ; la page le dit avant les formulaires.

Un motif de commande non envoyé reste dans la page après navigation ou actualisation des connexions. Une panne de configuration affiche une erreur et un bouton Réessayer, au lieu d’un faux écran vide.

## Lire un travail

L’accueil de discussion ne réserve plus une colonne à une activité vide. Une conversation ouverte affiche son titre. Le panneau d’activité reste disponible pendant les conversations et les travaux selon sa préférence d’affichage.

Les actions consécutives sont regroupées. Un groupe terminé est replié ; son résumé donne le nombre d’actions et la dernière action. Une demande d’accord garde le groupe ouvert, même après une tentative de repli. Les erreurs restent exposées. Les détails de fichier, diff, sortie et annulation restent accessibles en ouvrant le groupe.

Pendant une réflexion, le repli affiche une durée et un aperçu. Il reste replié par défaut et peut être ouvert pour lire le texte. La durée affichée pendant le flux n’est pas enregistrée dans l’historique ; à la réouverture d’une conversation, le texte de réflexion reste disponible sous « Réflexion ».

Si le modèle ne répond pas, l’avertissement propose **Réessayer** et **Réglages du modèle**, sans effacer la saisie.

## Sauvegarder et restaurer

Dans **Données**, **Sauvegarder** télécharge un JSON contenant l’historique, les profils, les dossiers récents et les préférences. Ce fichier n’embarque pas les images jointes, les anciennes versions de fichiers, les résultats longs conservés ni les fichiers des projets. Il ne remplace donc pas une copie du dossier de données et des projets.

Pour restaurer, choisis un fichier JSON (50 Mo au plus dans l’interface). OPPY vérifie le fichier puis affiche ce qu’il peut ajouter. **L’aperçu ne modifie rien.** Le bouton **Ajouter ce qui manque** confirme une fusion ; les conversations existantes restent conservées. Le mauvais JSON reçoit une erreur dans la page. Les refus de dossiers et les entrées illisibles sont expliqués dans l’aperçu. Les anciens exports sont reconnus.

L’interface ne propose pas de remplacement global. L’API dispose d’un mode de remplacement avec copie de sécurité, réservé aux usages avancés.

## Vérifications de cette passe

Avec données synthétiques et fournisseur simulé, sans lecture des conversations personnelles :

- Contrôle syntaxique réussi et **490 tests automatisés réussis** avec le Node 22.23.2 utilisé par le service. L’arrêt immédiat d’un processus Windows a son test de régression ; le blocage de la suite observé avant cette passe est corrigé.
- 23 parcours de conversation : brouillons, concurrence, navigation pendant un flux, accords, reprise, file, mentions, raccourcis et annulations.
- 20 parcours de flux : pannes, interruptions, réflexion, plans, fichiers, clavier, mobile et conversation de 500 messages.
- 13 parcours de réglages : quinze sections, validation, enregistrement réel, brouillons de motifs, profils, restauration guidée et absence de débordement à 768, 375 et 320 pixels.
- 5 parcours de groupes d’outils : repli, ouverture, accord toujours visible, état de l’outil en attente et téléphone.

Commandes :

```powershell
npm run check
npm test
node tests/e2e-ui/journeys.mjs --no-shots
node tests/e2e-ui/journeys-live.mjs
node tests/e2e-ui/settings-journeys.mjs
node tests/e2e-ui/thread-journeys.mjs
```

Les captures synthétiques bureau et mobile des réglages sont dans `output/settings-journeys/`. Les limites générales restent celles du projet : application locale personnelle, commandes avec les droits du processus, Windows vérifié ; aucune certification multi-utilisateur, Linux/macOS ou de sécurité complète n’est déduite de ces parcours.
