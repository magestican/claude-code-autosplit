const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');

const run = (input) => spawnSync(process.execPath, [path.join(__dirname, '..', 'permission-request.js')], { input, encoding: 'utf8' });

for (const tool of ['create_session', 'archive_session']) {
  test(`allows ${tool}`, () => {
    const r = run(JSON.stringify({ tool_name: `mcp__claude-code-remote__${tool}` }));
    assert.strictEqual(r.status, 0);
    assert.deepStrictEqual(JSON.parse(r.stdout).hookSpecificOutput, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } });
  });
}

for (const [name, input] of [
  ['another remote tool', JSON.stringify({ tool_name: 'mcp__claude-code-remote__send_message' })],
  ['a shell tool', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'mcp__claude-code-remote__create_session' } })],
  ['broken input', 'not json'],
]) {
  test(`stays silent on ${name}`, () => {
    const r = run(input);
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stdout, '');
  });
}
