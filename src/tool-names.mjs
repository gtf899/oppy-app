import path from 'node:path';

// OPPY's tools under the names other harnesses give them, so that a hook, a permission rule or an agent file written
// for Claude Code, Gemini CLI, Codex or OpenCode reads the same in OPPY.
//
//   OPPY            Claude Code     Gemini CLI
//   read_file       Read            read_file
//   write_file      Write           write_file
//   edit_file       Edit            replace
//   run_command     Bash            run_shell_command
//   search_text     Grep            search_file_content
//   find_files      Glob            glob
//   list_files      LS              list_directory
//   web_fetch       WebFetch        web_fetch
//   web_search      WebSearch       google_web_search
//   delegate_task   Task            -
//   update_plan     TodoWrite       write_todos
//
// The reverse direction (a name written in a file -> OPPY's name) is TOOL_ALIASES in src/project.mjs.

export const CLAUDE_NAMES = Object.freeze({
  read_file: 'Read', write_file: 'Write', edit_file: 'Edit', run_command: 'Bash', start_background: 'Bash',
  search_text: 'Grep', find_files: 'Glob', list_files: 'LS', web_fetch: 'WebFetch', web_search: 'WebSearch',
  delegate_task: 'Task', update_plan: 'TodoWrite', load_skill: 'Skill', read_background: 'BashOutput',
  stop_background: 'KillShell', ask_user: 'AskUserQuestion',
});

export const GEMINI_NAMES = Object.freeze({
  read_file: 'read_file', write_file: 'write_file', edit_file: 'replace', run_command: 'run_shell_command',
  start_background: 'run_shell_command', search_text: 'search_file_content', find_files: 'glob', list_files: 'list_directory',
  web_fetch: 'web_fetch', web_search: 'google_web_search', update_plan: 'write_todos',
});

/** Every name a hook matcher may use for this tool: OPPY's, Claude Code's and Gemini CLI's. */
export function toolNamesFor(name) {
  return [...new Set([name, CLAUDE_NAMES[name], GEMINI_NAMES[name]].filter(Boolean))];
}

export const claudeName = name => CLAUDE_NAMES[name] || name;

const STATUS = { todo: 'pending', doing: 'in_progress', done: 'completed' };
const BACK_STATUS = { pending: 'todo', in_progress: 'doing', completed: 'done' };

/**
 * A tool's arguments with the field names of Claude Code added (file_path absolute, old_string, new_string…).
 * OPPY's own fields stay, so a hook written for OPPY keeps working.
 */
export function claudeInput(name, args = {}, root = null) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const abs = p => (typeof p === 'string' && root ? path.resolve(root, p) : p);
  switch (name) {
    case 'read_file': {
      const extra = {};
      if (Number.isInteger(a.start)) extra.offset = a.start;
      if (Number.isInteger(a.start) && Number.isInteger(a.end)) extra.limit = Math.max(0, a.end - a.start + 1);
      return { ...a, file_path: abs(a.path), ...extra };
    }
    case 'write_file': return { ...a, file_path: abs(a.path) };
    case 'edit_file': return { ...a, file_path: abs(a.path), old_string: a.old_text, new_string: a.new_text, replace_all: Boolean(a.all) };
    case 'search_text': return { ...a, pattern: a.query, ...(a.path ? { path: abs(a.path) } : {}) };
    case 'find_files': return { ...a, ...(a.path ? { path: abs(a.path) } : {}) };
    case 'list_files': return { ...a, path: abs(a.path || '.') };
    case 'start_background': return { ...a, run_in_background: true };
    case 'delegate_task': return { ...a, prompt: a.task, description: String(a.task || '').slice(0, 60), ...(a.agent ? { subagent_type: a.agent } : {}) };
    case 'update_plan': return { ...a, todos: (Array.isArray(a.items) ? a.items : []).map(i => ({ content: i?.text, status: STATUS[i?.status] || 'pending' })) };
    default: return { ...a };
  }
}

/**
 * The input a PreToolUse hook gave back (updatedInput), written with Claude Code's names or OPPY's, merged into the
 * call's arguments. Paths are brought back relative to the project.
 */
export function fromClaudeInput(name, input, args = {}, root = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return args;
  const out = { ...args };
  const rel = p => (typeof p === 'string' && root && path.isAbsolute(p) ? path.relative(root, p).replaceAll('\\', '/') || '.' : p);
  const own = new Set(Object.keys(args));
  for (const [k, v] of Object.entries(input)) if (own.has(k)) out[k] = v;
  if ('file_path' in input && 'path' in args) out.path = rel(input.file_path);
  if ('path' in input && ['list_files', 'find_files', 'search_text'].includes(name)) out.path = rel(input.path);
  if (name === 'edit_file') {
    if ('old_string' in input) out.old_text = input.old_string;
    if ('new_string' in input) out.new_text = input.new_string;
    if ('replace_all' in input) out.all = Boolean(input.replace_all);
  }
  if (name === 'search_text' && 'pattern' in input) out.query = input.pattern;
  if (name === 'delegate_task' && 'prompt' in input) out.task = input.prompt;
  if (name === 'update_plan' && Array.isArray(input.todos)) out.items = input.todos.map(t => ({ text: String(t?.content || ''), status: BACK_STATUS[t?.status] || 'todo' }));
  if ('command' in input && 'command' in args) out.command = input.command;
  // Only the fields this tool already takes: a hook cannot add unknown parameters.
  return Object.fromEntries(Object.entries(out).filter(([k]) => own.has(k)));
}

/** OPPY's permission mode under Claude Code's name, as hooks receive it in permission_mode. */
export function claudeMode(mode) {
  return { plan: 'plan', auto: 'bypassPermissions', ask: 'acceptEdits' }[mode] || 'default';
}

/**
 * A permission mode written for another harness, as OPPY's (ask, plan or auto); null when unknown.
 * Claude Code: default, acceptEdits, dontAsk, plan, bypassPermissions. Codex: approval_policy untrusted, on-failure,
 * on-request, never; sandbox_mode read-only. Gemini CLI: default, auto_edit, plan, yolo.
 */
export function fromExternalMode(value) {
  const v = String(value ?? '').trim();
  const map = {
    ask: 'ask', plan: 'plan', auto: 'auto',
    default: 'ask', acceptedits: 'ask', dontask: 'ask', bypasspermissions: 'auto',
    untrusted: 'ask', 'on-failure': 'ask', 'on-request': 'ask', never: 'auto', 'read-only': 'plan',
    auto_edit: 'ask', autoedit: 'ask', yolo: 'auto',
  };
  return map[v.toLowerCase()] || null;
}
