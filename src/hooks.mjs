import { toolNamesFor, claudeName, claudeInput, claudeMode } from './tool-names.mjs';

// Hooks: commands run at fixed points of a turn. Two formats are read.
//
// 1. The standard one, shared by Claude Code, Gemini CLI and (with its own event names) Cursor:
//      { "hooks": { "PreToolUse": [ { "matcher": "Bash|Edit", "hooks": [ { "type": "command", "command": "…", "timeout": 60 } ] } ] } }
//    The command reads the event as JSON on stdin (session_id, cwd, hook_event_name, tool_name, tool_input,
//    tool_response, prompt, permission_mode…), with CLAUDE_PROJECT_DIR in its environment.
//    Exit 0: stdout may be JSON ({ decision, reason, continue, stopReason, systemMessage, hookSpecificOutput:
//    { permissionDecision, permissionDecisionReason, updatedInput, additionalContext } }); plain stdout of
//    UserPromptSubmit and SessionStart is added to the model's context. Exit 2: blocks, stderr is the reason.
//    Any other code: a non-blocking error shown to the user. The matcher is a regular expression on the whole
//    tool name, as Claude Code (Bash, Edit…), Gemini CLI (run_shell_command…) or OPPY (run_command…) call it.
//    Gemini CLI event names (BeforeTool, AfterTool, BeforeAgent, AfterAgent, PreCompress) and Cursor's
//    (beforeShellExecution, beforeMCPExecution, beforeReadFile, afterFileEdit, beforeSubmitPrompt, stop) are mapped.
//
// 2. OPPY's first format, kept as it was: { "PreToolUse": [ { "match": "write_file", "command": "…" } ] }.
//    `match` is searched in OPPY's tool name; any non-zero exit blocks PreToolUse and UserPromptSubmit; 30 s limit.

export const EVENTS = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'SessionStart', 'SessionEnd', 'PreCompact', 'Notification'];
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const LEGACY_BLOCKING = new Set(['PreToolUse', 'UserPromptSubmit']);
const GEMINI_EVENTS = { BeforeTool: 'PreToolUse', AfterTool: 'PostToolUse', BeforeAgent: 'UserPromptSubmit', AfterAgent: 'Stop', PreCompress: 'PreCompact' };
const CURSOR_EVENTS = {
  beforeShellExecution: ['PreToolUse', '^(?:run_command|start_background)$'], beforeMCPExecution: ['PreToolUse', '^mcp__'],
  beforeReadFile: ['PreToolUse', '^read_file$'], afterFileEdit: ['PostToolUse', '^(?:write_file|edit_file)$'],
  beforeSubmitPrompt: ['UserPromptSubmit', null], stop: ['Stop', null],
};
const LEGACY_TIMEOUT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_MESSAGE_CHARS = 1000;
const MAX_CONTEXT_CHARS = 10_000;
const MAX_RESPONSE_CHARS = 50_000;

const clip = text => String(text ?? '').trim().slice(0, MAX_MESSAGE_CHARS);

function eventOf(key) {
  if (EVENTS.includes(key)) return { event: key };
  if (GEMINI_EVENTS[key]) return { event: GEMINI_EVENTS[key], dialect: 'gemini' };
  if (CURSOR_EVENTS[key]) return { event: CURSOR_EVENTS[key][0], internal: CURSOR_EVENTS[key][1], dialect: 'cursor' };
  return null;
}

function compile(pattern, anchored) {
  if (pattern === undefined || pattern === null || pattern === '' || pattern === '*') return { match: '*', matcher: null };
  if (typeof pattern !== 'string') return null;
  try { return { match: pattern, matcher: new RegExp(anchored ? `^(?:${pattern})$` : pattern) }; } catch { return null; }
}

// Seconds for Claude Code; Gemini CLI writes milliseconds (a value above 1000 cannot be meant as seconds).
function timeoutOf(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, n > 1000 ? n : n * 1000);
}

/**
 * Hook entries of one configuration object, in either format. Each entry:
 * { event, match, matcher, command, timeoutMs, standard, source, scope, dialect }.
 * `source` names the file it comes from, `scope` is profile, user or project. Malformed entries are dropped.
 */
