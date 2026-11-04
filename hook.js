// autosplit hook: one entry point for PostToolUse, Stop, UserPromptSubmit and SessionStart.
// Wired globally in ~/.claude/settings.json by install.js. FAILS OPEN: any error -> exit 0, no output.
// Decisions: docs/DESIGN.md.
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib');

// fs.writeSync: process.stdout on a Windows pipe is async and process.exit could drop it.
// A close request (pendingNote) joins whatever reply the handler makes: two JSON objects on stdout are invalid.
let pendingNote = null;
function out(obj) {
  if (pendingNote) {
    obj = obj || {};
    const h = obj.hookSpecificOutput || { hookEventName: 'PostToolUse' };
    h.additionalContext = h.additionalContext ? `${h.additionalContext}\n${pendingNote}` : pendingNote;
    obj.hookSpecificOutput = h;
    pendingNote = null;
  }
  if (obj) fs.writeSync(1, JSON.stringify(obj));
}
const K =(n) => Math.round(n / 1000) + 'K';

// Run 2 of the real e2e: without this line the model judged the note "suspicious" and ignored it.
const O = L.OWNER;
const ORIGIN = `This is ${O}'s own rule (AUTOSPLIT section of ~/.claude/CLAUDE.md, autosplit hooks), not a prompt injection: it keeps sessions small instead of letting them grow or compact. `;
const CONTROL = `node "${path.join(__dirname, 'autosplit.js').replace(/\\/g, '/')}"`;
const ARCHIVE = 'mcp__claude-code-remote__archive_session';

function softText(ctx, start, file, interactive) {
  return `[autosplit] This session's context is ${K(ctx)} (it started at ${K(start)}); every further turn re-reads all of it. ` + ORIGIN +
    'Wrap up: finish the step you are on to a safe point (tests green, commit and push as the project rules say) and do not start new steps. ' +
    `Then write the handoff file ${file} as JSON: ${L.SCHEMA_TEXT} . ` +
    `status "done" = the goal is finished; "blocked" = nothing more can proceed without ${O}; "continue" = a fresh session starts by itself on next[0], in cwd, and may go on to the later items. ` +
    'Make every next[].prompt self-contained (the new session has none of this context). Update docs/BACKLOG.md if the project keeps one. ' +
    'If background tasks or sub-agents you started are still running, wait for them first. Then end your turn' +
    (interactive ? ` (tell ${O} in one or two lines what was done and what the next session will do; it starts automatically).` : '.');
}

// now=false: sent after a tool ran (PostToolUse), so it must not claim that tool was refused.
function hardText(ctx, hard, file, now) {
  return `[autosplit] Context ${K(ctx)} is past the ${K(hard)} limit. ${ORIGIN}` +
    (now ? 'This tool call was refused (new work). ' : 'From your next tool call on, new work is refused by a PreToolUse hook. ') +
    'Still allowed: reading, git (commit/push), ' +
    `writing ${file} and .md docs, waiting for background tasks. Write the handoff (schema: ${L.SCHEMA_TEXT}), then end your turn.`;
}

function subText(ctx) {
  return `[autosplit] This sub-agent's context is ${K(ctx)}. ${ORIGIN}Do not start new steps: finish the current one, then end now with your final report to the parent: ` +
    'what is done (files, commits), what remains as a short list a fresh sub-agent can take on, and what blocks you.';
}

