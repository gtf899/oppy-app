# Agent de code — 6 novembre 2026

Cette passe renforce le mode Travailler sans changer le modèle utilisé. Elle
traite deux faiblesses du moteur : l'absence d'une vue initiale compacte du projet
et une conclusion qui pouvait être considérée comme vérifiée après n'importe
quelle commande verte ou n'importe quel appel MCP réussi.

## Exploration du projet

`inspect_project` lit le dossier courant ou un sous-projet relatif. Il renvoie
les fichiers de premier niveau, les manifestes, les fichiers de verrouillage,
les instructions présentes, les scripts Node déclarés et l'état Git. Pour les
autres langages, il repère le manifeste à lire sans en inventer les commandes.

La sortie est bornée et signale les omissions. Le contenu de `.env` n'est pas
lu, les scripts ne sont jamais exécutés et aucune dépendance n'est installée.
L'outil fonctionne en mode plan ; ses lectures restent confinées au projet.
Les scripts déclarés restent des données à examiner avant exécution.

## Suivi des vérifications

Le moteur conserve dans `session.verification` les fichiers enregistrés par les
outils d'édition, les erreurs de syntaxe signalées, les commandes de contrôle
reconnues, leur code de sortie et la révision à laquelle elles ont été lancées.
Ce détail reste dans la session complète et ne gonfle pas la liste des sessions.

- Une édition rend les contrôles précédents insuffisants pour la nouvelle version.
- Une erreur de syntaxe reste attachée au fichier jusqu'à son édition corrigée.
- Un contrôle échoué doit être rejoué avec succès ; une compilation verte
  différente ne l'efface pas.
- `echo`, les lectures, les recherches, les informations de version et un appel
  MCP quelconque ne constituent pas une vérification du code.
- Un pipeline ou une suite de commandes pouvant masquer le code de sortie n'est
  pas retenu comme preuve. Le moteur recommande un contrôle par appel ; un
  changement de dossier suivi du contrôle est accepté.
- `git diff --check` peut suffire pour de la prose, mais ne valide pas du code.
- Refus, délais, erreurs et appels non exécutés ne valident rien.

Avant une conclusion non vérifiée après édition, le moteur rappelle les points
encore ouverts au modèle, deux fois au maximum. Si le modèle conclut malgré
tout, OPPY affiche explicitement la réserve. `done` signifie que le tour est
terminé ; le statut de vérification est indépendant. Un retour en arrière efface
le bilan du tour supprimé et sa dernière mesure de débit.

## Méthode de développement

Le skill intégré `developpeur-expert` couvre maintenant les dépôts existants,
la reproduction d'un bug, les changements ciblés, la recherche des appelants,
les tests de régression, les grands fichiers et les contraintes de ressources.
Il ne prescrit plus une réécriture complète ni un nombre fixe d'étapes pour toute
correction. Le mode plan et les permissions existantes sont conservés.

## Discuter et Travailler : un seul agent de code

Demande de l’utilisateur (6 novembre, soir) : « la meilleure agent pour traiter du
code, que ce soit dans Discuter et dans Travailler : ça doit être la même chose ».

- **Outils** : la discussion reçoit `update_plan`, `ask_user`, `inspect_project` et
  `delegate_task` en plus des outils de fichiers et de commandes. Sans bac à sable,
  elle garde une conversation web et mémoire.
- **Méthode** : `codeMethod()` écrit la même méthode pour les deux modes ; la
  discussion y ajoute seulement son bac à sable (un sous-dossier par travail) et
  le fait qu’une simple question de code se répond sans créer de fichier. Les skills,
  dont `developpeur-expert`, et les instructions écrites sont listés dans les deux.
- **Génération** : un tour de discussion devient un tour de code quand le message
  demande du code (`asksForCode`), quand le tour précédent avait écrit ou lancé quelque
  chose, ou dès le premier outil de code. Il prend alors `WORK_SAMPLING` et le
  `workSampling` du profil, le budget de réflexion, 8 192 jetons de réponse et le
  retour de la réflexion après une coupure. Une conversation ordinaire garde
  l’échantillonnage de la personnalité (`model.sampling`). Une fausse détection ne
  change que l’échantillonnage du tour.
- **Contrôles** : `WorkVerification`, le rappel avant une conclusion non vérifiée,
  la détection du même essai répété et l’avertissement « aucun fichier modifié »
  s’appliquent aussi en discussion. `session.verification` n’est conservé qu’en
  Travail ou après une écriture : une conversation ordinaire n’en porte pas.
- **Interface** : le panneau d’activité de la discussion montre les fichiers
  modifiés et les processus lancés dès qu’elle en a. `@fichier` joint un fichier du
  bac à sable. `#note`, `!commande`, `/init`, `/diff` et les modes de permission
  restent propres au mode Travail.