export function normalizeHooks(config, { source = 'profil', scope = 'profile' } = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return [];
  const block = config.hooks && typeof config.hooks === 'object' && !Array.isArray(config.hooks) ? config.hooks : config;
  const entries = [];
  for (const [key, list] of Object.entries(block)) {
    const ev = eventOf(key); if (!ev || !Array.isArray(list)) continue;
    const forTools = TOOL_EVENTS.has(ev.event);
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (Array.isArray(item.hooks)) {
        const m = ev.internal !== undefined ? compile(ev.internal, false) : compile(item.matcher, true); if (!m) continue;
        for (const h of item.hooks) {
          if (!h || typeof h !== 'object' || (h.type && h.type !== 'command') || typeof h.command !== 'string' || !h.command.trim()) continue;
          entries.push({ event: ev.event, match: ev.internal !== undefined ? key : m.match, matcher: m.matcher, command: h.command,
            timeoutMs: timeoutOf(h.timeout), standard: true, source, scope, dialect: ev.dialect || 'claude' });
        }
        continue;
      }
      if (typeof item.command !== 'string' || !item.command.trim()) continue;
      if (ev.dialect === 'cursor') {
        const m = compile(ev.internal, false);
        entries.push({ event: ev.event, match: key, matcher: m?.matcher ?? null, command: item.command, timeoutMs: timeoutOf(item.timeout),
          standard: true, source, scope, dialect: 'cursor' });
        continue;
      }
      const legacy = !('matcher' in item) && item.type !== 'command';
      const m = forTools ? compile(legacy ? item.match : item.matcher, !legacy) : { match: '*', matcher: null };
      if (!m) continue;
      entries.push({ event: ev.event, match: m.match, matcher: m.matcher, command: item.command,
        timeoutMs: legacy ? LEGACY_TIMEOUT_MS : timeoutOf(item.timeout), standard: !legacy, source, scope, dialect: legacy ? 'oppy' : 'claude' });
    }
  }
  return entries;
}

function boundResponse(result) {
  if (result === undefined) return null;
  let text; try { text = JSON.stringify(result); } catch { return null; }
  if (text === undefined) return null;
  return text.length > MAX_RESPONSE_CHARS ? { truncated: true, text: text.slice(0, MAX_RESPONSE_CHARS) } : result;
}

/** The JSON a hook reads on stdin: Claude Code's fields, plus OPPY's own (event, tool, args…) for older hooks. */
export function hookInput(event, data = {}, cwd = '') {
  const tool = data.tool ? String(data.tool) : '';
  const input = {
    session_id: String(data.session ?? ''), transcript_path: data.transcript_path ?? null, cwd: cwd ?? '',
    hook_event_name: event, permission_mode: claudeMode(data.permission_mode),
    event, ...(data.session !== undefined ? { session: data.session } : {}),
  };
  if (tool) {
    const toolInput = claudeInput(tool, data.args || {}, data.projectDir || cwd || null);
    Object.assign(input, { tool_name: claudeName(tool), tool_input: toolInput, tool, args: data.args ?? {} });
    if (data.call_id) input.tool_use_id = data.call_id;
    // Cursor reads these at the top level.
    if (typeof toolInput.command === 'string') input.command = toolInput.command;
    if (typeof toolInput.file_path === 'string') input.file_path = toolInput.file_path;
  }
  if (event === 'PostToolUse') { input.tool_response = boundResponse(data.result); if ('ok' in data) input.ok = data.ok; }
  if (data.prompt !== undefined) input.prompt = data.prompt;
  if (event === 'Stop' || event === 'SubagentStop') {
    input.stop_hook_active = Boolean(data.stop_hook_active);
    for (const key of ['status', 'completed']) if (key in data) input[key] = data[key];
    if (data.last_assistant_message) input.last_assistant_message = String(data.last_assistant_message).slice(0, 20_000);
    if (data.agent) input.agent_type = data.agent;
  }
  if (event === 'SessionStart') input.source = data.source || 'startup';
  if (event === 'SessionEnd') input.reason = data.reason || 'other';
  if (event === 'PreCompact') { input.trigger = data.trigger || 'manual'; input.custom_instructions = data.custom_instructions || ''; }
  if (event === 'Notification') { input.message = String(data.message || ''); input.notification_type = data.notification_type || 'permission_prompt'; }
  return input;
}

