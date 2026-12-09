const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

process.env.AUTOSPLIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-hs-'));
const L = require('../lib');
const H = require('../handshake');

L.ensureDirs();
const list = [
  { ProcessId: 1, ParentProcessId: 0, Name: 'claude.exe', Started: 100 }, // the rc server
  { ProcessId: 2, ParentProcessId: 1, Name: 'claude.exe', Started: 200 }, // this session
  { ProcessId: 3, ParentProcessId: 2, Name: 'bash.exe', Started: 300 },
  { ProcessId: 4, ParentProcessId: 3, Name: 'node.exe', Started: 400 }, // the hook
  { ProcessId: 9, ParentProcessId: 1, Name: 'claude.exe', Started: 900 }, // another session
];
const chain = (hs) => ({ id: `c${Math.random()}`, handshake: hs });

test('S1 the offer names the nearest claude above the hook, never a sibling session', () => {
  const o = H.offer('A', list, 4);
  assert.strictEqual(o.pid, 2);
  assert.strictEqual(o.started, 200);
  assert.match(o.nonce, /^[0-9a-f]{32}$/);
  assert.notStrictEqual(o.nonce, H.offer('A', list, 4).nonce, 'unique per handshake');
});

test('S2 only the right nonce closes, and only once', () => {
  const killed = [];
  const kill = (p) => killed.push(p);
  const c = chain(H.offer('A', list, 4));
  assert.strictEqual(H.accept(c, 'wrong', list, kill), false);
  assert.strictEqual(H.accept(c, undefined, list, kill), false);
  assert.deepStrictEqual(killed, []);
  assert.strictEqual(H.accept(c, c.handshake.nonce, list, kill), true);
  assert.deepStrictEqual(killed, [2]);
  assert.strictEqual(H.accept(c, c.handshake.nonce, list, kill), false);
  assert.deepStrictEqual(killed, [2]);
});

test('S3 a reused pid is left alone', () => {
  const killed = [];
  const c = chain(H.offer('A', list, 4));
  const reused = list.map((p) => (p.ProcessId === 2 ? { ...p, Started: 999 } : p));
  assert.strictEqual(H.accept(c, c.handshake.nonce, reused, (p) => killed.push(p)), false);
  assert.deepStrictEqual(killed, []);
  const c2 = chain(H.offer('A', list, 4));
  const renamed = list.map((p) => (p.ProcessId === 2 ? { ...p, Name: 'chrome.exe' } : p));
  assert.strictEqual(H.accept(c2, c2.handshake.nonce, renamed, (p) => killed.push(p)), false);
  assert.deepStrictEqual(killed, []);
});

test('S4 a person who typed into the old session keeps it open', () => {
  const killed = [];
  const c = chain({ ...H.offer('A', list, 4), keptAt: Date.now() });
  assert.strictEqual(H.accept(c, c.handshake.nonce, list, (p) => killed.push(p)), false);
  assert.deepStrictEqual(killed, []);
});

test('S5 app continuations stay on by default; the owner can turn them off', () => {
  assert.strictEqual(L.appContinuations({}), true);
  assert.strictEqual(L.appContinuations({ appContinuations: true }), true);
  assert.strictEqual(L.appContinuations({ appContinuations: false }), false);
});

test('S6 the result lands on the chain as it is now: what the conductor saved during the slow process list survives', () => {
  const c = chain(H.offer('A', list, 4));
  L.saveChain(c);
  const conductorSaves = () => { const f = L.loadChain(c.id); f.status = 'running'; L.saveChain(f); };
  assert.strictEqual(H.accept(c, c.handshake.nonce, list, conductorSaves), true);
  const disk = L.loadChain(c.id);
  assert.strictEqual(disk.status, 'running');
  assert.strictEqual(disk.handshake.result, 'closed');
});

// The list took 3.0 to 10.0 s and a real accept 10.4 s on 2026-11-04; UserPromptSubmit's hook timeout is 10 s. Killed there, the
// handshake was spent (closedAt) with the old process still alive, so the work runs in its own process and the hook returns.
const promptHook = (id, nonce) => spawnSync(process.execPath, [path.join(__dirname, '..', 'hook.js')], {
  input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: `new-${id}`, prompt: 'first prompt' }),
  env: { ...process.env, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: id, AUTOSPLIT_HANDSHAKE: nonce },
  encoding: 'utf8',
});

async function settled(id) {
  for (let i = 0; i < 120; i += 1) {
    const h = L.loadChain(id).handshake;
    if (h.result) return h;
    await new Promise((r) => setTimeout(r, 500));
  }
  return L.loadChain(id).handshake;
}

test('S7 the first prompt hands the handshake to a process of its own, which outlives the hook', async () => {
  const c = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now() }); // no such pid
  c.runs = [{ n: 1, sid: `new-${c.id}` }]; // the conductor started this session (hook.js envChainRun)
  L.saveChain(c);
  const r = promptHook(c.id, c.handshake.nonce);
  assert.strictEqual(r.status, 0);
  const h = await settled(c.id);
  assert.strictEqual(h.result, 'already gone');
  assert.ok(h.closedAt);
  assert.ok(Number.isInteger(h.worker), 'done by the worker');
  assert.notStrictEqual(h.worker, r.pid, 'not by the hook');
});

test('S9 typing into the old session keeps it, also when the conductor started it, and a resumed session never closes itself', async () => {
  const c = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now() });
  c.runs = [{ n: 1, sid: 'A' }]; // "when the conductor started it"
  L.saveChain(c);
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'hook.js')], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'A', prompt: 'wait' }),
    env: { ...process.env, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: c.id, AUTOSPLIT_HANDSHAKE: c.handshake.nonce },
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0);
  await new Promise((res) => setTimeout(res, 2000));
  const h = L.loadChain(c.id).handshake;
  assert.ok(h.keptAt);
  assert.ok(!h.closedAt && !h.worker);
});

// 2026-11-11: app sessions inherited AUTOSPLIT_CHAIN + AUTOSPLIT_HANDSHAKE from the conductor run that started the Remote
// Control server. Their first prompt must not accept that chain's handshake (which archives its old session).
test('LK3 a session that only inherited the chain identity accepts no handshake', async () => {
  const c = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now() });
  c.runs = [{ n: 1, sid: 'THE-REAL-RUN' }];
  L.saveChain(c);
  const r = promptHook(c.id, c.handshake.nonce); // session new-<id>, not a run of c
  assert.strictEqual(r.status, 0);
  await new Promise((res) => setTimeout(res, 2000));
  const h = L.loadChain(c.id).handshake;
  assert.ok(!h.closedAt && !h.worker && !h.result, JSON.stringify(h));
});

test('S8 a wrong nonce or a spent handshake starts no worker', async () => {
  const wrong = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now() });
  L.saveChain(wrong);
  promptHook(wrong.id, 'b'.repeat(32));
  const spent = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now(), closedAt: 1 });
  L.saveChain(spent);
  promptHook(spent.id, spent.handshake.nonce);
  await new Promise((r) => setTimeout(r, 2000));
  assert.ok(!L.loadChain(wrong.id).handshake.closedAt);
  assert.ok(!L.loadChain(wrong.id).handshake.worker);
  assert.ok(!L.loadChain(spent.id).handshake.worker);
});
