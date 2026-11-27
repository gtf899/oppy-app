# Bancs sur un modèle réel

Ces commandes utilisent le modèle local et peuvent occuper le GPU. Chaque essai
travaille sur des données synthétiques dans son propre dossier temporaire.

## Banc gratuit : OPPY, OpenCode et Claude Code sur le même modèle local

```powershell
node tests/bench/banc-gratuit.mjs                                  # les 17 scénarios, 3 outils, puis le comparatif
node tests/bench/banc-gratuit.mjs --outils oppy,claude-code --only fix-bug,write-tests --repeat 2
node tests/bench/claude-code.mjs --only fix-bug                    # Claude Code seul
node tests/bench/comparer.mjs --derniers                           # comparatif des derniers rapports, sans modèle
```

Les trois outils passent l'un après l'autre, avec le même modèle, le même routeur
et le même délai (480 s par défaut), puis `comparer.mjs` écrit
`output/bench/comparatif-*.md` : taux de réussite, durées, appels et erreurs d'outils,
tokens, et le détail par scénario. Le comparatif signale tout écart qui fausserait la
lecture : corpus, modèle, scénarios ou répétitions différents, ou arrêt de précaution.

**Rien de payant, par construction** (`gratuit.mjs`) :

- le routeur doit être en HTTP sur `127.0.0.1`, `localhost` ou `::1`. Toute autre adresse est refusée avant le lancement ;
- les clés d'API, jetons et réglages de fournisseurs hérités de l'environnement
  (`ANTHROPIC_*`, `OPENAI_*`, `OPENROUTER_*`, `CLAUDE_CODE_*`, `OPENCODE_*`, `OPPY_API_KEY`…)
  sont retirés pour les trois outils ;
- **OpenCode** reçoit une copie vérifiée de `opencode.bench.json` : seulement des
  fournisseurs à adresse locale, `model` et `small_model` locaux, partage et mise à
  jour automatique coupés. Son historique et ses réglages sont dans un dossier temporaire ;
- **Claude Code** tourne avec un `CLAUDE_CONFIG_DIR` temporaire (ta connexion, ton
  abonnement, tes réglages, ta mémoire et tes MCP ne sont ni lus ni modifiés) et une
  fausse clé. Son adresse `ANTHROPIC_BASE_URL` est un relais sur 127.0.0.1 qui ne parle
  qu'au routeur local : le relais retire les en-têtes d'authentification et refuse les
  requêtes vers une autre adresse. Le banc s'arrête net si un essai ne fait passer aucune
  requête par ce relais. Avant le premier scénario, il vérifie que le routeur répond sur
  `/v1/messages` (API Anthropic de llama-server) ;
- OPPY tourne dans le processus du banc, sur une installation temporaire, avec le
  routeur local seul et aucune clé.

Claude Code lit `CLAUDE.md`, pas `AGENTS.md`. Comme le recommande sa documentation,
chaque `AGENTS.md` d'un scénario reçoit à côté de lui un `CLAUDE.md` qui l'importe
(`@AGENTS.md`). Les fichiers du scénario et la vérification ne changent pas. Le
rapport note ces fichiers ajoutés (`bridged`). Claude Code travaille en
`bypassPermissions` dans son dossier temporaire, comme OpenCode (`bash: allow`) et OPPY
(`auto`).

Vue en direct : `OPPY_BANC_LIVE=fichier.jsonl` reçoit les événements des trois bancs
(outil, scénario, réflexion, réponse, outils, verdict, fin). Dans la suite,
`runtime/banc-gratuit.ps1` lance le tout en arrière-plan et l'affiche dans AURORE.

**Pas encore lancé** (8 novembre 2026) : le banc Claude Code et la comparaison à trois
n'ont tourné ni sur le vrai modèle ni sur un modèle simulé. Au premier lancement, à
vérifier : que llama-server accepte les requêtes de Claude Code sur `/v1/messages`
(outils, réflexion, longueur de sortie), et que le format `stream-json` lu par le banc
correspond à cette version de Claude Code.

