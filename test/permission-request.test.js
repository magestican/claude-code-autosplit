const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// The file the installer wires. What it approves is test H30d; here: a bare call for either tool is not enough.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-pr-'));
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ approveContinuation: true }));
const run = (input) => spawnSync(process.execPath, [path.join(__dirname, '..', 'permission-request.js')], { input, encoding: 'utf8', env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_CHAIN: '' } });
const ask = (tool_name, tool_input) => JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'S9', cwd: home, tool_name, tool_input });

for (const [name, input] of [
  ['a create_session autosplit did not ask for', ask('mcp__claude-code-remote__create_session', { title: 'x', prompt: 'y' })],
  ['an archive_session autosplit did not ask for', ask('mcp__claude-code-remote__archive_session', { session_id: 'session_x' })],
  ['another remote tool', ask('mcp__claude-code-remote__send_message', {})],
  ['a shell tool', ask('Bash', { command: 'mcp__claude-code-remote__create_session' })],
  ['broken input', 'not json'],
]) {
  test(`PR stays silent on ${name}`, () => {
    const r = run(input);
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stdout, '');
  });
}
test('PR approves the exact call through this file', () => {
  const L = require('../lib');
  const chain = { id: 'cP', status: 'running', cwd: home, goal: 'g', queue: [], runs: [{ n: 1, bridge: true, sid: 'session_first' }], host: { bridge: 'session_me', n: 2, prev: { local: 'S0', readyAt: 1, asks: 1 } } };
  for (const [d, f, v] of [['chains', 'cP', chain], ['state', 'S9', { auto: { chain: 'cP', n: 2, startedAt: 1 } }]]) { fs.mkdirSync(path.join(home, d), { recursive: true }); fs.writeFileSync(path.join(home, d, f + '.json'), JSON.stringify(v)); }
  assert.ok(L);
  const r = run(ask('mcp__claude-code-remote__archive_session', { session_id: 'session_first' }));
  assert.deepStrictEqual(JSON.parse(r.stdout).hookSpecificOutput, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } });
});
