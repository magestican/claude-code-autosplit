// node --test test/dead-close.test.js : a closed session whose process lived on.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const clean = require('./clean');
const { spawn, execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// A chain with one closed run on a real process that lives, as the two stuck chains had.
function setup(t, { run = {}, cfg = {}, app = null, state = {}, late = false, host = null, handoff = false, bornAgo = 0 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-dead-'));
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  const startedAt = Date.now() - bornAgo;
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => { p.kill('SIGKILL'); clean(home); });
  const put = (f, o) => fs.writeFileSync(path.join(home, f), JSON.stringify(o));
  put('config.json', { closeRetrySeconds: 0, releaseGraceSeconds: 0, closeGraceSeconds: 0, exitGraceSeconds: null, quietSeconds: 0, ...cfg });
  if (app) { fs.mkdirSync(path.join(home, 'sessions')); put(`sessions/${p.pid}.json`, { pid: p.pid, sessionId: 'S1', ...app }); }
  const queue = [{ title: 'T1', prompt: 'do T1' }, { title: 'T2', prompt: 'do T2' }];
  const one = { n: 1, sid: 'S1', visible: true, inline: true, kind: 'task', title: 'T1', pid: p.pid, startedAt, closedAt: startedAt, noStart: true, startBudget: 120, ...run };
  put('chains/c1.json', { id: 'c1', goal: 'g', summary: 's', cwd: home, status: 'running', queue, host, createdAt: startedAt, runs: [one] });
  put('state/S1.json', { prompts: late ? [startedAt + 1000] : [], ...state }); // late: a prompt after the start, whatever the setup itself took
  if (handoff) put('handoffs/S1.json', { status: 'continue', goal: 'Build the level editor the user asked for', cwd: home, summary: 'did step 1, commit abc1234', next: [{ title: 'Step 2', prompt: 'Do step 2: edit src/x.js, test with node --test', done_when: 'tests are green' }], blocked_on_user: [] });
  const pre = `const C=require(${JSON.stringify(path.join(ROOT, 'conductor.js'))});const L=require(${JSON.stringify(path.join(ROOT, 'lib.js'))});const cfg=L.config();const c=L.loadChain('c1');const r=c.runs[0];`;
  const js = (body) => execFileSync(process.execPath, ['-e', pre + body], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_WINDOW: '1', AUTOSPLIT_CLAUDE_SESSIONS: path.join(home, 'sessions') }, encoding: 'utf8' });
  const log = () => { try { return fs.readFileSync(path.join(home, 'logs', 'conductor.log'), 'utf8'); } catch { return ''; } };
  const asked = () => { try { return fs.readFileSync(path.join(home, 'asked'), 'utf8'); } catch { return ''; } };
  return { p, js, log, put, asked, chain: () => JSON.parse(fs.readFileSync(path.join(home, 'chains', 'c1.json'), 'utf8')) };
}

test('DD1a a start closed for no prompt that got it late is a running session again, and closes after its handoff', (t) => {
  const s = setup(t, { late: true });
  s.js('C.watchVisible(c, r, cfg)');
  let r = s.chain().runs[0];
  assert.ok(!r.closedAt && !r.noStart && !r.startBudget, JSON.stringify(r));
  assert.ok(alive(s.p.pid), 'the working session is not ended');
  assert.match(s.log(), /running session again/);
  const at = Date.now() + 2000;
  s.put('state/S1.json', { prompts: [at - 1000], handedOffAt: at, releasedAt: at });
  s.js('const now = Date.now; Date.now = () => now() + 60000; C.watchVisible(c, r, cfg)');
  r = s.chain().runs[0];
  assert.ok(r.closedAt && !r.noStart, JSON.stringify(r));
  assert.ok(!alive(s.p.pid), 'closed after its handoff');
});
test('DD1b the conductor corrects it for a chain whose wrapper runs older code', (t) => {
  const s = setup(t, { late: true, host: { wrap: 'w', pid: process.pid, since: Date.now(), marksClose: true, terminal: 'none' } });
  s.js('C.checkHost(c, cfg)');
  const c = s.chain();
  assert.ok(!c.runs[0].closedAt && !c.runs[0].noStart, JSON.stringify(c.runs[0]));
  assert.strictEqual(c.host.pid, process.pid, 'the wrapper keeps its chain');
  assert.ok(alive(s.p.pid));
});
test('DD1c a start counted as "no prompt" that handed off is not done again', (t) => {
  const s = setup(t, { late: true, handoff: true });
  s.js('C.finalize(c, r, cfg)');
  const c = s.chain();
  assert.strictEqual(c.runs.length, 1, 'the run counts');
  assert.strictEqual(c.runs[0].outcome, 'handoff');
  assert.strictEqual(c.queue[0].title, 'Step 2');
  assert.ok(!c.noStarts);
});
test('DD1d a close that left the process alive with no prompt is logged and tried again', (t) => {
  const s = setup(t);
  s.js('C.watchVisible(c, r, cfg)');
  assert.ok(!alive(s.p.pid), s.log());
  assert.match(s.log(), /still lives after its close; ending it again \(try 1\)/);
  assert.ok(s.chain().runs[0].closedAt && s.chain().runs[0].noStart);
});
test('DD1e a pid that another program carries now is never ended', (t) => {
  const s = setup(t, { bornAgo: 3600e3 }); // the run is an hour old, the process was born just now
  s.js('C.watchVisible(c, r, cfg)');
  assert.ok(alive(s.p.pid), s.log());
  assert.match(s.log(), /not ended: its start time/);
});
test('DD1f a close is not looked at again before closeRetrySeconds: the kill may still be at work', (t) => {
  const s = setup(t, { late: true });
  s.js('C.recheckClosed(c, r, { ...cfg, closeRetrySeconds: 45 })');
  assert.ok(s.chain().runs[0].closedAt && s.chain().runs[0].noStart);
});
test('DD1g killRun ends a process that taskkill did not end, and says so', { skip: process.platform !== 'win32' }, (t) => {
  const s = setup(t);
  s.js("process.env.PATH = ''; C.killRun(r.pid)"); // taskkill is not found
  assert.ok(!alive(s.p.pid), s.log());
  assert.match(s.log(), /taskkill left pid \d+ alive \(ENOENT\); ended directly: gone/);
});

