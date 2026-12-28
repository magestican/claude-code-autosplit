// autosplit wrapper: Claude in THIS terminal, continued in this terminal.
//   autosplit run [claude args]        your session; when it hands off (the hooks ask it to at the
//                                       configured size), it is closed and the work continues in a
//                                       fresh session right here, until the goal is done or blocked.
//   autosplit run --chain <id> ...      run an existing chain here (the conductor opens a terminal
//                                       with this when a session was started without the wrapper).
// The wrapper never reads your keyboard: claude owns the terminal while it runs. Ctrl+C goes to
// claude; the wrapper ignores it. Closing a session yourself (/exit) ends the wrapper there.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const L = require('./lib');
const C = require('./conductor');
const T = require('./terminals');

const TICK = Number(process.env.AUTOSPLIT_TICK_MS || 1000);
const DONE = ['done', 'blocked', 'failed', 'stuck', 'capped', 'stopped'];
const say = (m) => { try { fs.writeSync(2, `\n[autosplit] ${m}\n`); } catch {} }; // sync: survives process.exit
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// After claude was ended from outside, the terminal may still be in its alternate screen / raw mode.
function resetTerminal() {
  if (!process.stdout.isTTY) return;
  process.stdout.write('\x1b[?1049l\x1b[?25h\x1b[?2004l\x1b[?1004l\x1b[?1000l\x1b[?1002l\x1b[?1006l\x1b[<u\x1b[0m\r\n');
  try { if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.setRawMode(false); process.stdin.pause(); } } catch {}
  if (process.platform !== 'win32') spawnSync('stty', ['sane'], { stdio: 'inherit' });
}
function waitExit(child) { return new Promise((r) => { if (child.exitCode !== null || child.signalCode) r(child.exitCode); else child.once('exit', (code) => r(code)); }); }

// A wrapper lives as long as its chain: days and 60+ sessions. After an update it kept the old code, so a fixed bug went on
// happening for as long as the chain ran. So between sessions, a wrapper whose code changed starts a fresh wrapper for its chain in this same
// terminal and waits for it (the terminal's own process must stay, or the window closes). AUTOSPLIT_CODE_FILES
// (path-delimited) points tests at a copy.
const path = require('path');
const CODE_FILES = process.env.AUTOSPLIT_CODE_FILES ? process.env.AUTOSPLIT_CODE_FILES.split(path.delimiter)
  : ['wrap.js', 'conductor.js', 'lib.js', 'terminals.js', 'autosplit.js'].map((f) => path.join(__dirname, f));
function codeStamp() { return CODE_FILES.map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }).join(','); }
const BOOT_STAMP = codeStamp();
async function handOverIfChanged(c) {
  if (codeStamp() === BOOT_STAMP) return false;
  const child = spawn(process.execPath, [path.join(__dirname, 'autosplit.js'), 'run', '--chain', c.id, '--wrap', c.host.wrap],
    { stdio: 'inherit', env: { ...process.env, AUTOSPLIT_RELOADED_FROM: String(process.pid) } });
  L.log('wrap', `code changed: a fresh wrapper takes chain ${c.id} (pid ${child.pid}); this one waits for it`);
  child.on('error', (e) => L.log('wrap', `could not start a fresh wrapper for ${c.id}: ${e.message}`));
  const code = await waitExit(child);
  process.exit(code || 0);
}

function hosted(wrap) { return L.listChains().find((c) => c.host && c.host.wrap === wrap && c.status === 'queued'); }

