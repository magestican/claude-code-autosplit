// autosplit control. Usage: node autosplit.js <command>
//   status            chains, their state and the session ids (claude --resume <id> to look inside)
//   pause | resume    pause: running sessions finish and hand off normally, nothing new starts
//   stop <chainId>    end one chain after its current session
//   retry <chainId>   start a blocked/failed/stopped chain again (e.g. after trusting its folder);
//                     from an app session: prints create_session arguments, then `bridged <chainId> <session_id>`
//   disable | enable  turn every autosplit hook into a no-op (kill switch) / back on
//   conductor         run the conductor in the foreground (normally the scheduled task does it)
//   show <chainId>    the chain file
//   done [handoff]    a session says it is finished: checks its handoff; the next session starts as soon as its turn ends
//   notes on | off    the optional note-taker (notes.js)
//   run [claude args] claude in this terminal; at the limit it continues in a fresh session HERE
'use strict';
const fs = require('fs');

// `run --spec <file>`: a terminal opened by the conductor may not pass our environment on (macOS
// Terminal, iTerm, tmux), so it comes in a file - applied before lib reads AUTOSPLIT_HOME.
if (process.argv[2] === 'run') {
  const i = process.argv.indexOf('--spec');
  if (i > 0) { try { Object.assign(process.env, JSON.parse(fs.readFileSync(process.argv[i + 1], 'utf8')).env || {}); } catch {} }
}
const L = require('./lib');