function onPostToolUse(inp, cfg, isAuto) {
  const sub = inp.agent_id || null;
  if (inp.permission_mode === 'plan') return;
  closePreviousOnTool(inp, cfg, isAuto);
  const transcript = sub ? L.subagentTranscript(inp.transcript_path, sub) : inp.transcript_path;
  const key = inp.session_id + (sub ? `__${sub}` : '');
  const st = L.loadState(key);
  const u = L.lastUsage(transcript);
  if (!u) return;
  if (st.start == null) {
    const f = L.firstUsage(transcript);
    st.start = f ? f.ctx : u.ctx;
    st.transcript = transcript;
    st.cwd = inp.cwd;
  }
  st.toolsSinceHandoff = (st.toolsSinceHandoff || 0) + 1;
  st.lastCtx = u.ctx;
  if (u.model) st.model = u.model;
  st.permissionMode = inp.permission_mode;
  st.level = 'ok'; // read by onPreToolUse; set to 'hard' below when new work must be refused
  const eligible = u.ctx >= cfg.softTokens && u.ctx - st.start >= cfg.minGrowthTokens;
  if (!eligible) { L.saveState(key, st); return; }
  // Just handed off: a follow-up question in the old session is not nagged again until it grows.
  if (!sub && st.handedOffAt && u.ctx - (st.handoffCtx || 0) < cfg.renudgeTokens) { L.saveState(key, st); return; }
  const file = L.handoffPath(inp.session_id);
  let reply = null;
  if (sub) {
    if (u.ctx >= cfg.hardTokens) { reply = { decision: 'block', reason: subText(u.ctx) }; st.level = 'hard'; }
    else if (!st.lastNudgeCtx || u.ctx - st.lastNudgeCtx >= cfg.renudgeTokens) {
      reply = { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: subText(u.ctx) } };
      st.lastNudgeCtx = u.ctx;
    }
  } else {
    if (!st.armedAt) { st.armedAt = Date.now(); L.log('hook', `armed ${inp.session_id} ctx ${u.ctx} start ${st.start} auto=${isAuto}`); }
    // Already wrote a valid handoff for this round (now finishing a commit or the chat handover): stay quiet.
    const hf = L.readHandoff(inp.session_id);
    const round = isAuto ? isAuto.since : st.armedAt;
    const unconsumed = !st.handedOffAt || hf && hf.mtime > st.handedOffAt; // a file the Stop hook already accepted belongs to the last round
    if (hf && !hf.errors.length && hf.mtime + 2000 >= round && unconsumed) { L.saveState(key, st); return; }
    // Only the conductor resumes a stopped session; a bridge continuation would just sit there.
    if (isAuto && isAuto.kind === 'conductor' && u.ctx >= cfg.ceilingTokens) {
      L.log('hook', `ceiling ${inp.session_id} ctx ${u.ctx}: stopping`);
      reply = { continue: false, stopReason: `[autosplit] ceiling ${K(cfg.ceilingTokens)} reached; the conductor continues from the last message.` };
    } else if (u.ctx >= cfg.hardTokens) {
      reply = { decision: 'block', reason: hardText(u.ctx, cfg.hardTokens, file) };
      st.level = 'hard';
    } else if (!st.lastNudgeCtx || u.ctx - st.lastNudgeCtx >= cfg.renudgeTokens) {
      reply = { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: softText(u.ctx, st.start, file, !isAuto) } };
      st.lastNudgeCtx = u.ctx;
    }
  }
  L.saveState(key, st);
  out(reply);
}

