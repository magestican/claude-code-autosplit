// autosplit shared code: config, paths, transcript reading, handoff schema, chains, state.
// CommonJS on purpose: hook.js runs on every tool call of every session and must start fast.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const HOME = process.env.AUTOSPLIT_HOME || path.join(os.homedir(), '.claude', 'autosplit');
const P = {
  home: HOME,
  config: path.join(HOME, 'config.json'),
  state: path.join(HOME, 'state'),
  handoffs: path.join(HOME, 'handoffs'),
  chains: path.join(HOME, 'chains'),
  runs: path.join(HOME, 'runs'),
  logs: path.join(HOME, 'logs'),
  lock: path.join(HOME, 'conductor.lock'),
  disabled: path.join(HOME, 'DISABLED'),
  pause: path.join(HOME, 'PAUSE'),
  status: path.join(HOME, 'STATUS.md'),
};

const DEFAULTS = {
  enabled: true,
  softTokens: 200000, // research/threshold-sim.mjs: best saving 200-300K
  hardTokens: 260000,
  ceilingTokens: 360000, // auto sessions only
  minGrowthTokens: 100000, // a fresh session starts near 100K: without this it would hand over at once
  renudgeTokens: 15000,
  maxStopBlocks: 2,
  maxSessionsPerChain: 8,
  maxSessionsPerDay: 30,
  launchGapSeconds: 30, // not a limit on how many run: spacing, so the memory check sees what the last start took
  quietSeconds: 30, // was 120. the owner watched an old chat for 2 minutes and read it as no continuation at all
  strandedMinutes: 125, // a session past the limit that stopped on a background job and stayed silent this long never got its wake-up: a background task lives 120 min at most
  limitRetryMinutes: 30,
  maxLimitRetries: 48,
  idleExitMinutes: 10,
  maxRunMinutes: 240, // then the run is ended and resumed (a hung session must not hold its folder)
  launchMode: 'visible', // 'visible': own console window + Remote Control (app/phone); 'headless' (claude -p) only in tests (AUTOSPLIT_ALLOW_HEADLESS)
  closeGraceSeconds: 60, // visible: window closes this long after the handoff, if nothing happens
  startTimeoutSeconds: 120, // visible: no prompt by then (a startup dialog) -> closed, tried again visibly with the budget doubled (120, 240, 480), then the chain fails
  closeRetrySeconds: 45, // a closed session whose process still lives after this is looked at again: reopened if it got its prompt after all, else ended again
  maxLostReopens: 3, // a chain's terminal that vanished without being closed (crash, killed) is re-opened this many times, then stopped (2026-11-24: 15 chains stopped that way since 11-20)
  maxNoStarts: 3, // visible tries that got no prompt before the chain fails (measured 2026-11-05: 6 chains failed after two tries in an untrusted or loaded folder)
  unstartedAfterMinutes: 30, // app sessions: report a continuation whose first prompt has not reached the local machine after this long; null = off
  phoneCloseGraceSeconds: 180, // a phone chat that handed off archives itself once its continuation started; its process is ended only after this
  maxHostStarts: 10, // a terminal that never opens is tried this often, backing off, before the chain fails
  noStartBackoffSeconds: 300, // wait this long before the next try after a window got no prompt (a loaded machine, a dialog being answered)
  // A chain whose next task waits on a queued job or a clock time waits in the conductor, with no session (measured
  // 2026-11-10: 6 chains ended "stuck" because sessions that could only wait on a queued job handed off unchanged twice;
  // each of those sessions cost a full start). next[0].not_before / next[0].wait_for carry the wait.
  // Optional job queue (README "Waiting chains and independent items"): argv prefix of its CLI, e.g. ["python", "/opt/jobq/jobq.py"].
  // `<it> result <name>` must exit 75 while the job is queued or running, 76 when it is stuck or late (a session should
  // look), anything else once it ended. null = no queue: only not_before waits.
  jobCommand: null,
  waitPollSeconds: 60, // how often a waiting chain's job is asked about
  waitMaxHours: 12, // a wait_for older than this starts the session anyway (it reads the job's state itself)
  // Same next task and no change in the folder: the next start is delayed (15, 30, 60, 120 min), and only maxStuck such
  // sessions in a row end the chain as stuck. It was 2 with no delay, which ended chains that were only waiting.
  stuckBackoffMinutes: 15,
  stuckBackoffMaxMinutes: 120,
  maxStuck: 6,
  takeoverCloseMinutes: 2, // visible, after the owner typed into it, idle this long after a handoff, then the next session starts.  Never killed at maxRunMinutes
  taskName: 'Claude Autosplit Conductor',
  ownerName: 'the user', // named in the notes and prompts (e.g. a first name)
  remoteControl: false, // true: continuations run with --remote-control (listed in the Claude app / phone)
  // Accept Claude Code's folder and project MCP questions for the owner. true: only for the repo a chain began in and its
  // worktrees. ["C:/code"]: also for these folders and everything below them. A handoff that names another folder stops the chain.
  autoTrustFolders: false,
  answerPermissionDialog: false, // true, in WezTerm: press Enter on Claude Code's "This folder pre-approves ..." dialog while its "No, continue without these permissions" is selected
  allowBypassPermissions: false, // true: a chain from a bypassPermissions session goes on in that mode, unattended; false: it stops and says so
  approveContinuation: false, // true: the hook approves autosplit's own create_session call, exact arguments only
  // Where a continuation opens when no `autosplit run` wrapper owns the session (README "Terminals"):
  // 'auto' = the terminal the session was started in (detected by the hook), else the OS default.
  // Or one of: console (Windows cmd window), wt (Windows Terminal tab), terminal-app, iterm, tmux,
  // gnome-terminal, konsole, kitty, wezterm, alacritty, xterm.
  terminal: 'auto',
  terminalCommand: null, // custom: argv array with {node} {launcher} {spec} {title} {cwd}, e.g. ["wt","-w","0","nt","{node}","{launcher}","{spec}"]
  // A session that ran `autosplit.js done` said it is finished instead of waiting for the auto
  // splitter to notice: it is closed this long after its turn ends, not
  // after closeGraceSeconds / wrapGraceSeconds / quietSeconds, and background tasks it left running are not waited for.
  releaseGraceSeconds: 2,
  wrapGraceSeconds: 8, // `autosplit run`: after the handoff, this long quiet before the next session starts in the same terminal
  // Terminal continuations (conductor / wrapper): a session that handed its work on is ended with "/exit" typed into its
  // console, so Claude Code's own shutdown archives its Remote Control session, and killed only if it has not left after
  // this long. null = always kill (the session then stays in the app list). exitCommand: argv prefix that gets the pid
  // appended; null = the default (Windows: scripts/type-exit.ps1; elsewhere none, SIGTERM is already a clean shutdown).
  // 60: measured over 36 h, sessions that left took p50 6 s, p90 15 s, max 40 s; 20 s killed sessions that were still leaving.
  exitGraceSeconds: 60,
  exitCommand: null,
  exitCommandSeconds: 120, // the exit command itself may run this long; one PowerShell start can take over 30 s on a loaded machine
  notes: false, // true: every ask the user types is written into notesFile, in their words, before the turn may end (notes.js)
  notesFile: 'docs/BACKLOG.md', // where; the same file name in another folder of the project counts too
  closePreviousAfterSeconds: 60, // app sessions: the continuation archives its finished parent this long after the parent's Stop (time to type into it instead); null = off
};