Tests : `tests/code-agent-parity.test.mjs` (mêmes outils, même méthode mot pour mot,
même échantillonnage, rappel de vérification et contrôle réussi en discussion,
conversation ordinaire intacte).

## Validation et limites

Les tests utilisent des fournisseurs de réponses simulés, des fichiers
temporaires et, pour certains contrôles, le runtime Node ou PowerShell. Ils
ne sollicitent aucun modèle ni GPU. Les commandes ont été exécutées avec un
seul processus de test et une priorité réduite pendant la partie de l'utilisateur.
Le dernier passage ciblé comporte **323 tests réussis**, sans échec ni test ignoré
(`output/coding-agent/validation.log`).
Le skill passe aussi `quick_validate.py` et les fichiers JavaScript modifiés
passent `node --check`.

Cette passe ne mesure pas de gain sur le banc à modèle réel. Le dernier résultat
historique de 12/14 ne doit pas être réattribué à ces changements. La mise en
service attend que l'utilisateur ait terminé sa partie : aucun service n'est
redémarré pour les appliquer pendant cette passe.

La reconnaissance d'une commande de contrôle est une heuristique : son succès
ne prouve ni la qualité des assertions ni leur couverture. Une commande
personnalisée non reconnue peut laisser une réserve légitime. Le suivi des
éditions et des erreurs de syntaxe porte sur `write_file` et `edit_file` ; il ne
prétend pas tracer toutes les écritures possibles d'un script shell ou d'un
outil externe. Une exécution, une analyse de syntaxe et un test fonctionnel
restent des preuves de portée différente, visibles dans le journal des commandes.

## Passe suivante : continuité et portée des preuves

Les améliorations ci-dessous s'appliquent à Discuter et Travailler.

- Le bilan des fichiers et des contrôles survit au message suivant et au
  redémarrage d’OPPY. Un contrôle en échec ne disparaît plus quand l'utilisateur
  demande de continuer. Les anciens bilans restent lisibles et leur statut est
  recalculé à partir des faits enregistrés.
- Un point de reprise, borné à 6 000 caractères, rappelle au modèle les fichiers
  modifiés, les contrôles, leur portée et ce qui reste à vérifier. Il est construit
  par le moteur et survit aux oublis d'un résumé de conversation. Il ne modifie
  pas les messages enregistrés de l'utilisateur. Une conversation ordinaire
  conserve le bilan sans relancer les vérifications.
- `run_command` et `start_background` acceptent `cwd`, un sous-dossier relatif du
  projet. Le dossier est contrôlé avant tout lancement, apparaît dans la demande
  d'accord et est réellement utilisé par le processus. Les permissions et le mode
  plan restent applicables. Exemple :
  `run_command({"command":"npm test","cwd":"web"})`.
- Deux commandes identiques exécutées dans des sous-projets différents gardent
  des résultats distincts. Un contrôle dans `web` ne couvre pas un fichier dans
  `api`. Les anciens préfixes `cd` et `Set-Location` restent reconnus pour des
  chemins littéraux ; un chemin calculé ou extérieur ne fournit pas de preuve
  de couverture. Passer d'un préfixe à `cwd` permet de rejouer le même contrôle.
- Une analyse de syntaxe explicite ne couvre que le fichier nommé. Le modèle
  reçoit la distinction entre syntaxe, exécution, tests, compilation et analyse
  statique. Les bilans reconnus à zéro test, ou avec tous les tests ignorés,
  restent incomplets même si le processus renvoie zéro. Un simple affichage
  dans `node -e` ou `python -c` ne valide plus une modification.
- Annuler une édition invalide ses preuves. Une commande de test lancée par
  l'utilisateur avec `!` peut aussi compléter le bilan sans appel au modèle.
- Une sortie de fichier tronquée avertit qu'elle ne représente pas tout le
  fichier. Pour une agrégation sur un gros journal, le moteur recommande un
  petit script lisant le fichier entier, plutôt qu'un long pipeline de shell.

Le banc accepte désormais `--mode chat` : chaque essai utilise une vraie
discussion sans projet ouvert et un sous-dossier indépendant du bac à sable.
Le mode `work` reste celui par défaut. Des fournisseurs HTTP simulés vérifient
les deux chemins, l'isolation entre répétitions et le verdict sur disque.

Les régressions supplémentaires sont dans `tests/coding-continuity.test.mjs` et
`tests/benchmark-verdict.test.mjs`. Cette passe ne revendique pas de nouveau
score avec le modèle réel : les tests ne chargent pas le GPU pendant la partie
de l'utilisateur. Le score historique de 12/14 reste celui de la passe antérieure.

Validation de cette passe : **840 tests réussis**, aucun échec, test ignoré ou
annulé (`output/coding-agent-validation-final.log`), contrôle de syntaxe sur
**74 fichiers** de l'application et `git diff --check` sans erreur. Les tests
HTTP utilisent des fournisseurs simulés et des dossiers temporaires isolés.

