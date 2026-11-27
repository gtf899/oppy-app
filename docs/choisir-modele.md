# Choisir son modèle local

OPPY peut chercher pour toi le modèle qui convient le mieux à **ta** machine et à **tes** usages. Une campagne :

1. regarde ta carte graphique (nvidia-smi), ta mémoire et ton disque ;
2. cherche des candidats sur Hugging Face (modèles GGUF en tendance, les plus téléchargés, les plus aimés, et tes propres recherches), en garde un par modèle de base et choisit pour chacun la plus grande quantification qui tient dans ta mémoire graphique **avec le contexte voulu**. Le calcul vient de l'en-tête du fichier, lu à distance (quelques mégaoctets, sans télécharger le modèle) ;
3. ajoute les GGUF déjà présents dans tes dossiers, pour les comparer ;
4. pour chaque candidat : télécharge (reprise après coupure, contrôle SHA-256), lance `llama-server`, fait passer les épreuves, mesure la mémoire graphique vraiment prise, arrête le serveur ;
5. refait passer les meilleurs (autres tirages, et les tâches réelles d’OPPY quand le dossier `tests/bench` est présent) ;
6. écrit un classement et la commande pour lancer le gagnant.

Tout est enregistré après chaque étape dans `data/banc-modeles/` : une campagne interrompue (Ctrl+C, coupure, redémarrage) reprend où elle s'était arrêtée. Une campagne complète prend de une à plusieurs heures selon le nombre de modèles et ta connexion.

## Lancer