// config.model pins every continuation's model over the one the old session ran.
function chainModel(c, cfg) {
  const pin = cfg && cfg.model && !(c && c.modelRejected === cfg.model) ? cfg.model : null;
  return pin || (c && c.model) || null;
}
// A session on another model than config.model, while config.migrate is on, hands over at its next tool call.
function needsMigrate(model, cfg) { return !!(cfg && cfg.migrate && cfg.model && model && !String(model).startsWith(cfg.model)); }

// Limits per model. config.models: {"<model id or its beginning>": {limits}}.
// The longest matching name wins and the general keys fill the rest. An entry whose sizes cannot work is not used at all.
const MODEL_SIZES = ['softTokens', 'hardTokens', 'ceilingTokens', 'minGrowthTokens', 'renudgeTokens'];
function modelEntry(name, cfg) {
  const e = cfg.models[name];
  if (!e || typeof e !== 'object') return { problem: 'must be an object with limits' };
  const own = {};
  for (const k of MODEL_SIZES) {
    if (e[k] === undefined) continue;
    if (!(Number.isFinite(e[k]) && e[k] > 0)) return { problem: `${k} must be a number of tokens` };
    own[k] = e[k];
  }
  if (typeof e.migrate === 'boolean') own.migrate = e.migrate;
  const c = { ...cfg, ...own };
  if (c.hardTokens <= c.softTokens) return { problem: `the hard limit (${c.hardTokens}) must be above the soft limit (${c.softTokens})` };
  if (c.ceilingTokens <= c.hardTokens) return { problem: `the ceiling (${c.ceilingTokens}) must be above the hard limit (${c.hardTokens})` };
  return { cfg: c };
}
function configFor(model, cfg) {
  const names = Object.keys(cfg.models || {}).filter((n) => n && String(model || '').startsWith(n));
  if (!names.length) return cfg;
  return modelEntry(names.sort((a, b) => b.length - a.length)[0], cfg).cfg || cfg;
}
function modelProblems(cfg) {
  return Object.keys(cfg.models || {}).map((n) => [n, modelEntry(n, cfg).problem]).filter((x) => x[1]).map(([n, p]) => `${n}: not used, ${p}`);
}

// A 200K window compacts near the top: split well before it, with room for a fresh start.
const STANDARD = { softTokens: 100000, hardTokens: 130000, ceilingTokens: 150000, minGrowthTokens: 30000, renudgeTokens: 8000 };
const PROFILES = {
  standard: STANDARD,
  large: { softTokens: 200000, hardTokens: 260000, ceilingTokens: 360000, minGrowthTokens: 100000, renudgeTokens: 15000 },
};

