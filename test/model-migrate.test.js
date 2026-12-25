'use strict';
// `autosplit.js migrate <model>`: config.model pins the model every continuation starts on (over the one the old session
// ran); config.migrate makes every session still on another model hand over at its next tool call, however small.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'hook.js');
const homes = [];
process.on('exit', () => { for (const d of homes) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function mkHome(cfg = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-mm-'));
  homes.push(home);
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ quietSeconds: 0, launchMode: 'headless', launchGapSeconds: 0, ...cfg }));
  return home;
}
function transcript(home, model, ctxs) {
  const f = path.join(home, 'sess.jsonl');
  fs.writeFileSync(f, ctxs.map((c) => JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date().toISOString(), message: { id: 'm' + Math.random(), model, role: 'assistant', content: [], usage: { input_tokens: 1, cache_read_input_tokens: c - 1, cache_creation_input_tokens: 0, output_tokens: 10 } } })).join('\n') + '\n');
  return f;
}
function post(home, t) {
  const trust = path.join(home, 'hook-trust.json');
  fs.writeFileSync(trust, JSON.stringify({ projects: { [home.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true } } }));
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'S1', transcript_path: t, cwd: home, permission_mode: 'auto', tool_name: 'Bash' }), env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: '', CLAUDE_CODE_ENVIRONMENT_KIND: '', AUTOSPLIT_CLAUDE_JSON: trust }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home, 'logs', 'hook-errors.log')), 'hook internal error');
  return r.stdout ? JSON.parse(r.stdout) : null;
}
function freshLib(home) {
  process.env.AUTOSPLIT_HOME = home;
  for (const m of ['../lib', '../conductor']) delete require.cache[require.resolve(m)];
  return require('../lib');
}

test('MM1 migrate on: a small session on another model is asked to hand over, naming the new model', () => {
  const home = mkHome({ model: 'claude-opus-5-6', migrate: true });
  const r = post(home, transcript(home, 'claude-opus-5-5', [40000, 60000]));
  assert.ok(r && r.hookSpecificOutput, 'expected a hand-over nudge');
  assert.match(r.hookSpecificOutput.additionalContext, /claude-opus-5-6/);
  assert.match(r.hookSpecificOutput.additionalContext, /handoffs[\\/]+S1\.json/);
});
test('MM2 migrate on: a session already on the target model is left alone', () => {
  const home = mkHome({ model: 'claude-opus-5-6', migrate: true });
  assert.strictEqual(post(home, transcript(home, 'claude-opus-5-6', [40000, 60000])), null);
});
test('MM3 model set but migrate off: small sessions are not nudged', () => {
  const home = mkHome({ model: 'claude-opus-5-6' });
  assert.strictEqual(post(home, transcript(home, 'claude-opus-5-5', [40000, 60000])), null);
});
test('MM4 migrate never blocks: a small session gets a note, not a refusal', () => {
  const home = mkHome({ model: 'claude-opus-5-6', migrate: true });
  const r = post(home, transcript(home, 'claude-opus-5-5', [40000, 60000]));
  assert.notStrictEqual(r.decision, 'block');
});
test('MM5 chainModel: config.model wins over the model the old session ran', () => {
  const home = mkHome({ model: 'claude-opus-5-6' });
  const L = freshLib(home);
  assert.strictEqual(L.chainModel({ model: 'claude-opus-5-5' }, L.config()), 'claude-opus-5-6');
  assert.strictEqual(L.chainModel({ model: 'claude-opus-5-5' }, { ...L.config(), model: null }), 'claude-opus-5-5');
});
test('MM6 a bridge continuation asks create_session for the pinned model', () => {
  const home = mkHome({ model: 'claude-opus-5-6' });
  const L = freshLib(home);
  const a = L.bridgeArgs({ id: 'c1', cwd: home, goal: 'g', summary: 's', model: 'claude-opus-5-5', host: { n: 2 }, queue: [{ title: 'T', prompt: 'P' }], runs: [] }, L.config());
  assert.strictEqual(a.model, 'claude-opus-5-6');
});
test('MM7 `autosplit migrate <model>` pins the model and turns migrate on, keeping other keys; `migrate off` turns it off', () => {
  const home = mkHome({ softTokens: 123456 });
  const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'autosplit.js'), ...a], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1' }, encoding: 'utf8' });
  const cfg = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.strictEqual(run('migrate', 'claude-opus-5-6').status, 0);
  assert.deepStrictEqual([cfg().model, cfg().migrate, cfg().softTokens], ['claude-opus-5-6', true, 123456]);
  assert.strictEqual(run('migrate', 'off').status, 0);
  assert.deepStrictEqual([cfg().model, cfg().migrate], ['claude-opus-5-6', false]);
});
