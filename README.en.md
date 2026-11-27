# OPPY

**1.0.0** · A personal, self-hosted chat and coding agent. Licensed under Apache 2.0. [Français](README.md).

OPPY includes its own interface, agent loop, tools and conversation storage. It does not require OpenCode, Open WebUI or any npm dependencies. Bring a local model server or an API key for an online provider.

## Quick start

Install [Node.js 22.13 or newer](https://nodejs.org/). Extract the complete release ZIP into a writable folder. On Windows, double-click **Lancer-OPPY.cmd**. On Linux or macOS, run `sh Lancer-OPPY.sh` from the extracted folder.

From a source checkout, open `atelier/` (or the root of a standalone distribution) and run:

```sh
npm start
```

Open [OPPY locally](http://127.0.0.1:4318). No `npm install`, OPPY account or administrator privileges required. The first-run setup detects local servers, offers online providers and lets you choose a model. A model with tool calling is needed for coding tasks.

Local servers include Ollama, LM Studio, llama.cpp, Jan, vLLM and KoboldCpp. Custom OpenAI-compatible endpoints are supported. See the [V1 notes](docs/v1-release.md) for exact provider coverage. Model weights are not bundled.

Windows is verified locally. Portable source startup and installation smoke checks are included for Linux and macOS; supplied CI jobs must actually run before claiming those platforms are verified. Desktop companion and some native folder pickers are Windows-specific.

## Configuration

Use Settings to connect a model, personalize assistant instructions, manage tools and configure MCP servers. MCP supports local stdio commands and HTTP endpoints. File edits can be reviewed and reverted; commands require approval by default. Plan mode is read-only.

For file-based configuration, copy `oppy.config.example.json` to `oppy.config.json`. Relative paths resolve from that file. [Configuration reference](docs/configuration.md), [extensions](docs/extensions.md), [user guide](docs/guide-utilisation.md).

**Works with the files of other harnesses.** Project files written for Claude Code, Codex, Gemini CLI, OpenCode, Cursor and GitHub Copilot are read as they are: AGENTS.md / CLAUDE.md, `.claude/settings.json` permissions and hooks (standard JSON protocol), slash commands, skills, agents and MCP servers. A project’s hooks, allow rules and MCP servers apply only after you approve that project. [Compatibility reference (French)](docs/migration-claude-code.md).

## Privacy and updates

The server binds to loopback only. Conversations, preferences and recoverable file versions live in `data/`; sandbox files live in `workspace/`. API keys and private configuration are stored locally without application-level encryption. Keep those directories and your configuration private. Online providers receive the messages, file excerpts and tool results sent to their models. Web searches and remote MCP servers can also receive the data needed for their operation, even with a local model.

Authorized commands run with your account’s rights. OPPY is a personal application without OS sandboxing or multi-user authentication. [Security model](docs/securite.md).

Stop a terminal server with **Ctrl+C**. The Windows launcher starts a detached process; use `Arreter-OPPY.ps1` to stop it. Before upgrading, stop OPPY and back up `data/`, `workspace/` and your configuration file if present. If `OPPY_DATA` is set, back up that directory instead of `data/`. Extract the new version separately and copy them over. [Distribution procedure](docs/distribution.md).

## Development

```sh
npm run check
npm test
npm run test:ui
npm run verify:dist
```

Tests use temporary data and simulated models. Browser journeys need Chrome or Edge (`OPPY_BROWSER` can select the executable). The install verifier exercises the actual release archive. Passing protocol tests does not prove a real model’s quality.

[Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md) · [Apache 2.0 license](LICENSE) · [NOTICE](NOTICE) (created by [gtf899](https://github.com/gtf899); keep it in any redistribution) · [Third-party notices](THIRD_PARTY_NOTICES.md).