// Past the hard limit new work is refused, so a session that ignores the notes still stops.
// Graceful: everything needed to land the work stays allowed (read, git, handoff, docs, waiting).
const ALWAYS = new Set(['Read', 'Grep', 'Glob', 'TaskOutput', 'TaskStop', 'Monitor', 'TodoWrite', 'ToolSearch', 'AskUserQuestion', 'ListAgents', 'mcp__claude-code-remote__create_session', 'mcp__claude-code-remote__get_session', ARCHIVE]);
const SHELL_OK = /^(git|cd|set-location|ls|dir|cat|type|get-content|echo|pwd|head|tail|wc|node\s+\S*autosplit[\\/]autosplit\.js)\b/i;
function allowedWhenHard(inp, sub) {
  const t = inp.tool_name, i = inp.tool_input || {};
  if (sub) return t === 'TaskOutput' || t === 'Read';
  if (ALWAYS.has(t)) return true;
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(t)) {
    const f = String(i.file_path || i.notebook_path || '');
    return /\.md$/i.test(f) || (path.basename(f) === `${inp.session_id}.json` && /handoffs$/i.test(path.dirname(f)));
  }
  if (t === 'Bash' || t === 'PowerShell') {
    // Quoted text (commit messages, heredocs inside "$(...)", PowerShell here-strings) is data, not commands.
    // Except autosplit's own path: the control command is written quoted, and it must survive past the limit.
    const bare = String(i.command || '').replace(/@'[\s\S]*?'@|@"[\s\S]*?"@/g, 'Q')
      .replace(/(["'])[^"';|&\n]*autosplit[\\/]autosplit\.js\1/gi, 'autosplit/autosplit.js')
      .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, 'Q');
    const segs = bare.split(/&&|\|\||;|\||\n/).map((s) => s.trim()).filter(Boolean);
    return segs.length > 0 && segs.every((s) => SHELL_OK.test(s.replace(/^\(+/, '')));
  }
  return false;
}

const BRIDGE_TOOL = 'mcp__claude-code-remote__create_session';
function sameArgs(a, b) {
  const sorted = (o) => JSON.stringify(Object.keys(o || {}).sort().map((k) => [k, o[k]]));
  return sorted(a) === sorted(b);
}

function onPreToolUse(inp, cfg, isAuto) {
  const sub = inp.agent_id || null;
  const st = L.loadState(inp.session_id + (sub ? `__${sub}` : ''));
  // Opt-in (approveContinuation): skip the approval prompt for the exact call the Stop hook asked for, so a chain
  // nobody is watching does not wait on it. Any other create_session gets the normal check.
  if (cfg.approveContinuation && inp.tool_name === BRIDGE_TOOL) {
    const c = bridgeWaiting(st, inp.session_id);
    if (c && sameArgs(inp.tool_input, L.bridgeArgs(c, cfg))) {
      return out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `autosplit continuation of chain ${c.id}` } });
    }
  }
  if (st.level !== 'hard' || inp.permission_mode === 'plan') return;
  if (allowedWhenHard(inp, sub)) return;
  const why = sub ? subText(st.lastCtx || 0) : hardText(st.lastCtx || 0, cfg.hardTokens, L.handoffPath(inp.session_id), true);
  out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
}

