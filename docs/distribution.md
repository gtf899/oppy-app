# Livraison de la V1

Version préparée : **1.0.0**, code propre à OPPY sous licence Apache 2.0. L’archive source est autonome : Node.js 22.13+ et un navigateur suffisent au démarrage, sans installation npm. Le modèle et les serveurs MCP se configurent séparément.

## Construire et vérifier

Depuis `atelier/` (ou la racine de la distribution autonome) :

```sh
npm run check
npm test
npm run test:ui
npm run verify:dist
```

`verify:dist` construit le ZIP réel, l’extrait dans un chemin contenant des espaces, vérifie chaque empreinte du manifeste puis démarre cette copie avec un modèle HTTP simulé. Il contrôle la discussion, l’écriture dans un projet choisi, le refus d’une commande, la sauvegarde, l’export, le verrou et la persistance après redémarrage. Sur Windows, il contrôle aussi le lanceur détaché et son script d’arrêt.

Les sorties sont `dist/oppy-1.0.0.zip`, son empreinte `.zip.sha256`, une copie source propre dans `dist/source-*/oppy-1.0.0/` et le rapport `dist/verification.json`. Le rapport nomme la plateforme réellement testée. `npm run dist` construit seulement ; il ne prouve pas le fonctionnement.

Le contenu est sélectionné explicitement dans `scripts/build-release.mjs`. Données, secrets, profils privés, configuration privée, historique git de la suite, outils internes, pages de coordination et expériences sont exclus. Les mêmes fichiers produisent un ZIP identique ; chaque fichier livré a une empreinte SHA-256.

## Plateformes et prérequis

Windows est vérifié localement. Le lancement source et le vérificateur d’installation sont portables ; les jobs GitHub Actions Linux et macOS exercent ce contrat lorsqu’ils s’exécutent. Ne pas annoncer leur réussite sans leur résultat. Le compagnon de bureau, les raccourcis et certains sélecteurs natifs restent propres à Windows. Un sélecteur dans l’interface permet de parcourir les dossiers sans sélecteur Windows.

Aucun modèle, Node.js embarqué, installeur système, bac à sable OS ou service multi-utilisateur n’est livré. Les tests simulés ne prouvent pas la qualité d’un modèle réel. Les API natives des fournisseurs sont couvertes par des tests de protocole ; leurs comptes et accès ne sont pas fournis.

## Publier

Suivre [la procédure de publication](publication.md). Le dépôt courant possède déjà un distant configuré ; ne pas en inventer un autre. La distribution propre permet aussi de préparer un dépôt autonome, si le propriétaire le demande. La licence de l’archive ne s’étend pas automatiquement aux projets voisins de la suite.

Le workflow fourni vérifie Windows avec Node 22 et 24, et l’installation source sur Linux et macOS avec les mêmes versions. Dans le monorepo, il se trouve aussi à la racine `.github/workflows/verify.yml` ; dans l’archive autonome, il est directement à la racine du produit. Il ne publie pas automatiquement de release ou de paquet npm.

## Mise à jour et retour arrière

Arrêter OPPY et sauvegarder **tout `data/`**, le bac à sable `workspace/` et le profil privé s’il existe (`oppy.config.json`, ses anciens noms ou le fichier désigné par `OPPY_CONFIG`). Si `OPPY_DATA` est défini, sauvegarder le dossier qu’il désigne à la place de `data/`. Le dossier de données contient notamment les conversations, versions de fichiers, personnalisations et connexions enregistrées, qui peuvent contenir des secrets. Les projets choisis ailleurs sur le disque restent à sauvegarder séparément. Extraire la nouvelle version dans un autre dossier, puis y recopier ces éléments. Ne jamais démarrer deux versions sur les mêmes données.

Pour revenir en arrière, reprendre l’ancienne version avec sa sauvegarde prise avant mise à jour. Ne pas écraser l’unique copie d’un historique. L’export de conversations ne remplace pas la sauvegarde complète des réglages et clés.
