import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAgentFile, findAgents, agentTools } from '../src/agents-def.mjs';

const AVAILABLE = ['read_file', 'write_file', 'edit_file', 'run_command', 'search_text', 'find_files', 'list_files', 'web_fetch', 'web_search', 'delegate_task', 'mcp__git__log', 'mcp__git__push', 'mcp__web__open'];

test('Claude Code agent: comma tools, aliases, model alias ignored, body is the prompt', () => {
  const def = parseAgentFile('---\nname: reviewer\ndescription: "Relit un diff: vite"\ntools: Read, Grep, Glob, Bash(git diff:*)\nmodel: sonnet\n---\nTu relis le code.\nSois bref.\n');
  assert.equal(def.name, 'reviewer'); assert.equal(def.description, 'Relit un diff: vite');
  assert.deepEqual(def.tools, ['read_file', 'search_text', 'find_files', 'run_command']);
  assert.deepEqual(def.patterns, [{ tool: 'run_command', pattern: 'git diff:*' }]);
  assert.equal(def.model, null); assert.equal(def.modelAlias, 'sonnet');
  assert.equal(def.prompt, 'Tu relis le code.\nSois bref.');
});

test('YAML list tools, provider/model kept, name falls back to the file name, CRLF and BOM tolerated', () => {
  const def = parseAgentFile('﻿---\r\ndescription: Teste\r\ntools:\r\n  - Read\r\n  - WebFetch   # web\r\n  - WebSearch\r\nmodel: local/qwen-coder\r\n---\r\nCorps\r\n', 'testeur.md');
  assert.equal(def.name, 'testeur');
  assert.deepEqual(def.tools, ['read_file', 'web_fetch', 'web_search']);
  assert.equal(def.model, 'local/qwen-coder');
  assert.equal(def.prompt, 'Corps');
  assert.equal(parseAgentFile('---\nname: pas valide!\n---\nx'), null);
  assert.deepEqual(parseAgentFile('---\ntools: [Read, Edit]\n---\nx', 'a.md').tools, ['read_file', 'edit_file']);
});

test('OpenCode agent: tools map with false, mode and no tools = everything', () => {
  const def = parseAgentFile('---\ndescription: Lecture seule\nmode: subagent\ntools:\n  write: false\n  edit: false\n  bash: false\n---\nPrompt', 'lecteur.md');
  assert.equal(def.mode, 'subagent');
  assert.deepEqual(agentTools(def, AVAILABLE).filter(n => !n.startsWith('mcp__')), ['read_file', 'search_text', 'find_files', 'list_files', 'web_fetch', 'web_search']);
  const all = parseAgentFile('---\ndescription: x\n---\ny', 'tout.md');
  assert.equal(all.tools, null);
  assert.ok(agentTools(all, AVAILABLE).includes('write_file'));
  assert.ok(!agentTools(all, AVAILABLE).includes('delegate_task'), 'sub-agents do not nest');
});

test('agentTools: intersection with what exists, disallowed, mcp server prefix', () => {
  const def = parseAgentFile('---\nname: a\ntools: Read, Write, Task, mcp__git, NotebookThing\ndisallowedTools: Write, mcp__git__push\n---\nx');
  assert.deepEqual(agentTools(def, ['read_file', 'mcp__git__log', 'mcp__git__push', 'mcp__web__open', 'delegate_task']), ['read_file', 'mcp__git__log']);
  assert.deepEqual(agentTools(def, []), []);
});

test('findAgents reads .claude/agents and .opencode/agent, project before profile, first name wins', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-agents-'));
  try {
    const w = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    w('proj/.claude/agents/rev.md', '---\nname: rev\ndescription: projet\n---\nP');
    w('proj/.opencode/agent/doc.md', '---\ndescription: doc\nmode: subagent\n---\nD');
    w('profil/agents/rev.md', '---\nname: rev\ndescription: profil\n---\nU');
    w('profil/agents/perso.md', '---\ndescription: perso\n---\nU2');
    w('profil/agents/notes.txt', 'ignoré');
    const found = findAgents([path.join(root, 'proj/.claude/agents'), path.join(root, 'proj/.opencode/agent'), path.join(root, 'profil/agents'), path.join(root, 'absent')]);
    assert.deepEqual(found.map(a => `${a.name}:${a.description}:${a.source}`), ['rev:projet:claude', 'doc:doc:opencode', 'perso:perso:claude']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