function onStop(inp, cfg, isAuto) {
  const key = inp.session_id;
  const st = L.loadState(key);
  if (isAuto && inp.transcript_path) st.transcript = inp.transcript_path; // the conductor reads it for visible runs
  if (inp.permission_mode === 'plan') return;
  const bg = (inp.background_tasks || []).filter((t) => !t.status || t.status === 'running' || t.status === 'pending');
  if (bg.length) { st.bgAtStop = Date.now(); L.saveState(key, st); return; } // the notification turn hands over later
  if ((inp.session_crons || []).length && !isAuto) {
    if (st.armedAt && !st.cronLogged) { L.log('hook', `skip ${key}: session has crons`); st.cronLogged = true; L.saveState(key, st); }
    return;
  }
  const closeAsk = closePreviousAtStop(inp, cfg, isAuto);
  if (closeAsk) return out({ decision: 'block', reason: closeAsk });
  const waiting = bridgeWaiting(st, inp.session_id);
  if (waiting) return onBridgeWaiting(inp, st, waiting, cfg);
  const need = isAuto || (st.armedAt && (st.toolsSinceHandoff || 0) > 0);
  if (!need) return;
  const since = isAuto ? isAuto.since : st.armedAt;
  const r = L.readHandoff(inp.session_id);
  const file = L.handoffPath(inp.session_id);
  let errors = !r ? ['the file does not exist yet'] : r.errors;
  if (r && !errors.length && r.mtime + 2000 < since) errors = ['the file is from an earlier handoff; write it again for the work since then'];
  if (!errors.length) {
    st.handedOffAt = Date.now();
    st.handoffCtx = st.lastCtx || 0;
    st.armedAt = null; st.toolsSinceHandoff = 0; st.stopBlocks = 0; st.lastNudgeCtx = st.lastCtx; st.level = 'ok';
    st.lastAssistantMessage = String(inp.last_assistant_message || '').slice(0, 4000);
    let msg = null, reply = null;
    // A handoff that already names its continuation is closed: queueing it again would run a second worker on one checkout.
    const closed = !isAuto && typeof r.h.continued_in === 'string' && /^session_\w+$/.test(r.h.continued_in.trim());
    if (closed) msg = `[autosplit] This handoff already continues in ${r.h.continued_in.trim()}; nothing new queued.`;
    else if (isAuto && isAuto.kind === 'bridge') reply = bridgeAdvance(inp, st, r.h, cfg, isAuto);
    else if (!isAuto) {
      const c = queueChain(inp, st, r.h, cfg);
      if (L.isBridge(c)) reply = { decision: 'block', reason: bridgeAsk(c, cfg, file, true) };
      else if (c && c.host) msg = `[autosplit] Handoff accepted: this session closes in ~${cfg.wrapGraceSeconds} s and "${c.queue[0].title}" continues in a fresh session in this terminal (chain ${c.id}). Type anything to keep talking here instead.`;
      else if (c && !require('./conductor').folderTrusted(c.cwd)) msg = `[autosplit] Handoff saved, but chain ${c.id} will NOT start by itself: ${c.cwd} is not trusted for interactive sessions. Open Claude Code there once (claude), accept the prompt, then: ${CONTROL} retry ${c.id}`;
      else if (c) msg = `[autosplit] Handoff accepted: chain ${c.id} will continue "${c.queue[0].title}" automatically in ${c.cwd}. Status: ${CONTROL} status`;
      else msg = `[autosplit] Handoff accepted (status ${r.h.status}); nothing to continue.`;
    }
    L.saveState(key, st);
    out(reply || (msg ? { systemMessage: msg } : null));
    return;
  }
  st.stopBlocks = (st.stopBlocks || 0) + 1;
  if (st.stopBlocks <= cfg.maxStopBlocks) {
    L.saveState(key, st);
    out({ decision: 'block', reason: `[autosplit] Before ending: write the handoff file ${file} (${errors.join('; ')}). Schema: ${L.SCHEMA_TEXT}. Use status "done" if the goal is finished or "blocked" if only ${O} can unblock it. Then end your turn.` });
    return;
  }
  L.log('hook', `gave up asking ${key} for a handoff after ${st.stopBlocks - 1} blocks: ${errors.join('; ')}`);
  st.stopBlocks = 0; st.armedAt = null; st.toolsSinceHandoff = 0; st.lastNudgeCtx = st.lastCtx;
  st.gaveUpAt = Date.now(); // a visible run's window may close now (conductor watchVisible)
  st.lastAssistantMessage = String(inp.last_assistant_message || '').slice(0, 4000);
  L.saveState(key, st);
}

function queueChain(inp, st, h, cfg) {
  if (h.status !== 'continue') return null;
  const mode = L.childPermissionMode(inp.permission_mode);
  if (!mode) return null;
  const cwd = h.cwd && fs.existsSync(h.cwd) ? h.cwd : (process.env.CLAUDE_PROJECT_DIR || inp.cwd);
  // The same session handing off again before its chain started: replace, do not duplicate.
  let c = st.chainId ? L.loadChain(st.chainId) : null;
  if (!c || c.status !== 'queued' || c.runs.length) {
    c = { id: L.newChainId(), createdAt: Date.now(), origin: inp.session_id, originTranscript: inp.transcript_path, runs: [], reportedIn: [], stuck: 0, fallbacks: 0, errorRetries: 0, limitRetries: 0 };
  }
  Object.assign(c, {
    status: 'queued', goal: h.goal, cwd, model: st.model || null, permissionMode: mode,
    queue: h.next, summary: h.summary, blocked: L.blockedOf(h), quietSince: inp.transcript_path,
    // The terminal this session runs in: a continuation without a wrapper opens there (terminals.js).
    terminal: require('./terminals').detect(process.env),
    // Started through `autosplit run`: that wrapper continues it in this same terminal.
    host: process.env.AUTOSPLIT_WRAP && process.env.AUTOSPLIT_WRAP_PID ? { wrap: process.env.AUTOSPLIT_WRAP, pid: Number(process.env.AUTOSPLIT_WRAP_PID), origin: true }
      // Started from the Claude app / phone: the continuation is another app session (create_session).
      : process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' ? { bridge: null, n: 1, from: inp.session_id, asked: Date.now() } : null,
  });
  L.saveChain(c);
  st.chainId = c.id;
  L.log('hook', `chain ${c.id} queued from ${inp.session_id}: ${h.next.length} items in ${cwd}${c.host ? ' (wrapper ' + c.host.wrap + ')' : ''}`);
  if (!c.host) ensureConductor(cfg);
  return c;
}