Le suivi connaît les éditions des outils de fichiers, pas les écritures
arbitraires d'un script, d'un outil externe ou d'un autre programme. La portée
par dossier et la lecture des bilans de tests restent des heuristiques ; elles
ne prouvent ni la qualité des assertions ni la couverture des dépendances entre
sous-projets. `verified` signifie qu'un contrôle reconnu a réussi pour les
fichiers suivis, pas que le logiciel est exempt de défauts.

## Passe suivante : consignes locales, écritures et tests utiles

Cette passe répond à la demande de poursuivre l'amélioration de l'agent, avec
une contrainte explicite : préserver les performances du jeu et effectuer les
tests sans GPU. Elle ne change ni le modèle ni son profil et ne lance aucun
banc avec un modèle réel.

### Consignes au bon endroit

Le moteur cherche les `AGENTS.md`, `CLAUDE.md` et `CLAUDE.local.md` applicables
sur le chemin du fichier visé ou du dossier de commande, de la racine vers les
sous-dossiers. Les variantes sous `.claude/` sont reconnues. Les imports locaux
restent confinés au projet ; les liens sortants sont refusés.

Une lecture renvoie les consignes avec le résultat. Si le modèle tente d'écrire
ou d'exécuter une commande avant de les avoir reçues, l'action n'est pas
exécutée : le moteur lui fournit les consignes pour qu'il adapte puis réémette
son appel. Ce chargement est neutre, sans erreur artificielle ni autorisation
supplémentaire. Les permissions et le mode plan restent contrôlés normalement.
`cwd` et les préfixes littéraux relatifs `cd` / `Set-Location` sont reconnus.

Les consignes restent dans un contexte déterministe, borné à 16 000 caractères,
même si un résumé les oublie. Les sources et leurs périmètres sont indiqués ;
les changements de contenu et les suppressions sont signalés. Une consigne trop
longue est explicitement tronquée avec son chemin de lecture. La découverte est
limitée à 32 sous-dossiers et 40 sources applicables ; un dépassement empêche
l'action et demande de regrouper les consignes. Les règles conditionnelles
`.claude/rules` de la racine continuent d'être chargées par le mécanisme existant.

### Préserver le travail déjà présent

`read_file` renvoie une `revision` SHA-256 du contenu réellement lu, y compris
pour une lecture par plage. Pour remplacer entièrement un fichier existant,
`write_file` exige cette valeur dans `expected_revision`. Une version obsolète
est refusée. `edit_file` conserve son remplacement ciblé avec comparaison du
contenu et reste le choix recommandé pour une petite correction.

Une écriture revérifie aussi le contenu après la sauvegarde de l'ancienne
version. La création d'un fichier utilise une publication sans écrasement :
un fichier créé entre-temps par un autre programme est conservé. Un système
de fichiers sans liens physiques utilise une copie exclusive ; cette solution
de repli évite l'écrasement mais n'offre pas la même publication atomique.
Ces vérifications ne constituent pas un verrou contre tous les programmes :
un autre écrivain peut encore intervenir dans la très petite fenêtre entre
la comparaison finale d'un fichier existant et son remplacement.

### Évaluer le comportement

Le corpus de banc passe en version 2, avec 17 scénarios. Il ajoute des contrats
sur la concurrence asynchrone, les consignes d'un sous-dossier et la préservation
du code existant. Le scénario d'écriture de tests exige désormais que ceux-ci
détectent cinq défauts injectés dans une pile, en plus de réussir sur la version
correcte. Le vérificateur conserve et restaure la source de départ.

Les sondes ajoutées après l'exécution comportent un témoin de fin aléatoire :
un module qui termine le processus avant les assertions ne peut pas passer
uniquement avec un code de sortie zéro. La version du corpus est enregistrée
dans les rapports OPPY et OpenCode. Aucun nouveau score réel ni classement de
marché n'est déduit de cette validation sans modèle.

Les régressions se trouvent notamment dans `tests/agent-context.test.mjs`,
`tests/workspace-revision.test.mjs` et `tests/benchmark-scenarios.test.mjs`.

Validation : **869 tests réussis**, aucun échec, test ignoré ou annulé, sous
Node **22.23.2** (le runtime du service), avec un seul processus de test et une
priorité réduite (`output/coding-agent-expert-full.log`). La vérification de
syntaxe porte sur **75 fichiers** de l'application. Les fournisseurs sont
simulés ; aucune inférence GPU n'a été lancée.
L'archive extraite passe aussi les **14 contrôles** de `verify-release.mjs` :
installation indépendante, permissions, export, sauvegarde, persistance,
lancement détaché et arrêt Windows (`output/coding-agent-expert-distribution.log`).
