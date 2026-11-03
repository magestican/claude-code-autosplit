// autosplit shared code: config, paths, transcript reading, handoff schema, chains, state.
// CommonJS on purpose: hook.js runs on every tool call of every session and must start fast.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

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
  maxConcurrent: 2,
  quietSeconds: 120,
  limitRetryMinutes: 30,
  maxLimitRetries: 48,
  memoryNeedGB: 3,
  idleExitMinutes: 10,
  maxRunMinutes: 240, // then the run is ended and resumed (a hung session must not hold its folder)
  launchMode: 'visible', // 'visible': own console window + Remote Control (app/phone); 'headless' (claude -p) only in tests (AUTOSPLIT_ALLOW_HEADLESS)
  closeGraceSeconds: 60, // visible: window closes this long after the handoff, if nothing happens
  startTimeoutSeconds: 120, // visible: no prompt by then (a startup dialog) -> closed, one visible retry, then the chain fails
  takeoverCloseMinutes: 30, // visible, after the owner typed into it: much longer, and never killed at maxRunMinutes
  taskName: 'Claude Autosplit Conductor',
  ownerName: 'the user', // named in the notes and prompts (e.g. a first name)
  remoteControl: false, // true: continuations run with --remote-control (listed in the Claude app / phone)
  approveContinuation: false, // true: the hook approves autosplit's own create_session call, exact arguments only
  // Where a continuation opens when no `autosplit run` wrapper owns the session (README "Terminals"):
  // 'auto' = the terminal the session was started in (detected by the hook), else the OS default.
  // Or one of: console (Windows cmd window), wt (Windows Terminal tab), terminal-app, iterm, tmux,
  // gnome-terminal, konsole, kitty, wezterm, alacritty, xterm.
  terminal: 'auto',
  terminalCommand: null, // custom: argv array with {node} {launcher} {spec} {title} {cwd}, e.g. ["wt","-w","0","nt","{node}","{launcher}","{spec}"]
  wrapGraceSeconds: 8, // `autosplit run`: after the handoff, this long quiet before the next session starts in the same terminal
  closePreviousAfterSeconds: 60, // app sessions: the continuation archives its finished parent this long after the parent's Stop (time to type into it instead); null = off
  memoryCheckScript: null, // optional: a PowerShell script run with -NeedGB <memoryNeedGB> before each launch; exit 1 delays the launch
};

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
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      // Windows: rename over a file another process has open fails with EPERM/EBUSY for a moment.
      if (i >= 20) { try { fs.unlinkSync(tmp); } catch {} throw e; }
      const until = Date.now() + 25; while (Date.now() < until) {}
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

function parseUsageLine(line) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let j; try { j = JSON.parse(line); } catch { return null; }
  if (j.type !== 'assistant' || j.isSidechain || !j.message || !j.message.usage) return null;
  if (j.message.model === '<synthetic>') return null;
  return { ctx: usageCtx(j.message.usage), model: j.message.model || null, t: Date.parse(j.timestamp) || 0 };
}

// Newest assistant usage in the transcript; reads only the tail.
function lastUsage(file) {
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
        const u = parseUsageLine(lines[i]);
        if (u) return u;
      }
      if (len === size) break;
    }
  } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return null;
}

// Oldest assistant usage: the context the session started with.
function firstUsage(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const len = Math.min(4 * 1024 * 1024, fs.fstatSync(fd).size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    for (const line of buf.toString('utf8').split('\n')) {
      const u = parseUsageLine(line);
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
const SCHEMA_TEXT = `{"status":"continue|done|blocked","goal":"${OWNER}'s request in their own words","cwd":"absolute project folder for the next session","summary":"what this session did, with commit ids","next":[{"title":"short","prompt":"self-contained instructions: files to read, first test, decisions already made (quote ${OWNER})","done_when":"checkable condition"}],"blocked_on_user":["only things that truly need ${OWNER}"]}`;
const blockedOf = (h) => [...(h.blocked_on_user || [])];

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
  if (Array.isArray(h.next)) h.next.forEach((n, i) => {
    if (!n || typeof n.title !== 'string' || !n.title.trim()) e.push(`next[${i}].title missing`);
    if (!n || typeof n.prompt !== 'string' || n.prompt.trim().length < 20) e.push(`next[${i}].prompt must be self-contained instructions (>= 20 chars)`);
  });
  if (h.blocked_on_user !== undefined && !Array.isArray(h.blocked_on_user)) e.push('blocked_on_user must be an array');
  if (JSON.stringify(h).length > 60000) e.push('handoff is over 60 KB: put detail in docs/BACKLOG.md and reference it');
  return e;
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
function childPermissionMode(mode) {
  if (!mode || mode === 'default') return 'manual';
  if (['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk'].includes(mode)) return mode;
  return null; // plan or unknown: never continue automatically
}

// A chain whose sessions run through the Claude app's bridge (started by the model with
// create_session): the hook drives it, never the conductor.
function isBridge(c) { return !!(c && c.host && Object.prototype.hasOwnProperty.call(c.host, 'bridge')); }

// The arguments the model passes to create_session for session c.host.n of a bridge chain.
const BRIDGE_HANDOFF = `${path.join(P.handoffs, '<this session id>.json')} (the exact path is in the [autosplit] note on your first prompt)`;
function bridgeArgs(c, cfg) {
  const C = require('./conductor'); // lazy: conductor requires this file
  // No permission_mode: the child inherits the parent's mode. The hook's mode is not the one create_session checks (hook said
  // auto, server said default: 9 refusals on 2026-11-02), and inheriting can never ask for more than the parent holds.
  const args = { title: C.sessionName(c, c.host.n, cfg), prompt: C.buildPrompt(c, c.host.n, cfg, BRIDGE_HANDOFF) };
  if (c.model) args.model = c.model;
  return args;
}
// create_session returned `id` for the waiting session c.host.n: the chain runs there now.
// local: the session that handed off and is now finished (its continuation may close it, hook.js).
function recordBridged(c, id, local) {
  c.host = { ...c.host, bridge: id };
  if (local) c.host.prev = { local, readyAt: Date.now(), asks: 0 };
  c.status = 'running';
  c.runs.push({ n: c.host.n, sessionId: id, startedAt: Date.now(), bridge: true, local: c.host.local || null });
  saveChain(c);
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function normDir(d) { return path.resolve(d).replace(/[\\/]+$/, '').toLowerCase(); }

module.exports = {
  P, DEFAULTS, config, isDisabled, ensureDirs, writeJson, readJson, log,
  lastUsage, firstUsage, subagentTranscript, handoffPath, SCHEMA_TEXT, OWNER, blockedOf, validateHandoff, readHandoff,
  loadState, saveState, loadChain, saveChain, listChains, newChainId, childPermissionMode, isBridge, bridgeArgs, recordBridged, isAlive, normDir,
};
