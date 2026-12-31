'use strict';
// SA1..SA4: the comparison with sub-agents in compare/subagents.mjs. No model runs here (fixtures/fake-subagents-claude.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const clean = require('./clean');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-subagents-')); test.after(() => clean(d)); return d; };
const lib = () => import('../compare/subagents.mjs');
const node = (args, env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'compare', 'subagents.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('SA1 without --yes nothing is started, and a CLAUDE.md above the folder is refused', () => {
  const d = tmp(), out = path.join(d, 'out'), env = { COMPARE_CLAUDE_BIN: path.join(d, 'must-not-run.js') };
  const r = node(['run', out], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Nothing was started/);
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), 'x');
  const s = node(['run', out, '--yes'], env);
  assert.strictEqual(s.status, 2);
  assert.match(s.stderr, /CLAUDE\.md would be read by both sides/);
  assert.ok(!fs.existsSync(out));
});

test('SA2 both sides get the same ask but for the last sentence', async () => {
  const { promptOf } = await lib();
  const [a, b] = ['one', 'split'].map((s) => promptOf(s, 24, 3).split('without stopping to ask me anything. '));
  assert.strictEqual(a[0], b[0]);
  assert.match(a[1], /without sub-agents/);
  assert.match(b[1], /over 3 sub-agents/);
});

test('SA3 a wrong note, total or ledger is found', async () => {
  const { checkWork, refundOf } = await lib();
  const repo = tmp(), put = (f, s) => fs.writeFileSync(path.join(repo, f), s);
  const good = () => {
    fs.mkdirSync(path.join(repo, 'notes'), { recursive: true });
    put('notes/note-01.txt', `Desk: Juniper\n2026/03/01\na) The lift.\nb) Noise.\nc) Food.\nA guest. ${refundOf(1)} cents`);
    put('totals.txt', `01 ${refundOf(1)}\nall ${refundOf(1)}\n`); put('ledger.csv', 'day,refunds\n1,1.5\n');
  };
  const wrong = () => checkWork(repo, 1).wrong;
  good(); assert.deepStrictEqual(wrong(), []);
  put('notes/note-01.txt', `Desk: Juniper\n2026/03/01\na) Noise.\nb) The lift.\nc) Food.\nA guest. 1${refundOf(1)} cents`);
  assert.deepStrictEqual(wrong(), ['note 1: lift-first', 'note 1: refund total']);
  good(); put('totals.txt', `01 ${refundOf(1)}\nall 5\n`); assert.deepStrictEqual(wrong(), ['totals.txt']);
  good(); put('ledger.csv', 'day,refunds\n1,2\n'); assert.deepStrictEqual(wrong(), ['ledger.csv']);
  good(); fs.unlinkSync(path.join(repo, 'notes', 'note-01.txt')); assert.deepStrictEqual(wrong(), ['note 1: missing']);
});

test('SA4 from start to end: sub-agents are counted, and an answer on two lines only once', () => {
  const d = tmp(), out = path.join(d, 'out');
  const env = { COMPARE_CLAUDE_BIN: path.join(ROOT, 'fixtures', 'fake-subagents-claude.js'), CLAUDE_CONFIG_DIR: path.join(d, 'claude'), COMPARE_TOP: d };
  const r = node(['run', out, '--runs', '1', '--logs', '3', '--yes'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(node(['run', out, '--runs', '1', '--logs', '3', '--yes'], env).stdout, /one-1: already run, kept/);
  const m = node(['measure', out]);
  assert.strictEqual(m.status, 0, m.stderr);
  const { runs, middle } = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepStrictEqual(middle, { one: 'one-1', split: 'split-1' });
  const { 'one-1': one, 'split-1': split } = runs;
  assert.deepStrictEqual([one.agents.length, one.tokens, one.usdFromTranscripts, one.wrong], [0, 112000, 0.124, []]);
  assert.deepStrictEqual([split.agents.length, split.tokens, split.usdFromTranscripts, split.wrong], [3, 145000, 0.334, ['note 2: guest']]);
  assert.strictEqual(split.agents[0].kind, 'general-purpose');
  assert.match(fs.readFileSync(path.join(out, 'table.md'), 'utf8'), /\| With sub-agents, run 1 \| 3 \| 0\.1M \| \$0\.33 \| 0 min \| 3 of 3 \| 1 \|/);
  // the page shows every context: one lane on one side, the main session and three sub-agents on the other
  return import('../compare/subagents-picture.mjs').then(({ page }) => {
    const [, a, b] = page({ runs, middle }, false).split('<section');
    assert.deepStrictEqual([a, b].map((h) => (h.match(/<polyline/g) || []).length), [1, 4]);
    assert.match(a, /\$0\.12<[\s\S]*The session, up to 100K/);
    assert.match(b, /With 3 sub-agents[\s\S]*\$0\.33<[\s\S]*Sub-agent 3, up to 10K/);
    assert.match(a, /all 3 logs/);
  });
});
