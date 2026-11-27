# Renforcement du harness — 16 octobre 2026

149 améliorations ciblées sont implémentées et vérifiées ci-dessous. La granularité est celle d’un comportement observable : validation d’un argument, compatibilité de flux, récupération après incident, conservation d’un résultat ou correction de fonctionnement. Ce ne sont pas 149 grandes fonctionnalités indépendantes. Les tests de préservation de comportements déjà corrects ne sont pas comptés.

Le but est de rapprocher OPPY de la fiabilité d’un harness de référence. La documentation officielle décrit notamment la boucle d’agent, l’état des conversations, les événements et les interactions avec les outils ([OpenAI : Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)). Cette livraison renforce une partie de ces fondations ; elle ne démontre pas la parité de performance ou de qualité avec Codex.

## Changements structurants

- `src/protocol.mjs` : décodeur SSE incrémental et borné, assembleur d’appels commun aux deux boucles, sérialisation JSON et aperçu tronqué exploitable.
- `src/tool-guard.mjs` : validation des schémas des outils natifs avant les hooks et avant l’exécution ; messages permettant au modèle de corriger ses arguments.
- `src/resilience.mjs` : deux reprises au maximum pour les erreurs réseau temporaires et HTTP 408, 429, 500, 502, 503, 504. Attente exponentielle ou Retry-After, plafonnée à dix secondes, annulable. Aucun rejeu après réception d’un flux, aucune réexécution automatique des outils.
- `src/harness.mjs` : intégration dans la boucle principale, les résumés et les sous-agents ; identifiants uniques dans l’historique ; annulation des tours à la fermeture ; sauvegarde après chaque résultat d’outil.
- `read_tool_result` : récupération par pages des résultats longs, disponible en discussion, travail et sous-agent quand un dossier de données est configuré. Présentation française dans le journal d’outils.
- `public/voice.js` : événements de fin émis une seule fois et détection sur le niveau brut du micro ; le lissage reste réservé à l’indicateur visuel.
- `src/summaries.mjs` : nettoyage des titres préfixés suivis de guillemets.

## Résultats longs : contrat

Un résultat au-delà de 16 000 caractères (8 000 pour le sous-agent) est remplacé dans le contexte par un objet JSON contenant `truncated`, `characters`, `preview`, `retained` et, s’il a été conservé, `result_id`. Le modèle peut appeler :

```json
{"id":"identifiant UUID reçu","offset":0,"limit":4000}
```

`read_tool_result` renvoie `content`, `offset`, `total` et `next` (null en fin). Les positions sont des indices de caractères JavaScript UTF-16. La page peut être réduite pour respecter le budget après échappement JSON. Le fichier complet se trouve dans `data/tool-results/<empreinte de conversation>/<UUID>.json` et survit au redémarrage. Chaque conversation a son propre espace ; connaître un UUID d’une autre conversation ne donne pas accès au résultat.

Limites : 10 Mio par résultat conservé, 12 000 caractères demandés par page, profondeur de sérialisation de 32 niveaux. Sans stockage, ou au-delà de 10 Mio, `retained:false` indique explicitement qu’il faut affiner la requête. Il n’y a pas encore de quota global ni de purge automatique de ces fichiers. Les résultats peuvent contenir des données de projet : ils restent dans le dossier de données local. Un serveur MCP peut avoir déjà tronqué sa propre sortie ; seul ce qu’il rend au harness est conservé. Une duplication de conversation ne copie pas les fichiers de résultats de la conversation d’origine.

## Compatibilité

Les outils natifs refusent désormais les champs inconnus, types incorrects, valeurs hors limites et plans malformés plutôt que de les convertir ou de les tronquer silencieusement. Le modèle reçoit une erreur pour corriger l’appel. Le test historique du plan utilise désormais un plan valide ; les plans vides, les étapes blanches et les autres erreurs ont leurs propres tests ci-dessous. Les outils MCP conservent leurs schémas ; ce validateur n’essaie pas d’interpréter tout JSON Schema. Les permissions existantes continuent à s’appliquer.

## Vérification

- `npm run check` : réussi.
- `npm test` : **463 tests réussis**, zéro échec, zéro test ignoré ; suite complète terminée en environ 8,4 secondes sous Windows.
- `npm run test:hardening` : 149 cas numérotés et un test de préservation complémentaire.
- Scénarios d’intégration : erreur d’argument avant hook, flux d’appel tronqué sans écriture, interruption à la fermeture, récupération d’une sortie longue via les outils réellement proposés, reprise HTTP sans seconde écriture, retour en arrière avec identifiants fournisseur réutilisés.
- Modèle simulé ; pas de mesure de qualité avec le vrai modèle local, pas de comparaison de benchmark avec Codex, pas d’essai Linux/macOS.

