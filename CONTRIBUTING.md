# Contribuer à OPPY

Les contributions, rapports de bugs et améliorations de documentation sont bienvenus. Le code propre à OPPY et les contributions sont distribués sous [licence Apache 2.0](LICENSE). En proposant un changement, tu confirmes disposer des droits nécessaires pour le proposer sous cette licence.

## Développement local

Installer Node.js 22.13 ou plus récent, ouvrir `atelier/` (ou la racine d’une distribution autonome), puis lancer `npm start`. Il n’y a pas de dépendance npm à installer. La connexion à un modèle est facultative pour les tests automatisés.

```sh
npm run check
npm test
npm run test:ui
npm run verify:dist
```

Les tests utilisent des données jetables et des modèles simulés. Les parcours navigateur demandent Chrome ou Edge ; `OPPY_BROWSER` peut désigner son exécutable. Les tests d’installation démarrent une copie extraite sur un port libre et n’utilisent pas les données de l’instance personnelle.

## Proposer un changement

Décrire le problème concret, le comportement obtenu et les contrôles effectués. Ajouter un test lorsque le changement corrige un défaut de logique, de persistance ou de protocole. Préserver les conversations existantes et les anciens noms de configuration. Éviter les dépendances pour les fonctions couvertes par Node.

Une extension d’outil doit être visible dans les réglages, respecter les modes de permission et vérifier ses entrées. Une nouvelle ressource tierce doit conserver sa licence. Les fichiers publics sont sélectionnés explicitement dans le constructeur de distribution ; y ajouter les nouveaux documents ou ressources nécessaires.

Ne jamais joindre `data/`, `.env`, `oppy.config.json` (ou ses anciens noms), des clés, conversations, chemins personnels ou journaux de projets à un rapport. Pour une faille sensible, suivre [SECURITY.md](SECURITY.md).

La procédure de livraison et de mise à jour est dans [docs/distribution.md](docs/distribution.md).