function renderRule(cfg) {
  const K = (n) => Math.round(n / 1000);
  const vars = { OWNER: cfg.ownerName || 'the user', DIR: __dirname, CONFIG: P.config, CLI: path.join(__dirname, 'autosplit.js'), SOFT: K(cfg.softTokens), HARD: K(cfg.hardTokens), GROWTH: K(cfg.minGrowthTokens) };
  return fs.readFileSync(path.join(__dirname, 'docs', 'CLAUDE-RULE.md'), 'utf8').replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

// This process is a hook that Claude Code started from the installed plugin. The variable alone is not enough: a session
// started from another plugin's hook carries that plugin's value. Real paths: node resolves links in __dirname, the
// variable keeps them, and ~/.claude is a link for people who keep it in a dotfiles folder.
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const realPath = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
function isPlugin() {
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  return !!root && samePath(realPath(root), realPath(__dirname));
}
// install.js wired its own hook in settings.json: two copies would measure, ask and count every session twice.
function installerHookWired() {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  let s; try { s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')); } catch { return false; }
  return Object.values(s.hooks || {}).flat().some((g) => ((g && g.hooks) || []).some((h) => /autosplit[^"'\/\\]*[\/\\]hook\.js/.test(String((h && h.command) || ''))));
}

function config() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(P.config, 'utf8')); } catch {}
  return { ...DEFAULTS, ...c };
}
const OWNER = String(config().ownerName || 'the user');

function isDisabled(cfg) {
  return !cfg.enabled || fs.existsSync(P.disabled);
}

function ensureDirs() {
  for (const d of [P.home, P.state, P.handoffs, P.chains, P.runs, P.logs]) fs.mkdirSync(d, { recursive: true });
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  // Flushed before the rename (test C21): after a crash, an unflushed tmp renamed over the chain left it all NUL bytes.
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(obj, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      // Windows: rename over a file another process has open fails with EPERM/EBUSY for a moment.
      // 4 s, sleeping: 0.5 s of spinning gave up under load and starved the reader it was waiting for.
      if (i >= 40) { try { fs.unlinkSync(tmp); } catch {} throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function log(name, msg) {
  try {
    fs.mkdirSync(P.logs, { recursive: true });
    const f = path.join(P.logs, name + '.log');
    try { if (fs.statSync(f).size > 5e6) fs.renameSync(f, f + '.1'); } catch {}
    fs.appendFileSync(f, `${new Date().toISOString()} [${process.pid}] ${msg}\n`);
  } catch {}
}

// --- transcripts -------------------------------------------------------------------------

function usageCtx(u) {
  return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
}

// sub: the file is a sub-agent's own transcript, where every line is marked isSidechain.
function parseUsageLine(line, sub) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let j; try { j = JSON.parse(line); } catch { return null; }
  if (j.type !== 'assistant' || (j.isSidechain && !sub) || !j.message || !j.message.usage) return null;
  if (j.message.model === '<synthetic>') return null;
  return { ctx: usageCtx(j.message.usage), model: j.message.model || null, t: Date.parse(j.timestamp) || 0 };
}

// Newest assistant usage in the transcript; reads only the tail.
function lastUsage(file, sub) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    for (const want of [256 * 1024, 2 * 1024 * 1024, 16 * 1024 * 1024]) {
      const len = Math.min(want, size);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      if (len < size) lines.shift(); // first line is cut
      for (let i = lines.length - 1; i >= 0; i--) {
        const u = parseUsageLine(lines[i], sub);
        if (u) return u;
      }
      if (len === size) break;
    }
  } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return null;
}

// Oldest assistant usage: the context the session started with.
function firstUsage(file, sub) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const len = Math.min(4 * 1024 * 1024, fs.fstatSync(fd).size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    for (const line of buf.toString('utf8').split('\n')) {
      const u = parseUsageLine(line, sub);
      if (u) return u;
    }
  } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return null;
}

function subagentTranscript(parentTranscript, agentId) {
  const dir = parentTranscript.replace(/\.jsonl$/i, '');
  return path.join(dir, 'subagents', `agent-${agentId}.jsonl`);
}

// --- handoff -----------------------------------------------------------------------------

function handoffPath(sessionId) {
  return path.join(P.handoffs, `${sessionId}.json`);
}

// blocked_on_user: what only the owner can unblock.
const SCHEMA_TEXT = `{"status":"continue|done|blocked","goal":"${OWNER}'s request in their own words","cwd":"absolute project folder for the next session","summary":"what this session did, with commit ids","next":[{"title":"short","prompt":"self-contained instructions: files to read, first test, decisions already made (quote ${OWNER})","done_when":"checkable condition"}],"blocked_on_user":["only things that truly need ${OWNER}"]}` +
  ` (a chain continues while work remains: any item in next means status "continue"; "done" and "blocked" only when next is empty; what ${OWNER} kept for themselves, or must say yes to first, goes in blocked_on_user and is not done.` +
  ` When next[0] can only start after a queued or running queued job ends, or after a clock time, say so in next[0] and the next session starts by itself then, instead of a session that only waits:` +
  ` "wait_for":{"job":"<exact job name>"} and/or "not_before":"<ISO time, e.g. 2026-11-10T23:29:00Z>".` +
  ` An item that can be done before such a wait ends and does not build on the items before it says "independent":true: a session does it meanwhile)`;
const blockedOf = (h) => [...(h.blocked_on_user || [])];

// Sessions refused to continue with work still in next. Measured over 660 handoffs:
// 60 of 68 "blocked" still had next[] items; 26 were justified by Claude Code's low-memory stop of a background job, whose
// note ("start it again only when asked") sessions read as needing the owner. Both regexes were calibrated on those files:
// Both now send the item to blocked_on_user: a chain never does what the owner kept for themselves.
// REAPED matches the justification (the stop plus "only when asked" / "unasked" / "needs the owner's word"), not every mention of
// memory (30 continue handoffs give sound memory advice and must pass); WAITS matches a next item parked on the owner's word.
const REAPED = new RegExp(
  '(?:re)?start\\w*(?:\\s+\\S+){0,6}?\\s+only\\s+(?:when|if|once)\\s+(?:\\w+\\s+){0,2}?ask' +
  '|(?:not|never|don\'t|do not|without)(?:\\s+\\S+){0,8}?\\s+(?:re)?start\\w*(?:\\s+\\S+){0,8}?\\s+(?:unless|until)\\s+(?:\\w+\\s+){0,2}?asked' +
  '|(?:re)?start\\w*(?:\\s+\\S+){0,4}?\\s+unasked' +
  '|stopped[\\s\\S]{0,80}?\\blow[- ](?:on |system )?memory[\\s\\S]{0,200}?\\b(?:says?\\s+(?:go|when|to|restart)|reply\\b)' +
  `|without\\s+(?:${OWNER}'s|his|her|their|the owner's)\\s+(?:word|say-so)\\b` +
  `|needs?\\s+(?:${OWNER}'s|his|her|their|the owner's)\\s+word\\s+to\\s+(?:re)?start`, 'i');
const WAITS = new RegExp(`\\b(?:only|once|when|until|if)\\s+(?:and\\s+(?:when|if)\\s+)?(?:${OWNER}|the owner|he|she|they)\\s+(?:says|asks|tells|confirms|approves|gives|decides|wants|replies|answers|has\\s+(?:said|asked|picked|chosen|approved|confirmed|decided))` +
  `|\\bon\\s+(?:${OWNER}'s|his|her|their|the owner's)\\s+(?:word|say-so|go)\\b` +
  `|\\bonce\\s+(?:a\\s+)?restart\\s+is\\s+given` +
  `|\\bonly\\s+(?:if|when|once)\\s+${OWNER}\\b`, 'i');

function validateHandoff(h) {
  const e = [];
  if (!h || typeof h !== 'object' || Array.isArray(h)) return ['the file is not a JSON object'];
  if (!['continue', 'done', 'blocked'].includes(h.status)) e.push('status must be "continue", "done" or "blocked"');
  if (typeof h.goal !== 'string' || h.goal.trim().length < 5) e.push(`goal must be ${OWNER}'s request in words (string)`);
  if (typeof h.summary !== 'string' || !h.summary.trim()) e.push('summary must be a non-empty string');
  if (h.cwd !== undefined && (typeof h.cwd !== 'string' || !path.isAbsolute(h.cwd))) e.push('cwd must be an absolute path');
  else if (h.cwd && !fs.existsSync(h.cwd)) e.push(`cwd does not exist: ${h.cwd}`);
  if (h.next !== undefined && !Array.isArray(h.next)) e.push('next must be an array');
  if (h.status === 'continue' && (!Array.isArray(h.next) || !h.next.length)) e.push('status "continue" needs at least one item in next');
  const left = Array.isArray(h.next) ? h.next.length : 0;
  const items = `${left} item${left === 1 ? '' : 's'}`;
  if (h.status === 'blocked' && left) e.push(`status "blocked" with ${items} in next: a chain continues while work remains. Use "continue": the fresh session starts on next[0]; what needs ${OWNER} rides along in blocked_on_user and is shown to them. Only when NOTHING in next can be worked on without ${OWNER} may next be empty and status "blocked". If ${OWNER} told you to stop, leave next empty and list what remains in blocked_on_user and docs/BACKLOG.md`);
  if (h.status === 'done' && left) e.push(`status "done" with ${items} in next: done means nothing is left. Use "continue" (the next session works through them) or drop the items`);
  if (h.status === 'blocked' && !(Array.isArray(h.blocked_on_user) && h.blocked_on_user.some((s) => typeof s === 'string' && s.trim()))) e.push(`status "blocked" needs a non-empty blocked_on_user string saying what only ${OWNER} can unblock`);
  if (Array.isArray(h.next)) h.next.forEach((n, i) => {
    if (!n || typeof n.title !== 'string' || !n.title.trim()) e.push(`next[${i}].title missing`);
    if (!n || typeof n.prompt !== 'string' || n.prompt.trim().length < 20) e.push(`next[${i}].prompt must be self-contained instructions (>= 20 chars)`);
    if (!n) return;
    if (n.not_before !== undefined) {
      const at = Date.parse(n.not_before);
      if (typeof n.not_before !== 'string' || Number.isNaN(at)) e.push(`next[${i}].not_before must be an ISO time, e.g. "${new Date(Date.now() + 3600e3).toISOString()}"`);
      else if (at - Date.now() > 7 * 86400e3) e.push(`next[${i}].not_before is more than 7 days away: that is not a wait, put it in blocked_on_user with the date`);
    }
    if (n.wait_for !== undefined && !(n.wait_for && typeof n.wait_for === 'object' && typeof n.wait_for.job === 'string' && n.wait_for.job.trim())) e.push(`next[${i}].wait_for must be {"job":"<exact job name>"}`);
    if (n.independent !== undefined && typeof n.independent !== 'boolean') e.push(`next[${i}].independent must be true or false`);
    const head =`${String(n.title || '')} ${String(n.prompt || '').slice(0, 200)}`;
    if (REAPED.test(head) || WAITS.test(head)) e.push(`next[${i}] waits on ${OWNER}, and a continuation cannot get that answer: move it to blocked_on_user and out of next. Do not do it unasked`);
  });
  if (h.blocked_on_user !== undefined && !Array.isArray(h.blocked_on_user)) e.push('blocked_on_user must be an array');
  if (JSON.stringify(h).length > 60000) e.push('handoff is over 60 KB: put detail in docs/BACKLOG.md and reference it');
  return e;
}

// The queue CLI's name as it appears in prose: the last part of jobCommand without its extension.
function jobCommandName(cfg) {
  const cmd = cfg && cfg.jobCommand;
  return Array.isArray(cmd) && cmd.length ? path.basename(String(cmd[cmd.length - 1])).replace(/\.[^.]+$/, '') : '';
}

// The job names a text gives to the queue CLI (`jobq submit|run|wait-turn --name "X"`, `jobq result X`), in order,
// without placeholders (<name>, ...). Measured over 934 handoffs: 434 named the queue in next[0] and 6 declared
// wait_for; most name a job the next session is to RUN, so a name is a lead to ask the queue about, never a wait by itself.
function namedJobs(text, cmdName = 'jobq') {
  const out = [];
  if (!cmdName) return out;
  const QUOTED = '\\\\?"([^"\\\\\\n]{2,80})\\\\?"|\'([^\'\\n]{2,80})\'';
  const re = new RegExp(`${cmdName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.py|\\.cmd)?["'\`]?\\s+(?:(?:submit|run|wait-turn)\\b[^\\n;|&]{0,160}?--name|result)\\s+(?:${QUOTED}|([A-Za-z0-9][A-Za-z0-9_.:-]{2,79}))`, 'g');
  for (const m of String(text || '').matchAll(re)) {
    const name = (m[1] || m[2] || m[3] || '').trim();
    if (!name || /[<>]|\.\.\./.test(name) || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

// `<queue> result <name>` exits 75 while the job is queued or running. Anything else (finished, unknown, no queue
// configured) is not a reason to wait; a check that timed out is asked again.
function jobPending(name, cfg, c = null, now = Date.now()) {
  const s = jobState(name, cfg);
  return s === 'pending' || (s === 'checkup' && looked(c, name, now));
}

// 76 = CHECKUP: the job is queued or running, but stuck or late, so a session starts and looks. A queue may give that
// answer for several minutes: measured, one job was looked at in 5 and 3 min, each session handed off the same wait,
// and the chain woke three times in 8 min for one checkup. One look per checkup is enough.
const LOOKED_MS = 15 * 60e3; // a look counts for this long
// The chain's OTHER jobs: a session that looked at one saw the line they all stand in. Measured: four queued jobs of one
// chain answered "late" in turn and started four sessions that changed nothing. An ended job wakes the chain at once, so
// nothing is lost by the longer quiet.
const LOOKED_CHAIN_MS = 2 * 3600e3;
function looked(c, name, now = Date.now()) {
  return !!(c && c.looked && now - c.looked.at < (c.looked.job === name ? LOOKED_MS : LOOKED_CHAIN_MS));
}

// How long another program (the queue, powershell, taskkill, ps) gets to answer. Measured on a computer at 97 % CPU: such
// a call took over 30 s, and the test suite went red although nothing was wrong. The suite gives it longer (scripts/gate.js).
function askMs() { return Number(process.env.AUTOSPLIT_ASK_MS) || 30000; }

// 'pending' (queued or running), 'checkup' (the same, but stuck or late) or 'over' (ended, unknown, no queue configured).
function jobState(name, cfg) {
  const cmd = cfg.jobCommand;
  if (!Array.isArray(cmd) || !cmd.length) return 'over';
  const r = spawnSync(cmd[0], [...cmd.slice(1), 'result', name], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: askMs(), windowsHide: true });
  if (r.error) return r.error.code === 'ETIMEDOUT' ? 'pending' : 'over';
  if (r.status === 76) return /"phase": ?"done"/.test(r.stdout) ? 'over' : 'checkup';
  if (r.status !== 75) return 'over';
  // A queue may exit with the JOB's code once it ended, and 75 can also be what a job that gave up its queue wait ends
  // with. Measured: a job waited 45 min, never ran, ended with exit 75 (phase "done"), and its chain read it as still
  // pending, so it would have sat up to waitMaxHours (12 h). Phase "done" in the JSON output = it ended.
  try { if (JSON.parse(r.stdout).phase === 'done') return 'over'; } catch {}
  return 'pending';
}

// The wait a next item declares: { notBefore: ms or 0, job: queued job name or '' }.
function declaredWait(item) {
  const at = item && item.not_before ? Date.parse(item.not_before) : 0;
  return { notBefore: Number.isNaN(at) ? 0 : at, job: item && item.wait_for && item.wait_for.job ? String(item.wait_for.job).trim() : '' };
}

function itemWaits(item, cfg, now = Date.now(), c = null) {
  const w = declaredWait(item);
  return w.notBefore > now || (!!w.job && jobPending(w.job, cfg, c, now));
}

// Nothing in next can start now.
function waitsNow(next, cfg) { return !!next[0] && itemWaits(readyOrder(next, cfg)[0], cfg); }

// CK2 (2026-12-03): while next[0] waits, a later item that says it is independent goes
// first. The order is the handoff's otherwise: nothing else tells which items build on each other.
function readyOrder(next, cfg, now = Date.now(), c = null) {
  const waits = (item) => itemWaits(item, cfg, now, c);
  if (!next.slice(1).some((x) => x.independent === true) || !waits(next[0])) return next;
  const i = next.findIndex((x, k) => k > 0 && x.independent === true && !waits(x));
  return i < 0 ? next : [next[i], ...next.filter((_, k) => k !== i)];
}

// The first queued job (of at most 3) that a next item names in its prose and that is queued or running now; '' when
// the item declares its own wait or names none.
function proseWait(item, cfg) {
  if (!item || item.wait_for || item.not_before) return '';
  return namedJobs(`${item.title || ''} ${item.prompt || ''}`, jobCommandName(cfg)).slice(0, 3).find((n) => jobPending(n, cfg)) || '';
}

// Returns {h, errors, mtime} or null when there is no file.
function readHandoff(sessionId) {
  const f = handoffPath(sessionId);
  let st; try { st = fs.statSync(f); } catch { return null; }
  let h = null, errors;
  try { h = JSON.parse(fs.readFileSync(f, 'utf8')); errors = validateHandoff(h); } catch (err) { errors = [`not valid JSON: ${err.message.slice(0, 120)}`]; }
  return { h, errors, mtime: st.mtimeMs };
}

// --- state ---------------------------------------------------------------------------------

function stateFile(key) { return path.join(P.state, key.replace(/[^\w.-]/g, '_') + '.json'); }
function loadState(key) { return readJson(stateFile(key)) || {}; }
function saveState(key, s) { s.updatedAt = Date.now(); writeJson(stateFile(key), s); }

// --- chains --------------------------------------------------------------------------------

function chainFile(id) { return path.join(P.chains, `${id}.json`); }
function loadChain(id) { return readJson(chainFile(id)); }
function saveChain(c) { c.updatedAt = Date.now(); writeJson(chainFile(c.id), c); }
// For the saves nothing can redo: the session already runs, or nothing else claims the chain. About 20 s.
function saveChainPatient(c) {
  for (let i = 0; ; i++) {
    try { return saveChain(c); } catch (e) {
      if (i >= 4) throw e;
      log('wrap', `chain ${c.id} not saved, trying again: ${e.message}`);
    }
  }
}
function listChains() {
  let names = [];
  try { names = fs.readdirSync(P.chains).filter((f) => f.endsWith('.json')); } catch {}
  return names.map((f) => readJson(path.join(P.chains, f))).filter(Boolean).sort((a, b) => a.createdAt - b.createdAt);
}
function newChainId() {
  const d = new Date();
  const stamp = d.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return `c${stamp}-${crypto.randomBytes(2).toString('hex')}`;
}

// Permission modes accepted by `claude --permission-mode`; "default" is called "manual" there.
// The owner's first prompt in a transcript. Read from the start only: these files reach many MB.
function firstPrompt(transcript) {
  let text = '';
  try {
    const fd = fs.openSync(transcript, 'r');
    const b = Buffer.alloc(262144);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    fs.closeSync(fd);
    text = b.toString('utf8', 0, n);
  } catch { return null; }
  for (const line of text.split('\n')) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type !== 'user' || !e.message) continue;
    const c = e.message.content;
    const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((x) => x.type === 'text') || {}).text : null;
    if (t && !t.startsWith('<')) return t.slice(0, 1500);
  }
  return null;
}