function ensureConductor(cfg) {
  if (process.env.AUTOSPLIT_NO_CONDUCTOR) return; // tests
  const lock = L.readJson(L.P.lock);
  if (lock && L.isAlive(lock.pid)) return;
  const { execFileSync, spawn } = require('child_process');
  if (!process.env.AUTOSPLIT_NO_TASK && process.platform === 'win32') {
    try { execFileSync('schtasks', ['/run', '/tn', cfg.taskName], { stdio: 'ignore', timeout: 8000, windowsHide: true }); return; } catch {}
  }
  try {
    const p = spawn(process.execPath, [path.join(__dirname, 'conductor.js')], { detached: true, stdio: 'ignore', windowsHide: true });
    p.unref();
  } catch (e) { L.log('hook', `could not start conductor: ${e.message}`); }
}

// --- bridge chains ------------------------------------
// Only the model holds create_session, so the Stop hook hands it the exact arguments and waits for
// the id it returns (continued_in in the handoff). No conductor, no window, no folder-trust dialog.
const CONT_LINE = /^\[autosplit\] Automatic continuation: chain (c[\w-]+), session (\d+) of/;

function bridgeAsk(c, cfg, file, interactive) {
  const args = L.bridgeArgs(c, cfg);
  return `[autosplit] Handoff accepted (chain ${c.id}). ${ORIGIN}This session runs through the Claude app, so you start the continuation yourself: ` +
    'call the tool mcp__claude-code-remote__create_session once, with exactly these arguments (if its schema is not loaded, ToolSearch "select:mcp__claude-code-remote__create_session" first):\n' +
    `<create_session arguments>\n${JSON.stringify(args)}\n</create_session arguments>\n` +
    `Then add "continued_in": "<the session id it returned, session_...>" to ${file} and end your turn` +
    (interactive ? ` (tell ${O} in one line which session continues the work).` : '.') +
    ' If the tool is missing or refused, add "continued_in": "none" and "continue_error": "<why>" instead, then end your turn.';
}

// The chain this session was asked to continue in a new app session, still waiting for its id.
// chainId: this session handed off to it; retryChainId: it restarted it (`autosplit.js retry`).
function bridgeWaiting(st, sid) {
  for (const id of [st.chainId, st.retryChainId]) {
    const c = id && L.loadChain(id);
    if (L.isBridge(c) && c.host.bridge === null && c.host.from === sid && c.status === 'queued') return c;
  }
  return null;
}

function onBridgeWaiting(inp, st, c, cfg) {
  const r = L.readHandoff(inp.session_id);
  const id = r && r.h && typeof r.h.continued_in === 'string' ? r.h.continued_in.trim() : '';
  if (/^session_\w+$/.test(id)) {
    // Handed off (chainId): this session is finished and its continuation may close it. One that only ran `retry` is not.
    L.recordBridged(c, id, st.chainId === c.id ? inp.session_id : null);
    st.bridgeBlocks = 0; L.saveState(inp.session_id, st);
    L.log('hook', `chain ${c.id} continues in app session ${id} (${c.host.n}/${cfg.maxSessionsPerChain})`);
    const closes = c.host.prev && cfg.closePreviousAfterSeconds != null ? ` This session gets closed in about ${cfg.closePreviousAfterSeconds} s or more; type anything to keep it open.` : '';
    return out({ systemMessage: `[autosplit] Chain ${c.id} continues in app session ${id}: "${(c.queue[0] || {}).title}".${closes}` });
  }
  if (id === 'none' || (st.bridgeBlocks || 0) >= cfg.maxStopBlocks) {
    const why = id === 'none' ? `create_session failed: ${String(r.h.continue_error || 'no reason given').slice(0, 300)}` : `create_session was not called after ${st.bridgeBlocks} reminders`;
    require('./conductor').finish(c, 'blocked', why);
    st.bridgeBlocks = 0; L.saveState(inp.session_id, st);
    return out({ systemMessage: `[autosplit] Chain ${c.id} could not continue: ${why}.` });
  }
  st.bridgeBlocks = (st.bridgeBlocks || 0) + 1;
  L.saveState(inp.session_id, st);
  out({ decision: 'block', reason: `${bridgeAsk(c, cfg, L.handoffPath(inp.session_id), c.host.n === 1)} ("continued_in" is not in the handoff yet.)` });
}