function parseAnswer(text) {
  const t = String(text ?? '').trim(); if (!t) return null;
  const tryParse = s => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
  if (t.startsWith('{')) { const v = tryParse(t); if (v) return v; }
  const last = t.split('\n').reverse().find(l => l.trim().startsWith('{'));
  return last ? tryParse(last.trim()) : null;
}

const RANK = { allow: 1, ask: 2, deny: 3 };

function decide(state, decision, reason) {
  if (!RANK[decision]) return;
  if (!state.decision || RANK[decision] > RANK[state.decision]) { state.decision = decision; state.decisionReason = clip(reason); }
}

function applyLegacy(event, response, state) {
  if (response?.stopped) { state.notices.push('Le hook a dépassé 30 s'); return; }
  const code = response?.exit_code ?? null;
  if (code === 0) return;
  const text = clip(response?.output ?? '');
  if (LEGACY_BLOCKING.has(event)) { state.blocked = true; state.reason = text || 'Bloqué par un hook.'; return; }
  state.notices.push(text || `Le hook a échoué (code ${code}).`);
}

function applyStandard(event, response, state) {
  if (response?.stopped) { state.notices.push(`Hook arrêté : ${clip(typeof response.stopped === 'string' ? response.stopped : 'délai dépassé')}`); return; }
  const code = response?.exit_code ?? null;
  const stdout = String(response?.stdout ?? response?.output ?? '');
  const stderr = String(response?.stderr ?? '');
  if (code === 2) {
    const why = clip(stderr || stdout) || 'Bloqué par un hook.';
    if (event === 'PreToolUse' || event === 'UserPromptSubmit') { state.blocked = true; state.reason = why; decide(state, 'deny', why); }
    else if (event === 'PostToolUse') state.feedback.push(why);
    else if (event === 'Stop' || event === 'SubagentStop') state.continueWith.push(why);
    else state.notices.push(why);
    return;
  }
  if (code !== 0) { state.notices.push(clip(stderr || stdout) || `Le hook a échoué (code ${code}).`); return; }
  const answer = parseAnswer(stdout);
  if (!answer) {
    if ((event === 'UserPromptSubmit' || event === 'SessionStart') && stdout.trim()) state.context.push(stdout.trim());
    return;
  }
  const specific = answer.hookSpecificOutput && typeof answer.hookSpecificOutput === 'object' ? answer.hookSpecificOutput : {};
  for (const key of ['systemMessage', 'userMessage']) if (typeof answer[key] === 'string' && answer[key].trim()) state.notices.push(clip(answer[key]));
  const reason = String(specific.permissionDecisionReason || answer.reason || answer.agentMessage || '').trim();
  if (answer.continue === false) {
    state.stop = true; state.stopReason = clip(answer.stopReason || reason) || 'Arrêté par un hook.';
    if (event === 'PreToolUse' || event === 'UserPromptSubmit') { state.blocked = true; state.reason ||= state.stopReason; }
  }
  const decision = String(specific.permissionDecision || answer.permission || answer.decision || '').toLowerCase();
  if (event === 'PreToolUse') {
    if (decision === 'deny' || decision === 'block') { state.blocked = true; state.reason = clip(reason) || 'Refusé par un hook.'; decide(state, 'deny', reason); }
    else if (decision === 'ask') decide(state, 'ask', reason);
    else if (decision === 'allow' || decision === 'approve') decide(state, 'allow', reason);
    if (specific.updatedInput && typeof specific.updatedInput === 'object' && !Array.isArray(specific.updatedInput)) {
      state.updatedInput = { ...(state.updatedInput || {}), ...specific.updatedInput };
    }
  } else if (decision === 'block' || decision === 'deny') {
    if (event === 'UserPromptSubmit') { state.blocked = true; state.reason = clip(reason) || 'Message bloqué par un hook.'; }
    else if (event === 'PostToolUse') state.feedback.push(clip(reason) || 'Un hook signale un problème après cet outil.');
    else if (event === 'Stop' || event === 'SubagentStop') { if (reason) state.continueWith.push(clip(reason)); }
  }
  const context = specific.additionalContext ?? answer.additionalContext;
  if (typeof context === 'string' && context.trim()) state.context.push(context.trim());
}

const emptyResult = () => ({ blocked: false, message: '', notices: [], decision: null, decisionReason: '', context: '', feedback: '',
  continueWith: '', stop: false, stopReason: '', updatedInput: null, results: [] });

export class Hooks {
  #runCommand;
  #entries;