// bypassPermissions goes on unattended only when the owner allowed it, in a terminal and in the Claude app alike.
function bypassHeld(mode, cfg) { return mode === 'bypassPermissions' && !cfg.allowBypassPermissions; }
function childPermissionMode(mode) {
  if (!mode || mode === 'default') return 'manual';
  if (['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk'].includes(mode)) return mode;
  return null; // plan or unknown: never continue automatically
}

// A fenced block in the shape of the copy-paste handover (global CLAUDE.md "End of session"): a line that opens with the
// project folder as an absolute path, and the words next or done. A wrong match costs one question, answered with status "done".
const HANDOVER_FOLDER = /^\s*(project folder|project|folder|repo|open)\b[^\n]*\b[A-Za-z]:[\\/]/im;
function looksLikeHandover(text) {
  for (const m of String(text || '').matchAll(/^```[^\n]*\n([\s\S]*?)(?:^```|$(?![\s\S]))/gm)) {
    if (HANDOVER_FOLDER.test(m[1]) && /\b(next|done)\b/i.test(m[1])) return true;
  }
  return false;
}

// false: never call create_session, so the server's needs_approval card can never appear; continuations run through the
// conductor (a terminal with --remote-control). Set "appContinuations": false in config.json.
function appContinuations(cfg) { return cfg.appContinuations !== false; }

