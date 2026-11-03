// autosplit control. Usage: node autosplit.js <command>
//   status            chains, their state and the session ids (claude --resume <id> to look inside)
//   pause | resume    pause: running sessions finish and hand off normally, nothing new starts
//   stop <chainId>    end one chain after its current session
//   retry <chainId>   start a blocked/failed/stopped chain again (e.g. after trusting its folder);
//                     from an app session: prints create_session arguments, then `bridged <chainId> <session_id>`
//   disable | enable  turn every autosplit hook into a no-op (kill switch) / back on
//   conductor         run the conductor in the foreground (normally the scheduled task does it)
//   show <chainId>    the chain file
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
  case 'run': require('./wrap').main(process.argv.slice(3)); break;
  case 'status': {
    const lock = L.readJson(L.P.lock);
    const cfg = L.config();
    console.log(`autosplit ${L.isDisabled(cfg) ? 'DISABLED' : 'enabled'}${fs.existsSync(L.P.pause) ? ', PAUSED' : ''}; conductor ${lock && L.isAlive(lock.pid) ? 'running pid ' + lock.pid : 'not running'}; soft ${cfg.softTokens / 1000}K hard ${cfg.hardTokens / 1000}K`);
    const chains = L.listChains();
    if (!chains.length) console.log('no chains yet');
    for (const c of chains.slice(-20)) {
      const last = c.runs[c.runs.length - 1];
      console.log(`${c.id}  ${c.status}${c.reason ? ' (' + c.reason + ')' : ''}  runs ${c.runs.length}  ${c.cwd}`);
      console.log(`   goal: ${String(c.goal).slice(0, 140)}`);
      if (c.queue && c.queue[0] && !['done', 'failed', 'stuck', 'capped', 'stopped', 'blocked'].includes(c.status)) console.log(`   next: ${c.queue[0].title}`);
      if (last) console.log(`   last session: ${last.sid} (${last.outcome || 'running'})`);
      if ((c.blocked || []).length) console.log(`   needs ${L.OWNER}: ${c.blocked.join(' | ')}`);
    }
    break;
  }
  case 'pause': fs.writeFileSync(L.P.pause, new Date().toISOString()); console.log('paused: running sessions finish, nothing new starts'); break;
  case 'resume': try { fs.unlinkSync(L.P.pause); } catch {} console.log('resumed'); break;
  case 'disable': fs.writeFileSync(L.P.disabled, new Date().toISOString()); console.log('disabled: hooks are no-ops'); break;
  case 'enable': try { fs.unlinkSync(L.P.disabled); } catch {} console.log('enabled'); break;
  case 'stop': {
    const c = L.loadChain(arg);
    if (!c) { console.log('no such chain'); process.exit(1); }
    if (c.status === 'running') { c.stopRequested = true; L.saveChain(c); console.log('will stop after the current session'); }
    else { c.status = 'stopped'; c.reason = 'stopped by autosplit.js stop'; L.saveChain(c); console.log('stopped'); }
    break;
  }
  case 'retry': {
    // A blocked/failed/stopped chain with work left starts again (e.g. after trusting its folder).
    const c = L.loadChain(arg);
    if (!c) { console.log('no such chain'); process.exit(1); }
    if (c.status === 'running' || c.status === 'queued') { console.log(`already ${c.status}`); break; }
    if (!c.queue || !c.queue.length) { console.log('nothing left to do in this chain'); process.exit(1); }
    Object.assign(c, { status: 'queued', reason: null, endedAt: null, noStarts: 0, stopRequested: false, errorRetries: 0, fallbacks: 0, stuck: 0, quietSince: null });
    c.blocked = (c.blocked || []).filter((b) => !/^Trust /.test(b));
    const sid = process.env.CLAUDE_CODE_SESSION_ID;
    if (process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' && sid) {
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
  case 'show': console.log(JSON.stringify(L.loadChain(arg), null, 1)); break;
  case 'conductor': require('child_process').spawnSync(process.execPath, [require('path').join(__dirname, 'conductor.js')], { stdio: 'inherit' }); break;
  default: console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(0, 10).join('\n'));
}