  constructor(config = {}, { runCommand } = {}) {
    if (typeof runCommand !== 'function') throw new TypeError('runCommand doit être une fonction');
    this.#runCommand = runCommand;
    this.#entries = normalizeHooks(config ?? {});
  }

  /** True when an entry of the profile (or of `extra`, the user's and project's files) listens to `event`. */
  has(event, extra = []) {
    return this.#entries.some(e => e.event === event) || (Array.isArray(extra) && extra.some(e => e?.event === event));
  }

  /**
   * Runs the hooks of `event` in order. `extra`: entries from other files (normalizeHooks), after the profile's.
   * Returns { blocked, message, notices, decision, decisionReason, context, feedback, continueWith, stop, stopReason,
   * updatedInput, results }. `message` is the reason when blocked, else the non-blocking notes. Never throws.
   */
  async run(event, payload = {}, { cwd, signal, extra = [] } = {}) {
    const data = payload ?? {};
    const list = [...this.#entries.filter(e => e.event === event), ...(Array.isArray(extra) ? extra.filter(e => e?.event === event) : [])];
    const result = emptyResult();
    if (!list.length) return result;
    const tool = String(data.tool ?? '');
    const names = tool ? toolNamesFor(tool) : [];
    const subject = TOOL_EVENTS.has(event) ? '' : String(data.source ?? data.trigger ?? data.notification_type ?? '');
    const input = JSON.stringify(hookInput(event, data, cwd ?? ''));
    const projectDir = String(data.projectDir || cwd || '');
    const session = String(data.session ?? '');
    const env = {
      ...process.env,
      CLAUDE_PROJECT_DIR: projectDir, GEMINI_PROJECT_DIR: projectDir, CURSOR_PROJECT_DIR: projectDir,
      OPPY_EVENT: event, OPPY_TOOL: tool, OPPY_CWD: cwd ?? '', OPPY_SESSION: session,
      // Names of earlier versions, for hooks written before the renames.
      NOEUD_EVENT: event, NOEUD_TOOL: tool, NOEUD_CWD: cwd ?? '', NOEUD_SESSION: session,
      ATELIER_EVENT: event, ATELIER_TOOL: tool, ATELIER_CWD: cwd ?? '', ATELIER_SESSION: session,
    };
    const state = { blocked: false, reason: '', notices: [], decision: null, decisionReason: '', context: [], feedback: [],
      continueWith: [], stop: false, stopReason: '', updatedInput: null };
    for (const hook of list) {
      if (hook.matcher) {
        const hit = TOOL_EVENTS.has(event)
          ? (hook.standard ? names.some(n => hook.matcher.test(n)) : hook.matcher.test(tool))
          : (!subject || hook.matcher.test(subject));
        if (!hit) continue;
      }
      let response;
      try {
        response = await this.#runCommand(hook.command, { cwd, timeoutMs: hook.timeoutMs, signal, input, env });
      } catch (err) {
        const text = String(err?.message ?? err);
        response = { exit_code: null, output: text, stderr: text, stopped: false };
      }
      result.results.push({ command: hook.command, exit_code: response?.exit_code ?? null, output: String(response?.output ?? '') });
      if (hook.standard) applyStandard(event, response, state); else applyLegacy(event, response, state);
      if (state.blocked) break;
    }
    return {
      ...result,
      blocked: state.blocked,
      message: state.blocked ? state.reason : state.notices.join('\n'),
      notices: state.notices,
      decision: state.decision, decisionReason: state.decisionReason,
      context: state.context.join('\n\n').slice(0, MAX_CONTEXT_CHARS),
      feedback: state.feedback.join('\n'),
      continueWith: state.continueWith.join('\n'),
      stop: state.stop, stopReason: state.stopReason,
      updatedInput: state.updatedInput,
    };
  }

  /** The hooks of a configuration (and of `extra`) as shown in the Réglages. */
  static describe(config, extra = []) {
    return [...normalizeHooks(config ?? {}), ...(Array.isArray(extra) ? extra : [])].map(e => ({
      event: e.event, match: e.match, command: e.command,
      ...(e.scope && e.scope !== 'profile' ? { source: e.source, scope: e.scope } : {}),
      ...(e.standard ? { standard: true } : {}),
      ...(e.trusted === false ? { trusted: false } : {}),
    }));
  }
}