const [cmd, arg] = process.argv.slice(2);
L.ensureDirs();
switch (cmd) {
  case 'run': require('./wrap').main(process.argv.slice(3)).catch((e) => { L.log('wrap', `died: ${e.stack || e}`); process.exit(1); }); break; // a wrapper in a closed terminal leaves no other trace
  case 'status': {
    const lock = L.readJson(L.P.lock);
    const cfg = L.config();
    console.log(`autosplit ${L.isDisabled(cfg) ? 'DISABLED' : 'enabled'}${fs.existsSync(L.P.pause) ? ', PAUSED' : ''}; conductor ${lock && L.isAlive(lock.pid) ? 'running pid ' + lock.pid : 'not running'}; soft ${cfg.softTokens / 1000}K hard ${cfg.hardTokens / 1000}K`);
    const problems = L.modelProblems(cfg);
    for (const n of Object.keys(cfg.models || {})) {
      if (problems.some((p) => p.startsWith(`${n}: `))) continue;
      const c = L.configFor(n, cfg);
      console.log(`   ${n}: soft ${c.softTokens / 1000}K hard ${c.hardTokens / 1000}K${c.migrate || !cfg.migrate ? '' : ', not moved to ' + cfg.model}`);
    }
    for (const p of problems) console.log(`   ${p}`);
    const chains = L.listChains();
    if (!chains.length) console.log('no chains yet');
    const live = (c) => c.status === 'running' || c.status === 'queued';
    for (const c of chains.filter((c, i) => live(c) || i >= chains.length - 20)) { // a live chain is never hidden by newer ones
      const last = c.runs[c.runs.length - 1];
      const unstarted = L.unstartedMinutes(c, cfg);
      console.log(`${c.id}  ${c.status}${unstarted == null ? '' : `, NOT STARTED for ${unstarted} min`}${c.reason ? ' (' + String(c.reason).replace(/\s*\n\s*/g, ' ') + ')' : ''}  runs ${c.runs.length}  ${c.cwd}`);
      console.log(`   goal: ${String(c.goal).slice(0, 140)}`);
      if (c.queue && c.queue[0] && !['done', 'failed', 'stuck', 'capped', 'stopped', 'blocked'].includes(c.status)) console.log(`   next: ${c.queue[0].title}`);
      if (c.status === 'queued' && c.waitFor && c.waitFor.job) console.log(`   waits for the queued job "${c.waitFor.job}" to end`);
      if (c.status === 'queued' && c.notBefore && Date.now() < c.notBefore) console.log(`   not before ${new Date(c.notBefore).toLocaleString()}${c.notBeforeWhy ? ': ' + c.notBeforeWhy : ''}`);
      if (last) console.log(`   last session: ${last.sid || last.sessionId} (${last.outcome || 'running'})`);
      if ((c.blocked || []).length) console.log(`   needs ${L.OWNER}: ${c.blocked.join(' | ')}`);
    }
    break;
  }
  case 'migrate': { // move every running session to one model: migrate <model id> | migrate off
    let c = {};
    try { c = JSON.parse(fs.readFileSync(L.P.config, 'utf8').replace(/^\uFEFF/, '')); } catch {}
    if (!arg) { console.log('usage: migrate <model id> | migrate off'); process.exit(2); }
    if (arg === 'off') { c.migrate = false; console.log('migrate off: sessions hand over by size only; continuations still start on ' + (c.model || 'the old session model')); }
    else { c.model = arg; c.migrate = true; console.log('every continuation starts on ' + arg + '; every session on another model hands over at its next tool call'); }
    fs.writeFileSync(L.P.config, JSON.stringify(c, null, 4));
    break;
  }
  case 'notes': {
    if (!['on', 'off'].includes(arg)) { console.log('usage: notes on | notes off'); process.exit(2); }
    const c = L.readJson(L.P.config);
    if (!c && fs.existsSync(L.P.config)) { console.log(`${L.P.config} is not valid JSON; nothing was changed`); process.exit(1); }
    const { notesAsked, ...rest } = c || { enabled: true };
    L.writeJson(L.P.config, { ...rest, notes: arg === 'on' });
    console.log(`note-taker ${arg}. An answer given in /plugin configure stands over this one.`);
    break;
  }
  case 'pause': fs.writeFileSync(L.P.pause, new Date().toISOString()); console.log('paused: running sessions finish, nothing new starts'); break;
  case 'resume': try { fs.unlinkSync(L.P.pause); } catch {} console.log('resumed'); break;
  case 'disable': fs.writeFileSync(L.P.disabled, new Date().toISOString()); console.log('disabled: hooks are no-ops'); break;
  case 'enable': try { fs.unlinkSync(L.P.disabled); } catch {} console.log('enabled'); break;
  case 'stop': {
    const c = L.loadChain(arg);
    if (!c) { console.log('no such chain'); process.exit(1); }
    const lastRun = c.runs[c.runs.length - 1];
    if (c.status === 'running' && L.isBridge(c) && c.host.bridge && !c.host.local) {
      // An app continuation whose first prompt never reached the local machine: there is no session whose end to wait for
      // (measured 2026-11-03: one sat PENDING 5.5 h, one was archived and never claimed its chain). Stopping it now is the
      // only way out, because retry refuses a running chain. A session that starts late finds no chain to claim.
      const sess = c.host.bridge;
      if (lastRun && !lastRun.endedAt) { lastRun.endedAt = Date.now(); lastRun.outcome = 'unstarted'; }
      c.status = 'stopped'; c.reason = `stopped by autosplit.js stop: app session ${sess} never started`; c.endedAt = Date.now();
      L.saveChain(c);
      console.log(`stopped: app session ${sess} never started here. If it still appears in the Claude app, archive it; to run the work: node "${__filename}" retry ${c.id}`);
    }
    else if (c.status === 'running') { c.stopRequested = true; L.saveChain(c); console.log('will stop after the current session'); }
    else { c.status = 'stopped'; c.reason = 'stopped by autosplit.js stop'; L.saveChain(c); console.log('stopped'); }
    break;
  }
  case 'release': {
    // Gives a waiting chain's terminal back without ending the chain: the wrapper sees it no longer hosts the chain and
    // exits, so its window closes; the conductor waits with no window and opens one when the wait ends.
    const c = L.loadChain(arg);
    if (!c) { console.log('no such chain'); process.exit(1); }
    if (c.status !== 'queued') { console.log(c.status === 'running' ? 'refused: a session runs in it' : `nothing to release: chain is ${c.status}`); process.exit(1); }
    const pid = c.host && c.host.pid;
    c.host = null; c.releasedAt = Date.now();
    L.saveChain(c);
    L.log('conductor', `chain ${c.id}: released from its terminal${pid ? ` (wrapper pid ${pid})` : ''}; it waits with no window`);
    console.log(`released: chain ${c.id} stays queued${c.notBefore > Date.now() ? ` until ${new Date(c.notBefore).toLocaleString()}` : ''}; a new terminal opens when it can start`);
    break;
  }
  case 'wait-started': {
    // Run in the background by a phone session that handed off (hook.js pointerText): exits when a session of the chain has
    // taken its first prompt, so the old chat wakes and archives itself. Seen in the app: the chat said "This chat closes by itself" and sat there idle; closer.js had killed its
    // process on the PC, which the app never hears about. Only archive_session closes it in the app.
    if (!L.loadChain(arg)) { console.log(`NOT STARTED: chain ${arg} not found`); process.exit(3); }
    const own = process.env.CLAUDE_CODE_SESSION_ID || '';
    const until = Date.now() + Number(process.env.AUTOSPLIT_WAIT_STARTED_MS || 110 * 60e3);
    const ENDED = ['done', 'blocked', 'failed', 'stuck', 'capped', 'stopped'];
    const tick = () => {
      const c = L.loadChain(arg);
      if (L.continuationStarted(c, own)) { console.log(`STARTED: chain ${c.id} runs "${c.queue[0] ? c.queue[0].title : 'its next task'}"`); process.exit(0); }
      if (ENDED.includes(c.status)) { console.log(`NOT STARTED: chain ${c.id} ${c.status}${c.reason ? `: ${c.reason}` : ''}. To run it: node "${__filename}" retry ${c.id}`); process.exit(3); }
      if (Date.now() > until) { console.log(`STILL WAITING: chain ${c.id} is ${c.status}${c.notBeforeWhy ? ` (${c.notBeforeWhy})` : ''}`); process.exit(75); }
      setTimeout(tick, Number(process.env.AUTOSPLIT_TICK_MS || 5000));
    };
    tick();
    break;
  }
  case 'retry': {
    // A blocked/failed/stopped chain with work left starts again (e.g. after trusting its folder).
    const c = L.loadChain(arg);
    if (!c) { console.log('no such chain'); process.exit(1); }
    if (c.status === 'running' || c.status === 'queued') { console.log(`already ${c.status}`); break; }
    if (!c.queue || !c.queue.length) { console.log('nothing left to do in this chain'); process.exit(1); }
    Object.assign(c, { status: 'queued', reason: null, endedAt: null, noStarts: 0, hostStarts: 0, loginRetries: 0, waitLogin: null, lostReopens: 0, stopRequested: false, errorRetries: 0, fallbacks: 0, stuck: 0, quietSince: null, notBefore: null, notBeforeWhy: null, waitFor: null });
    c.blocked = (c.blocked || []).filter((b) => !/^Trust /.test(b));
    if (!Object.hasOwn(c, 'configDir')) c.configDir = L.configDirOfTranscript(c.originTranscript); // queued before chains recorded their account
    const sid = process.env.CLAUDE_CODE_SESSION_ID;
    if (process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' && sid && L.appContinuations(L.config()) && !L.bypassHeld(c.permissionMode, L.config())) {
      // From an app session: no window (no trust dialog); this session starts the next one itself.
      c.host = { bridge: null, n: c.runs.length + 1, from: sid, asked: Date.now() };
      L.saveChain(c);
      // Its Stop hook asks for the id if forgotten. Not chainId: this session did not hand ITS work over.
      const st = L.loadState(sid); st.retryChainId = c.id; L.saveState(sid, st);
      console.log(`Call mcp__claude-code-remote__create_session with exactly these arguments, then run: node "${__filename}" bridged ${c.id} <the session_... id it returned>`);
      console.log(`<create_session arguments>\n${JSON.stringify(L.bridgeArgs(c, L.config()))}\n</create_session arguments>`);
      break;
    }
    c.host = null;
    L.saveChain(c);
    const lock = L.readJson(L.P.lock);
    if (!(lock && L.isAlive(lock.pid)) && !process.env.AUTOSPLIT_NO_CONDUCTOR) require('child_process').spawn(process.execPath, [require('path').join(__dirname, 'conductor.js')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    console.log(`queued ${c.id}: "${c.queue[0].title}" in ${c.cwd}`);
    break;
  }
  case 'bridged': {
    // The app session create_session returned for a chain waiting on one (after retry from an app session).
    const c = L.loadChain(arg); const id = String(process.argv[4] || '');
    if (!L.isBridge(c) || c.host.bridge !== null || c.status !== 'queued') { console.log('no chain waiting for an app session under that id'); process.exit(1); }
    if (!/^session_\w+$/.test(id)) { console.log('the id must be the session_... id create_session returned'); process.exit(1); }
    L.recordBridged(c, id);
    console.log(`${c.id} continues in app session ${id}: "${c.queue[0].title}"`);
    break;
  }
  case 'done': {
    // The session says it is finished instead of waiting for the auto splitter to notice.
    // Checks its handoff now; at the end of this turn the Stop hook accepts it
    // without waiting on background tasks, and the wrapper / conductor closes the session and starts the next one at once.
    const sid = arg ? require('path').basename(arg).replace(/\.json$/i, '') : process.env.CLAUDE_CODE_SESSION_ID;
    if (!sid) { console.log('usage: node autosplit.js done [<handoff file>] (inside a Claude Code session the session id is read from CLAUDE_CODE_SESSION_ID)'); process.exit(2); }
    const r = L.readHandoff(sid);
    const st = L.loadState(sid);
    let errors = !r ? [`the handoff file ${L.handoffPath(sid)} does not exist yet`] : r.errors;
    if (r && !errors.length && st.handedOffAt && r.mtime <= st.handedOffAt) errors = ['the handoff file is from an earlier handoff; write it again for the work since then'];
    if (errors.length) { console.log(`[autosplit] NOT done: ${errors.join('; ')}. Fix ${L.handoffPath(sid)} and run done again.`); process.exit(1); }
    // next[0] names a queued job that is queued or running, and declares no wait: asked once, while the session can
    // still answer (DESIGN.md item 6). A second `done` is the answer "it can start now".
    const job = st.waitAsked ? '' : L.proseWait((r.h.next || [])[0], L.config());
    if (job) {
      st.waitAsked = Date.now(); L.saveState(sid, st);
      console.log(`[autosplit] NOT done yet, one question: next[0] names the queued job "${job}", which is queued or running now, and declares no wait. If next[0] can only start when that job has ended, add "wait_for":{"job":"${job}"} to next[0] in ${L.handoffPath(sid)}: the next session then starts by itself when the job ends, instead of a session that only waits. If it can start now, change nothing. Then run done again.`);
      process.exit(1);
    }
    st.doneAt = Date.now();
    // Only the session that runs it: closer.js may end this pid once the continuation started (never a name or filter).
    st.claudePid = process.env.AUTOSPLIT_TEST_CLAUDE_PID ? Number(process.env.AUTOSPLIT_TEST_CLAUDE_PID) : L.claudePid();
    L.saveState(sid, st);
    L.log('hook', `done: ${sid} declared itself finished (handoff status ${r.h.status}, ${(r.h.next || []).length} next)`);
    const startsWhen = (n) => {
      const waits = [n.not_before && Date.parse(n.not_before) > Date.now() ? n.not_before : '', n.wait_for ? `job "${n.wait_for.job}" ends` : ''].filter(Boolean);
      return waits.length ? `after ${waits.join(' and ')}` : 'at once';
    };
    console.log(`[autosplit] Done recorded (status ${r.h.status}). Write your last message and end your turn now: this session then closes and ${r.h.status === 'continue' || (r.h.next || []).length ? `"${r.h.next[0].title}" starts in a fresh session ${startsWhen(r.h.next[0])}` : 'the chain ends'}. Typing into this session before it closes keeps it open.`);
    break;
  }
  case 'show': console.log(JSON.stringify(L.loadChain(arg), null, 1)); break;
  case 'conductor': require('child_process').spawnSync(process.execPath, [require('path').join(__dirname, 'conductor.js')], { stdio: 'inherit' }); break;
  default: console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(0, 11).join('\n'));
}
