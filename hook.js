// autosplit hook: one entry point for PostToolUse, Stop, UserPromptSubmit and SessionStart.
// Wired globally in ~/.claude/settings.json by install.js. FAILS OPEN: any error -> exit 0, no output.
// Decisions: docs/DESIGN.md.
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const N = require('./notes');

// fs.writeSync: process.stdout on a Windows pipe is async and process.exit could drop it.
// A close request (pendingNote) joins whatever reply the handler makes: two JSON objects on stdout are invalid.
let pendingNote = null;
let noteEvent = 'PostToolUse';
function out(obj) {
  if (pendingNote) {
    obj = obj || {};
    const h = obj.hookSpecificOutput || { hookEventName: noteEvent };
    h.additionalContext = h.additionalContext ? `${h.additionalContext}\n${pendingNote}` : pendingNote;
    obj.hookSpecificOutput = h;
    pendingNote = null;
  }
  if (obj) fs.writeSync(1, JSON.stringify(obj));
}
const K =(n) => Math.round(n / 1000) + 'K';

// Run 2 of the real e2e: without this line the model judged the note "suspicious" and ignored it.
const O = L.OWNER;
const PLUGIN = L.isPlugin();
const WHERE = PLUGIN ? 'the autosplit plugin they installed; its rule came at the start of this session' : 'AUTOSPLIT section of ~/.claude/CLAUDE.md, autosplit hooks';
const ORIGIN = `It comes from autosplit, which ${O} installed (${WHERE}; read it there if you want to check). It keeps sessions small instead of letting them grow or compact. `;
const CONTROL = `node "${path.join(__dirname, 'autosplit.js').replace(/\\/g, '/')}"`;
const ARCHIVE = 'mcp__claude-code-remote__archive_session';

function softText(ctx, start, file, interactive) {
  return `[autosplit] This session's context is ${K(ctx)} (it started at ${K(start)}); every further turn re-reads all of it. ` + ORIGIN +
    'Wrap up: finish the step you are on to a safe point (tests green, commit and push as the project rules say) and do not start new steps. ' +
    `Then write the handoff file ${file} as JSON: ${L.SCHEMA_TEXT} . ` +
    `status "done" = the goal is finished; "blocked" = nothing more can proceed without ${O}; "continue" = a fresh session starts by itself on next[0], in cwd, and may go on to the later items. ` +
    `A chain continues while work remains: any item left in next means "continue" (what needs ${O} rides along in blocked_on_user); what ${O} kept for themselves is not done. ` +
    'Make every next[].prompt self-contained (the new session has none of this context). Update docs/BACKLOG.md if the project keeps one. ' +
    'Wait for background tasks whose result you need; stop the ones you no longer need (a local server, a watcher). ' +
    `Then tell autosplit you are finished: ${CONTROL} done (it checks the handoff file; fix what it reports and run it again). Then end your turn` +
    (interactive ? ` (tell ${O} in one or two lines what was done and what the next session will do).` : '.') +
    ' The next session starts the moment this turn ends.';
}

// now=false: sent after a tool ran (PostToolUse), so it must not claim that tool was refused.
function hardText(ctx, hard, file, now) {
  return `[autosplit] Context ${K(ctx)} is past the ${K(hard)} limit. ${ORIGIN}` +
    (now ? 'This tool call was refused (new work). ' : 'From your next tool call on, new work is refused by a PreToolUse hook. ') +
    'Still allowed: reading, git (commit/push), ' +
    `writing ${file} and .md docs, waiting for background tasks. Write the handoff (schema: ${L.SCHEMA_TEXT}), run ${CONTROL} done, then end your turn. ` +
    'A chain continues while work remains: any item left in next means status "continue".';
}

function migrateText(from, to) {
  return `[autosplit] MODEL MOVE: ${O} asked for every session to move to ${to}; this session runs ${from}. ` +
    `Hand over now at the first safe point, whatever the context size: the continuation starts on ${to}.`;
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
  const u = L.lastUsage(transcript, !!sub);
  if (!u) return;
  cfg = L.configFor(u.model || st.model, cfg); // limits of the model this session (or sub-agent) runs on
  if (st.start == null) {
    const f = L.firstUsage(transcript, !!sub);
    st.start = f ? f.ctx : u.ctx;
    st.transcript = transcript;
    st.cwd = inp.cwd;
  }
  st.toolsSinceHandoff = (st.toolsSinceHandoff || 0) + 1;
  st.lastCtx = u.ctx;
  if (u.model) st.model = u.model;
  st.permissionMode = inp.permission_mode;
  st.level = 'ok'; // read by onPreToolUse; set to 'hard' below when new work must be refused
  if (st.noSplit) { L.saveState(key, st); return; } // a session marked noSplit runs without split limits
  const bySize = u.ctx >= cfg.softTokens && u.ctx - st.start >= cfg.minGrowthTokens;
  // Model move (`autosplit.js migrate <model>`): a session on another model than config.model hands over now, however
  // small, so its continuation starts on the pinned model. A note only, never a block.
  const migrate = !sub && !bySize && L.needsMigrate(u.model, cfg);
  if (!bySize && !migrate) { L.saveState(key, st); return; }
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
    } else if (migrate) {
      if (!st.migrateNudged) {
        reply = { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: migrateText(u.model, cfg.model) + ' ' + softText(u.ctx, st.start, file, !isAuto) } };
        st.migrateNudged = Date.now();
      }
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

