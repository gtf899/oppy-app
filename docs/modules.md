# Modules : cœur, add-ons, profils

OPPY se compose de trois couches. On peut changer ou retirer les deux dernières sans toucher à la première.

| Couche | Où | Rôle | Amovible ? |
|---|---|---|---|
| **Cœur** | `src/`, `server.mjs` | Boucle d'agent, fichiers, shell, recherche, permissions, interface. Tout ce qu'il faut pour travailler sur du code. | Non |
| **Add-ons** | `addons/<id>/addon.json` | Des outils en plus (navigateur, documents, Context7…). Chacun est un serveur d'outils MCP. | Oui, un par un |
| **Profils** | `profiles/<id>/profile.json` | Qui est l'assistant (nom, persona, vie, mémoire, modèle) et quels add-ons il utilise, avec quels réglages. | Oui, on en change en une ligne |

Règle de classement d'un outil :

1. Un agent de code générique en a-t-il besoin ? → **cœur**.
2. Est-il utile sans le profil ni la machine de son auteur ? → **add-on**.
3. Il dépend d’une assistante, d’un service ou d’une mémoire propres à une installation ? → il reste dans **le profil** (déclaré dans `mcpServers`).

Les outils d'un add-on s'appellent `mcp__<serveur>__<outil>` : ils ne peuvent jamais prendre la place d'un outil du cœur.

## Choisir un profil

Dans `oppy.config.json` (personnel, jamais versionné) :

```json
{ "profile": "mon-profil" }
```

Le profil est lu d'abord, puis `oppy.config.json` par-dessus : ce que tu écris dans ta config locale a le dernier mot. `profile` peut aussi être un chemin vers un dossier ou un `profile.json`.

## Où OPPY cherche

Dans cet ordre (le premier trouvé pour un nom gagne) :

- add-ons : `addonDirs` du fichier de config, puis `OPPY_ADDONS` (plusieurs dossiers séparés par `;` sous Windows, `:` ailleurs), puis `~/.oppy/addons`, puis `addons/` d’OPPY ;
- profils : `profileDirs`, `OPPY_PROFILES`, `~/.oppy/profiles`, puis `profiles/`.

On peut donc ajouter un add-on ou un profil en déposant un dossier, sans modifier ce dépôt.

## Écrire un add-on

Copier `addons/_modele/` (les dossiers qui commencent par `_` ne sont jamais chargés), puis remplir `addon.json` :

```json
{
  "label": "Navigateur",
  "description": "Un navigateur piloté par Playwright.",
  "needs": [],
  "platforms": [],
  "settings": { "browser": { "default": "chrome" } },
  "mcp": { "command": "npx", "args": ["-y", "@playwright/mcp", "--browser", "${settings.browser}"] }
}
```

- `mcp` est ce qu'on met dans `mcpServers` : `command` + `args` (processus local) ou `url` (HTTP), `modes`, `approval`, `timeout`…
- `settings` : les réglages que chaque profil peut changer. On les utilise avec `${settings.nom}`.
- Variables disponibles : `${DATA}` (dossier de données, `data/` ou `OPPY_DATA`), `${HOME}`, `${ADDON}` (dossier de l'add-on), `${PROFILE}` (dossier du profil qui l'utilise).
- `./fichier` dans `command` ou `args` désigne un fichier de l'add-on.
- `needs` : autres add-ons qui doivent être activés ; `platforms` : `win32`, `linux`, `darwin` (vide = toutes).
- Pas de chemin propre à une machine (`C:\Users\…`) ni de secret : `check-module` les refuse.

Vérifier avant de partager :

```
npm run check-module -- addons/mon-addon
```

## Activer un add-on dans un profil

Section `addons` du profil :

```json
"addons": {
  "navigateur": { "settings": { "browser": "msedge" } },
  "documents":  { "enabled": false },
  "outils-pc": {
    "instances": {
      "son-pc":  { "settings": { "set": "ia" } },
      "ton-pc":  { "settings": { "set": "moi" }, "server": { "approval": true } }
    }
  }
}
```

- `settings` change un réglage ; `server` surcharge un champ du serveur (`label`, `approval`, `modes`, `timeout`, `env`, `command`…).
- `instances` lance le même add-on plusieurs fois sous des noms différents (le nom devient `mcp__<nom>__…`).
- `enabled: false` garde la ligne mais coupe l'add-on.
- Un chemin `./…` ou `../…` dans `settings` part du dossier du profil.
- Les `mcpServers` écrits à la main dans le profil gagnent sur ceux des add-ons.

Un add-on introuvable, invalide, incomplet (réglage manquant), sur une mauvaise plateforme ou dont une dépendance manque n'empêche **jamais** OPPY de démarrer : il est simplement laissé de côté, et la raison est dans `config.modules.addons`.

## Écrire un profil

Un profil est une configuration (mêmes clés que `oppy.config.example.json`) plus la section `addons`. Les chemins relatifs partent du dossier du profil. Pour une nouvelle personne : partir de `oppy.config.example.json`, régler `assistant` (nom, persona) et la liste d'`addons` ; `addons/_modele` sert de point de départ pour un add-on.

Exemple minimal, à enregistrer dans `~/.oppy/profiles/redacteur/profile.json`, puis à activer avec `{ "profile": "redacteur" }` dans `oppy.config.json` :

```json
{
  "assistant": { "name": "Rédacteur", "personaFile": "./persona.md" },
  "model": { "url": "http://127.0.0.1:8080" },
  "instructions": ["./consignes.md"],
  "addons": { "documents": {}, "navigateur": {} }
}
```

`./persona.md` et `./consignes.md` sont lus dans le dossier du profil.

## Ce qui reste hors du dépôt public

Les profils qui contiennent des données personnelles (persona, vie intérieure, mémoire) et les scripts propres à une installation. Ils vivent dans `~/.oppy/profiles` ou dans un dépôt privé, et pointent vers le cœur. Un profil privé (jamais livré dans l'archive publique) peut déclarer ses propres outils MCP, qui utilisent des scripts de son installation : ils restent dans le profil, pas en add-ons.
