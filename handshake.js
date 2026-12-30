// The handshake between a finished session and its continuation: the new session closes the
// previous one through a unique handshake. The finished session records a random nonce and the exact
// claude process serving it; only a continuation started with that nonce may end that process, and only once.
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const L = require('./lib');

function processes() {
  const cmd = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n="Started";e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress';
  return JSON.parse(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: L.askMs(), windowsHide: true, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }));
}

// The nearest claude.exe above this hook: this session's own process, never another session's.
function ownClaude(list, from) {
  const byId = new Map(list.map((p) => [p.ProcessId, p]));
  for (let p = byId.get(from), hops = 0; p && hops < 12; p = byId.get(p.ParentProcessId), hops += 1) {
    if (/^claude(\.exe)?$/i.test(p.Name)) return p;
  }
  return null;
}

function offer(sessionId, list, from = process.ppid) {
  try {
    const p = ownClaude(list || processes(), from);
    if (!p) { L.log('handshake', `no claude process found above ${from} for ${sessionId}`); return null; }
    // A phone chat archives itself once its continuation started (wait-started); it gets this long before its process ends.
    const graceMs = process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' ? L.config().phoneCloseGraceSeconds * 1000 : 0;
    return { nonce: crypto.randomBytes(16).toString('hex'), local: sessionId, pid: p.ProcessId, started: p.Started, at: Date.now(), graceMs };
  } catch (e) { L.log('handshake', `offer failed for ${sessionId}: ${e.message}`); return null; }
}

// The continuation's first prompt. Ends the process only if nonce, pid, name and start time all still match.
function accept(c, nonce, list, kill = defaultKill) {
  const h = c && c.handshake;
  if (!h || !nonce || h.nonce !== nonce || h.closedAt || h.keptAt) return false;
  h.closedAt = Date.now(); // once only, whatever happens next
  if (require.main === module) h.worker = process.pid;
  L.saveChain(c);
  // The steps below take seconds and the conductor saves the chain meanwhile: write the result onto the chain as it is now.
  const settle = (result) => {
    h.result = result;
    const fresh = L.loadChain(c.id) || c;
    fresh.handshake = { ...fresh.handshake, result };
    L.saveChain(fresh);
    if (result !== 'closed') L.log('handshake', `chain ${c.id}: ${h.local} ${result}`); // 'closed' logs its pid below
  };
  try {
    const p = (list || processes()).find((x) => x.ProcessId === h.pid);
    if (!p || !/^claude(\.exe)?$/i.test(p.Name) || p.Started !== h.started) { settle('already gone'); return false; }
    kill(h.pid);
    settle('closed');
    L.log('handshake', `chain ${c.id}: closed ${h.local} (pid ${h.pid})`);
    return true;
  } catch (e) { settle(`failed: ${e.message}`); return false; }
}

// Measured: the handshake killed a phone chat 7 s after its continuation's first prompt, before the chat could archive
// itself, so the app showed "Can't reach your computer" on it (5-10 a day). Before the kill the worker now waits until the
// process ends by itself, the owner types into it (keptAt), or the grace (offer: graceMs) from closingAt is over.
function graceState(h, now, alive, since = now) {
  if (!h || h.closedAt) return 'spent';
  if (h.keptAt) return 'kept';
  if (!alive(h.pid)) return 'gone';
  if (now - (h.closingAt || since) < (h.graceMs || 0)) return 'wait';
  return 'due';
}

async function acceptAfterGrace(chainId, nonce, o = {}) {
  const alive = o.alive || L.isAlive;
  const tick = o.tick || 2000;
  const since = Date.now();
  for (;;) {
    const c = L.loadChain(chainId);
    const h = c && c.handshake;
    if (!h || h.nonce !== nonce) return false;
    const s = graceState(h, Date.now(), alive, since);
    if (s === 'wait') { await new Promise((r) => setTimeout(r, tick)); continue; }
    if (s === 'gone') return accept(c, nonce, [], o.kill || defaultKill); // no such process: settles 'already gone'
    if (s !== 'due') { L.log('handshake', `chain ${chainId}: ${h.local} ${s} during its grace: not closed`); return false; }
    return accept(c, nonce, o.list, o.kill || defaultKill);
  }
}

function defaultKill(pid) {
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: L.askMs(), windowsHide: true });
}

// From the hook, which must return: the process list took 3.0 to 10.0 s and a real accept 10.4 s (2026-11-04), the hook timeout is
// 10 s, and a hook killed there leaves the handshake spent with the old process alive.
function acceptLater(chainId, nonce) {
  try {
    const env = { ...process.env, AUTOSPLIT_CHAIN: chainId, AUTOSPLIT_HANDSHAKE: nonce };
    spawn(process.execPath, [__filename], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
  } catch (e) { L.log('handshake', `could not start the worker for ${chainId}: ${e.message}`); }
}

if (require.main === module) acceptAfterGrace(process.env.AUTOSPLIT_CHAIN, process.env.AUTOSPLIT_HANDSHAKE);

module.exports = { offer, accept, acceptLater, acceptAfterGrace, graceState, ownClaude };
