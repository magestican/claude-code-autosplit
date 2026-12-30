// jobPending: `jobq result` exits 75 both for a job still queued/running and for a job that ENDED with exit 75
// (it gave up its queue wait). Only the result's phase tells them apart (2026-11-23).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../lib');

function fake(stdout, code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hqp-'));
  const f = path.join(dir, 'jobq.js');
  fs.writeFileSync(f, `process.stdout.write(${JSON.stringify(stdout)});process.exit(${code})`);
  return { jobCommand: [process.execPath, f] };
}

test('HP1 a job that ended with exit 75 (phase done) is not pending', () => {
  assert.strictEqual(L.jobPending('j', fake(JSON.stringify({ name: 'j', phase: 'done', exit: 75 }), 75)), false);
});
test('HP2 a queued or running job (exit 75, phase not done) is pending', () => {
  assert.strictEqual(L.jobPending('j', fake(JSON.stringify({ name: 'j', phase: 'queued' }), 75)), true);
  assert.strictEqual(L.jobPending('j', fake(JSON.stringify({ name: 'j', phase: 'running' }), 75)), true);
});
test('HP3 exit 75 with no JSON stays pending (older jobq, test fakes)', () => {
  assert.strictEqual(L.jobPending('j', fake('', 75)), true);
});
test('HP4 any other exit is not pending', () => {
  assert.strictEqual(L.jobPending('j', fake(JSON.stringify({ phase: 'done', exit: 0 }), 0)), false);
  assert.strictEqual(L.jobPending('j', fake('', 3)), false);
});

// Four tests went red on a computer at 97 % CPU: the queue's answer took longer than the fixed 30 s and counted as "pending".
test('HP5 a slow answer is waited for as long as AUTOSPLIT_ASK_MS says, 30 s when it says nothing', () => {
  const cfg = fake('', 0);
  fs.writeFileSync(cfg.jobCommand[1], "setTimeout(() => { process.stdout.write('{\"phase\": \"done\"}'); process.exit(0); }, 3000)");
  const was = process.env.AUTOSPLIT_ASK_MS;
  try {
    delete process.env.AUTOSPLIT_ASK_MS;
    assert.strictEqual(L.askMs(), 30000);
    process.env.AUTOSPLIT_ASK_MS = '1000';
    assert.strictEqual(L.jobState('j', cfg), 'pending', 'no answer in time: asked again later');
    process.env.AUTOSPLIT_ASK_MS = '300000';
    assert.strictEqual(L.jobState('j', cfg), 'over');
    for (const f of ['lib.js', 'conductor.js', 'handshake.js']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /timeout: 30000/, f);
  } finally { if (was === undefined) delete process.env.AUTOSPLIT_ASK_MS; else process.env.AUTOSPLIT_ASK_MS = was; }
});

// CK7 (2026-12-04): one checkup (76) starts one session. One job started three in 8 minutes.
const { waitHold, holdForWait } = require('../conductor');
const CK = (out, code) => ({ ...fake(out, code), waitMaxHours: 12, waitPollSeconds: 30 });
const running = JSON.stringify({ phase: 'running' });

test('CK7a a 76 is a checkup while the job lives, and over when the job itself ended with 76', () => {
  assert.strictEqual(L.jobState('j', fake(running + '\nCHECKUP', 76)), 'checkup');
  assert.strictEqual(L.jobState('j', fake('{"phase": "done", "exit": 76}', 76)), 'over');
  assert.strictEqual(L.jobState('j', fake(running, 75)), 'pending');
  assert.strictEqual(L.jobState('j', fake('', 3)), 'over');
});

test('CK7b a chain already woken for this checkup waits again; another chain or a later checkup wakes', () => {
  const cfg = CK(running, 76); const now = Date.now();
  const c = { looked: { job: 'j', at: now - 9 * 60e3 } };
  assert.strictEqual(L.jobPending('j', cfg, c), true);
  assert.strictEqual(L.jobPending('j', cfg), false);
  assert.strictEqual(L.jobPending('j', cfg, { looked: { job: 'j', at: now - 16 * 60e3 } }), false);
  assert.strictEqual(L.jobPending('j', CK('{"phase": "done"}', 0), c), false, 'an ended job never waits');
});

// Measured: four jobs of one chain stood in the same line. Each answered "late" in turn, so four sessions started one after
// another only to read "still queued". One look covers the chain's other jobs for 2 h.
test('CK7e a look at one job covers the other jobs of the chain for 2 h, but not for ever and not once they ended', () => {
  const cfg = CK(running, 76); const now = Date.now();
  const at = (min) => ({ looked: { job: 'j', at: now - min * 60e3 } });
  assert.strictEqual(L.jobPending('k', cfg, at(9)), true);
  assert.strictEqual(L.jobPending('k', cfg, at(119)), true);
  assert.strictEqual(L.jobPending('k', cfg, at(121)), false, 'a job nobody looked at for 2 h starts a look');
  assert.strictEqual(L.jobPending('j', cfg, at(16)), false, 'a later checkup of the same job still wakes');
  assert.strictEqual(L.jobPending('k', CK('{"phase": "done"}', 0), at(9)), false, 'an ended job never waits');
});

test('CK7c the conductor wakes once per checkup, remembers it, and independent work goes first meanwhile', () => {
  const cfg = CK(running, 76);
  const c = { id: 'ck7-' + process.pid, waitFor: { job: 'j', since: Date.now() } };
  const save = L.saveChain; const log = L.log; const lines = [];
  L.saveChain = () => {}; L.log = (_, l) => lines.push(l);
  try {
    assert.strictEqual(waitHold(c, cfg), null, 'the first look starts');
    assert.match(lines[0], /stuck or late \(checkup\)/);
    assert.strictEqual(c.looked.job, 'j');
    c.waitFor = { job: 'j', since: Date.now() };
    assert.match(String(waitHold(c, cfg)), /waits for the queued job/, 'the same checkup does not start a second session');
    const d = { id: c.id + 'd', waitFor: { job: 'j', since: Date.now() } };
    assert.strictEqual(waitHold(d, CK('{"phase": "done"}', 0)), null);
    assert.match(lines[1], /"j" ended/);
    assert.ok(!d.looked, 'an ended job is no checkup');
  } finally { L.saveChain = save; L.log = log; }
  const a = { title: 'A', wait_for: { job: 'j' } }; const b = { title: 'B', independent: true };
  assert.deepStrictEqual(L.readyOrder([a, b], cfg, Date.now(), c)[0], b);
  assert.deepStrictEqual(L.readyOrder([a, b], cfg)[0], a);
});

test('CK7d a session that looked and hands off the same wait stays held, not replaced', () => {
  const cfg = { ...CK(running, 76), remoteControl: true };
  const h = { status: 'continue', goal: 'g', cwd: os.tmpdir(), summary: 's', next: [{ title: 'A', prompt: 'p', done_when: 'd', wait_for: { job: 'j' } }] };
  const read = L.readHandoff; const log = L.log;
  L.readHandoff = () => ({ h, errors: [], mtime: Date.now() }); L.log = () => {};
  try {
    const r = (n) => ({ sid: `ck7-${process.pid}-${n}`, n, startedAt: Date.now() - 10000 });
    assert.strictEqual(holdForWait({ id: 'x' }, r(1), cfg, Date.now()), false, 'a fresh checkup closes the held session');
    assert.strictEqual(holdForWait({ id: 'x', looked: { job: 'j', at: Date.now() } }, r(2), cfg, Date.now()), true);
  } finally { L.readHandoff = read; L.log = log; }
});