// The Claude account folder a session ran on, so its continuation runs on the same one. Measured 2026-11-07: Traycer agents run
// on a managed profile (CLAUDE_CONFIG_DIR), the conductor on the terminal account, which was at its weekly limit: 4 chains died in a minute.
function sessionConfigDir() { return process.env.CLAUDE_CONFIG_DIR || null; }
// The same answer for a chain queued before chains recorded it, from where its origin's transcript lives. null = the default account.
function configDirOfTranscript(t) {
  const m = String(t || '').match(/^(.*)[\\/]projects[\\/][^\\/]+[\\/][^\\/]+\.jsonl$/);
  if (!m || path.resolve(m[1]).toLowerCase() === path.join(os.homedir(), '.claude').toLowerCase()) return null;
  return m[1];
}

// A session works only on its own chain, and the hooks enforce it rather than leaving each session to decide.
// Incident: a session started from a pasted handover found a queued chain with the same goal and stopped to ask which should work.
const OWN_CHAIN_RULE = `[autosplit] Your chain is the only one that exists for you. Your work is what ${OWNER} asks in this session, or the GOAL in your continuation prompt, and it runs now. Another chain, queued or running, even with the same goal or folder, changes nothing: do not look for it, stop it, wait for it, ask about it or hold back because of it. If another session may write to your folder, work in your own git worktree and carry on. Your handoff continues your own chain. Only ${OWNER} decides otherwise, in their own words.`;
// A command or file that reads or changes other chains: the control commands that act on any chain, and the chain records.
function touchesOtherChains(toolInput) {
  const t = toolInput || {};
  const text = [t.command, t.file_path, t.path, t.pattern].filter((x) => typeof x === 'string').join('\n');
  return /autosplit(?:\.js)?["']?\s+(?:status|stop|retry)\b/i.test(text) || /autosplit[\\/]+(?:chains\b|STATUS\.md)/i.test(text);
}
// The owner's own words only: a continuation prompt quotes a goal, which may well mention chains.
function ownerNamesChains(prompt) {
  return typeof prompt === 'string' && !prompt.startsWith('[autosplit') && /auto[\s-]*split|\bchains?\b/i.test(prompt);
}
// A SHORT owner question about sessions starting, continuing or dying ("Did you start") opens the read-only status only
// (readsChainStatusOnly). Short, because a pasted handover is long and talks about sessions too.
const ASKS_SESSIONS_MAX = 400;
function ownerAsksAboutSessions(prompt) {
  return typeof prompt === 'string' && prompt.length < ASKS_SESSIONS_MAX && !prompt.startsWith('[autosplit') && !isNotification(prompt)
    && /\b(?:sessions?|continu\w*|start(?:ed|s)?|die[ds]?|dead|split)\b/i.test(prompt);
}
function readsChainStatusOnly(toolName, toolInput) {
  if (['Read', 'Glob', 'Grep'].includes(toolName)) return true;
  const cmd = toolInput && typeof toolInput.command === 'string' ? toolInput.command : '';
  return /autosplit(?:\.js)?["']?\s+status\b/i.test(cmd) && !/autosplit(?:\.js)?["']?\s+(?:stop|retry)\b/i.test(cmd) && !/autosplit[\\/]+chains\b/i.test(cmd);
}
// A session whose folder is autosplit itself (this checkout, or a "<folder>-wt-*" worktree beside it) is working on
// autosplit, and must read chain records to measure it. It may read; stop, retry and writes stay refused.
function worksOnAutosplit(cwd) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const rel = path.relative(path.dirname(__dirname), path.resolve(cwd));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const top = rel.split(/[\\/]/)[0].toLowerCase(); const own = path.basename(__dirname).toLowerCase();
  return top === own || (top.startsWith(own + '-wt-') && top.length > own.length + 4);
}
function readsChainsOnly(toolName, toolInput) {
  if (/^(?:Read|Glob|Grep)$/.test(toolName)) return true;
  if (!['Bash', 'PowerShell'].includes(toolName)) return false;
  const cmd = toolInput && typeof toolInput.command === 'string' ? toolInput.command : '';
  return !/autosplit(?:\.js)?["']?\s+(?:stop|retry)\b/i.test(cmd);
}
// A chain whose sessions run through the Claude app's bridge (started by the model with
// create_session): the hook drives it, never the conductor.
function isBridge(c) { return !!(c && c.host && Object.prototype.hasOwnProperty.call(c.host, 'bridge')); }

// The arguments the model passes to create_session for session c.host.n of a bridge chain.
const BRIDGE_HANDOFF = `${path.join(P.handoffs, '<this session id>.json')} (the exact path is in the [autosplit] note on your first prompt)`;
const BRIDGE_TOOL_CREATE = 'mcp__claude-code-remote__create_session';
const BRIDGE_TOOL_ARCHIVE = 'mcp__claude-code-remote__archive_session';
function bridgeArgs(c, cfg) {
  const C = require('./conductor'); // lazy: conductor requires this file
  // No permission_mode: the child inherits the parent's mode. The hook's mode is not the one create_session checks (hook said
  // auto, server said default: 9 refusals on 2026-11-02), and inheriting can never ask for more than the parent holds.
  // extra_allowed_tools,  create_session drops an entry the parent
  // does not hold, and whether the server's needs_approval honours it is not yet proven (docs/DESIGN.md).
  const args = { title: C.sessionName(c, c.host.n, cfg), prompt: C.buildPrompt(c, c.host.n, cfg, BRIDGE_HANDOFF), extra_allowed_tools: [BRIDGE_TOOL_CREATE, BRIDGE_TOOL_ARCHIVE] };
  const m = chainModel(c, cfg);
  if (m) args.model = m;
  return args;
}
// create_session returned `id` for the waiting session c.host.n: the chain runs there now.
// local: the session that handed off and is now finished (its continuation may close it, hook.js).
function recordBridged(c, id, local) {
  c.host = { ...c.host, bridge: id };
  if (local) c.host.prev = { local, readyAt: Date.now(), asks: 0 };
  c.status = 'running';
  c.runs.push({ n: c.host.n, sid: id, sessionId: id, startedAt: Date.now(), bridge: true, local: c.host.local || null });
  saveChain(c);
}

// Minutes a bridge continuation has gone unclaimed, once past the limit; otherwise null. Only its first
// prompt reaches the local machine (the hook cannot ask for its status), so this says "not started or gone", never which.
function unstartedMinutes(c, cfg) {
  if (!isBridge(c) || c.status !== 'running' || !c.host.bridge || c.host.local || cfg.unstartedAfterMinutes == null) return null;
  const run = c.runs[c.runs.length - 1];
  const min = run && run.startedAt ? (Date.now() - run.startedAt) / 60e3 : 0;
  return min >= cfg.unstartedAfterMinutes ? Math.round(min) : null;
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function normDir(d, platform = process.platform) {
  const p = path.resolve(d).replace(/[\\/]+$/, '');
  return platform === 'linux' ? p : p.toLowerCase(); // Linux file systems are case-sensitive
}

// A background task's notification reaches UserPromptSubmit as a prompt that opens with <task-notification>. It is not the
// owner typing. Measured 2026-11-09 : 4 of its 5 recorded "prompts" were the notifications of its
// own gate and deploy jobs; the run was marked taken over at the first one, and a notification after a handoff read as
// "still talking", so the next session waited.
// When a session last did something: the time of its last user or assistant line (a prompt, a tool result, an answer), never
// before `floor`. Not the file's time. Measured 2026-11-10 over 606 transcripts of 7 days: 129 had a
// file time more than 2 min after their last such line (p90 29 min, the longest 3 days), moved by lines that carry no
// timestamp (cost-state, bridge-session, session-owner, mode, last-prompt); a close grace that counted the file time never
// ran out. Only when the last 1 MB holds no timed user or assistant line does the file time decide (the old, cautious rule).
function lastActivityAt(transcript, floor = 0) {
  try {
    const fd = fs.openSync(transcript, 'r');
    let lines; let mtime;
    try {
      const s = fs.fstatSync(fd);
      mtime = s.mtimeMs;
      const len = Math.min(s.size, 1 << 20);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, s.size - len);
      lines = buf.toString('utf8').split('\n');
    } finally { fs.closeSync(fd); }
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      let j; try { j = JSON.parse(lines[i]); } catch { continue; }
      if (j.type !== 'user' && j.type !== 'assistant') continue;
      const at = Date.parse(j.timestamp);
      if (!Number.isNaN(at)) return Math.max(floor, at);
    }
    return Math.max(floor, mtime);
  } catch { return floor; }
}

function isNotification(prompt) { return typeof prompt === 'string' && /^\s*<task-notification>/.test(prompt); }

// The claude process this command runs under (the session's own), found by walking up the parents: `autosplit.js done`
// runs from the session's shell tool, so its ancestors are a shell, then claude. null when none is found.
function claudePid(fromPid = process.pid) {
  const { execFileSync } = require('child_process');
  const parents = new Map();
  try {
    if (process.platform === 'win32') {
      const ps = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }';
      const txt = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: askMs(), windowsHide: true });
      for (const l of txt.split(/\r?\n/)) { const m = /^(\d+) (\d+) (.*)$/.exec(l.trim()); if (m) parents.set(Number(m[1]), { ppid: Number(m[2]), name: m[3] }); }
    } else {
      const txt = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: askMs() });
      for (const l of txt.split('\n')) { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l); if (m) parents.set(Number(m[1]), { ppid: Number(m[2]), name: path.basename(m[3].trim()) }); }
    }
  } catch { return null; }
  let pid = fromPid;
  for (let i = 0; i < 12 && parents.has(pid); i++) {
    const p = parents.get(pid);
    if (pid !== fromPid && /^claude(\.exe)?$/i.test(p.name)) return pid;
    pid = p.ppid;
  }
  return null;
}

