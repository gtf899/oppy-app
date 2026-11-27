# Publier OPPY sur GitHub

État de la préparation : 7 novembre 2026. Version du produit : **1.0.0**, sous [licence Apache 2.0](../LICENSE). La présence du code et des workflows ne prouve pas une publication distante ni la réussite d’une CI.

## Livrable public

Le ZIP construit par `npm run dist` contient une copie autonome sélectionnée explicitement : code, interface, documentation publique, tests, skills intégrés et add-ons génériques. Il exclut l’historique git de la suite, les données, profils privés, clés, journaux et services personnels. `npm run verify:dist` exerce l’archive extraite ; [procédure détaillée](distribution.md).

Le dépôt de travail a déjà une destination distante configurée. La vérifier avec `git remote -v` avant l’envoi ; conserver cette destination et les autorisations du propriétaire. Ne pas créer de nouveau dépôt externe ou changer sa visibilité implicitement. Une archive de livraison n’accorde pas de licence aux autres projets de la suite.

## Vérifications avant une release

1. Lancer syntaxe, tests et parcours navigateur, puis `npm run verify:dist` sur le commit final.
2. Relire le manifeste et les exclusions. N’envoyer ni `data/`, ni profils, ni connexions privées.
3. Relire [les notes V1](v1-release.md), les [mentions tierces](../THIRD_PARTY_NOTICES.md), la [licence](../LICENSE), le changelog et les limites annoncées.
4. Pousser le commit autorisé sur le distant existant et attendre les résultats des workflows. Une validation locale Windows ne vaut pas validation Linux/macOS.
5. Lorsque la publication est décidée, créer un tag `v1.0.0` sur le commit vérifié, puis une release GitHub avec le ZIP et son `.sha256`. Aucune publication automatique n’est déclenchée par les scripts fournis.
6. Retélécharger le ZIP publié et comparer son SHA-256 avant d’annoncer le téléchargement public.

## Dépôt autonome facultatif

Si un dépôt dédié est demandé, utiliser exclusivement `dist/source-*/oppy-1.0.0/` comme racine propre, sans recopier le `.git` de la suite. L’archive fournit déjà README, licence, documentation, tests et workflow à la bonne place. La destination de ce dépôt reste une décision explicite du propriétaire.

Le paquet est marqué `private` pour éviter une publication npm accidentelle. Le mode de distribution prévu est l’archive ou les sources Git ; aucune commande d’installation npm globale n’est promise.
