# Extensions facultatives

OPPY démarre sans extension. Les instructions, skills et commandes sont
des fichiers de contexte ; ils n'accordent aucun droit supplémentaire au modèle.
Leur compatibilité de format ne signifie pas une parité complète avec l'outil
d'origine : voir [l'état des fonctions](migration-claude-code.md).

## Instructions, skills et commandes

Le dossier de projet peut fournir `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`,
`CLAUDE.local.md` et `.claude/rules/*.md`. Les skills sont recherchés dans
`.claude/skills`, `.agents/skills`, `.opencode/skill` et `.opencode/skills`.
Une compétence contient `<nom>/SKILL.md`. Les commandes Markdown viennent de
`.claude/commands`, `.opencode/command` et `.opencode/commands`.

Pour charger des fichiers personnels, renseigner explicitement `instructions`,
`skillDirs` ou `commandDirs` dans le profil. Le profil d'exemple reste neutre.
Ne pas charger des instructions d'un dépôt inconnu sans les examiner.

## Hooks

Le profil accepte la clé `hooks` au format standard de Claude Code (le même que
dans `.claude/settings.json`), ou l'ancien format d'OPPY :

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "mon-controle" }] }],
    "Stop": [{ "command": "mon-rangement" }]
  }
}
```

La commande reçoit l'événement en JSON sur stdin. Le code 2 bloque, une
réponse JSON peut autoriser, refuser ou réécrire l'appel. Les hooks des
fichiers de Claude Code, Gemini CLI et Cursor sont lus aussi, ceux d'un projet
après approbation : détails dans [la compatibilité](migration-claude-code.md).
Les hooks s'exécutent avec les droits du compte. Ne pas copier un hook non vérifié.

## MCP

`mcpServers` configure des serveurs stdio ou HTTP. Voir les exemples et options
dans [configuration](configuration.md). Les serveurs ne sont pas distribués
avec OPPY ; les commandes stdio s'exécutent sur ta machine.
Conserver les demandes d'accord actives pour les outils sensibles.

## Voix, recherche et compagnon

`voice.url` et `search.searxng` pointent vers des services HTTP locaux distincts.
Sans configuration, ces fonctions restent indisponibles et la discussion
texte fonctionne. Le compagnon de bureau nécessite ses fichiers
et son environnement Python, absents de cette archive. Rien ne l'installe
ou ne le démarre implicitement.
