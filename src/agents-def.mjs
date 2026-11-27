import fs from 'node:fs';
import path from 'node:path';
import { frontmatter, toolList, normalizeTool, mapToolNames } from './project.mjs';

// Custom sub-agents, read as Claude Code and OpenCode write them, without conversion.
//
// Files:   <project>/.claude/agents/<name>.md        (Claude Code)
//          <project>/.opencode/agent/<name>.md       (OpenCode; ".opencode/agents" too)
//          and the same folders in the user's profile (e.g. ~/.claude/agents).
// Format:  a Markdown file with a frontmatter block, then the system prompt as the body.
//
//   ---
//   name: code-reviewer            # optional: defaults to the file name
//   description: Relit un diff     # what it is for; the main assistant picks an agent from this
//   tools: Read, Grep, Glob        # comma list, or YAML list; omitted = every tool (OpenCode: map "write: false")
//   disallowedTools: Bash          # optional, same syntax
//   model: sonnet                  # optional: "inherit"/alias names are ignored, "provider/model" is kept as written
//   ---
//   You are a careful reviewer…    # <- the system prompt
//
// Tool names are Claude Code's (Read, Write, Edit, Bash, Grep, Glob, WebFetch, WebSearch, Task…) or OpenCode's
// (read, write, bash…); they map to OPPY's read_file, write_file, edit_file, run_command, search_text,
// find_files, web_fetch, web_search. "Bash(git:*)" patterns keep the tool and drop the pattern (see def.patterns).
// An earlier folder wins over a later one on a name clash: pass the project's folders before the profile's.

export const PROJECT_AGENT_DIRS = ['.claude/agents', '.opencode/agent', '.opencode/agents'];
const MODEL_ALIASES = new Set(['inherit', 'sonnet', 'opus', 'haiku', 'fable', 'default']);
const NAME = /^[\w.-]{1,64}$/;

/** Parses one agent file. Returns null when it has no usable name. */
export function parseAgentFile(text, fileName = '') {
  const { meta, body } = frontmatter(String(text ?? ''));
  const base = fileName ? path.basename(fileName).replace(/\.md$/i, '') : '';
  const name = String(meta.name ?? base ?? '').trim();
  if (!NAME.test(name)) return null;
  const prompt = body.trim();
  const toolsValue = meta.tools;
  let tools = null; let toolMap = null; let patterns = [];
  if (toolsValue && typeof toolsValue === 'object' && !Array.isArray(toolsValue)) {
    toolMap = {};
    for (const [k, on] of Object.entries(toolsValue)) { const t = normalizeTool(k); if (t) toolMap[t.name] = on !== false && on !== 'false'; }
  } else if (toolsValue !== undefined && toolsValue !== '' && toolsValue !== null) {
    const mapped = mapToolNames(toolsValue); tools = mapped.tools; patterns = mapped.patterns;
  }
  const disallowed = mapToolNames(meta.disallowedTools ?? meta.disallowed_tools ?? meta['disallowed-tools']).tools;
  const model = typeof meta.model === 'string' && meta.model.trim() && !MODEL_ALIASES.has(meta.model.trim().toLowerCase()) ? meta.model.trim() : null;
  const description = (typeof meta.description === 'string' ? meta.description : prompt.split('\n').find(l => l.trim()) || '').replace(/\\n/g, ' ').trim();
  return { name, description: description.slice(0, 400), tools, toolMap, disallowed, patterns, model,
    modelAlias: typeof meta.model === 'string' ? meta.model.trim() || null : null,
    mode: typeof meta.mode === 'string' ? meta.mode : null, hidden: meta.hidden === true, prompt, color: typeof meta.color === 'string' ? meta.color : null };
}

/** Agents found in `dirs` (earlier folders win). Each: parseAgentFile() result plus { file, source: 'claude' | 'opencode' }. */
export function findAgents(dirs) {
  const agents = new Map();
  for (const dir of dirs) {
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
      const file = path.join(dir, e.name);
      let text; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const def = parseAgentFile(text.slice(0, 60_000), e.name);
      if (!def || agents.has(def.name)) continue;
      agents.set(def.name, { ...def, file, source: /opencode/i.test(dir) ? 'opencode' : 'claude' });
    }
  }
  return [...agents.values()];
}

/**
 * Tools a sub-agent may use: its declared tools (or all, when none declared) intersected with
 * `available` (OPPY tool names), minus disallowed ones. `mcp__server` allows every tool of that server.
 * delegate_task is never given to a sub-agent (they do not nest).
 */
export function agentTools(def, available) {
  const names = [...new Set(available || [])];
  const allowedBy = (list, tool) => list.some(t => t === tool || (t.startsWith('mcp__') && !t.slice(5).includes('__') && tool.startsWith(t + '__')));
  let picked;
  if (def.tools) picked = names.filter(n => allowedBy(def.tools, n));
  else if (def.toolMap) picked = names.filter(n => def.toolMap[n] !== false);
  else picked = names;
  const off = def.disallowed || [];
  const mapOff = def.toolMap ? Object.keys(def.toolMap).filter(k => def.toolMap[k] === false) : [];
  return picked.filter(n => n !== 'delegate_task' && !allowedBy([...off, ...mapOff], n));
}

export { toolList };
