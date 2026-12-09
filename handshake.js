// The handshake between a finished session and its continuation: the new session closes the
// previous one through a unique handshake. The finished session records a random nonce and the exact
// claude process serving it; only a continuation started with that nonce may end that process, and only once.
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const L = require('./lib');

function processes() {
  const cmd = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n="Started";e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress';
  return JSON.parse(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }));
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
    return { nonce: crypto.randomBytes(16).toString('hex'), local: sessionId, pid: p.ProcessId, started: p.Started, at: Date.now() };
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

function defaultKill(pid) {
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000, windowsHide: true });
}

// From the hook, which must return: the process list took 3.0 to 10.0 s and a real accept 10.4 s (2026-11-04), the hook timeout is
// 10 s, and a hook killed there leaves the handshake spent with the old process alive.
function acceptLater(chainId, nonce) {
  try {
    const env = { ...process.env, AUTOSPLIT_CHAIN: chainId, AUTOSPLIT_HANDSHAKE: nonce };
    spawn(process.execPath, [__filename], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
  } catch (e) { L.log('handshake', `could not start the worker for ${chainId}: ${e.message}`); }
}

if (require.main === module) accept(L.loadChain(process.env.AUTOSPLIT_CHAIN), process.env.AUTOSPLIT_HANDSHAKE);

module.exports = { offer, accept, acceptLater, ownClaude };
