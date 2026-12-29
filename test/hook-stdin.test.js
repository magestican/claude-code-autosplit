'use strict';
// SI1..SI5: a hook must act on its input however late it gets its turn, and must never vanish without a trace.
// Measured: V4 failed at 120 s in a loaded full suite (cpu 91 %) and its dump held no state
// file and no hook-errors.log at all: hook.js ended at its 8 s stdin limit with the prompt unread. In production the conductor
// then takes a working session for one held at a startup dialog and closes it after 120 s.
// With more time for reading, 137 calls were still lost that way in four days, so the hook reads directly now
// and that limit is gone. SI4 (a hold inside the extra time for reading) went with it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const clean = require('./clean');
const { spawn } = require('child_process');
const HOOK = path.join(__dirname, '..', 'hook.js');

const mkHome = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-stdin-'));
  test.after(() => clean(home));
  return home;
};
const input = (home) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'do it', transcript_path: path.join(home, 't.jsonl'), cwd: home });
// AUTOSPLIT_WRAP: a prompt typed in a wrapped session is saved to its state file, which is what the conductor reads.
const hookEnv = (home) => { const env = { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_WRAP: 'w1' }; delete env.AUTOSPLIT_CHAIN; return env; };
function runHook(home, send, extra = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [HOOK], { env: { ...hookEnv(home), ...extra }, stdio: ['pipe', 'ignore', 'inherit'] });
    const stuck = setTimeout(() => p.kill(), 90000); // a hook that does not end is red, not a test that never ends
    p.stdin.on('error', () => {});
    p.on('error', reject);
    p.on('exit', (code) => { clearTimeout(stuck); resolve(code); });
    send(p.stdin);
  });
}
const state = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'state', 'S1.json'), 'utf8')); } catch { return null; } };
const errors = (home) => { try { return fs.readFileSync(path.join(home, 'logs', 'hook-errors.log'), 'utf8'); } catch { return ''; } };
const saved = (home) => assert.strictEqual((state(home) || { prompts: [] }).prompts.length, 1, `the prompt is on file, once; hook-errors.log: ${errors(home)}`);

test('SI1 the event loop never gets to read (a machine at 100 % CPU): the prompt is still saved', async () => {
  const home = mkHome();
  // The process ends at the first turn of its event loop, so input that is read through events is lost.
  const none = path.join(home, 'none.js');
  fs.writeFileSync(none, 'setImmediate(() => process.exit(9));\n');
  const code = await runHook(home, (s) => s.end(input(home)), { NODE_OPTIONS: `--require "${none.replace(/\\/g, '/')}"` });
  assert.strictEqual(code, 0);
  saved(home);
});

test('SI2 whole input but stdin stays open: acted on once, at once', async () => {
  const home = mkHome();
  assert.strictEqual(await runHook(home, (s) => s.write(input(home))), 0);
  saved(home);
});

test('SI3 stdin closes without input: the session is not held up, and hook-errors.log says so', async () => {
  const home = mkHome();
  assert.strictEqual(await runHook(home, (s) => s.end()), 0);
  assert.strictEqual(state(home), null);
  assert.match(errors(home), /no input came/);
});

test('SI5 big input in pieces, cut right after a } and inside a letter: read whole', async () => {
  const home = mkHome();
  const whole = Buffer.from(JSON.stringify({ extra: { a: 1 }, ...JSON.parse(input(home)), prompt: `do it ${'é'.repeat(100000)}` }));
  const cuts = [whole.indexOf('}') + 1, whole.indexOf('é') + 1, whole.length];
  // Each piece is sent once the hook has read the one before it. Sent a second apart, they were all waiting before a busy machine
  // had started the hook, and the test was green without the guard.
  const got = path.join(home, 'got'); const tell = path.join(home, 'tell.js');
  fs.writeFileSync(tell, `const fs = require('fs'); const real = fs.readSync; fs.readSync = (fd, ...a) => { const n = real(fd, ...a); if (fd === 0 && n) fs.appendFileSync(${JSON.stringify(got)}, 'x'); return n; };\n`);
  const reads = () => { try { return fs.statSync(got).size; } catch { return 0; } };
  const code = await runHook(home, async (s) => {
    let from = 0;
    for (const to of cuts) {
      const before = reads(); s.write(whole.subarray(from, to)); from = to;
      while (to < whole.length && reads() === before && !s.destroyed) await new Promise((r) => setTimeout(r, 20));
    }
  }, { NODE_OPTIONS: `--require "${tell.replace(/\\/g, '/')}"` });
  assert.strictEqual(code, 0);
  saved(home);
});