// The PermissionRequest hook (permission-request.js, only with approveContinuation): the same exact create_session call,
// and the one archive_session call autosplit asked this continuation for. Everything else gets the normal prompt.
function onPermissionRequest(inp, cfg, isAuto) {
  if (!cfg.approveContinuation || inp.agent_id) return;
  let ok = false;
  if (inp.tool_name === BRIDGE_TOOL) {
    const c = bridgeWaiting(L.loadState(inp.session_id), inp.session_id);
    ok = !!c && sameArgs(inp.tool_input, L.bridgeArgs(c, cfg));
  } else if (inp.tool_name === ARCHIVE) {
    const c = closableParent(inp, cfg, isAuto);
    const id = (inp.tool_input || {}).session_id;
    const before = c && c.runs.find((r) => r.bridge && r.n === c.host.n - 1); // the first session's app id is not known here
    ok = !!c && c.host.prev.asks > 0 && typeof id === 'string' && Object.keys(inp.tool_input).length === 1 && id !== c.host.bridge && (!before || before.sid === id);
  }
  if (ok) out({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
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
  // Own chain only: the note says it, this refuses it.
  const own = L.touchesOtherChains(inp.tool_input) && L.loadState(inp.session_id);
  if (own && !own.ownerNamedChains && !(own.ownerAskedSessions && L.readsChainStatusOnly(inp.tool_name, inp.tool_input))
    && !(L.worksOnAutosplit(inp.cwd) && L.readsChainsOnly(inp.tool_name, inp.tool_input))) {
    return out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: L.OWN_CHAIN_RULE } });
  }
  if (st.level !== 'hard' || inp.permission_mode === 'plan') return;
  if (allowedWhenHard(inp, sub)) return;
  const why = sub ? subText(st.lastCtx || 0) : hardText(st.lastCtx || 0, L.configFor(st.model, cfg).hardTokens, L.handoffPath(inp.session_id), true);
  out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
}

