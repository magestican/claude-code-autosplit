// autosplit conductor: runs chains of fresh visible (Remote Control) Claude sessions, one task list per chain.
// Started by the Stop hook through the Windows scheduled task (so it is outside any session's
// process tree), or by `autosplit.js conductor`. One instance (exclusive lock file). Exits after
// idleExitMinutes with nothing queued or running. Design: docs/DESIGN.md.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const L = require('./lib');

const TICK = Number(process.env.AUTOSPLIT_TICK_MS || 5000);
const children = new Map(); // chainId -> ChildProcess (only for runs this process started)

function takeLock() {
  L.ensureDirs();
  for (let i = 0; i < 3; i++) {
    try {
      const fd = fs.openSync(L.P.lock, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const cur = L.readJson(L.P.lock);
      if (cur && cur.pid !== process.pid && L.isAlive(cur.pid)) return false;
      try { fs.unlinkSync(L.P.lock); } catch {}
    }
  }
  return false;
}
function releaseLock() {
  const cur = L.readJson(L.P.lock);
  if (cur && cur.pid === process.pid) try { fs.unlinkSync(L.P.lock); } catch {}
}

function claudeCommand() {
  const bin = process.env.AUTOSPLIT_CLAUDE_BIN;
  if (bin) return /\.(c?js|mjs)$/i.test(bin) ? [process.execPath, [bin]] : [bin, []];
  const home = require('os').homedir();
  const cands = process.platform === 'win32'
    ? [path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), path.join(home, '.local', 'bin', 'claude.exe')]
    : [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  for (const c of cands) if (fs.existsSync(c)) return [c, []];
  if (process.platform === 'win32') {
    // An npm .cmd shim cannot be spawned without a shell: run it through cmd.
    try {
      const hits = execFileSync('where', ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).split(/\r?\n/).filter(Boolean);
      const exe = hits.find((h) => /\.exe$/i.test(h));
      if (exe) return [exe, []];
      const cmd = hits.find((h) => /\.cmd$/i.test(h));
      if (cmd) return ['cmd.exe', ['/d', '/s', '/c', cmd]];
    } catch {}
  }
  return ['claude', []];
}

// Interactive claude (and --bg) stops at "Do you trust this folder?" for a git repo not yet
// accepted, and nobody is at the window to answer (measured 2026-10-26: 129 of 130 repos used daily
// from the phone were never accepted - bridge sessions skip the prompt). Accepting it is the owner's
// decision, so the conductor only READS whether they have; if not, the chain is blocked with the
// folder named, instead of a window hanging at the prompt.
function trustKeys(dir) {
  const keys = new Set([path.resolve(dir)]);
  try {
    const top = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (top) keys.add(path.resolve(top));
  } catch {}
  return [...keys];
}
function folderTrusted(dir) {
  let j;
  try { j = JSON.parse(fs.readFileSync(process.env.AUTOSPLIT_CLAUDE_JSON || path.join(require('os').homedir(), '.claude.json'), 'utf8')); } catch { return true; } // unreadable mid-write: let the start timeout decide
  const projects = j.projects || {};
  const accepted = (p) => Object.entries(projects).some(([k, v]) => v && v.hasTrustDialogAccepted && path.resolve(k).toLowerCase() === p.toLowerCase());
  // A git repo needs its own (root) entry; a plain folder is covered by an accepted parent.
  const keys = trustKeys(dir);
  const root = keys[keys.length - 1];
  if (keys.length > 1 || fs.existsSync(path.join(root, '.git'))) return accepted(root) || accepted(keys[0]);
  for (let p = keys[0]; ; p = path.dirname(p)) { if (accepted(p)) return true; if (path.dirname(p) === p) return false; }
}

// Strip every marker of a Claude session the process was started from. Measured 2026-10-26: a
// conductor started by a hook inside a phone (bridge) session inherited CLAUDE_CODE_ENVIRONMENT_KIND
// =bridge, CLAUDE_CODE_WORKER_EPOCH, CLAUDE_CODE_MESSAGING_*, CLAUDE_CODE_CHILD_SESSION ...; the
// child then never took its prompt (no transcript, not in the app); a wrapper started there ran its
// first session as a bridge worker that wrote no local transcript, so no size hook ever fired.
// With them stripped: transcript in 6 s and listed in the app. User config belongs in settings.json.
function stripSessionEnv(env) {
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || ['CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE', 'CLAUDE_PID', 'CLAUDE_EFFORT'].includes(k)) delete env[k];
  }
  return env;
}