Les tests HTTP, jonctions Windows et commandes shell nécessitent un environnement qui autorise ces opérations locales. La première exécution restreinte les empêchait ; la suite finale a tourné avec ces droits. Deux défauts vocaux existants ont été corrigés après avoir identifié le blocage de la suite complète, sans retirer de tests.

## Inventaire vérifiable

Chaque identifiant correspond au test portant exactement ce nom dans [tests/hardening.test.mjs](../tests/hardening.test.mjs). Les cas d’arguments représentent des contrats distincts ; plusieurs reposent sur le même validateur partagé.

| ID | Comportement amélioré |
|---|---|
| H001 | Lecture : chemin numérique refusé |
| H002 | Lecture : première ligne entière obligatoire |
| H003 | Lecture : dernière ligne entière obligatoire |
| H004 | Lecture : première ligne positive obligatoire |
| H005 | Lecture : dernière ligne positive obligatoire |
| H006 | Lecture : plage inversée signalée |
| H007 | Lecture : bornes excessives refusées |
| H008 | Lecture : ligne sous forme de texte refusée |
| H009 | Lecture : chemin vide signalé |
| H010 | Lecture : chemin trop long signalé |
| H011 | Liste : champs inconnus signalés |
| H012 | Liste : chemin booléen refusé |
| H013 | Recherche de fichiers : motif requis |
| H014 | Recherche de fichiers : motif vide signalé |
| H015 | Recherche de fichiers : motif excessif refusé |
| H016 | Recherche de fichiers : motif objet refusé |
| H017 | Recherche texte : requête vide signalée |
| H018 | Recherche texte : requête excessive refusée |
| H019 | Recherche texte : option regex strictement booléenne |
| H020 | Recherche texte : filtre glob strictement textuel |
| H021 | Recherche texte : filtre glob borné |
| H022 | Écriture : contenu requis avant accès disque |
| H023 | Écriture : champs superflus refusés |
| H024 | Écriture : contenu excessif refusé avant outil |
| H025 | Écriture : contenu objet refusé avant hook |
| H026 | Édition : ancien passage requis avant hook |
| H027 | Édition : ancien passage vide refusé avant hook |
| H028 | Édition : option all strictement booléenne |
| H029 | Édition : nouveau passage requis avant hook |
| H030 | Édition : ancien passage excessif refusé |
| H031 | Édition : remplacement identique signalé avant hook |
| H032 | Commande : délai textuel refusé |
| H033 | Commande : délai fractionnaire refusé |
| H034 | Commande : délai trop court explicite |
| H035 | Commande : délai trop long explicite |
| H036 | Commande : longueur bornée avant approbation |
| H037 | Commande : caractère NUL refusé |
| H038 | Fond : commande excessive refusée |
| H039 | Fond : identifiant de lecture textuel obligatoire |
| H040 | Fond : identifiant d’arrêt vide refusé |
| H041 | Fond : identifiant excessif refusé |
| H042 | Web : recherche vide signalée avant réseau |
| H043 | Web : recherche excessive refusée |
| H044 | Web : adresse non textuelle refusée avant hook |
| H045 | Web : adresse excessive refusée avant hook |
| H046 | Mémoire : requête non textuelle refusée |
| H047 | Mémoire : requête excessive bornée |
| H048 | Skills : nom non textuel refusé |
| H049 | Skills : nom excessif refusé |
| H050 | Skills : chemin annexe non textuel refusé |
| H051 | Skills : chemin annexe excessif refusé |
| H052 | Sous-agent : tâche objet refusée sans coercition |
| H053 | Sous-agent : caractère NUL refusé |
| H054 | Plan : liste vide signalée |
| H055 | Plan : étapes excédentaires signalées sans perte silencieuse |
| H056 | Plan : étape non objet signalée |
| H057 | Plan : texte blanc refusé |
| H058 | Plan : intitulé excessif signalé sans troncature |
| H059 | Plan : statut inconnu signalé sans réécriture |
| H060 | Plan : une seule étape active imposée |
| H061 | Plan : doublons d’étapes signalés |
| H062 | Plan : champs d’étape inconnus signalés |
| H063 | Arguments : clé __proto__ interdite |
| H064 | Arguments : clé constructor interdite |
| H065 | Arguments : clé prototype interdite |
| H066 | Arguments : objets à prototype personnalisé refusés |
| H067 | SSE : fins de ligne CR seules acceptées |
| H068 | SSE : fins de ligne mixtes acceptées |
| H069 | SSE : dernier événement multiligne sans séparateur final |
| H070 | SSE : champs de métadonnées dans le dernier événement |
| H071 | SSE : JSON malformé reçoit un diagnostic précis |
| H072 | SSE : événements null refusés à la frontière |
| H073 | SSE : événements tableau refusés à la frontière |
| H074 | SSE : événements primitifs refusés à la frontière |
| H075 | SSE : lignes démesurées bornées |
| H076 | SSE : cumul des lignes d’un événement borné |
| H077 | SSE : encodage UTF-8 invalide signalé |
| H078 | SSE : flux absent reçoit un diagnostic lisible |
| H079 | SSE : annulation vérifiée même à la fin du flux |
| H080 | Flux outils : index négatif refusé |
| H081 | Flux outils : index fractionnaire refusé |
| H082 | Flux outils : index textuel refusé |
| H083 | Flux outils : index dépassant le budget refusé |
| H084 | Flux outils : type non fonction refusé |
| H085 | Flux outils : identifiant non textuel refusé |
| H086 | Flux outils : identifiant vide refusé |
| H087 | Flux outils : identifiant excessif refusé |
| H088 | Flux outils : fonction nulle refusé |
| H089 | Flux outils : fonction tableau refusé |
| H090 | Flux outils : nom non textuel refusé |
| H091 | Flux outils : arguments non textuels refusé |
| H092 | Flux outils : nom excessif refusé |
| H093 | Flux outils : arguments excessifs refusé |
| H094 | Flux outils : identifiant immuable entre fragments |
| H095 | Flux outils : identifiants dupliqués refusés |
| H096 | Flux outils : nom absent signalé avant exécution |
| H097 | Flux outils : nom contenant des espaces refusé |
| H098 | Flux outils : ordre des index restauré |
| H099 | Flux outils : liste de fragments non tableau signalée |
| H100 | Flux outils : fragment nul signalé |
| H101 | Réseau : reprise automatique HTTP 408 |
| H102 | Réseau : reprise automatique HTTP 429 |
| H103 | Réseau : reprise automatique HTTP 500 |
| H104 | Réseau : reprise automatique HTTP 502 |
| H105 | Réseau : reprise automatique HTTP 503 |
| H106 | Réseau : reprise automatique HTTP 504 |
| H107 | Réseau : reprise après rupture de connexion |
| H108 | Réseau : budget de tentatives limité |
| H109 | Réseau : Retry-After en secondes respecté |
| H110 | Réseau : Retry-After en date respecté |
| H111 | Réseau : délai fournisseur plafonné |
| H112 | Réseau : attente exponentielle entre essais |
| H113 | Réseau : arrêt pendant la temporisation |
| H114 | Réseau : progression des reprises observable |
| H115 | Réseau : corps des réponses abandonnées libéré |
| H116 | Résultats : undefined devient un JSON valide |
| H117 | Résultats : BigInt conservé sous forme décimale |
| H118 | Résultats : références circulaires signalées |
| H119 | Résultats : profondeur excessive bornée |
| H120 | Résultats : méthodes toJSON externes ignorées |
| H121 | Résultats : troncature sous enveloppe JSON valide |
| H122 | Résultats : budget respecté après échappement JSON |
| H123 | Résultats : métadonnées de récupération conservées |
| H124 | Résultats : conservation intégrale sur disque |
| H125 | Résultats : pagination jusqu’au dernier caractère |
| H126 | Résultats : isolation entre conversations |
| H127 | Résultats : traversée de répertoire interdite |
| H128 | Résultats : offset négatif signalé |
| H129 | Résultats : taille de page maximale imposée |
| H130 | Résultats : récupération après redémarrage |
| H131 | Résultats : repli explicite sans stockage |
| H132 | Résultats : stockage individuel borné à 10 Mio |
| H133 | Résultats : pagination des caractères de contrôle sans retroncature |
| H134 | Boucle : appel tronqué non exécuté malgré JSON valide |
| H135 | Boucle : fin content_filter signalée comme erreur |
| H136 | Boucle : fin tool_calls sans appel signalée comme erreur |
| H137 | Boucle : résumé tronqué ne remplace pas la mémoire |
| H138 | Boucle : close annule les requêtes actives |
| H139 | Boucle : annulation vérifiée avant exécution directe |
| H140 | Boucle : arguments invalides ne déclenchent pas PreToolUse |
| H141 | Boucle : contraintes internes retirées du schéma fournisseur |
| H142 | Historique : identifiants fournisseur réutilisés rendus uniques entre tours |
| H143 | Titres : préfixe Titre suivi de guillemets nettoyé |
| H144 | Voix : absence de parole signalée une seule fois |
| H145 | Voix : fin de silence signalée une seule fois |
| H146 | Boucle : sortie longue récupérable avec les outils offerts au modèle |
| H147 | Boucle : reprise fournisseur sans réexécuter les modifications précédentes |
| H148 | MCP : propriétés ressemblant aux raffinements internes préservées |
| H149 | Sous-agent : identifiants fournisseur réutilisés rendus uniques |
