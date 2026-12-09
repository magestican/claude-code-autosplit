// HW: a session that handed off with a wait on its next task stays open (visible in the Claude app) until the wait
// ends, instead of closing at once and leaving the app with nothing to show.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-hw-'));
for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
fs.writeFileSync(path.join(home, 'config.json'), '{}');
process.env.AUTOSPLIT_HOME = home;
process.env.AUTOSPLIT_NO_WINDOW = '1';
const { holdForWait } = require('../conductor');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

function fakeJobq(code) {
  const f = path.join(home, `hq-${code}.js`);
  fs.writeFileSync(f, `process.stdout.write(JSON.stringify({phase:${code === 75 ? '"queued"' : '"done"'}}));process.exit(${code})`);
  return [process.execPath, f];
}
let n = 0;
function run(next0) {
  const sid = `S${++n}`;
  fs.writeFileSync(path.join(home, 'handoffs', sid + '.json'), JSON.stringify({ status: 'continue', goal: 'Build the snake game the owner asked for', cwd: home, summary: 'did step 1, commit abc1234', next: [{ title: 'Step 2', prompt: 'Do step 2: edit src/x.js, test with node --test', done_when: 'tests green', ...next0 }], blocked_on_user: [] }));
  return { c: { id: 'c1' }, r: { n: 1, sid, startedAt: Date.now() - 10000 } };
}
const cfg = (code, extra = {}) => ({ remoteControl: true, waitMaxHours: 12, waitPollSeconds: 0, jobCommand: fakeJobq(code), ...extra });

test('HW1 next task waits for a queued job still queued: the session is held open', () => {
  const { c, r } = run({ wait_for: { job: 'render 7' } });
  assert.strictEqual(holdForWait(c, r, cfg(75), Date.now()), true);
});
test('HW2 the job ended: the session closes', () => {
  const { c, r } = run({ wait_for: { job: 'render 7' } });
  assert.strictEqual(holdForWait(c, r, cfg(0), Date.now()), false);
});
test('HW3 not_before in the future holds; in the past does not', () => {
  const a = run({ not_before: new Date(Date.now() + 3600e3).toISOString() });
  assert.strictEqual(holdForWait(a.c, a.r, cfg(0), Date.now()), true);
  const b = run({ not_before: new Date(Date.now() - 60e3).toISOString() });
  assert.strictEqual(holdForWait(b.c, b.r, cfg(0), Date.now()), false);
});
test('HW4 no wait declared: closes as before', () => {
  const { c, r } = run({});
  assert.strictEqual(holdForWait(c, r, cfg(75), Date.now()), false);
});
test('HW5 past waitMaxHours, remoteControl off, or holdWhileWaiting false: closes', () => {
  const { c, r } = run({ wait_for: { job: 'render 7' } });
  assert.strictEqual(holdForWait(c, r, cfg(75), Date.now() - 13 * 3600e3), false);
  assert.strictEqual(holdForWait(c, r, cfg(75, { remoteControl: false }), Date.now()), false);
  assert.strictEqual(holdForWait(c, r, cfg(75, { holdWhileWaiting: false }), Date.now()), false);
});
