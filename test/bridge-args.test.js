const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib');

const chain = (extra = {}) => ({ id: 'c1', host: { bridge: null, n: 1 }, queue: [{ title: 'Step 2', prompt: 'do it' }], goal: 'g', cwd: process.cwd(), runs: [], ...extra });
const CHAIN_TOOLS = ['mcp__claude-code-remote__create_session', 'mcp__claude-code-remote__archive_session'];

// A continuation carries the two tools a chain needs.
test('B1 a continuation carries the grant for the two tools a chain uses, and nothing else', () => {
  const a = L.bridgeArgs(chain(), L.config());
  assert.deepStrictEqual(a.extra_allowed_tools, CHAIN_TOOLS);
});

test('B2 the mode is still inherited: the service refuses a mode above the parent', () => {
  assert.ok(!('permission_mode' in L.bridgeArgs(chain(), L.config())));
});