// The session ran `autosplit.js done` after the last thing the owner typed: it is finished and may close at once.
function declaredDone(st) {
  const lastPrompt = Math.max(0, ...(st.prompts || []));
  return !!st.doneAt && st.doneAt >= lastPrompt;
}

// A session of chain c other than ownSid has taken its first prompt: the continuation really runs (closer.js, wait-started).
function continuationStarted(c, ownSid) {
  return !!c && (c.runs || []).some((r) => r.sid !== ownSid && (loadState(r.sid).prompts || []).some((t) => t >= (r.startedAt || 0)));
}

module.exports = {
  continuationStarted, looksLikeHandover, isNotification, lastActivityAt, declaredDone, claudePid,
  P, DEFAULTS, PROFILES, renderRule, isPlugin, installerHookWired, config, configFor, modelProblems, chainModel, needsMigrate, isDisabled, ensureDirs, writeJson, readJson, log,
  lastUsage, firstUsage, subagentTranscript, handoffPath, jobCommandName, SCHEMA_TEXT, OWNER, blockedOf, validateHandoff, readHandoff, namedJobs, jobPending, jobState, askMs, looked, proseWait, declaredWait, readyOrder, waitsNow,
  loadState, saveState, loadChain, saveChain, saveChainPatient, listChains, newChainId, childPermissionMode, bypassHeld, firstPrompt, appContinuations, sessionConfigDir, configDirOfTranscript, OWN_CHAIN_RULE, touchesOtherChains, ownerNamesChains, ownerAsksAboutSessions, readsChainStatusOnly, worksOnAutosplit, readsChainsOnly, isBridge, bridgeArgs, recordBridged, unstartedMinutes, isAlive, normDir,
};