Il faut [llama.cpp](https://github.com/ggml-org/llama.cpp/releases) (`llama-server`) dans le `PATH`, ou son chemin dans la configuration (plus bas).

```powershell
npm run choisir-modele
npm run choisir-modele -- --contexte 32768 --vitesse 30 --max 6
npm run choisir-modele -- etat          # où en est la campagne
npm run choisir-modele -- rapport       # le classement
npm run choisir-modele -- arreter       # s'arrête après l'épreuve en cours
```

Étapes séparées : `decouvrir` (candidats seulement, sans rien télécharger), `tester`, `finale`. `--rafraichir` refait la recherche. `--enregistrer` garde les critères de la ligne de commande pour la suite.

Tu as déjà un serveur avec plusieurs modèles (Ollama, LM Studio, un routeur llama.cpp) ? Essaie-les tels quels, sans téléchargement :

```powershell
npm run choisir-modele -- --serveur http://127.0.0.1:11434 --modeles qwen3:8b,mistral-small
```

Le rapport est dans `data/banc-modeles/rapport.md`, le détail de chaque épreuve dans `campagne.json`, le journal dans `journal.log` et celui de chaque `llama-server` dans `serveurs/`.

## Les épreuves

Toutes sont vérifiées par programme, jamais par un autre modèle :

| Catégorie | Ce qui est vérifié |
|---|---|
| Code | 5 fonctions JavaScript (dont une correction de bug) passées à des tests cachés, dans un bac à sable Node (`--permission` : ni écriture, ni processus, 10 s) |
| Raisonnement | 6 problèmes à réponse exacte, nombres tirés au hasard à chaque campagne (rien à avoir appris par cœur) |
| Consignes | 6 demandes en français à contraintes vérifiables : format exact, JSON pur, minuscules, traduction, tutoiement, langue de la réponse |
| Outils | 4 situations d'appel de fonction : bon outil, bons arguments, usage du résultat, et ne pas appeler d'outil sans raison |
| Contexte | 3 codes cachés à 10, 50 et 90 % d'un texte qui remplit presque tout le contexte voulu |
| Vitesse | écriture à contexte vide et **au fond du contexte voulu**, lecture du prompt, temps médian d'une réponse (réflexion comprise) |
| Agent | tâches réelles d’OPPY sur de petits projets (finalistes seulement, si `tests/bench` est là) |

Un modèle qui écrit moins vite que `vitesseMin × toleranceVitesse`, ou qui prend plus de mémoire graphique que le budget, est classé mais marqué ⚠ et n'est pas recommandé.

Les réglages d'échantillonnage recommandés par l'auteur du modèle (inscrits dans le GGUF) sont utilisés quand ils existent.

## Critères

Dans `data/banc-modeles/criteres.json`, dans `modelBench.criteria` de la configuration, ou en option `--nom valeur` :

| Critère | Défaut | Sens |
|---|---|---|
| `contexte` | 32768 | tokens que le modèle doit tenir |
| `vitesseMin` (`--vitesse`) | 20 | tokens écrits par seconde voulus à ce contexte |
| `vramGo` (`--vram`) | carte − `margeGo` | mémoire graphique permise pour le modèle |
| `poids` | code 2, outils 2, consignes 2, raisonnement 1,5, contexte 1, vitesse 1,5, agent 2 | importance de chaque catégorie |
| `maxCandidats` (`--max`) | 8 | modèles essayés |
| `recherches` (`--recherche`) | — | recherches Hugging Face en plus (ex. `qwen,mistral`) |
| `motsCles` (`--mots`) | — | mots qui favorisent un dépôt (ex. `coder,french`) |
| `inclure` / `exclure` | — | dépôts à essayer d'office / motifs à écarter |
| `licences` | toutes | n'accepter que ces licences (ex. `apache-2.0,mit`) |
| `locaux` (`--local`) | — | dossiers de GGUF déjà présents à comparer |
| `telechargementMaxGo` (`--taille`) | 30 | plus gros fichier accepté |
| `disqueLibreGo` | 20 | ne jamais télécharger en dessous de cet espace libre |
| `quantMin` / `quantMax` | IQ3_XXS / Q8_0 | quantifications permises |
| `ageMaxMois` | 18 | dépôts créés depuis moins de tant de mois |
| `reflexion` | auto | `oui` / `non` pour forcer la réflexion des modèles qui en ont une |
| `heures` | toujours | ex. `1-7` : n'utiliser la carte que la nuit |
| `reposPct` / `attenteMaxMin` | 15 / 30 | avant chaque modèle, attendre que la carte soit au repos (sous 15 % d'utilisation) jusqu'à 30 min, sinon y revenir plus tard |
| `garder` / `nettoyer` | 3 / oui | supprime les modèles **téléchargés par le banc** qui ne sont pas parmi les 3 meilleurs ; tes fichiers ne sont jamais touchés |
| `repetitions` / `finalistes` / `repetitionsFinale` | 1 / 3 / 2 | essais par modèle, modèles en finale, essais supplémentaires |

Les modèles à accès restreint de Hugging Face demandent un jeton : variable `HF_TOKEN`.

## Configuration de llama-server

```json
{
  "modelBench": {
    "llamaServer": "C:/llama.cpp/llama-server.exe",
    "modelsDir": "D:/modeles/banc",
    "serverArgs": ["-ngl", "999", "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0", "--jinja", "--parallel", "1"],
    "device": "CUDA0",
    "env": {},
    "mtpArgs": ["--spec-type", "draft-mtp", "--spec-draft-n-max", "3"],
    "unloadUrl": "http://127.0.0.1:8080",
    "criteria": { "contexte": 65536, "vitesseMin": 40 }
  }
}
```

- `serverArgs` remplace les options par défaut (montrées ici) ; les options changent d'une version de llama.cpp à l'autre, le message d'erreur dit laquelle est refusée.
- `device` choisit la carte (`-dev`) et celle dont la mémoire est mesurée ; `gpu` (index nvidia-smi) force la carte mesurée.
- `env` : variables pour `llama-server` (dossier de DLL ajouté au `PATH`, `CUDA_VISIBLE_DEVICES`…).
- `mtpArgs` : options ajoutées pour les modèles qui ont des couches de prédiction multiple.
- `unloadUrl` : routeur llama.cpp dont les modèles chargés sont déchargés avant chaque essai, pour libérer la carte. Sinon la campagne attend que la carte se libère (`attenteMaxMin`, 30 min) puis passe au suivant et y revient plus tard.

## Depuis l'interface (API)

`GET /api/models-bench` (état, critères, rapport), `PUT /api/models-bench/criteria`, `POST /api/models-bench/start` (`{ phase, criteria, refresh }`, la campagne tourne dans son propre processus), `POST /api/models-bench/stop`.

## Respect de la machine

- La campagne ne prend jamais la carte à quelqu'un : tant qu'elle travaille (un modèle qui répond, un jeu), elle attend, puis passe au modèle suivant et revient plus tard. Le routeur de `unloadUrl` n'est déchargé que carte au repos.
- Si la mémoire graphique mesurée pendant un essai dépasse le budget plus `margeGo`, le modèle est arrêté aussitôt et écarté : une carte pleine fige l'écran et coupe le son.
- Avec `--serveur`, seuls les modèles de ce serveur sont essayés : aucun `llama-server` n'est lancé à côté.

## Limites

- Les épreuves sont courtes et générales. Elles disent bien ce qui casse (code faux, outils mal appelés, codes oubliés au fond du contexte, lenteur) ; elles ne remplacent pas quelques jours d'usage réel avec le gagnant.
- L'estimation de mémoire ignore les fenêtres glissantes : elle se trompe plutôt vers le haut. La mesure pendant l'essai fait foi.
- Seules les cartes NVIDIA sont mesurées. Sans elles, donne `vramGo` à la main (et les modèles tournent sur le processeur, bien plus lentement).
- Une architecture trop récente pour ton `llama-server` est écartée avec le message « mettre llama.cpp à jour », et les dépôts de la même architecture ne sont plus proposés.
