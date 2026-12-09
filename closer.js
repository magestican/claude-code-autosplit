// autosplit closer: ends a finished session's own claude process once its continuation has started.
//
// Measured in the Claude app: the session that started one chain (a
// plain session, not run through `autosplit run`) was still open an hour after its continuation started; nothing closed a
// session that no wrapper or conductor owns.
// Started detached by the Stop hook, only for such a session, only after it ran `autosplit.js done` and its handoff queued a
// chain. Closes it ONLY when a session of that chain has its first prompt (the continuation really runs); keeps it when the
// owner typed into it after `done`, when the chain ended without starting, or after maxWait. Never kills by name or filter:
// only the pid `done` recorded as this session's own claude process.
//   node closer.js <session id> <claude pid> <chain id>
'use strict';
const L = require('./lib');

const [sid, pidArg, chainId, graceArg] = process.argv.slice(2);
const pid = Number(pidArg);
// A phone session archives itself once its continuation started (autosplit.js wait-started): it gets graceMs for that
// before its process is ended, else the kill would beat the archive and leave the chat open in the app.
const graceMs = Number(graceArg || 0);
let seenAt = 0;
const TICK = Number(process.env.AUTOSPLIT_TICK_MS || 2000);
const maxWait = Date.now() + Number(process.env.AUTOSPLIT_CLOSER_MAX_MS || 20 * 60e3);
const ENDED = ['done', 'blocked', 'failed', 'stuck', 'capped', 'stopped'];

function started(c) { return L.continuationStarted(c, sid); }

function step() {
  const st = L.loadState(sid);
  if ((st.prompts || []).some((t) => t > (st.releasedAt || 0)) || !st.releasedAt) return L.log('closer', `${sid}: ${L.OWNER} typed into it after done: kept open`);
  if (!L.isAlive(pid)) return L.log('closer', `${sid}: pid ${pid} already gone`);
  const c = L.loadChain(chainId);
  if (!c) return L.log('closer', `${sid}: chain ${chainId} not found: kept open`);
  if (started(c)) {
    if (!seenAt) seenAt = Date.now();
    if (Date.now() - seenAt < graceMs) return setTimeout(step, TICK);
    L.log('closer', `${sid}: its continuation in chain ${c.id} started: closing pid ${pid}`);
    require('./conductor').killRun(pid);
    st.closedByCloserAt = Date.now(); L.saveState(sid, st);
    return;
  }
  if (ENDED.includes(c.status)) return L.log('closer', `${sid}: chain ${c.id} ${c.status} without a started continuation: kept open`);
  if (Date.now() > maxWait) return L.log('closer', `${sid}: no continuation of ${c.id} started in time: kept open`);
  setTimeout(step, TICK);
}

if (!sid || !pid || !chainId) { console.log('usage: node closer.js <session id> <claude pid> <chain id>'); process.exit(2); }
setTimeout(step, TICK); // the Stop hook that started this saves releasedAt just after spawning it