// Phase 1: the owner's own session, with the hooks told (AUTOSPLIT_WRAP) that a wrapper waits.
async function runUser(userArgs) {
  const wrap = crypto.randomBytes(6).toString('hex');
  const args = [...userArgs];
  if (!args.some((a) => ['--resume', '-r', '--continue', '-c', '--session-id', '-p', '--print'].includes(a))) args.unshift('--session-id', crypto.randomUUID());
  const claude = C.claudeCommand();
  if (!claude) { say(C.NO_CLAUDE); process.exit(1); }
  const [cmd, pre] = claude;
  const env = { ...C.stripSessionEnv({ ...process.env }), AUTOSPLIT_WRAP: wrap, AUTOSPLIT_WRAP_PID: String(process.pid) };
  const child = spawn(cmd, [...pre, ...args], { stdio: 'inherit', env });
  child.on('error', (e) => { say(`could not start claude (${cmd}): ${e.message}`); process.exit(1); });
  let exited = false;
  child.once('exit', () => { exited = true; });
  for (;;) {
    await sleep(TICK);
    const c = hosted(wrap);
    if (exited) {
      if (!c) process.exit(child.exitCode || 0);
      break; // closed right after handing off: carry on now
    }
    if (!c) continue;
    const cfg = L.config();
    const st = L.loadState(c.origin);
    if (!st.handedOffAt || (st.prompts || []).some((t) => t > st.handedOffAt)) continue; // still talking
    const last = L.lastActivityAt(st.transcript || c.originTranscript, st.handedOffAt); // the last real line, not the file time
    const grace = st.releasedAt && st.releasedAt >= st.handedOffAt ? cfg.releaseGraceSeconds : cfg.wrapGraceSeconds; // ran `autosplit.js done`
    if (Date.now() - last < grace * 1000) continue;
    C.killRun(child.pid);
    await waitExit(child);
    break;
  }
  resetTerminal();
  const c = hosted(wrap);
  say(`this session handed off. Continuing "${c.queue[0].title}" in a fresh session here (chain ${c.id}).`);
  return runChain(c.id, wrap);
}

// Phase 2: run a chain's sessions one after another in this terminal.
async function runChain(id, wrap) {
  let c = L.loadChain(id);
  if (!c) { say(`no chain ${id}`); process.exit(1); }
  const handedFrom = Number(process.env.AUTOSPLIT_RELOADED_FROM) || 0; // the wrapper before this one, still waiting for it
  if (c.host && c.host.pid && c.host.pid !== process.pid && c.host.pid !== handedFrom && L.isAlive(c.host.pid)) { say(`chain ${id} already runs in another terminal (pid ${c.host.pid})`); process.exit(1); }
  c.host = { wrap: wrap || crypto.randomBytes(6).toString('hex'), pid: process.pid, since: Date.now(), marksClose: true, terminal: (c.host && c.host.terminal) || T.detect() };
  if (c.status === 'running' && !c.runs.some((r) => !r.endedAt)) c.status = 'queued';
  L.saveChainPatient(c);
  let cur = null; // { child, run, exit }
  let waitingSaid = '';
  for (;;) {
    // A save that fails (Windows refuses a rename while something reads the file) must not end the terminal the chain lives in.
    try {
      c = L.loadChain(id);
      const cfg = L.config();
      if (!c) { L.log('wrap', `chain ${id} could not be read: exiting`); return process.exit(0); }
      if (DONE.includes(c.status)) {
        c.host = null; L.saveChain(c);
        const b = (c.blocked || []).length ? ` Needs ${L.OWNER}: ${c.blocked.join(' | ')}` : '';
        say(`chain ${c.id} ${c.status.toUpperCase()} after ${c.runs.length} session(s)${c.reason ? ' (' + c.reason + ')' : ''}. ${String(c.summary || '').slice(0, 300)}${b}`);
        return process.exit(0);
      }
      if (c.status === 'queued' && !cur && (!c.host || c.host.pid !== process.pid)) {
        // `autosplit.js release` took the chain from this terminal: the conductor waits for it with no window.
        say(`chain ${c.id} was released from this terminal; it stays queued and opens a new one when it can start.`);
        L.log('wrap', `chain ${c.id}: released, exiting`);
        return process.exit(0);
      }
      if (c.status === 'queued' && !cur) {
        if (await handOverIfChanged(c)) return;
        // The folder too, not only the chain's own wait (measured: a wrapper that started its next run without looking put
        // two sessions in one checkout, and kept a chain queued in that folder waiting until a tick fell between two runs).
        let why = L.isDisabled(cfg) ? 'autosplit is disabled' : fs.existsSync(L.P.pause) ? 'autosplit is paused' : C.waitHold(c, cfg) || '';
        if (!why) { const hold = C.folderHold(c, L.listChains(), cfg); C.noteHold(c, hold, 'wrap'); why = hold || ''; }
        if (why) { if (why !== waitingSaid) { say(`${why}; this terminal waits (Ctrl+C in a session does not stop the wrapper; close the window to stop).`); waitingSaid = why; } await sleep(TICK * 5); continue; }
        waitingSaid = '';
        const res = C.launch(c, cfg, true);
        if (res && res.child) {
          cur = { ...res, exit: undefined };
          res.child.once('exit', (code) => { cur && cur.child === res.child && (cur.exit = code); });
        }
        await sleep(TICK);
        continue;
      }
      if (c.status === 'running' && cur) {
        const r = c.runs.find((x) => x.n === cur.run.n);
        if (cur.exit !== undefined) {
          const selfExit = !r.closedAt && !r.killedAt;
          r.exitCode = cur.exit;
          // A resume that died before its prompt arrived is not the owner closing the window .
          const unprompted = selfExit && !!cur.exit && !(L.loadState(r.sid).prompts || []).some((t) => t >= r.startedAt);
          const deadResume = unprompted && r.resume;
          // Nor is a fresh start that died the same way (measured: exit 1 after 5 s, and the chain stood still).
          // It never started: finalize tries it again after a pause, at most maxNoStarts times.
          const deadStart = unprompted && !r.resume;
          if (deadStart) {
            r.noStart = true; r.diedAtStart = cur.exit;
            L.log('wrap', `run ${id}#${r.n}: claude ended with exit ${cur.exit} after ${Math.round((Date.now() - r.startedAt) / 1000)} s, before its prompt`);
          }
          if (deadResume) c.errorRetries = 0;
          resetTerminal();
          C.finalize(c, r, cfg);
          cur = null; // after the save: a failed one is done again on the next pass
          const after = L.loadChain(id);
          if (deadResume && after && after.status === 'queued') {
            C.startFresh(after, `claude --resume ended with exit ${r.exitCode} before its prompt`);
            L.saveChain(after);
          } else if (selfExit && !deadStart && after && after.status === 'queued') {
            C.finish(after, 'stopped', `the session was closed in the terminal; to continue: node "${require('path').join(__dirname, 'autosplit.js')}" retry ${id}`);
          } else if (after && after.status === 'queued') say(`session ${r.n} handed off; the next one starts here.`);
          continue;
        }
        C.watchVisible(c, r, cfg);
      } else if (c.status === 'running' && !cur) {
        // A run this wrapper did not start (should not happen): wait for it, then finalize.
        const r = c.runs[c.runs.length - 1];
        if (r && !r.endedAt && !L.isAlive(r.pid)) C.finalize(c, r, cfg);
      }
      await sleep(TICK);
    } catch (e) {
      L.log('wrap', `step failed, trying again: ${e.stack || e}`);
      await sleep(TICK);
    }
  }
}