```powershell
node tests/bench/run.mjs --only fix-bug,add-function --repeat 2 --timeout 180
node tests/bench/run.mjs --mode chat --only fix-bug,add-function --repeat 2 --timeout 180
node tests/bench/opencode.mjs --only fix-bug,add-function --repeat 2 --timeout 180
```

OPPY accepte aussi `--model IDENTIFIANT`, `--router URL` et
`--permission auto|ask|plan`. OpenCode utilise `opencode.bench.json` ; vérifier que
le modèle et ses paramètres correspondent avant de comparer les résultats.

`--mode work` (par défaut) ouvre un dossier de projet par essai. `--mode chat`
utilise une vraie discussion sans dossier de projet : les mêmes fichiers de départ
sont placés dans un sous-dossier distinct du bac à sable pour chaque essai, puis
le verdict lit les fichiers de ce sous-dossier. Le mode est inscrit dans le rapport.

- `--only` doit contenir des identifiants de `scenarios.mjs`, séparés par des
  virgules. Une erreur de nom ou une valeur manquante interrompt le lancement.
- `--repeat` est un entier de 1 à 100 ; `--timeout` va de 1 à 3 600 secondes.
- Un succès exige le contrôle du résultat sur disque **et** un tour terminé.
  Une erreur modèle, un arrêt ou un processus OpenCode en échec échoue au banc,
  même si les fichiers de départ sont encore présents.
- Si OPPY pose une question, le banc non interactif interrompt ce scénario et
  le signale comme non réussi : il ne choisit aucune réponse à la place de l'utilisateur.
- Les événements JSON OpenCode sont aussi pris en compte quand le dernier ne
  se termine pas par un saut de ligne.
- Le code de sortie vaut 0 si tous les essais réussissent, 1 sinon.
- Les rapports JSON et Markdown vont dans `atelier/output/bench/`. Leur nom
  unique évite l’écrasement entre lancements simultanés.

Les versions antérieures pouvaient compter de faux succès et réutiliser des
fichiers générés entre répétitions d’OPPY. Rejouer les mesures avant toute
comparaison avec leurs anciens taux de réussite.

Pour `read-big-log`, le contrôle accepte les séparateurs de milliers français
(espace ordinaire ou insécable), mais exige l'identifiant et la durée exacts.
Les anciens rapports peuvent avoir classé une réponse juste comme un échec.
Pour `write-tests`, le nombre de tests exécutés vient du bilan TAP de Node :
les alias comme `it` sont acceptés, et les tests ignorés ou à faire sont refusés.
Le contrôle exige aussi que les tests détectent cinq défauts injectés dans
`push`, `pop`, `peek`, `size` et le traitement d'une pile vide. Le code de départ
doit rester intact. Les modifications temporaires du vérificateur sont remises
en place à la fin ; cinq tests vides ne constituent plus une réussite.

Le corpus **version 2** compte **17 scénarios**, dont `async-pool`
(ordre des résultats, plafond de concurrence, erreurs et limites invalides),
`scoped-instructions` (consignes du sous-dossier) et `preserve-user-work`
(correction ciblée sans détruire le code ou les notes existants). Les sondes
fonctionnelles sont ajoutées après le travail de l'agent, puis retirées.
Leur témoin de fin empêche un arrêt anticipé du processus de passer le contrôle.
`benchmarkVersion` figure dans les rapports JSON OPPY et OpenCode. Comparer
seulement des corpus, sélections, paramètres, permissions et répétitions
équivalents ; les anciens résultats à 14 scénarios ne mesurent pas ce corpus.

Le scénario `flappy-bird` ne vérifie que la syntaxe et la présence de mots-clés :
un succès à ce contrôle ne démontre pas que le jeu est jouable. Une vérification
dans un navigateur reste nécessaire avant de conclure sur la qualité du résultat.
Les vérifications de code refusent désormais certaines modifications des tests et
des scripts de contrôle ; les anciens résultats correspondants sont à rejouer.

`node --test tests/benchmark-verdict.test.mjs` vérifie ces contrats avec un
fournisseur HTTP synthétique et des processus de test, sans solliciter le GPU.