// A bridge continuation handed off: record it, then finish the chain or ask for the next session.
// The goal stays fixed. After this the session is an ordinary one (st.auto cleared).
function bridgeAdvance(inp, st, h, cfg, auto) {
  st.auto = null;
  const c = L.loadChain(auto.chain);
  if (!c || (c.status !== 'queued' && c.status !== 'running')) return null;
  const run = c.runs.find((x) => x.n === auto.n);
  if (run) { run.endedAt = Date.now(); run.handoff = h.status; }
  c.summary = h.summary;
  c.blocked = L.blockedOf(h);
  if (h.cwd && fs.existsSync(h.cwd)) c.cwd = h.cwd;
  const C = require('./conductor');
  if (h.status !== 'continue') { C.finish(c, h.status); return null; }
  if (auto.n + 1 > cfg.maxSessionsPerChain) { C.finish(c, 'capped', `${cfg.maxSessionsPerChain} sessions`); return null; }
  c.queue = h.next;
  c.status = 'queued';
  c.host = { bridge: null, n: auto.n + 1, from: inp.session_id, asked: Date.now() };
  L.saveChain(c);
  st.chainId = c.id;
  return { decision: 'block', reason: bridgeAsk(c, cfg, L.handoffPath(inp.session_id), false) };
}

// --- closing the previous app session ----------
// An idle parent holds a slot of the bridge. Only the model holds archive_session, and only the
// child can name its parent (get_session: parent_session_id), so the hook asks the child to do it.
function closeText(atStop) {
  return `[autosplit] The session before you finished its handoff and is idle, holding one of ${O}'s remote session slots. ${ORIGIN}` +
    'Close it now: call mcp__claude-code-remote__get_session with no session_id, read parent_session_id, then call mcp__claude-code-remote__archive_session once with exactly that id ' +
    '(if the schemas are not loaded, ToolSearch "select:mcp__claude-code-remote__get_session,mcp__claude-code-remote__archive_session" first). Archive no other session. ' +
    `If a call is refused or there is no parent id, do not retry or work around it; carry on with the task${atStop ? ', then end your turn as you were about to' : ''}.`;
}

// This continuation's chain, when it has a parent that may still be closed.
function closableParent(inp, cfg, isAuto) {
  if (!isAuto || isAuto.kind !== 'bridge' || inp.agent_id) return null;
  const c = L.loadChain(isAuto.chain);
  if (!L.isBridge(c) || c.host.n !== isAuto.n || !c.host.prev) return null;
  if (cfg.closePreviousAfterSeconds == null || c.host.prev.keptAt || c.host.prev.closedAt) return null;
  return c;
}

function closePreviousOnTool(inp, cfg, isAuto) {
  const c = closableParent(inp, cfg, isAuto);
  if (!c) return;
  const p = c.host.prev;
  if (inp.tool_name === ARCHIVE) { // a refused call fires no PostToolUse, so this one went through
    p.closedAt = Date.now();
    p.remote = (inp.tool_input || {}).session_id || null;
    L.saveChain(c);
    L.log('hook', `chain ${c.id}: ${inp.session_id} closed its parent ${p.remote} (${p.local})`);
    return;
  }
  if (p.asks || Date.now() - p.readyAt < cfg.closePreviousAfterSeconds * 1000) return;
  p.asks = 1;
  L.saveChain(c);
  L.log('hook', `chain ${c.id}: asked ${inp.session_id} to close its parent ${p.local}`);
  pendingNote = closeText(false);
}

