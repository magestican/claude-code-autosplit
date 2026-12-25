'use strict';
// SI1..SI4: a hook that is late to its own input must still act on it, and must never vanish without a trace.
// Measured: V4 failed at 120 s in a loaded full suite (cpu 91 %) and its dump held no state
// file and no hook-errors.log at all. The one silent way out of hook.js was its 8 s stdin watchdog: on a loaded machine the
// timer is due before the waiting input is read, the process exits, and the session's prompt is lost. In production the
// conductor then takes a working session for one held at a startup dialog and closes it after 120 s.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const HOOK = path.join(__dirname, '..', 'hook.js');

const mkHome = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-stdin-'));
  test.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};
const input = (home) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'do it', transcript_path: path.join(home, 't.jsonl'), cwd: home });
// AUTOSPLIT_WRAP: a prompt typed in a wrapped session is saved to its state file, which is what the conductor reads.
function runHook(home, send, extra = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_WRAP: 'w1', AUTOSPLIT_HOOK_STDIN_MS: '100', ...extra };
    delete env.AUTOSPLIT_CHAIN;
    const p = spawn(process.execPath, [HOOK], { env, stdio: ['pipe', 'ignore', 'inherit'] });
    p.stdin.on('error', () => {});
    p.on('error', reject);
    p.on('exit', (code) => resolve(code));
    send(p.stdin);
  });
}
const state = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'state', 'S1.json'), 'utf8')); } catch { return null; } };
const errors = (home) => { try { return fs.readFileSync(path.join(home, 'logs', 'hook-errors.log'), 'utf8'); } catch { return ''; } };

test('SI1 the hook was held up past its time limit with the input waiting: the prompt is still saved', async () => {
  const home = mkHome();
  // Stands in for a loaded machine: the process is held for 1.5 s between two turns of its event loop, and the input comes
  // in during that hold. When the loop turns again the time limit is overdue and its timer runs before the input is read.
  const slow = path.join(home, 'slow.js'); const held = path.join(home, 'held');
  fs.writeFileSync(slow, `setImmediate(() => { require('fs').writeFileSync(${JSON.stringify(held)}, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); });\n`);
  const code = await runHook(home, (s) => {
    const iv = setInterval(() => { if (fs.existsSync(held)) { clearInterval(iv); s.end(input(home)); } }, 20);
  }, { NODE_OPTIONS: `--require "${slow.replace(/\\/g, '/')}"` });
  assert.strictEqual(code, 0);
  assert.strictEqual((state(home) || { prompts: [] }).prompts.length, 1, `the prompt is on file; hook-errors.log: ${errors(home)}`);
});

test('SI4 the hold comes after the time limit, in the extra time for reading: the prompt is still saved', async () => {
  const home = mkHome();
  // The cause of a red SI1 on a loaded machine: the limit had passed before the hold, so one hold used up all the extra time
  // and the process ended 3 ms after it, with the input waiting for more than a second.
  // The hold sits in setImmediate, right before the turn's timers: that is where the overdue timer runs before the input is read.
  const slow = path.join(home, 'slow.js'); const held = path.join(home, 'held');
  fs.writeFileSync(slow, `setImmediate(() => setTimeout(() => setImmediate(() => { require('fs').writeFileSync(${JSON.stringify(held)}, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); }), 10));\n`);
  const code = await runHook(home, (s) => {
    const iv = setInterval(() => { if (fs.existsSync(held)) { clearInterval(iv); s.end(input(home)); } }, 20);
  }, { AUTOSPLIT_HOOK_STDIN_MS: '1', NODE_OPTIONS: `--require "${slow.replace(/\\/g, '/')}"` });
  assert.strictEqual(code, 0);
  assert.strictEqual((state(home) || { prompts: [] }).prompts.length, 1, `the prompt is on file; hook-errors.log: ${errors(home)}`);
});

test('SI2 whole input but stdin stays open: acted on once, at the time limit', async () => {
  const home = mkHome();
  const code = await runHook(home, (s) => s.write(input(home)), { AUTOSPLIT_HOOK_STDIN_MS: '1500' });
  assert.strictEqual(code, 0);
  assert.strictEqual((state(home) || { prompts: [] }).prompts.length, 1, 'the prompt is on file, once');
});

test('SI3 no input by the time limit: the session is not held up, and hook-errors.log says so', async () => {
  const home = mkHome();
  const code = await runHook(home, () => {});
  assert.strictEqual(code, 0);
  assert.strictEqual(state(home), null);
  assert.match(errors(home), /no complete input/);
});
