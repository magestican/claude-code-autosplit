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

// Measured: phone handoffs logged "kept during its grace": the old chat's own wait-started task
// finished, its <task-notification> came in as a prompt ~1 s before, and the hook took it for the owner typing. The chats then
// archived themselves, but a chat whose archive fails would stay open forever. A notification is not the owner typing.
test('DS5d a task notification in the old session does not keep it; the grace worker still runs', async () => {
  const c = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now() });
  c.runs = [{ n: 1, sid: 'A' }];
  L.saveChain(c);
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'hook.js')], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'A', prompt: '<task-notification> <task-id>b1</task-id> <status>completed</status> </task-notification>' }),
    env: { ...process.env, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: c.id, AUTOSPLIT_HANDSHAKE: c.handshake.nonce },
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0);
  const h = L.loadChain(c.id).handshake;
  assert.ok(!h.keptAt, JSON.stringify(h));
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

// A phone chat that handed off archives itself once its continuation started (wait-started). The handshake
// killed it 7 s after the continuation's first prompt, before it could, and the app showed "Can't reach your computer" on it.
// The worker now waits the phone grace first, like closer.js.
const alivePids = (pids) => (p) => pids.includes(p);
const graceChain = (extra) => { const c = chain({ ...H.offer('A', list, 4), ...extra }); L.saveChain(c); return c; };

test('DS2 the phone grace not yet over: nothing is killed', () => {
  const t = Date.now(); // one clock reading: on a busy machine saving the chain took over a second
  const c = graceChain({ graceMs: 180000, closingAt: t });
  assert.strictEqual(H.graceState(c.handshake, t, alivePids([2])), 'wait');
  assert.strictEqual(H.graceState(c.handshake, t + 179000, alivePids([2])), 'wait');
  assert.strictEqual(H.graceState(c.handshake, t + 181000, alivePids([2])), 'due');
});

test('DS2 the chat archives itself during the grace: not killed, result already gone', async () => {
  const killed = [];
  const c = graceChain({ graceMs: 60000, closingAt: Date.now() });
  const ok = await H.acceptAfterGrace(c.id, c.handshake.nonce, { list, kill: (p) => killed.push(p), alive: alivePids([]), tick: 10 });
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(killed, []);
  const h = L.loadChain(c.id).handshake;
  assert.strictEqual(h.result, 'already gone');
  assert.ok(h.closedAt);
});

// On real phone handoffs handshake.log held only 'closed' and 'kept' lines: a chat that
// archived itself in its grace settled 'already gone' with no log line, so the log could not show the fix working.
test('DS5b every handshake result is logged, also already gone', async () => {
  const c = graceChain({ graceMs: 60000, closingAt: Date.now() });
  await H.acceptAfterGrace(c.id, c.handshake.nonce, { list, kill: () => {}, alive: alivePids([]), tick: 10 });
  const log = fs.readFileSync(path.join(process.env.AUTOSPLIT_HOME, 'logs', 'handshake.log'), 'utf8');
  assert.match(log, new RegExp(`chain ${c.id.replace('.', '\\.')}: ${c.handshake.local} already gone`));
});

test('DS2 the owner types into the old chat during the grace: kept, not killed', async () => {
  const killed = [];
  const c = graceChain({ graceMs: 20000, closingAt: Date.now() });
  setTimeout(() => { const f = L.loadChain(c.id); f.handshake.keptAt = Date.now(); L.saveChain(f); }, 100);
  const ok = await H.acceptAfterGrace(c.id, c.handshake.nonce, { list, kill: (p) => killed.push(p), alive: alivePids([2]), tick: 20 });
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(killed, []);
  assert.ok(!L.loadChain(c.id).handshake.closedAt);
});

test('DS2 no grace (a terminal handoff): killed at once', async () => {
  const killed = [];
  const c = graceChain({ graceMs: 0, closingAt: Date.now() });
  const t0 = Date.now();
  const ok = await H.acceptAfterGrace(c.id, c.handshake.nonce, { list, kill: (p) => killed.push(p), alive: alivePids([2]), tick: 30000 });
  assert.strictEqual(ok, true);
  assert.deepStrictEqual(killed, [2]);
  assert.ok(Date.now() - t0 < 25000, 'no wait'); // one tick would be 30 s
});

test('DS2 the grace over and the chat still there: killed', async () => {
  const killed = [];
  const c = graceChain({ graceMs: 200, closingAt: Date.now() });
  const ok = await H.acceptAfterGrace(c.id, c.handshake.nonce, { list, kill: (p) => killed.push(p), alive: alivePids([2]), tick: 20 });
  assert.strictEqual(ok, true);
  assert.deepStrictEqual(killed, [2]);
});

test('DS2 a phone session offers the grace; a terminal session offers none', () => {
  const was = process.env.CLAUDE_CODE_ENVIRONMENT_KIND;
  try {
    process.env.CLAUDE_CODE_ENVIRONMENT_KIND = 'bridge';
    assert.strictEqual(H.offer('A', list, 4).graceMs, L.config().phoneCloseGraceSeconds * 1000);
    delete process.env.CLAUDE_CODE_ENVIRONMENT_KIND;
    assert.strictEqual(H.offer('A', list, 4).graceMs, 0);
  } finally { if (was === undefined) delete process.env.CLAUDE_CODE_ENVIRONMENT_KIND; else process.env.CLAUDE_CODE_ENVIRONMENT_KIND = was; }
});

test('DS2 a second prompt in the continuation starts no second worker while the first waits out the grace', async () => {
  const c = chain({ nonce: 'a'.repeat(32), local: 'A', pid: 4000000000, started: 1, at: Date.now(), closingAt: Date.now(), graceMs: 180000 });
  c.runs = [{ n: 1, sid: `new-${c.id}` }];
  L.saveChain(c);
  promptHook(c.id, c.handshake.nonce);
  await new Promise((r) => setTimeout(r, 1500));
  const h = L.loadChain(c.id).handshake;
  assert.ok(!h.worker && !h.closedAt && !h.result, JSON.stringify(h));
});