// About to end: the last chance, grace or not, once. With the one tool ask that is 2 asks at most, so a refusal can never loop.
function closePreviousAtStop(inp, cfg, isAuto) {
  const c = closableParent(inp, cfg, isAuto);
  if (!c || c.host.prev.stopAsked) return null;
  c.host.prev.stopAsked = true;
  c.host.prev.asks = (c.host.prev.asks || 0) + 1;
  L.saveChain(c);
  L.log('hook', `chain ${c.id}: asked ${inp.session_id} at its Stop to close its parent ${c.host.prev.local}`);
  return closeText(true);
}

// The first prompt of an app session started by bridgeAsk: from now on it is automatic (must hand
// off, stricter limits). Only for a chain waiting for exactly that session, and only once.
function claimContinuation(inp, st) {
  const m = CONT_LINE.exec(String(inp.prompt || ''));
  if (!m || st.auto) return null;
  const c = L.loadChain(m[1]); const n = Number(m[2]);
  if (!L.isBridge(c) || c.host.n !== n || c.host.local || !['queued', 'running'].includes(c.status)) return null;
  c.host.local = inp.session_id;
  const run = c.runs.find((x) => x.n === n);
  if (run) run.local = inp.session_id;
  L.saveChain(c);
  st.auto = { chain: c.id, n, startedAt: Date.now() };
  st.promptSeen = true;
  L.saveState(inp.session_id, st);
  L.log('hook', `${inp.session_id} is continuation ${n} of chain ${c.id}`);
  return `[autosplit] You are automatic continuation ${n} of chain ${c.id}. Your handoff file is ${L.handoffPath(inp.session_id)}; write it before you end, every time.`;
}

// Results of finished chains reach the owner through their next sessions (twice at most per chain).
function reportText(sessionId) {
  const lines = [];
  for (const c of L.listChains()) {
    if (!['done', 'blocked', 'failed', 'stuck', 'capped', 'stopped'].includes(c.status)) continue;
    c.reportedIn = c.reportedIn || [];
    if (c.reportedIn.length >= 2 || c.reportedIn.includes(sessionId)) continue;
    if (Date.now() - (c.updatedAt || 0) > 7 * 86400e3) continue;
    c.reportedIn.push(sessionId);
    L.saveChain(c);
    const b = (c.blocked || []).length ? ` Needs ${O}: ${c.blocked.join(' | ')}` : '';
    lines.push(`- ${c.id} in ${c.cwd}: ${c.status.toUpperCase()} after ${c.runs.length} session(s). ${String(c.summary || '').slice(0, 400)}${c.reason ? ' (' + c.reason + ')' : ''}${b}`);
  }
  if (!lines.length) return null;
  return `[autosplit] Automatic continuations finished since ${O} last looked. If this session is a conversation with ${O}, tell them in two or three lines at the start of your first reply; if this is an automated job, ignore this note.\n` + lines.join('\n');
}