function childEnv(chain, startedAt) {
  const env = stripSessionEnv({ ...process.env });
  delete env.AUTOSPLIT_WRAP; delete env.AUTOSPLIT_WRAP_PID; // a continuation is never the wrapper's phase-1 session
  env.AUTOSPLIT_CHAIN = chain.id;
  env.AUTOSPLIT_RUN_STARTED = String(startedAt);
  return env;
}

function gitSnapshot(cwd) {
  try {
    const head = execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const st = execFileSync('git', ['-C', cwd, 'status', '--porcelain'], { encoding: 'utf8', timeout: 60000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return { head, dirty: crypto.createHash('sha1').update(st).digest('hex').slice(0, 12) };
  } catch { return { head: null, dirty: null }; }
}

function memoryOk(cfg) {
  if (process.env.AUTOSPLIT_SKIP_MEMCHECK) return true;
  const script = cfg.memoryCheckScript;
  if (!script || process.platform !== 'win32' || !fs.existsSync(script)) return true;
  try {
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-NeedGB', String(cfg.memoryNeedGB), '-WaitMinutes', '0'], { stdio: 'ignore', timeout: 60000, windowsHide: true });
    return true;
  } catch { return false; }
}

function sessionsUsed(chain) { return new Set(chain.runs.map((r) => r.sid)).size; }

function buildPrompt(chain, n, cfg, handoffFile) {
  const item = chain.queue[0];
  const later = chain.queue.slice(1).map((x, i) => `${i + 2}. ${x.title}`).join('\n') || '(none)';
  return [
    `[autosplit] Automatic continuation: chain ${chain.id}, session ${n} of at most ${cfg.maxSessionsPerChain}.`,
    `${L.OWNER} is NOT watching this session and cannot answer. Never ask anything: put what truly needs ${L.OWNER} in blocked_on_user and carry on with everything else. Follow the machine and project rules (CLAUDE.md) exactly as in any session, including commit, push and deploy rules.`,
    '',
    // Bridge sessions start in the environment's folder (measured), not the chain's.
    L.isBridge(chain) ? `PROJECT FOLDER: ${chain.cwd} - this session started in another folder; do all the work in this one (cd into it, or use absolute paths).\n` : '',
    `GOAL (${L.OWNER}'s request; do not widen it): ${chain.goal}`,
    '',
    `WHAT THE PREVIOUS SESSION DID: ${chain.summary || '(see git log)'}`,
    chain.note ? `\nNOTE: ${chain.note}\n` : '',
    `YOUR TASK: ${item.title}`,
    item.prompt,
    item.done_when ? `DONE WHEN: ${item.done_when}` : '',
    '',
    `LATER ITEMS (only start them if your task is done and the hooks have not asked you to wrap up):\n${later}`,
    '',
    `BEFORE YOU END, ALWAYS write the handoff file ${handoffFile} as JSON: ${L.SCHEMA_TEXT}`,
    'next = everything still left (rewrite the list from what you now know). status "done" only when the GOAL is fully finished.',
  ].filter((x) => x !== '').join('\n');
}

// The name the owner sees in the app list / terminal title. Owner, 2026-10-26: "add better names to the sessions at the
// beginning cause it's random to me what each session is" -> project first, then the task; the
// chain id stays out of it (STATUS.md maps session ids to chains).
function projectName(cwd) {
  const parts = path.resolve(cwd).split(path.sep);
  const wt = parts.findIndex((p, i) => p === '.claude' && parts[i + 1] === 'worktrees');
  return wt > 0 ? `${parts[wt - 1]} (${parts[wt + 2] || 'worktree'})` : parts[parts.length - 1];
}
function sessionName(chain, sessNo, cfg) {
  const title = String(chain.queue[0].title || 'continue').replace(/[\r\n"]+/g, ' ').trim();
  const tail = ` (autosplit ${sessNo}/${cfg.maxSessionsPerChain})`;
  const head = `${projectName(chain.cwd)}: `;
  return head + title.slice(0, Math.max(20, 110 - head.length - tail.length)) + tail;
}

const T = require('./terminals');
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// inline: called by the `autosplit run` wrapper (wrap.js), which runs the session in its own
// terminal with inherited stdio and returns the child. Without it, a visible chain is handed to a
// terminal: openChainTerminal starts `autosplit run --chain <id>` there.
function launch(chain, cfg, inline = false) {
  const startedAt = Date.now();
  // Headless (`claude -p`) is invisible; the owner forbade it for continuations
  // (2026-10-26). It remains only for the chain-logic tests, which set AUTOSPLIT_ALLOW_HEADLESS.
  const visible = !(cfg.launchMode === 'headless' && process.env.AUTOSPLIT_ALLOW_HEADLESS);
  let sid, args, prompt, sessNo;
  const retry = chain.retry;
  if (retry) {
    sid = retry.sid;
    sessNo = [...new Set(chain.runs.map((r) => r.sid))].indexOf(sid) + 1 || sessionsUsed(chain);
    args = ['--resume', sid];
    prompt = retry.prompt;
  } else {
    if (sessionsUsed(chain) >= cfg.maxSessionsPerChain) return finish(chain, 'capped', `reached ${cfg.maxSessionsPerChain} sessions`);
    sid = crypto.randomUUID();
    sessNo = sessionsUsed(chain) + 1;
    args = ['--session-id', sid];
    prompt = buildPrompt(chain, sessNo, cfg, L.handoffPath(sid));
  }
  if (visible && !inline) return openChainTerminal(chain, cfg);
  const name = sessionName(chain, sessNo, cfg);
  if (!retry) args.push('-n', name);
  if (visible) { if (cfg.remoteControl) args.push('--remote-control', name); } // listed in the Claude app and on the phone
  else args.unshift('-p'), args.push('--output-format', 'json', '--permission-prompts', 'none');
  if (chain.permissionMode) args.push('--permission-mode', chain.permissionMode);
  if (chain.model) args.push('--model', chain.model);
  if (process.env.AUTOSPLIT_EXTRA_ARGS) args.push(...JSON.parse(process.env.AUTOSPLIT_EXTRA_ARGS)); // e2e test: --settings with test hooks
  const n = chain.runs.length + 1;
  const outFile = path.join(L.P.runs, `${chain.id}-${n}.out.json`);
  const errFile = path.join(L.P.runs, `${chain.id}-${n}.err.txt`);
  const snap = gitSnapshot(chain.cwd);
  const [cmd, pre] = claudeCommand();
  if (visible) return launchInline(chain, cfg, { n, sid, retry, startedAt, snap, name, cmd, args: [...pre, ...args, '--', prompt] });
  const outFd = fs.openSync(outFile, 'w');
  const errFd = fs.openSync(errFile, 'w');
  let child;
  try {
    child = spawn(cmd, [...pre, ...args], { cwd: chain.cwd, env: childEnv(chain, startedAt), stdio: ['pipe', outFd, errFd], windowsHide: true });
  } catch (e) {
    fs.closeSync(outFd); fs.closeSync(errFd);
    L.log('conductor', `spawn failed for ${chain.id}: ${e.message}`);
    return finish(chain, 'failed', `could not start claude: ${e.message}`);
  }
  fs.closeSync(outFd); fs.closeSync(errFd);
  child.on('error', (e) => L.log('conductor', `child error ${chain.id}: ${e.message}`));
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  const run = { n, sid, resume: !!retry, kind: retry ? retry.kind : 'task', title: chain.queue[0].title, pid: child.pid, startedAt, outFile, errFile, head0: snap.head, dirty0: snap.dirty };
  chain.runs.push(run);
  chain.status = 'running';
  chain.retry = null;
  chain.note = null;
  L.saveChain(chain);
  children.set(chain.id, child);
  child.on('exit', (code) => {
    children.delete(chain.id);
    const c = L.loadChain(chain.id);
    if (!c) return;
    const r = c.runs.find((x) => x.n === n);
    if (r && !r.endedAt) { r.exitCode = code; finalize(c, r, cfg); }
  });
  L.log('conductor', `launched ${chain.id} run ${n} (${run.kind}) sid ${sid} pid ${child.pid} in ${chain.cwd}: ${run.title}`);
}

// A visible chain without a wrapper: open a terminal (terminals.js) running
// `autosplit run --chain <id>`; that wrapper claims the chain (chain.host.pid) and runs its
// sessions one after another in that one window. The conductor leaves hosted chains alone.
function openChainTerminal(chain, cfg) {
  if (!folderTrusted(chain.cwd)) {
    const ask = `Trust ${chain.cwd} once: open Claude Code there once (claude) and accept "Do you trust this folder?", then: node "${path.join(__dirname, 'autosplit.js')}" retry ${chain.id}`;
    chain.blocked = [...new Set([...(chain.blocked || []), ask])];
    return finish(chain, 'blocked', 'folder not trusted for interactive sessions (nothing ran hidden)');
  }
  const noWindow = !!process.env.AUTOSPLIT_NO_WINDOW; // tests: the same wrapper, no window popping up
  const kind = noWindow ? 'none' : T.choose(cfg, chain.terminal);
  if (!kind) return finish(chain, 'blocked', `no terminal to open on this machine: set "terminal" or "terminalCommand" in ${L.P.config}, or run: node "${path.join(__dirname, 'autosplit.js')}" run --chain ${chain.id}`);
  const wrap = crypto.randomBytes(6).toString('hex');
  // Terminals such as macOS Terminal, iTerm and tmux do not pass our environment on: the spec does.
  const env = childEnv(chain, Date.now());
  const pass = Object.fromEntries(Object.entries(env).filter(([k]) => /^(AUTOSPLIT_|FAKE_)/.test(k) && k !== 'AUTOSPLIT_CHAIN' && k !== 'AUTOSPLIT_RUN_STARTED'));
  const spec = path.join(L.P.runs, `${chain.id}-host-${wrap}.json`);
  L.writeJson(spec, { env: pass });
  const argv = [process.execPath, path.join(__dirname, 'autosplit.js'), 'run', '--chain', chain.id, '--wrap', wrap, '--spec', spec];
  chain.host = { wrap, pending: Date.now(), terminal: kind };
  chain.status = 'running';
  L.saveChain(chain);
  try {
    if (noWindow) spawn(argv[0], argv.slice(1), { cwd: chain.cwd, env, detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else T.open(kind, argv, { title: `${projectName(chain.cwd)}: ${chain.queue[0].title}`, cwd: chain.cwd, env, terminalCommand: cfg.terminalCommand });
  } catch (e) {
    chain.host = null;
    L.log('conductor', `terminal failed for ${chain.id}: ${e.message}`);
    return finish(chain, 'failed', `could not open a terminal (${kind}): ${e.message}`);
  }
  L.log('conductor', `opened a ${kind} terminal for ${chain.id} (wrapper ${wrap}) in ${chain.cwd}`);
}

// Inside the wrapper: the session runs in the wrapper's own terminal (stdio inherited).
function launchInline(chain, cfg, o) {
  const child = spawn(o.cmd, o.args, { cwd: chain.cwd, env: childEnv(chain, o.startedAt), stdio: 'inherit' });
  child.on('error', (e) => L.log('wrap', `claude failed to start for ${chain.id}: ${e.message}`));
  const run = { n: o.n, sid: o.sid, resume: !!o.retry, kind: o.retry ? o.retry.kind : 'task', title: chain.queue[0].title, visible: true, inline: true, name: o.name, retrySaved: o.retry || null, pid: child.pid, startedAt: o.startedAt, head0: o.snap.head, dirty0: o.snap.dirty };
  chain.runs.push(run);
  chain.status = 'running';
  chain.retry = null;
  chain.note = null;
  L.saveChain(chain);
  L.log('wrap', `started ${chain.id} run ${o.n} (${run.kind}) sid ${o.sid} pid ${child.pid} in ${chain.cwd}: "${o.name}"`);
  return { child, run };
}

// Ends one recorded process (and its children) - never by name or filter.
function killRun(pid) {
  if (!pid) return;
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000, windowsHide: true }); } catch {} return; }
  try { process.kill(pid, 'SIGTERM'); } catch {}
  setTimeout(() => { try { process.kill(pid, 'SIGKILL'); } catch {} }, 3000).unref();
}

// The last transcript entry, if it is an API error (usage limit, overload): the session then sits idle.
function lastApiError(transcript) {
  if (!transcript) return null;
  try {
    const fd = fs.openSync(transcript, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 65536);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      let j; try { j = JSON.parse(lines[i]); } catch { continue; }
      if (j.type !== 'assistant') continue;
      if (!j.isApiErrorMessage) return null;
      const c = j.message && j.message.content;
      return Array.isArray(c) ? c.map((x) => x.text || '').join(' ') : String(c || 'API error');
    }
  } catch {}
  return null;
}

function watchVisible(c, r, cfg) {
  if (r.endedAt || r.closedAt) return;
  const st = L.loadState(r.sid);
  const prompts = (st.prompts || []).filter((t) => t >= r.startedAt);
  if (!prompts.length && Date.now() - r.startedAt >= cfg.startTimeoutSeconds * 1000) {
    // The prompt never arrived: claude is held at a startup dialog nobody answers (folder trust,
    // login). Close it; finalize re-queues it visibly once, then fails the chain.
    r.closedAt = Date.now(); r.noStart = true; L.saveChain(c);
    L.log('conductor', `run ${c.id}#${r.n}: no prompt after ${cfg.startTimeoutSeconds} s (startup dialog?): closing pid ${r.pid}; one more visible try, never headless`);
    killRun(r.pid);
    return;
  }
  if (prompts.length > 1 && !r.takenOver) {
    r.takenOver = Date.now(); L.saveChain(c);
    L.log('conductor', `run ${c.id}#${r.n}: ${L.OWNER} typed into the session; it stays open until it is closed or idle ${cfg.takeoverCloseMinutes} min after a handoff`);
  }
  const lastPrompt = prompts.length ? Math.max(...prompts) : r.startedAt;
  const ended = Math.max(st.handedOffAt || 0, st.gaveUpAt || 0);
  const apiError = lastApiError(st.transcript);
  const turnOver = (ended >= lastPrompt && ended > (st.bgAtStop || 0)) || apiError;
  if (!turnOver) return;
  let lastActivity = ended;
  try { lastActivity = Math.max(lastActivity, fs.statSync(st.transcript).mtimeMs); } catch {}
  const grace = r.takenOver ? cfg.takeoverCloseMinutes * 60e3 : cfg.closeGraceSeconds * 1000;
  if (Date.now() - lastActivity < grace) return;
  r.closedAt = Date.now(); L.saveChain(c);
  L.log('conductor', `run ${c.id}#${r.n} ${apiError ? 'stopped on an API error' : 'handed off'}: closing the session (pid ${r.pid})`);
  // Only the pid this conductor recorded for its own window (machine rule: never kill by filter).
  killRun(r.pid);
}

function readOut(file) {
  try {
    const txt = fs.readFileSync(file, 'utf8').trim();
    if (!txt) return {};
    try { return JSON.parse(txt); } catch {}
    const last = txt.split('\n').filter((l) => l.trim().startsWith('{')).pop();
    return last ? JSON.parse(last) : {};
  } catch { return {}; }
}

function limitResetAt(text, cfg) {
  const m = text.match(/\|(\d{10})\b/);
  if (m) return Number(m[1]) * 1000 + 60e3;
  const t = text.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (t) {
    let h = Number(t[1]) % 12; if (/pm/i.test(t[3])) h += 12;
    const d = new Date(); d.setHours(h, Number(t[2] || 0), 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime() + 60e3;
  }
  return Date.now() + cfg.limitRetryMinutes * 60e3;
}

function finish(chain, status, reason) {
  chain.status = status;
  chain.reason = reason || null;
  chain.endedAt = Date.now();
  L.saveChain(chain);
  L.log('conductor', `chain ${chain.id} ${status}${reason ? ': ' + reason : ''}`);
}

function finalize(chain, run, cfg) {
  run.endedAt = Date.now();
  let errTail = '';
  if (run.visible && run.noStart) {
    // Never a hidden fallback (owner, 2026-10-26: "no further hidden splitting"): one more
    // visible try, then the chain fails and is reported to him.
    chain.runs = chain.runs.filter((x) => x !== run); // it never started: not a session
    chain.retry = run.retrySaved || null;
    chain.noStarts = (chain.noStarts || 0) + 1;
    if (chain.noStarts > 1) return finish(chain, 'failed', `the session window got no prompt within ${cfg.startTimeoutSeconds} s, twice (a startup dialog?); nothing ran hidden`);
    chain.status = 'queued';
    return L.saveChain(chain);
  }
  if (run.visible) {
    // No result JSON in interactive mode: the hooks' state and the transcript tell what happened.
    const st = L.loadState(run.sid);

    const apiError = lastApiError(st.transcript);
    run.exitCode = run.closedAt ? 0 : run.killedAt ? 1 : run.exitCode;
    run.isError = !!apiError;
    errTail = apiError || '';
    run.resultText = String(apiError || st.lastAssistantMessage || '').slice(0, 3000);
  } else {
    const out = readOut(run.outFile);
    try { errTail = fs.readFileSync(run.errFile, 'utf8').slice(-2000); } catch {}
    run.isError = !!out.is_error;
    run.resultText = String(out.result || '').slice(0, 3000);
    if (out.total_cost_usd != null) run.costUsd = out.total_cost_usd;
  }
  const r = L.readHandoff(run.sid);
  const fresh = r && !r.errors.length && r.mtime + 2000 >= run.startedAt;
  if (chain.stopRequested) {
    run.outcome = fresh ? 'handoff' : 'stopped';
    if (fresh) applyHandoffFields(chain, r.h);
    return finish(chain, 'stopped', 'stopped by autosplit.js stop');
  }
  if (fresh) {
    run.outcome = 'handoff';
    chain.errorRetries = 0; chain.fallbacks = 0; chain.askedForHandoff = false;
    applyHandoffFields(chain, r.h);
    if (r.h.status === 'done') return finish(chain, 'done');
    if (r.h.status === 'blocked' || !r.h.next || !r.h.next.length) return finish(chain, 'blocked', `needs ${L.OWNER}`);
    const snap = gitSnapshot(chain.cwd);
    const prev = chain.runs.filter((x) => x.outcome === 'handoff' && x !== run).pop();
    const sameTask = prev && prev.nextTitle === r.h.next[0].title;
    const noChange = snap.head === run.head0 && snap.dirty === run.dirty0;
    chain.stuck = sameTask && noChange ? (chain.stuck || 0) + 1 : 0;
    run.nextTitle = r.h.next[0].title;
    if (chain.stuck >= 2) return finish(chain, 'stuck', `two sessions in a row made no change and kept the same next task "${run.nextTitle}"`);
    chain.queue = r.h.next;
    chain.status = 'queued';
    chain.quietSince = null;
    L.saveChain(chain);
    return;
  }
  const text = `${run.resultText}\n${errTail}`;
  if (/usage limit|limit reached|hit your limit|rate.?limit|overloaded|\b529\b|\b429\b/i.test(text) && (run.isError || run.exitCode)) {
    run.outcome = 'limit';
    chain.limitRetries = (chain.limitRetries || 0) + 1;
    if (chain.limitRetries > cfg.maxLimitRetries) return finish(chain, 'failed', 'usage limit retries exhausted');
    chain.notBefore = limitResetAt(text, cfg);
    chain.retry = { sid: run.sid, kind: 'limit', prompt: '[autosplit] A usage limit interrupted you. Continue exactly where you stopped; the task and the handoff rule are unchanged.' };
    chain.status = 'queued';
    L.saveChain(chain);
    L.log('conductor', `chain ${chain.id} hit a usage limit, retry after ${new Date(chain.notBefore).toISOString()}`);
    return;
  }
  if (run.isError || (run.exitCode !== 0 && run.exitCode != null)) {
    run.outcome = 'error';
    chain.errorRetries = (chain.errorRetries || 0) + 1;
    if (chain.errorRetries > 1) return finish(chain, 'failed', `session error: ${text.trim().slice(0, 300)}`);
    if (chain.model && /model/i.test(text) && /not.?found|invalid|unknown|not available|retired|deprecated/i.test(text)) chain.model = null; // retired model: use the default
    chain.retry = { sid: run.sid, kind: 'error', prompt: '[autosplit] Your session stopped with an error. Continue where you stopped; the task and the handoff rule are unchanged.' };
    chain.status = 'queued';
    L.saveChain(chain);
    return;
  }
  run.outcome = 'nohandoff';
  if (!chain.askedForHandoff) {
    chain.askedForHandoff = true;
    const why = r ? `it is invalid: ${r.errors.join('; ')}` : 'it does not exist';
    chain.retry = { sid: run.sid, kind: 'ask-handoff', prompt: `[autosplit] You ended without a valid handoff file (${why}). Write ${L.handoffPath(run.sid)} now as JSON: ${L.SCHEMA_TEXT} - then end.` };
    chain.status = 'queued';
    L.saveChain(chain);
    return;
  }
  chain.askedForHandoff = false;
  chain.fallbacks = (chain.fallbacks || 0) + 1;
  if (chain.fallbacks > 1) return finish(chain, 'failed', 'two sessions ended without a handoff');
  chain.note = `The previous session ended without writing a handoff. Its last message was: "${run.resultText.slice(0, 1500)}". Check git log and git status in this folder to see what it finished before you start.`;
  chain.status = 'queued';
  L.saveChain(chain);
}

function applyHandoffFields(chain, h) {
  chain.summary = h.summary;
  chain.blocked = [...new Set([...(chain.blocked || []), ...L.blockedOf(h)])];
  if (h.cwd && fs.existsSync(h.cwd)) chain.cwd = h.cwd;
  // chain.goal is fixed by the first handoff on purpose: later sessions cannot widen it.
}

function quiet(chain, cfg) {
  if (!chain.quietSince) return true;
  try { return Date.now() - fs.statSync(chain.quietSince).mtimeMs >= cfg.quietSeconds * 1000; } catch { return true; }
}

function writeStatus(chains) {
  const rows = chains.slice(-40).reverse().map((c) => {
    const last = c.runs[c.runs.length - 1];
    return `| ${c.id} | ${c.status}${c.reason ? ' - ' + c.reason : ''} | ${c.runs.length} | ${c.cwd} | ${(c.queue[0] || {}).title || ''} | ${last ? last.sid : ''} |`;
  });
  const txt = `# autosplit status (${new Date().toISOString()})\n\n` +
    (fs.existsSync(L.P.pause) ? '**PAUSED** (autosplit.js resume)\n\n' : '') +
    '| chain | status | runs | folder | next task | last session (claude --resume <id>) |\n|---|---|---|---|---|---|\n' + rows.join('\n') + '\n';
  try { fs.writeFileSync(L.P.status, txt); } catch {}
}

// A wrapper-hosted chain: alive -> its wrapper's business. The terminal never claimed it -> one
// more try, then failed. The wrapper died (terminal closed) -> stopped, never continued unseen.
function checkHost(c, cfg) {
  if (L.isBridge(c)) return; // its sessions run in the Claude app; the hook drives the chain
  const h = c.host;
  if (h.pid) {
    if (L.isAlive(h.pid)) return;
    c.host = null;
    if (['queued', 'running'].includes(c.status)) return finish(c, 'stopped', `its terminal was closed; to continue: node "${path.join(__dirname, 'autosplit.js')}" retry ${c.id}`);
    return L.saveChain(c);
  }
  if (Date.now() - (h.pending || 0) < (cfg.startTimeoutSeconds + 30) * 1000) return;
  c.host = null;
  c.noStarts = (c.noStarts || 0) + 1;
  L.log('conductor', `${c.id}: the ${h.terminal} terminal never started its wrapper`);
  if (c.noStarts > 1) return finish(c, 'failed', `the ${h.terminal} terminal did not start, twice; set "terminal" or "terminalCommand" in ${L.P.config}`);
  c.status = 'queued';
  L.saveChain(c);
}

let idleSince = Date.now();
let lastMemLog = 0;
function tick() {
  const cfg = L.config();
  const chains = L.listChains();
  // Runs started by an earlier conductor: wait while the pid lives, finalize when it is gone.
  for (const c of chains) {
    if (c.host) { checkHost(c, cfg); continue; } // an `autosplit run` wrapper runs this chain
    if (c.status !== 'running' || children.has(c.id)) continue;
    const r = c.runs[c.runs.length - 1];
    if (r && !r.endedAt && !L.isAlive(r.pid)) { r.exitCode = null; finalize(c, r, cfg); }
    else if (r && r.visible) watchVisible(c, r, cfg);
  }
  // A session that runs far too long (hung on something) is ended and resumed, so its folder frees up.
  for (const c of chains) {
    const r = c.status === 'running' && !c.host && c.runs[c.runs.length - 1];
    if (!r || r.endedAt || r.takenOver || Date.now() - r.startedAt < cfg.maxRunMinutes * 60e3 || !L.isAlive(r.pid) || r.killedAt) continue;
    r.killedAt = Date.now(); L.saveChain(c);
    L.log('conductor', `run ${c.id}#${r.n} pid ${r.pid} over ${cfg.maxRunMinutes} min: ending it`);
    // Only the pid this conductor recorded for its own child (machine rule: never kill by filter).
    killRun(r.pid);
  }
  const fresh = L.listChains().filter((c) => !L.isBridge(c)); // not ours to start, wait on or count
  const running = fresh.filter((c) => c.status === 'running');
  const queued = fresh.filter((c) => c.status === 'queued');
  if (running.length || queued.length) idleSince = Date.now();
  if (!L.isDisabled(cfg) && !fs.existsSync(L.P.pause)) {
    const day = Date.now() - 86400e3;
    let today = fresh.reduce((n, c) => n + c.runs.filter((r) => r.startedAt > day && !r.resume).length, 0);
    let active = running.length;
    const busy = new Set(running.map((c) => L.normDir(c.cwd)));
    for (const c of queued) {
      if (c.host) continue; // its wrapper starts it
      if (active >= cfg.maxConcurrent) break;
      if (busy.has(L.normDir(c.cwd))) continue;
      if (c.notBefore && Date.now() < c.notBefore) continue;
      if (!quiet(c, cfg)) continue;
      if (!c.retry && today >= cfg.maxSessionsPerDay) { if (c.reason !== 'daily cap') { c.reason = 'daily cap'; L.saveChain(c); } continue; }
      if (!fs.existsSync(c.cwd)) { finish(c, 'failed', `folder is gone: ${c.cwd}`); continue; }
      if (!memoryOk(cfg)) { if (Date.now() - lastMemLog > 600e3) { lastMemLog = Date.now(); L.log('conductor', 'not enough free commit memory, waiting'); } break; }
      c.reason = null;
      launch(c, cfg);
      active++; busy.add(L.normDir(c.cwd)); if (!c.retry) today++;
    }
  }
  writeStatus(L.listChains());
  if (!children.size && Date.now() - idleSince > cfg.idleExitMinutes * 60e3) shutdown('idle');
}

function shutdown(why) {
  L.log('conductor', `exit (${why}), ${children.size} children still running`);
  releaseLock();
  process.exit(0);
}

if (require.main === module) {
  if (!takeLock()) process.exit(0);
  L.log('conductor', 'start');
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('exit', releaseLock);
  process.on('uncaughtException', (e) => { L.log('conductor', `uncaught: ${e.stack || e}`); });
  tick();
  setInterval(() => { try { tick(); } catch (e) { L.log('conductor', `tick error: ${e.stack || e}`); } }, TICK);
}

module.exports = { buildPrompt, limitResetAt, finalize, readOut, childEnv, stripSessionEnv, folderTrusted, sessionName, launch, watchVisible, finish, killRun, claudeCommand };