// A start that got no prompt yet, not closed. leave: a stand-in for typing /exit, it notes the pid and ends it.
const leave = ['node', '-e', "const p=process.argv[1];require('fs').appendFileSync(process.env.AUTOSPLIT_HOME+'/asked',p);process.kill(Number(p))"];
const open = (ago, more = {}) => ({ bornAgo: ago * 1000, run: { closedAt: undefined, noStart: undefined, startBudget: undefined }, cfg: { startTimeoutSeconds: 120, remoteControl: true, exitGraceSeconds: 5, exitCommand: leave }, ...more });
const listed = { app: { bridgeSessionId: 'session_x' } };

test('DD2 a finished session gets 60 s to leave by itself', () => {
  assert.strictEqual(require('../lib').DEFAULTS.exitGraceSeconds, 60);
});
test('DD4a a slow start that is up in the app is not closed at the budget, and closed at three times that', (t) => {
  const s = setup(t, open(150, listed));
  s.js('C.watchVisible(c, r, cfg)');
  assert.ok(!s.chain().runs[0].closedAt && alive(s.p.pid), s.log());
  assert.match(s.log(), /up in the app: waits until 360 s/);
  const s2 = setup(t, open(400, listed));
  s2.js('C.watchVisible(c, r, cfg)');
  assert.ok(s2.chain().runs[0].noStart && !alive(s2.p.pid), s2.log());
});
test('DD4b a start held at a dialog, not listed in the app, is closed at the budget as before', (t) => {
  for (const app of [null, {}, { sessionId: 'OTHER', bridgeSessionId: 'session_x' }]) {
    const s = setup(t, open(150, { app }));
    s.js('C.watchVisible(c, r, cfg)');
    assert.ok(s.chain().runs[0].noStart && !alive(s.p.pid), JSON.stringify(app));
  }
});
test('DD4c a listed start that never got its prompt leaves by itself, so no dead entry stays', (t) => {
  const s = setup(t, open(400, listed));
  s.js('C.watchVisible(c, r, cfg)');
  assert.ok(s.chain().runs[0].exitedAt && s.chain().runs[0].noStart, s.log());
  assert.strictEqual(s.asked(), String(s.p.pid));
});
test('DD4d nothing is ever typed into a start that is not listed: Enter would answer its dialog', (t) => {
  const s = setup(t, open(400));
  s.js('C.watchVisible(c, r, cfg)');
  assert.ok(!alive(s.p.pid));
  assert.strictEqual(s.asked(), '');
});
// SB1 (2026-12-26, a red V3): the budget ran from before the folder's git snapshot and the start of claude itself. On a loaded
// machine that work took minutes, so 48 of 145 sessions closed for "no prompt" had less than 90 % of their time, some 1-2 s.
test('SB1 the time a session gets for its first prompt starts when its process does', (t) => {
  const s = setup(t, open(0, { run: { endedAt: 1 } }));
  s.js(`const now = Date.now; const o = { n: 2, sid: 'S2', startedAt: now() - 200000, snap: {}, name: 'x', cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 600000)'] };
    const { child, run } = C.launchInline(c, cfg, o); const seen = {};
    C.watchVisible(c, run, cfg); seen.early = !!run.closedAt;
    Date.now = () => now() + 130000; C.watchVisible(c, run, cfg); seen.late = !!run.closedAt;
    try { process.kill(child.pid); } catch {}
    require('fs').writeFileSync(process.env.AUTOSPLIT_HOME + '/asked', JSON.stringify(seen)); process.exit(0)`);
  assert.deepStrictEqual(JSON.parse(s.asked()), { early: false, late: true }, s.log());
});
