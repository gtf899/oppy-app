# Compatibilité avec les autres harness

État vérifié le 25 novembre 2026 (`tests/standards.test.mjs`). OPPY lit tels quels les fichiers que Claude Code, Codex, Gemini CLI, OpenCode, Cursor et GitHub Copilot laissent dans un projet : rien à convertir. Les historiques de conversation de ces outils ne sont pas importés.

## Ce qui est lu, outil par outil

| Fichier | Outil d’origine | Ce qu’OPPY en fait |
|---|---|---|
| `AGENTS.md`, `AGENTS.override.md` | Codex, OpenCode, standard AGENTS.md | Instructions du projet ; l’override remplace AGENTS.md du même dossier |
| `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, `.claude/rules/*.md` | Claude Code | Instructions ; imports `@chemin` ; règles avec `paths` |
| `AGENTS.md` / `CLAUDE.md` des dossiers parents | Codex, Claude Code | Lus jusqu’à la racine git, du plus général au plus précis |
| `AGENTS.md` / `CLAUDE.md` d’un sous-dossier | Claude Code, Codex | Donnés au modèle avec le premier fichier lu ou modifié dans ce sous-dossier (une fois par conversation) |
| `GEMINI.md`, `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `.cursor/rules/*.mdc`, `.cursorrules`, `.windsurfrules`, `.clinerules` | Gemini CLI, Copilot, Cursor, Windsurf, Cline | Instructions de secours, lues seulement quand le projet n’a ni AGENTS.md ni CLAUDE.md ; `globs` / `applyTo` indiqués au modèle |
| `opencode.json` → `instructions` | OpenCode | Fichiers ou motifs d’instructions |
| `.claude/skills`, `.agents/skills`, `.codex/skills`, `.gemini/skills`, `.github/skills`, `.opencode/skill(s)` | Tous (format SKILL.md) | Skills ; `allowed-tools` autorise leurs commandes pendant le tour |
| `.claude/commands`, `.opencode/command(s)`, `.cursor/commands` | Claude Code, OpenCode, Cursor | Commandes `/nom` ; `$ARGUMENTS`, `$1`…`$9`, `@fichier`, `allowed-tools` |
| `.gemini/commands/*.toml` | Gemini CLI | Commandes ; `{{args}}`, `@{fichier}` ; `!{commande}` est montré au modèle, jamais exécuté |
| `.github/prompts/*.prompt.md` | Copilot | Commandes ; `${input:…}` reçoit les arguments |
| `~/.codex/prompts/*.md` | Codex | Commandes ; arguments nommés `$FICHIER` remplis par `FICHIER=valeur` |
| `.claude/agents`, `.opencode/agent(s)`, `.github/agents`, `.gemini/agents` | Claude Code, OpenCode, Copilot, Gemini CLI | Agents proposés au modèle dans `delegate_task` (prompt, `tools`, `disallowedTools`) |
| `.claude/settings.json`, `.claude/settings.local.json` | Claude Code | `permissions.allow/deny/ask`, `defaultMode`, `hooks`, `env` |
| `.gemini/settings.json` | Gemini CLI | `hooks` (BeforeTool, AfterTool…), `tools.exclude`, `tools.allowed`, `mcpServers` |
| `.codex/config.toml` | Codex | `approval_policy`, `sandbox_mode = "read-only"`, `[mcp_servers.*]` |
| `.cursor/hooks.json`, `.cursor/mcp.json` | Cursor | Hooks (beforeShellExecution, afterFileEdit…) et serveurs MCP |
| `.mcp.json`, `.vscode/mcp.json`, `opencode.json` → `mcp`, `permission` | Claude Code, VS Code, OpenCode | Serveurs MCP ; règles de permission d’OpenCode |

Les fichiers personnels du dossier utilisateur (`~/.claude`, `~/.codex`, `~/.gemini`, `~/.config/opencode`, `~/.cursor`, `~/.claude.json` pour ses `mcpServers`) sont lus seulement si **Réglages › Hooks › Fichiers personnels des autres outils** est activé. Ils ont été écrits pour un autre outil : désactivé par défaut.

## Noms d’outils

Une règle, un hook ou un agent peut nommer les outils à la manière de n’importe quel harness :

| OPPY | Claude Code | Gemini CLI |
|---|---|---|
| `read_file` | `Read` | `read_file` |
| `write_file` | `Write` | `write_file` |
| `edit_file` | `Edit`, `MultiEdit` | `replace` |
| `run_command` | `Bash` | `run_shell_command` |
| `search_text` | `Grep` | `search_file_content` |
| `find_files` | `Glob` | `glob` |
| `list_files` | `LS` | `list_directory` |
| `web_fetch` / `web_search` | `WebFetch` / `WebSearch` | `web_fetch` / `google_web_search` |
| `delegate_task` | `Task` | — |
| `update_plan` | `TodoWrite` | `write_todos` |
| `mcp__serveur__outil` | identique | — |

## Règles de permission

Syntaxe de Claude Code : `Bash(npm test)` (commande exacte), `Bash(git log:*)` ou `Bash(git log *)` (préfixe), `Read(./.env)`, `Edit(src/**)`, `Write(//chemin/absolu)`, `Read(~/fichier)`, `WebFetch(domain:docs.rs)`, `WebSearch`, `mcp__github`, `mcp__github__create_issue`. Un nom sans `/` vise ce nom de fichier partout. Gemini CLI : `run_shell_command(git)` couvre toutes les commandes git. OpenCode : `"permission": { "edit": "deny", "bash": { "git push": "ask", "*": "allow" } }`.

Ordre : une interdiction gagne toujours, puis « demander », puis « autoriser ». Les interdictions intégrées d’OPPY (`rm -rf /`, formatage…) restent prioritaires sur toute règle. `ask` demande ton accord même en mode automatique.

Modes : `default`, `acceptEdits`, `dontAsk` → demander ; `plan` → plan ; `bypassPermissions` → automatique. Codex : `never` → automatique, les autres politiques → demander, `sandbox_mode = "read-only"` → plan. Ces noms sont aussi acceptés par l’API et les préférences.

## Hooks

Le format standard est celui de Claude Code, repris par Gemini CLI :

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash|Edit", "hooks": [{ "type": "command", "command": "node .claude/hooks/garde.mjs", "timeout": 30 }] }
    ]
  }
}
```

Événements : `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionStart`, `SessionEnd`, `PreCompact`, `Notification`. Gemini CLI : `BeforeTool`, `AfterTool`, `BeforeAgent`, `AfterAgent`, `PreCompress`. Cursor : `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `stop`.

- **Entrée** (JSON sur stdin) : `session_id`, `cwd`, `hook_event_name`, `permission_mode`, `tool_name`, `tool_input` (avec `file_path`, `command`, `old_string`…), `tool_response`, `prompt`, `stop_hook_active`, `source`, `trigger`, `message`. Variables : `CLAUDE_PROJECT_DIR`, `GEMINI_PROJECT_DIR`, `OPPY_EVENT`, `OPPY_TOOL`.
- **Code 2** : bloque l’outil ou le message ; après un outil, le message va au modèle ; en fin de tour, le modèle reprend avec ce message (trois fois au plus).
- **Code 0 + JSON** : `decision` (`block`), `reason`, `continue: false` + `stopReason`, `systemMessage`, et `hookSpecificOutput` : `permissionDecision` (`allow`, `ask`, `deny`), `permissionDecisionReason`, `updatedInput` (réécrit les arguments), `additionalContext`. Cursor : `permission`, `agentMessage`, `userMessage`.
- **Code 0 sans JSON** : la sortie de `UserPromptSubmit` et `SessionStart` est ajoutée au contexte du modèle.
- **Autre code** : avertissement non bloquant. Délai par défaut : 60 s.

L’ancien format d’OPPY (`{ "match": "write_file", "command": "…" }`, tout code non nul bloque, 30 s) reste lu tel quel.

## Approbation d’un projet

Un dépôt cloné peut contenir des hooks, des autorisations, des variables d’environnement, un mode par défaut ou des serveurs MCP. Ce sont des commandes qui s’exécuteraient sans te demander : **elles ne s’appliquent qu’après ton approbation**, dans Réglages › Hooks › Projets à approuver, depuis ce PC. L’approbation est liée au contenu exact de ces réglages ; s’ils changent, OPPY redemande. Les interdictions (`deny`, `ask`) d’un projet s’appliquent tout de suite. Une commande ou un skill du projet n’accorde ses `allowed-tools` qu’une fois le projet approuvé.

## Raccourcis et commandes intégrées

| Habitude | Dans OPPY |
|---|---|
| Entrée / Maj+Entrée, Échap, Ctrl+↑/↓, ↑ dans un champ vide | Envoyer / nouvelle ligne, interrompre, historique, modifier le dernier message |
| Maj+Tab : demander, plan, auto | Pastille dans la saisie |
| /help /clear /rename /export /copy /memory /status /diff /compact /init /plan /auto /ask /undo /resume | Disponibles |
| `@fichier`, `!commande`, `# note` | Joint le fichier, lance la commande selon les permissions, ajoute la note à AGENTS.md |
| Plan visible, sous-agents, tâches en arrière-plan, reprise, points de restauration | Disponibles |

## Limites

- Les hooks de type `prompt` (évalués par un modèle) et les commandes `!` exécutées dans un fichier de commande ne sont pas pris en charge.
- Les sous-agents restent en lecture seule, même si leur définition autorise l’écriture.
- `model` d’une commande, d’un skill ou d’un agent est ignoré : le modèle choisi dans OPPY sert partout.
- `permissions.additionalDirectories` n’est pas lu : les dossiers accessibles se choisissent dans OPPY.
- Une compatibilité de fichiers ne garantit pas la même qualité de réponse qu’avec un autre modèle.