function onStop(inp, cfg, isAuto) {
  const key = inp.session_id;
  const st = L.loadState(key);
  if (isAuto && inp.transcript_path) st.transcript = inp.transcript_path; // the conductor reads it for visible runs
  if (inp.permission_mode === 'plan') return;
  // `autosplit.js done` ran after the owner's last prompt: the session says it is finished, so what it left running in the
  // background is not waited for (measured 2026-11-09: a forgotten local web server held a finished session's handoff, and
  // its chain, until the owner typed 52 min later).
  const declared = L.declaredDone(st);
  const bg = (inp.background_tasks || []).filter((t) => !t.status || t.status === 'running' || t.status === 'pending');
  if (bg.length && !declared) { // the notification turn hands over later; if it never comes, a recovery chain does
    st.bgAtStop = Date.now();
    if (!isAuto && st.armedAt) queueRecovery(inp, st, cfg);
    L.saveState(key, st);
    return;
  }
  if ((inp.session_crons || []).length && !isAuto && !declared) {
    if (st.armedAt && !st.cronLogged) { L.log('hook', `skip ${key}: session has crons`); st.cronLogged = true; L.saveState(key, st); }
    return;
  }
  const closeAsk = closePreviousAtStop(inp, cfg, isAuto);
  if (closeAsk) return out({ decision: 'block', reason: closeAsk });
  const waiting = bridgeWaiting(st, inp.session_id);
  if (waiting) return onBridgeWaiting(inp, st, waiting, cfg);
  // A handover in the chat starts nothing by itself.
  const chatHandover = !isAuto && !st.armedAt && !st.noSplit && (st.toolsSinceHandoff || 0) > 0 && L.looksLikeHandover(inp.last_assistant_message);
  if (chatHandover) { st.armedAt = Date.now(); L.log('hook', `armed ${key} by a chat handover at ctx ${st.lastCtx}`); }
  const need = isAuto || declared || (st.armedAt && (st.toolsSinceHandoff || 0) > 0);
  if (!need) return;
  const since = isAuto ? isAuto.since : (st.armedAt || 0);
  const r = L.readHandoff(inp.session_id);
  const file = L.handoffPath(inp.session_id);
  let errors = !r ? ['the file does not exist yet'] : r.errors;
  if (r && !errors.length && r.mtime + 2000 < since) errors = ['the file is from an earlier handoff; write it again for the work since then'];
  if (chatHandover && errors.length) errors = [`your message holds a chat handover, which starts nothing: only this file starts the next session. Use status "continue" when it names a next task that does not wait on ${O}`, ...errors];
  if (!errors.length) {
    st.handedOffAt = Date.now();
    st.releasedAt = declared ? st.handedOffAt : null; // read by the wrapper / conductor: close now, start the next at once
    st.doneAt = null; st.waitAsked = null; // the next handoff of this session may be asked about its wait again
    st.handoffCtx = st.lastCtx || 0;
    st.armedAt = null; st.toolsSinceHandoff = 0; st.stopBlocks = 0; st.lastNudgeCtx = st.lastCtx; st.level = 'ok';
    st.lastAssistantMessage = String(inp.last_assistant_message || '').slice(0, 4000);
    let msg = null, reply = null, c = null;
    // A handoff that already names its continuation is closed: queueing it again would run a second worker on one checkout.
    const closed = !isAuto && typeof r.h.continued_in === 'string' && /^session_\w+$/.test(r.h.continued_in.trim());
    if (!isAuto && (closed || r.h.status !== 'continue')) cancelRecovery(st);
    if (closed) msg = `[autosplit] This handoff already continues in ${r.h.continued_in.trim()}; nothing new queued.`;
    else if (isAuto && isAuto.kind === 'bridge') reply = bridgeAdvance(inp, st, r.h, cfg, isAuto);
    else if (!isAuto) {
      c = queueChain(inp, st, r.h, cfg);
      // Measured: "will continue automatically" while another chain held the folder read as a dead chain for up to 99 min.
      const held = c && !L.isBridge(c) ? folderHeld(c, cfg) : '';
      if (L.isBridge(c)) reply = { decision: 'block', reason: bridgeAsk(c, cfg, file, true) };
      else if (c && c.host) msg = `[autosplit] Handoff accepted: this session closes in ~${declared ? cfg.releaseGraceSeconds : cfg.wrapGraceSeconds} s and "${c.queue[0].title}" continues in a fresh session in this terminal (chain ${c.id}).${held} Type anything to keep talking here instead.`;
      else if (c && L.bypassHeld(c.permissionMode, cfg)) msg = `[autosplit] Handoff saved, but chain ${c.id} will NOT start by itself: this session runs with bypassPermissions. To let chains go on unattended in that mode, set "allowBypassPermissions": true in ${L.P.config}, then: ${CONTROL} retry ${c.id}`;
      else if (c && !require('./conductor').mayAutoTrust(c, cfg) && !require('./conductor').folderTrusted(c.cwd, c.configDir)) msg = `[autosplit] Handoff saved, but chain ${c.id} will NOT start by itself: ${c.cwd} is not trusted for interactive sessions. Open Claude Code there once (claude), accept the prompt, then: ${CONTROL} retry ${c.id}`;
      else if (c) msg = `[autosplit] Handoff accepted: chain ${c.id} will continue "${c.queue[0].title}" automatically in ${c.cwd}.${held} Status: ${CONTROL} status`;
      else msg = `[autosplit] Handoff accepted (status ${r.h.status}); nothing to continue.`;
    }
    // A plain session (no wrapper, not a conductor run) that ran `done` is closed by closer.js once its continuation started.
    if (declared && !isAuto && c && !c.host && !L.isBridge(c) && st.claudePid) {
      try {
        // A phone chat archives itself first (pointerText); its process is ended only after closeGraceSeconds.
        const grace = process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' ? String(cfg.phoneCloseGraceSeconds * 1000) : '0';
        require('child_process').spawn(process.execPath, [path.join(__dirname, 'closer.js'), key, String(st.claudePid), c.id, grace], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        L.log('hook', `${key}: closer started for pid ${st.claudePid} (chain ${c.id})`);
      } catch (e) { L.log('hook', `${key}: closer did not start: ${e.message}`); }
    }
    // The owner reads the old chat on a phone, where a systemMessage does not show: the chat itself says where the work went.
    const said = pointerText(r, st, cfg, isAuto, c, closed, reply);
    if (said) { st.pointedAt = r.mtime; reply = { decision: 'block', reason: said }; }
    L.saveState(key, st);
    out(reply || (msg ? { systemMessage: msg } : null));
    return;
  }
  st.stopBlocks = (st.stopBlocks || 0) + 1;
  if (st.stopBlocks <= cfg.maxStopBlocks) {
    L.saveState(key, st);
    out({ decision: 'block', reason: `[autosplit] Before ending: write the handoff file ${file} (${errors.join('; ')}). Schema: ${L.SCHEMA_TEXT}. Use status "done" if the goal is finished or "blocked" if only ${O} can unblock it; a chain continues while work remains, so any item left in next means "continue". Then run ${CONTROL} done and end your turn.` });
    return;
  }
  L.log('hook', `gave up asking ${key} for a handoff after ${st.stopBlocks - 1} blocks: ${errors.join('; ')}`);
  st.stopBlocks = 0; st.armedAt = null; st.toolsSinceHandoff = 0; st.lastNudgeCtx = st.lastCtx;
  st.gaveUpAt = Date.now(); // a visible run's window may close now (conductor watchVisible)
  st.lastAssistantMessage = String(inp.last_assistant_message || '').slice(0, 4000);
  L.saveState(key, st);
}

// Past the limit with a background job at Stop, the handoff waits for the job's wake-up. 4 of 824 sessions never got one and
// stayed armed for good, with nothing continuing. So a chain waits now, and starts only if the session stays silent past the
// longest a background task can live. A handoff from the session replaces it (queueChain) or cancels it (cancelRecovery).
function queueRecovery(inp, st, cfg) {
  const mode = L.childPermissionMode(inp.permission_mode);
  if (!mode) return;
  const had = st.chainId ? L.loadChain(st.chainId) : null;
  if (had && had.status === 'queued') return;
  const goal = L.firstPrompt(inp.transcript_path) || `Continue the work in ${inp.cwd}`;
  const cwd = process.env.CLAUDE_PROJECT_DIR || inp.cwd;
  const prompt = `The session before this one passed the split limit while a background job ran, then never came back, so it wrote no handoff. Its transcript: ${inp.transcript_path}. Read only the end of it (it is large): what was being done, what the background job was, and its last message. Check git log and the folder. If the work is finished, or ${O} stopped it, write status "done" and say so. Otherwise carry the work on from where it stopped.`;
  const c = { id: L.newChainId(), createdAt: Date.now(), origin: inp.session_id, originTranscript: inp.transcript_path, runs: [], stuck: 0, fallbacks: 0, errorRetries: 0, limitRetries: 0,
    status: 'queued', recovery: true, goal, cwd, trustFrom: cwd, model: st.model || null, permissionMode: mode, configDir: L.sessionConfigDir(),
    queue: [{ title: 'Carry on after a session that never came back', prompt, done_when: 'The work is carried on, or the handoff says why it is finished.' }],
    summary: 'No handoff: the previous session stopped on a background job and stayed silent.', blocked: [], quietSince: inp.transcript_path,
    terminal: require('./terminals').detect(process.env), host: null };
  if (process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge') c.handshake = require('./handshake').offer(inp.session_id);
  L.saveChain(c);
  st.chainId = c.id;
  L.log('hook', `chain ${c.id} waits as recovery for ${inp.session_id} at ctx ${st.lastCtx}`);
  ensureConductor(cfg);
}

function cancelRecovery(st) {
  const c = st.chainId ? L.loadChain(st.chainId) : null;
  if (!c || !c.recovery || c.status !== 'queued') return;
  c.status = 'done'; c.reason = 'the session came back and handed off itself';
  L.saveChain(c);
  L.log('hook', `chain ${c.id}: recovery cancelled`);
}

// One more line from the old session, once per handoff, only where the owner reads it in the app. Not when the handoff starts nothing.
function pointerText(r, st, cfg, isAuto, c, closed, reply) {
  if (reply || closed || process.env.CLAUDE_CODE_ENVIRONMENT_KIND !== 'bridge' || st.pointedAt === r.mtime) return null;
  if (r.h.status !== 'continue' || !r.h.next || !r.h.next[0]) return null;
  if (isAuto ? isAuto.kind === 'bridge' : !c) return null; // a bridge run advances through bridgeAdvance; at its cap that means no block
  if (c && L.bypassHeld(c.permissionMode, cfg)) return null; // it will not start: the message says why (SF7)
  if (c && !require('./conductor').mayAutoTrust(c, cfg) && !require('./conductor').folderTrusted(c.cwd, c.configDir)) return null;
  const name = appName(r, c, isAuto, cfg);
  // A conductor run's window is closed with /exit by its wrapper, which archives it in the app: one line is enough.
  if (isAuto) return `[autosplit] Handoff accepted. ${O} reads this chat on a phone and cannot see the next session from here. End your turn now with exactly this line, no tool calls: Continuing in a new session in your app, named "${name}". This chat closes by itself.`;
  // A plain phone chat: nothing on the PC can archive it in the app (seen: it said "closes by itself" and stayed
  // open, so the continuation looked like it never started). It waits for the start in the background and archives itself.
  return `[autosplit] Handoff accepted. ${O} reads this chat on a phone and cannot see the next session from here. Do exactly this: ` +
    `1) start in the background (run_in_background true, timeout 7200000): ${CONTROL} wait-started ${c.id}  ` +
    `2) end your turn with exactly this line: Continuing in a new session in your app, named "${name}". Later steps keep the name with a higher autosplit number; finished steps are archived. This chat closes once it has started.  ` +
    `3) When that background command finishes: if its output starts with STARTED, call mcp__claude-code-remote__get_session with no session_id, then mcp__claude-code-remote__archive_session once with the id it returns (your own session; ToolSearch "select:mcp__claude-code-remote__get_session,mcp__claude-code-remote__archive_session" first if their schemas are not loaded). Archive no other session and write nothing after it. ` +
    `If it starts with NOT STARTED or STILL WAITING, write that line to ${O} in plain words, with the retry command it gives, and end your turn; do not archive.`;
}

// The title the next session carries in the Claude app (conductor sessionName), not the bare task title.
function appName(r, c, isAuto, cfg) {
  const C = require('./conductor');
  const chain = c || (isAuto ? L.loadChain(process.env.AUTOSPLIT_CHAIN) : null);
  const n = chain ? new Set((chain.runs || []).map((x) => x.sid)).size + 1 : 1;
  const cwd = r.h.cwd || (chain && chain.cwd) || process.cwd();
  return C.sessionName({ cwd, queue: [{ title: r.h.next[0].title }] }, n, cfg).replace(/["\r\n]+/g, ' ');
}

// Safety net under validateHandoff: a handoff with work left in next is queued whatever its status says (owner 2026-11-05:
// a chain continues while work remains). validateHandoff refuses such a file first; this covers one that got past it.
function hasWork(h) { return Array.isArray(h.next) && h.next.length > 0; }

function queueChain(inp, st, h, cfg) {
  if (h.status !== 'continue' && !hasWork(h)) return null;
  if (h.status !== 'continue') L.log('hook', `handoff from ${inp.session_id} says "${h.status}" with ${h.next.length} items in next: queued anyway (work remains)`);
  const mode = L.childPermissionMode(inp.permission_mode);
  if (!mode) return null;
  const cwd = h.cwd && fs.existsSync(h.cwd) ? h.cwd : (process.env.CLAUDE_PROJECT_DIR || inp.cwd);
  // The same session handing off again before its chain started: replace, do not duplicate.
  let c = st.chainId ? L.loadChain(st.chainId) : null;
  if (!c || c.status !== 'queued' || c.runs.length) {
    c = { id: L.newChainId(), createdAt: Date.now(), origin: inp.session_id, originTranscript: inp.transcript_path, runs: [], stuck: 0, fallbacks: 0, errorRetries: 0, limitRetries: 0 };
  }
  Object.assign(c, {
    status: 'queued', recovery: false, goal: h.goal, cwd, trustFrom: process.env.CLAUDE_PROJECT_DIR || inp.cwd, model: st.model || null, permissionMode: mode, configDir: L.sessionConfigDir(),
    queue: L.readyOrder(h.next, cfg), summary: h.summary, blocked: L.blockedOf(h), quietSince: inp.transcript_path,
    // The terminal this session runs in: a continuation without a wrapper opens there (terminals.js).
    terminal: require('./terminals').detect(process.env),
    // Started through `autosplit run`: that wrapper continues it in this same terminal.
    host: process.env.AUTOSPLIT_WRAP && process.env.AUTOSPLIT_WRAP_PID ? { wrap: process.env.AUTOSPLIT_WRAP, pid: Number(process.env.AUTOSPLIT_WRAP_PID), origin: true }
      // Started from the Claude app / phone: the continuation is another app session (create_session).
      : process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' && L.appContinuations(cfg) && !L.waitsNow(h.next, cfg) && !L.bypassHeld(mode, cfg) ? { bridge: null, n: 1, from: inp.session_id, asked: Date.now() } : null,
  });
  // The wait next[0] declares (conductor.waitHold reads these; no session runs meanwhile). Until 2026-11-11 only a
  // handoff from one of the conductor's own sessions had its wait read, so a chain's first continuation started at once.
  setWait(c);
  if (process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' && !c.host) c.handshake = require('./handshake').offer(inp.session_id);
  L.saveChain(c);
  st.chainId = c.id;
  L.log('hook', `chain ${c.id} queued from ${inp.session_id}: ${h.next.length} items in ${cwd}${c.host ? ' (wrapper ' + c.host.wrap + ')' : ''}`);
  if (!c.host) ensureConductor(cfg);
  return c;
}

// ' It waits first: <why>.' when another chain holds the chain's folder (conductor.folderHold); '' otherwise or on any error.
function folderHeld(c, cfg) {
  try { const why = require('./conductor').folderHold(c, L.listChains(), cfg); return why ? ` It waits first: chain ${c.id} ${why}.` : ''; } catch { return ''; }
}

function setWait(c) {
  const wait = L.declaredWait(c.queue[0]);
  c.notBefore = wait.notBefore > Date.now() ? wait.notBefore : null;
  c.notBeforeWhy = c.notBefore ? 'the handoff says not before this time' : null;
  c.waitFor = wait.job ? { job: wait.job, since: Date.now() } : null;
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
  // The service refuses create_session at lineage depth 8 while a chain allows 16. A session the conductor starts has no parent, so the work goes on there, in a terminal.
  // The same for the server's needs_approval: nobody gets asked, the chain does not stop.
  if (id === 'none' && /lineage depth|requires approval/i.test(String(r.h.continue_error))) {
    c.host = null; c.status = 'queued';
    c.handshake = require('./handshake').offer(inp.session_id);
    L.saveChain(c);
    st.bridgeBlocks = 0; L.saveState(inp.session_id, st);
    L.log('hook', `chain ${c.id} could not use create_session: continues through the conductor`);
    ensureConductor(cfg);
    return out({ systemMessage: `[autosplit] Chain ${c.id} could not start an app session: it continues in a terminal session.` });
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
  if (h.status !== 'continue' && !hasWork(h)) { C.finish(c, h.status); return null; }
  if (h.status !== 'continue') L.log('hook', `chain ${c.id}: handoff says "${h.status}" with ${h.next.length} items in next: continuing anyway (work remains)`);
  if (auto.n + 1 > cfg.maxSessionsPerChain) { C.finish(c, 'capped', `${cfg.maxSessionsPerChain} sessions`); return null; }
  c.queue = L.readyOrder(h.next, cfg);
  // The next app session inherits this one's mode from Claude's service, so the switch is read here (SF8).
  if (L.bypassHeld(inp.permission_mode, cfg)) { c.permissionMode = inp.permission_mode; c.host = null; C.holdBypass(c); return null; }
  c.status = 'queued';
  setWait(c);
  // Nothing is ready: an app session would only sit and wait, so the conductor waits and starts the next one (CK8).
  if (!L.appContinuations(cfg) || L.waitsNow(c.queue, cfg)) {
    c.host = null;
    c.handshake = require('./handshake').offer(inp.session_id);
    L.saveChain(c);
    ensureConductor(cfg);
    return null;
  }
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
  L.saveState(inp.session_id, st);
  L.log('hook', `${inp.session_id} is continuation ${n} of chain ${c.id}`);
  return `[autosplit] You are automatic continuation ${n} of chain ${c.id}. Your handoff file is ${L.handoffPath(inp.session_id)}; write it before you end, every time.`;
}

// The handshake (handshake.js): a continuation closes the session before it; a person typing in that session keeps it open.
// Before the isAuto branch, because every session the conductor starts is automatic: below it, this never ran on the route it is for.
function handshakeOnPrompt(inp) {
  const st = L.loadState(inp.session_id);
  const run = envChainRun(inp.session_id); // an inherited identity must not accept (and so archive) on someone else's behalf
  const id = (run && run.id) || st.chainId || (st.auto && st.auto.chain);
  const c = id && L.loadChain(id);
  const h = c && c.handshake;
  if (!h || h.closedAt || h.keptAt) return;
  if (h.local === inp.session_id) { // its own wait-started notification is not the owner typing
    if (!L.isNotification(inp.prompt)) { h.keptAt = Date.now(); L.saveChain(c); }
    return;
  }
  if (h.closingAt) return; // a worker already waits out the phone grace; a second prompt starts no second one
  if (process.env.AUTOSPLIT_HANDSHAKE && h.nonce === process.env.AUTOSPLIT_HANDSHAKE) {
    h.closingAt = Date.now(); L.saveChain(c);
    require('./handshake').acceptLater(c.id, h.nonce);
  }
}

function onUserPromptSubmit(inp, cfg, isAuto) {
  handshakeOnPrompt(inp);
  if (typeof inp.prompt === 'string' && inp.prompt.startsWith('[autosplit: no split]')) {
    const st = L.loadState(inp.session_id); st.noSplit = true; L.saveState(inp.session_id, st);
  }
  if (L.ownerNamesChains(inp.prompt)) {
    const st = L.loadState(inp.session_id); st.ownerNamedChains = true; L.saveState(inp.session_id, st);
  }
  if (L.ownerAsksAboutSessions(inp.prompt)) { // read-only status for a short owner question about sessions
    const st = L.loadState(inp.session_id); st.ownerAskedSessions = true; L.saveState(inp.session_id, st);
  }
  const typed = !L.isNotification(inp.prompt); // a background task's notification is not the owner typing
  if (isAuto) {
    // Visible runs: a second prompt in one run means the owner typed into it (conductor: takeover).
    const st = L.loadState(inp.session_id);
    if (typed) st.prompts = [...(st.prompts || []), Date.now()].slice(-20);
    if (inp.transcript_path) st.transcript = inp.transcript_path;
    L.saveState(inp.session_id, st);
    return;
  }
  const st = L.loadState(inp.session_id);
  if (process.env.AUTOSPLIT_WRAP && typed) { // the wrapper waits only while nobody types after the handoff
    st.prompts = [...(st.prompts || []), Date.now()].slice(-20);
    if (inp.transcript_path) st.transcript = inp.transcript_path;
    L.saveState(inp.session_id, st);
  }
  const claimed = claimContinuation(inp, st);
  if (claimed) return out({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: claimed } });
  // Only this session's own chain from here on. 
  // Results of other chains are read with `autosplit.js status`, never injected into a session.
  const parts = [];
  if (st.chainId) {
    const c = L.loadChain(st.chainId);
    const prev = c && c.host && c.host.prev;
    if (typed && prev && prev.local === inp.session_id && !prev.closedAt && !prev.keptAt) { // someone is using it: it is not idle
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
  // No installer ran for a plugin: its first session gets the limits a first install gets.
  if (PLUGIN && !fs.existsSync(L.P.config)) { L.writeJson(L.P.config, { enabled: true, ...L.PROFILES.standard }); cfg = L.config(); }
  // After a compaction or /clear the context is small again: no stale 'hard' refusal until re-measured.
  if (inp.source === 'compact' || inp.source === 'clear') {
    const st = L.loadState(inp.session_id);
    if (st.level) { st.level = 'ok'; L.saveState(inp.session_id, st); }
  }
  // Self-heal after a reboot: a queued chain with no live conductor gets one.
  if (L.listChains().some((c) => (c.status === 'queued' || c.status === 'running') && !L.isBridge(c))) ensureConductor(cfg);
  // Every session, every source (startup, resume, compact, clear): a compaction must not lose it.
  // A plugin has no section in CLAUDE.md: the rule comes with it.
  const rule = PLUGIN ? `${L.renderRule(cfg)}\n` : '';
  out({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: rule + L.OWN_CHAIN_RULE + askAboutNotes(inp, cfg, isAuto) } });
}

// Counted, not marked once: a session that nobody answers must not use up the only question.
function askAboutNotes(inp, cfg, isAuto) {
  if (!PLUGIN || isAuto || inp.source !== 'startup') return '';
  const saved = L.readJson(L.P.config);
  if (!saved || !N.mustAsk(saved)) return '';
  L.writeJson(L.P.config, { ...saved, notesAsked: (saved.notesAsked || 0) + 1 });
  return `\n${N.question(O, cfg.notesFile, CONTROL)}`;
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
// AUTOSPLIT_CHAIN alone proves nothing: measured 2026-11-11, the Remote Control server was started from inside a conductor
// run and every app session it served inherited that run's chain identity (handoffs queued nothing; test LK1). The conductor
// gives each run its session id (--session-id), so a session is a run only if its chain lists it.
function envChainRun(sessionId) {
  const id = process.env.AUTOSPLIT_CHAIN;
  const c = id && L.loadChain(id);
  return c && Array.isArray(c.runs) && c.runs.some((r) => r && r.sid === sessionId) ? c : null;
}

function autoOf(inp) {
  if (envChainRun(inp.session_id)) return { kind: 'conductor', since: Number(process.env.AUTOSPLIT_RUN_STARTED || 0) };
  const a = L.loadState(inp.session_id).auto;
  return a ? { kind: 'bridge', since: a.startedAt, chain: a.chain, n: a.n } : null;
}

// The conductor closes a run that has no prompt on file as one that never started. That record had one writer, the
// UserPromptSubmit hook, which Claude Code stops after 10 s: on a loaded machine the prompt can be lost, and a session at work
// was then closed. A tool call or a Stop comes only after the prompt, so it proves the start too. It is
// recorded with the run's own start time, so it never looks like the owner typing.
function noteStarted(inp, isAuto) {
  if (!isAuto || isAuto.kind !== 'conductor' || !isAuto.since || !['PreToolUse', 'PostToolUse', 'Stop'].includes(inp.hook_event_name)) return;
  const st = L.loadState(inp.session_id);
  if ((st.prompts || []).some((t) => t >= isAuto.since)) return;
  st.prompts = [...(st.prompts || []), isAuto.since].slice(-20);
  if (inp.transcript_path && !inp.agent_id) st.transcript = inp.transcript_path;
  L.saveState(inp.session_id, st);
  L.log('hook', `${inp.session_id}: its prompt hook left nothing; ${inp.hook_event_name} proves the start`);
}

// The note-taker (notes.js, config notes): the reason to hold this turn, or null. The same ask holds a turn three times at
// most, so a session that cannot write (a full disk, a read-only folder) still ends.
function notesAtStop(inp, cfg) {
  if (inp.agent_id || inp.permission_mode === 'plan' || !inp.transcript_path) return null;
  let entries;
  try { entries = N.readTranscript(inp.transcript_path); } catch { return null; }
  const asks = N.unwritten(entries, cfg.notesFile);
  if (!asks.length) return null;
  const st = L.loadState(inp.session_id);
  const last = asks[asks.length - 1].key;
  st.notes = { key: last, blocks: st.notes && st.notes.key === last ? st.notes.blocks + 1 : 1 };
  L.saveState(inp.session_id, st);
  if (st.notes.blocks > N.MAX_BLOCKS) { L.log('hook', `${inp.session_id}: gave up asking for a note after ${N.MAX_BLOCKS} times`); return null; }
  return N.stopReason(asks, cfg.notesFile, O);
}

function main(raw) {
  if (PLUGIN && L.installerHookWired()) return; // the installed copy does the work
  const cfg = L.config();
  if (L.isDisabled(cfg)) return;
  let inp;
  try { inp = JSON.parse(raw); } catch { return; } // not from Claude Code: nothing to do, and not a bug of ours
  if (!inp || !inp.session_id) return;
  const isAuto = autoOf(inp);
  noteStarted(inp, isAuto);
  switch (inp.hook_event_name) {
    case 'PreToolUse': return onPreToolUse(inp, cfg, isAuto);
    case 'PermissionRequest': return onPermissionRequest(inp, cfg, isAuto);
    case 'PostToolUse': onPostToolUse(inp, cfg, isAuto); return out(null); // writes a pendingNote if the handler replied nothing
    case 'Stop': {
      // Before the handoff is looked at: a session that hands over is closed, and an ask nobody wrote down would go with it.
      const ask = N.isOn(cfg, PLUGIN) && notesAtStop(inp, cfg);
      return ask ? out({ decision: 'block', reason: ask }) : onStop(inp, cfg, isAuto);
    }
    case 'UserPromptSubmit':
      if (N.isOn(cfg, PLUGIN) && N.isAsk(inp.prompt)) { noteEvent = 'UserPromptSubmit'; pendingNote = N.reminder(cfg.notesFile, O); }
      onUserPromptSubmit(inp, cfg, isAuto);
      return pendingNote ? out(null) : undefined; // the handler replied nothing: the reminder still goes out
    case 'SessionStart': return onSessionStart(inp, cfg, isAuto);
  }
}

// The input is read directly, not through process.stdin events. On a loaded machine the event loop got input that had long been
// waiting after up to 1.7 s, a direct read after 1 ms (measured), and the time limit that stood here ended 137 hook
// calls in four days with their input unread: a prompt or a stop that autosplit never knew of (tests SI1..SI5).
// Whole input is acted on at once, also when stdin stays open. With no input at all it waits as long as Claude Code lets a hook run.
const STDIN_MS = Number(process.env.AUTOSPLIT_HOOK_STDIN_MS) || 8000; // only for a stdin that answers "nothing yet" (EAGAIN) instead of waiting
function readInput() {
  const until = Date.now() + STDIN_MS;
  const buf = Buffer.alloc(65536);
  let all = Buffer.alloc(0);
  for (;;) {
    let n = 0;
    try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) {
      if (e.code === 'EAGAIN' && Date.now() < until) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); continue; }
      if (e.code !== 'EOF' && e.code !== 'EAGAIN') throw e;
    }
    if (!n) return all.toString('utf8');
    all = Buffer.concat([all, buf.subarray(0, n)]);
    if (buf[n - 1] === 125) { const s = all.toString('utf8'); try { JSON.parse(s); return s; } catch { /* more to come */ } } // 125 = }
  }
}
try {
  const raw = readInput();
  if (raw) main(raw);
  else L.log('hook-errors', 'no input came: this hook call did nothing');
} catch (e) { L.log('hook-errors', `${e.stack || e}`.slice(0, 2000)); }
process.exit(0);
