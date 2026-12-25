'use strict';
// config.models gives a model its own limits, because the price of re-reading the context differs per model and so does
// the size at which a fresh session pays for itself.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const homes = [];
process.on('exit', () => { for (const d of homes) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
const GENERAL = { softTokens: 100000, hardTokens: 150000, ceilingTokens: 900000, minGrowthTokens: 10000, renudgeTokens: 5000 };
const BIG = { softTokens: 300000, hardTokens: 400000 };
function mkHome(cfg = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-ms-'));
  homes.push(home);
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ ...GENERAL, ...cfg }));
  return home;
}
function usageLines(model, ctxs, sidechain) {
  return ctxs.map((c) => JSON.stringify({ type: 'assistant', isSidechain: !!sidechain, timestamp: new Date().toISOString(), message: { id: 'm' + Math.random(), model, role: 'assistant', content: [], usage: { input_tokens: 1, cache_read_input_tokens: c - 1, cache_creation_input_tokens: 0, output_tokens: 10 } } })).join('\n') + '\n';
}
function hook(home, event, extra) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input: JSON.stringify({ hook_event_name: event, session_id: 'S1', transcript_path: path.join(home, 'S1.jsonl'), cwd: home, permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'npm test' }, ...extra }), env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: '', CLAUDE_CODE_ENVIRONMENT_KIND: '' }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home, 'logs', 'hook-errors.log')), 'hook internal error');
  return r.stdout ? JSON.parse(r.stdout) : null;
}
function post(home, model, ctxs) {
  fs.writeFileSync(path.join(home, 'S1.jsonl'), usageLines(model, ctxs));
  return hook(home, 'PostToolUse');
}
const cli = (home, ...a) => spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), ...a], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1' }, encoding: 'utf8' });
const L = require('../lib');

test('MS1 a model with its own soft limit is asked at that size, not at the general one', () => {
  const home = mkHome({ models: { 'claude-opus-5-6': BIG } });
  assert.strictEqual(post(home, 'claude-opus-5-6', [40000, 200000]), null, 'past the general sizes, below its own');
  const r = post(home, 'claude-opus-5-6', [40000, 310000]);
  assert.match(r.hookSpecificOutput.additionalContext, /context is 310K/);
});
test('MS2 a model that is not named keeps the general limits', () => {
  const home = mkHome({ models: { 'claude-opus-5-6': BIG } });
  assert.match(post(home, 'claude-sonnet-4-6', [40000, 120000]).hookSpecificOutput.additionalContext, /context is 120K/);
});
test('MS3 the refusal past the hard limit names the limit of the model, after a tool and before the next one', () => {
  const home = mkHome({ models: { 'claude-opus-5-6': BIG } });
  const r = post(home, 'claude-opus-5-6', [40000, 410000]);
  assert.strictEqual(r.decision, 'block');
  assert.match(r.reason, /past the 400K limit/);
  const pre = hook(home, 'PreToolUse').hookSpecificOutput;
  assert.strictEqual(pre.permissionDecision, 'deny');
  assert.match(pre.permissionDecisionReason, /past the 400K limit/);
});
// Claude Code marks every line of a sub-agent's own transcript isSidechain:true (read from three real ones, 2026-12-25). Those
// lines were skipped, so no sub-agent was ever measured; the older test wrote them as false.
test('MS4 a sub-agent is measured by its own model', () => {
  const home = mkHome({ models: { 'claude-haiku-5-5': BIG } });
  fs.writeFileSync(path.join(home, 'S1.jsonl'), usageLines('claude-opus-5-6', [40000]));
  fs.mkdirSync(path.join(home, 'S1', 'subagents'), { recursive: true });
  const sub = path.join(home, 'S1', 'subagents', 'agent-A1.jsonl');
  fs.writeFileSync(sub, usageLines('claude-haiku-5-5', [20000, 200000], true));
  assert.strictEqual(hook(home, 'PostToolUse', { agent_id: 'A1' }), null);
  fs.writeFileSync(sub, usageLines('claude-opus-5-6', [20000, 200000], true));
  assert.strictEqual(hook(home, 'PostToolUse', { agent_id: 'A1' }).decision, 'block');
});
test('MS5 the beginning of a model id matches, and the longest match wins whatever the order', () => {
  for (const models of [{ 'claude-opus': { softTokens: 110000 }, 'claude-opus-5-6': { softTokens: 120000 } }, { 'claude-opus-5-6': { softTokens: 120000 }, 'claude-opus': { softTokens: 110000 } }]) {
    const cfg = { ...GENERAL, models };
    assert.strictEqual(L.configFor('claude-opus-5-6-20261201', cfg).softTokens, 120000);
    assert.strictEqual(L.configFor('claude-opus-5-5', cfg).softTokens, 110000);
    assert.strictEqual(L.configFor('claude-fable-5-2', cfg).softTokens, 100000);
    assert.strictEqual(L.configFor(null, cfg).softTokens, 100000);
  }
  assert.strictEqual(L.configFor('claude-opus-5-6', { ...GENERAL, models: { '': { softTokens: 1 } } }).softTokens, 100000, 'an empty name is not every model');
});
test('MS6 only the limits come from an entry; the other keys stay general', () => {
  const c = L.configFor('m1', { ...GENERAL, enabled: true, model: 'x', models: { m1: { softTokens: 120000, renudgeTokens: 7000, enabled: false, model: 'y' } } });
  assert.deepStrictEqual([c.softTokens, c.hardTokens, c.renudgeTokens, c.enabled, c.model], [120000, 150000, 7000, true, 'x']);
});
test('MS7 sizes that cannot work are not used: the model keeps the general ones, and status says why', () => {
  const bad = { hard: { softTokens: 160000 }, ceil: { ceilingTokens: 150000 }, text: { softTokens: '120K' }, none: null };
  const cfg = { ...GENERAL, models: bad };
  for (const m of Object.keys(bad)) assert.deepStrictEqual(L.configFor(m, cfg), cfg, m);
  assert.strictEqual(L.modelProblems(cfg).length, 4);
  assert.deepStrictEqual(L.modelProblems({ ...GENERAL, models: { ok: BIG } }), []);
  assert.deepStrictEqual(L.modelProblems(GENERAL), []);
  const out = cli(mkHome({ models: bad }), 'status').stdout;
  assert.match(out, /hard: .*hard limit \(150000\) must be above the soft limit \(160000\)/);
});
test('MS8 status shows the limits of each named model', () => {
  const out = cli(mkHome({ models: { 'claude-opus-5-6': BIG } }), 'status').stdout;
  assert.match(out, /soft 100K hard 150K/);
  assert.match(out, /claude-opus-5-6: soft 300K hard 400K/);
});
test('MS9 migrate false for a model leaves its sessions where they are; the move stays on for the others', () => {
  const home = mkHome({ model: 'claude-opus-5-6', migrate: true, models: { 'claude-fable-5-2': { migrate: false } } });
  assert.strictEqual(post(home, 'claude-fable-5-2', [40000, 60000]), null);
  assert.match(post(home, 'claude-opus-5-5', [40000, 60000]).hookSpecificOutput.additionalContext, /MODEL MOVE/);
});