// The owner closed this window (Windows sends CTRL_CLOSE, which node gives as SIGHUP; proved 2026-11-24 with
// probe/sighup-probe.ps1). Recorded on the chain, so the conductor stops it as the owner asked. A wrapper that dies any
// other way (its terminal app crashed, the process was ended) leaves no mark and is opened again (conductor resumeLost).
function windowClosed() {
  L.log('wrap', 'its window was closed (SIGHUP)');
  for (const c of L.listChains()) {
    if (!c.host || c.host.pid !== process.pid) continue;
    try { c.host.closedBy = 'window'; L.saveChain(c); L.log('wrap', `chain ${c.id}: recorded that its window was closed`); } catch (e) { L.log('wrap', `chain ${c.id}: could not record the close: ${e.message}`); }
  }
  process.exit(0);
}

async function main(argv) {
  process.on('SIGINT', () => {}); // Ctrl+C belongs to the claude session in this terminal
  process.on('SIGHUP', windowClosed);
  // 2026-11-24: a wrapper vanished 39 s into a run and left no line anywhere. An error outside the loop's try is logged
  // and the wrapper carries on: the chain lives in this terminal. Every exit says its code.
  process.on('uncaughtException', (e) => L.log('wrap', `uncaught, carrying on: ${e.stack || e}`));
  process.on('unhandledRejection', (e) => L.log('wrap', `unhandled rejection, carrying on: ${(e && e.stack) || e}`));
  process.on('exit', (code) => L.log('wrap', `exit ${code}`));
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  if (opt('--chain')) return runChain(opt('--chain'), opt('--wrap'));
  return runUser(argv[0] === '--' ? argv.slice(1) : argv);
}

module.exports = { main, resetTerminal, windowClosed };
