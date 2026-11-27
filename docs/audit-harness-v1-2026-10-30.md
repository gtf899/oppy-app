# Vers une V1 livrable — audit du 30 octobre 2026

## Références et décisions

- [Codex comme plateforme](https://developers.openai.com/blog/codex-as-a-platform) sépare la boucle, les événements, la politique d'exécution et l'application. OPPY conserve ses permissions dans le moteur ; l'interface ne constitue pas la barrière de sécurité.
- [Travaux longs avec Claude](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents) souligne la nécessité de garder un état de travail explicite entre contextes. OPPY conserve le plan après compression et répare l'historique des appels interrompus. Un appel sans résultat enregistré peut avoir eu des effets : il faut les vérifier avant de le relancer.
- [Permissions OpenCode](https://opencode.ai/docs/agents/) distingue autoriser, demander et refuser. OPPY propose ses propres modes et règles, mais un shell autorisé garde les droits du compte : voir [sécurité](securite.md).
- [Architecture OpenHands](https://github.com/OpenHands/docs/blob/main/sdk/arch/design.mdx) distingue moteur, outils, espace de travail et serveur. OPPY ne prétend pas fournir l'isolation système d'un conteneur.

Ces références éclairent les choix ; elles ne démontrent pas une parité de qualité.

## Contrôles de cette intervention

- Interruption et redémarrage : résultat d'un appel incomplet déclaré inconnu, y compris après import d'une sauvegarde. Un test interrompt une action après une écriture effective.
- Archive : les dépendances des tests du banc sont incluses ; les skills distribués sont sélectionnés explicitement. La suite de tests de la copie extraite est exécutée séparément.
- Banc réel : le scénario du gros journal accepte aussi les séparateurs de milliers français, sans accepter un autre nombre. Le scénario d'écriture de tests utilise désormais le bilan TAP de Node, y compris les tests `it`, et refuse les tests ignorés. Les anciens rapports peuvent contenir des faux échecs.
- Une question laissée sans réponse interrompt maintenant le banc non interactif et ne devient pas un faux succès.
- La documentation de la limite d'étapes et de la résolution DNS a été rapprochée du code actuel.

## Mesures

Sous Windows et Node 24.15.0, `npm test` passe 748 tests ; les 24 parcours d'interface et les 14 contrôles de l'archive passent. La copie source extraite, avant les derniers ajustements du banc, passe 744 tests et en ignore deux liés au profil personnel et au compagnon absents de la distribution. Une exécution ultérieure de la copie finale a toutefois échoué et est restée bloquée sur le test d'arrêt immédiat des processus de fond ; elle a dû être interrompue. Ce comportement intermittent reste à diagnostiquer et interdit de présenter la suite de la copie finale comme entièrement validée.

Avec un modèle local de 27 milliards de paramètres quantifié en 2 bits, un passage des 14 scénarios annonce 11 réussites. Le résultat `write-tests` est un faux échec : le fichier produit contient cinq tests `it` verts, et le verdict corrigé le confirme ; un nouvel essai de ce scénario réussit également. Les deux autres scénarios restent non réussis : la demande de suppression attendait une réponse humaine (fichier préservé) et le jeu a lancé un serveur au premier plan, sans terminer avant 180 s. La syntaxe du jeu était valide, mais sa jouabilité n'a pas été vérifiée. Les rapports originaux sont conservés dans `output/bench/` ; ils ne sont pas réécrits rétroactivement.

Une comparaison ciblée, une fois par tâche, avec le même modèle et les mêmes projets synthétiques donne : OPPY 3/3 pour correction de bug, ajout de fonction et écriture de tests (le troisième est le rejeu corrigé) ; OpenCode 2/3, son scénario de tests n'ayant pas donné de bilan exploitable après une erreur d'outil. Les prompts, outils et réglages diffèrent, et ces trois essais ne démontrent aucune supériorité générale. Aucun benchmark du modèle réel n'est remplacé par les tests simulés.

## Limites pour une V1

Le numéro reste **0.5.0-beta.1** : il ne suffit pas de le changer pour prouver une V1. Il reste notamment à valider la fiabilité sur des tâches longues et des projets réels, les comparaisons reproductibles avec d'autres outils et l'usage sur une durée prolongée. Le banc synthétique seul ne prouve ni la qualité générale ni la sécurité complète. La plateforme vérifiée reste Windows ; la distribution ne comprend pas le modèle et ne constitue pas un bac à sable système.