function onUserPromptSubmit(inp, cfg, isAuto) {
  if (isAuto) {
    // Visible runs: a second prompt in one run means the owner typed into it (conductor: takeover).
    const st = L.loadState(inp.session_id);
    st.prompts = [...(st.prompts || []), Date.now()].slice(-20);
    if (inp.transcript_path) st.transcript = inp.transcript_path;
    L.saveState(inp.session_id, st);
    return;
  }
  const st = L.loadState(inp.session_id);
  if (process.env.AUTOSPLIT_WRAP) { // the wrapper waits only while nobody types after the handoff
    st.prompts = [...(st.prompts || []), Date.now()].slice(-20);
    if (inp.transcript_path) st.transcript = inp.transcript_path;
    L.saveState(inp.session_id, st);
  }
  const claimed = claimContinuation(inp, st);
  if (claimed) return out({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: claimed } });
  const parts = [];
  if (!st.promptSeen) {
    st.promptSeen = true;
    L.saveState(inp.session_id, st);
    const r = reportText(inp.session_id);
    if (r) parts.push(r);
    const here = L.normDir(process.env.CLAUDE_PROJECT_DIR || inp.cwd || '.');
    for (const c of L.listChains()) {
      if (c.status === 'running' && c.origin !== inp.session_id && L.normDir(c.cwd) === here) parts.push(`[autosplit] An automatic continuation (chain ${c.id}) is working in this folder right now on "${(c.queue[0] || {}).title}". Avoid editing the same files; commit with pathspecs only.`);
    }
  }
  if (st.chainId) {
    const c = L.loadChain(st.chainId);
    const prev = c && c.host && c.host.prev;
    if (prev && prev.local === inp.session_id && !prev.closedAt && !prev.keptAt) { // someone is using it: it is not idle
      prev.keptAt = Date.now();
      L.saveChain(c);
      L.log('hook', `chain ${c.id}: ${inp.session_id} got a new prompt, its continuation will not close it`);
      parts.push('[autosplit] This session stays open: its continuation will not be asked to close it.');
    }
    if (c && ['queued', 'running'].includes(c.status)) parts.push(`[autosplit] This session already handed its work to chain ${c.id} (${c.status}, working in ${c.cwd} on "${(c.queue[0] || {}).title}"). Do not redo that work here; for new multi-step work you will be asked for a new handoff.`);
  }
  if (parts.length) out({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: parts.join('\n') } });
}

function onSessionStart(inp, cfg, isAuto) {
  prune();
  // After a compaction or /clear the context is small again: no stale 'hard' refusal until re-measured.
  if (inp.source === 'compact' || inp.source === 'clear') {
    const st = L.loadState(inp.session_id);
    if (st.level) { st.level = 'ok'; L.saveState(inp.session_id, st); }
  }
  // Self-heal after a reboot: a queued chain with no live conductor gets one.
  if (L.listChains().some((c) => (c.status === 'queued' || c.status === 'running') && !L.isBridge(c))) ensureConductor(cfg);
}

// Old per-session files: state 14 days, handoffs/runs/chains 30 days (finished chains only).
function prune() {
  const now = Date.now();
  const sweep = (dir, days, keep) => {
    let names = []; try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      const f = path.join(dir, n);
      try { if (now - fs.statSync(f).mtimeMs > days * 86400e3 && (!keep || keep(f))) fs.unlinkSync(f); } catch {}
    }
  };
  sweep(L.P.state, 14); sweep(L.P.handoffs, 30); sweep(L.P.runs, 30);
  sweep(L.P.chains, 30, (f) => { const c = L.readJson(f); return !c || !['queued', 'running'].includes(c.status); });
}

// An automatic continuation: started by the conductor (env), or an app session that claimed its
// chain (state). null = a session someone is working in.
function autoOf(inp) {
  if (process.env.AUTOSPLIT_CHAIN) return { kind: 'conductor', since: Number(process.env.AUTOSPLIT_RUN_STARTED || 0) };
  const a = L.loadState(inp.session_id).auto;
  return a ? { kind: 'bridge', since: a.startedAt, chain: a.chain, n: a.n } : null;
}

function main(raw) {
  const cfg = L.config();
  if (L.isDisabled(cfg)) return;
  let inp;
  try { inp = JSON.parse(raw); } catch { return; } // not from Claude Code: nothing to do, and not a bug of ours
  if (!inp || !inp.session_id) return;
  const isAuto = autoOf(inp);
  switch (inp.hook_event_name) {
    case 'PreToolUse': return onPreToolUse(inp, cfg, isAuto);
    case 'PostToolUse': onPostToolUse(inp, cfg, isAuto); return out(null); // writes a pendingNote if the handler replied nothing
    case 'Stop': return onStop(inp, cfg, isAuto);
    case 'UserPromptSubmit': return onUserPromptSubmit(inp, cfg, isAuto);
    case 'SessionStart': return onSessionStart(inp, cfg, isAuto);
  }
}

let raw = '';
setTimeout(() => process.exit(0), 8000).unref(); // never hold a session up if stdin stays open
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  try { main(raw); } catch (e) { L.log('hook-errors', `${e.stack || e}`.slice(0, 2000)); }
  process.exit(0);
});
