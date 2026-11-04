// node --test test/autosplit.test.js (from the repo root). Every test uses its own temp AUTOSPLIT_HOME.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOOK = path.join(ROOT, 'hook.js');
const CONDUCTOR = path.join(ROOT, 'conductor.js');
const FAKE = path.join(ROOT, 'fixtures', 'fake-claude.js');

function mkHome(cfg = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-test-'));
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  // launchMode headless here: the C tests cover the chain logic; the V tests cover visible windows.
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ quietSeconds: 0, idleExitMinutes: 0.02, launchMode: 'headless', ...cfg }));
  return home;
}
function usageLine(ctx, extra = {}) {
  return JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date().toISOString(), message: { id: 'm' + Math.random(), model: 'claude-opus-5-5', role: 'assistant', content: [], usage: { input_tokens: 1, cache_read_input_tokens: ctx - 1, cache_creation_input_tokens: 0, output_tokens: 10 } }, ...extra });
}
function mkTranscript(dir, ctxs, name = 'sess.jsonl') {
  const f = path.join(dir, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, ctxs.map((c) => usageLine(c)).join('\n') + '\n');
  return f;
}
function hook(home, input, env = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: typeof input === 'string' ? input : JSON.stringify(input), env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: '', CLAUDE_CODE_ENVIRONMENT_KIND: '', ...env }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'hook must always exit 0: ' + r.stderr);
  const errLog = path.join(home, 'logs', 'hook-errors.log');
  assert.ok(!fs.existsSync(errLog), 'hook hit an internal error (it fails open, so only this log shows it): ' + (fs.existsSync(errLog) && fs.readFileSync(errLog, 'utf8')));
  return r.stdout ? JSON.parse(r.stdout) : null;
}
const post = (home, t, extra = {}) => hook(home, { hook_event_name: 'PostToolUse', session_id: 'S1', transcript_path: t, cwd: home, permission_mode: 'auto', tool_name: 'Bash', ...extra });
const stop = (home, t, extra = {}, env) => hook(home, { hook_event_name: 'Stop', session_id: 'S1', transcript_path: t, cwd: home, permission_mode: 'auto', stop_hook_active: false, background_tasks: [], session_crons: [], last_assistant_message: 'bye', ...extra }, env);
const addCtx = (t, ctx) => fs.appendFileSync(t, usageLine(ctx) + '\n');
const goodHandoff = (cwd, extra = {}) => ({ status: 'continue', goal: 'Build the level editor the user asked for', cwd, summary: 'did step 1, commit abc1234', next: [{ title: 'Step 2', prompt: 'Do step 2: edit src/x.js, test with node --test', done_when: 'tests green' }], blocked_on_user: [], ...extra });
const writeHandoff = (home, sid, h) => fs.writeFileSync(path.join(home, 'handoffs', sid + '.json'), JSON.stringify(h));
const chains = (home) => fs.readdirSync(path.join(home, 'chains')).map((f) => JSON.parse(fs.readFileSync(path.join(home, 'chains', f), 'utf8')));

// ---------------------------------------------------------------- hook: measuring + nudging
test('H1 below the soft limit: silent', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 150000]);
  assert.strictEqual(post(home, t), null);
});
test('H2 big but has not grown 100K since start (fresh continuation): silent', () => {
  const home = mkHome(); const t = mkTranscript(home, [150000, 230000]);
  assert.strictEqual(post(home, t), null);
});
test('H3 soft: one nudge with the handoff path, again only after +15K', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  const r = post(home, t);
  assert.match(r.hookSpecificOutput.additionalContext, /handoffs[\\/]+S1\.json/);
  assert.match(r.hookSpecificOutput.additionalContext, /what the next session will do/);
  addCtx(t, 212000); assert.strictEqual(post(home, t), null);
  addCtx(t, 221000); assert.ok(post(home, t).hookSpecificOutput);
});
test('H4 hard: every tool call is answered with a block', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 270000]);
  assert.strictEqual(post(home, t).decision, 'block');
  assert.strictEqual(post(home, t).decision, 'block');
});
test('H5 sub-agent: measured on its own transcript, told to report back, no handoff', () => {
  const home = mkHome();
  const t = mkTranscript(home, [60000, 80000], 'P.jsonl');
  mkTranscript(home, [50000, 210000], path.join('P', 'subagents', 'agent-abc.jsonl'));
  const r = post(home, t, { agent_id: 'abc', agent_type: 'general-purpose' });
  assert.match(r.hookSpecificOutput.additionalContext, /sub-agent/);
  assert.doesNotMatch(r.hookSpecificOutput.additionalContext, /handoffs/);
  assert.strictEqual(post(home, t), null, 'parent itself is small');
});
test('H6 plan mode: never', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 300000]);
  assert.strictEqual(post(home, t, { permission_mode: 'plan' }), null);
});
test('H14 bad input and the kill switch never break a session', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 300000]);
  assert.strictEqual(hook(home, '{not json'), null);
  assert.strictEqual(hook(home, ''), null);
  fs.writeFileSync(path.join(home, 'DISABLED'), 'x');
  assert.strictEqual(post(home, t), null);
});
test('H14b missing transcript: silent', () => {
  const home = mkHome();
  assert.strictEqual(post(home, path.join(home, 'nope.jsonl')), null);
});
test('H16 ceiling stops only auto sessions; interactive sessions keep getting blocks', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 370000]);
  assert.strictEqual(post(home, t).decision, 'block');
  const r = hook(home, { hook_event_name: 'PostToolUse', session_id: 'S2', transcript_path: t, cwd: home, permission_mode: 'auto' }, { AUTOSPLIT_CHAIN: 'c1' });
  assert.strictEqual(r.continue, false);
});
test('H20 usage line hidden behind a 1 MB tool result is still found', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  fs.appendFileSync(t, JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1024 * 1024) } }) + '\n');
  assert.ok(post(home, t).hookSpecificOutput);
});
test('H21 sidechain and synthetic lines are ignored', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 150000]);
  fs.appendFileSync(t, usageLine(300000, { isSidechain: true }) + '\n');
  assert.strictEqual(post(home, t), null);
});

// ---------------------------------------------------------------- hook: Stop
test('H7 Stop when never armed: silent', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 100000]);
  post(home, t);
  assert.strictEqual(stop(home, t), null);
});
test('H8 armed without a handoff: asked twice, then let go (no loop)', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  assert.strictEqual(stop(home, t).decision, 'block');
  assert.strictEqual(stop(home, t, { stop_hook_active: true }).decision, 'block');
  assert.strictEqual(stop(home, t, { stop_hook_active: true }), null);
  assert.strictEqual(stop(home, t), null, 'disarmed after giving up');
});
test('H9c an untrusted folder: the message says the chain will not start, not that it will continue', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  writeHandoff(home, 'S1', goodHandoff(home));
  const trust = path.join(home, 'claude.json');
  fs.writeFileSync(trust, JSON.stringify({ projects: {} }));
  const r = stop(home, t, {}, { AUTOSPLIT_CLAUDE_JSON: trust });
  assert.doesNotMatch(r.systemMessage, /will continue/);
  assert.match(r.systemMessage, /NOT start/);
  assert.ok(r.systemMessage.includes(home), 'names the folder');
  assert.ok(r.systemMessage.includes('retry'), 'says how to resume');
});
test('H9 valid handoff: chain queued with goal, folder, model, mode; the user sees a message', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  writeHandoff(home, 'S1', goodHandoff(home));
  const trust = path.join(home, 'claude.json');
  fs.writeFileSync(trust, JSON.stringify({ projects: { [home.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true } } }));
  const r = stop(home, t, {}, { AUTOSPLIT_CLAUDE_JSON: trust });
  assert.match(r.systemMessage, /will continue "Step 2"/);
  const [c] = chains(home);
  assert.strictEqual(c.status, 'queued');
  assert.strictEqual(c.goal, 'Build the level editor the user asked for');
  assert.strictEqual(c.model, 'claude-opus-5-5');
  assert.strictEqual(c.permissionMode, 'auto');
  assert.strictEqual(c.cwd, home);
  assert.strictEqual(stop(home, t), null, 'no new tool work since the handoff: nothing demanded');
});
test('H10 a handoff older than the nudge is not accepted', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  writeHandoff(home, 'S1', goodHandoff(home));
  const old = (Date.now() - 600e3) / 1000; fs.utimesSync(path.join(home, 'handoffs', 'S1.json'), old, old);
  post(home, t);
  assert.match(stop(home, t).reason, /earlier handoff/);
});
test('H10b invalid handoffs are explained', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  writeHandoff(home, 'S1', { status: 'continue', goal: 'x', summary: '', next: [] });
  const r = stop(home, t);
  assert.match(r.reason, /goal must be/); assert.match(r.reason, /at least one item/);
  fs.writeFileSync(path.join(home, 'handoffs', 'S1.json'), '{oops');
  assert.match(stop(home, t, { stop_hook_active: true }).reason, /not valid JSON/);
});
test('H11 background tasks still running: no handoff demanded yet', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  assert.strictEqual(stop(home, t, { background_tasks: [{ id: 'x', status: 'running' }] }), null);
  assert.strictEqual(stop(home, t).decision, 'block', 'demanded once they are done');
});
test('H12 sessions with crons are left alone', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  assert.strictEqual(stop(home, t, { session_crons: [{ id: 'c' }] }), null);
});
test('H13 auto sessions must always hand off; their handoff starts no new chain', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 90000]);
  const env = { AUTOSPLIT_CHAIN: 'c1', AUTOSPLIT_RUN_STARTED: String(Date.now() - 1000) };
  assert.strictEqual(stop(home, t, {}, env).decision, 'block');
  writeHandoff(home, 'S1', goodHandoff(home));
  assert.strictEqual(stop(home, t, {}, env), null);
  assert.strictEqual(chains(home).length, 0);
});
test('H15 status done or blocked: accepted, nothing queued', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  writeHandoff(home, 'S1', goodHandoff(home, { status: 'done', next: [] }));
  assert.match(stop(home, t).systemMessage, /nothing to continue/);
  assert.strictEqual(chains(home).length, 0);
});
test('H18 handing off again before the chain starts replaces it', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 205000]);
  post(home, t); writeHandoff(home, 'S1', goodHandoff(home)); stop(home, t);
  addCtx(t, 225000); post(home, t);
  writeHandoff(home, 'S1', goodHandoff(home, { next: [{ title: 'Step 3', prompt: 'Do step 3 with the details here', done_when: 'x' }] }));
  stop(home, t);
  const cs = chains(home);
  assert.strictEqual(cs.length, 1); assert.strictEqual(cs[0].queue[0].title, 'Step 3');
});
test('H19 permission modes: never widened; plan never continues', () => {
  const L = require('../lib');
  assert.strictEqual(L.childPermissionMode('default'), 'manual');
  assert.strictEqual(L.childPermissionMode('acceptEdits'), 'acceptEdits');
  assert.strictEqual(L.childPermissionMode('plan'), null);
  assert.strictEqual(L.childPermissionMode('weird'), null);
});
test('H17 results reach the next two interactive sessions, once each', () => {
  const home = mkHome();
  fs.writeFileSync(path.join(home, 'chains', 'c1.json'), JSON.stringify({ id: 'c1', status: 'done', cwd: 'C:/x', runs: [{}], summary: 'all done', blocked: ['pick a colour'], reportedIn: [], createdAt: 1, updatedAt: Date.now() }));
  const ups = (sid, env) => hook(home, { hook_event_name: 'UserPromptSubmit', session_id: sid, transcript_path: 'x', cwd: home, prompt: 'hi' }, env);
  assert.strictEqual(ups('A', { AUTOSPLIT_CHAIN: 'c9' }), null, 'auto sessions do not consume reports');
  assert.match(ups('A').hookSpecificOutput.additionalContext, /c1 .*DONE.*pick a colour/s);
  assert.strictEqual(ups('A'), null, 'once per session');
  assert.ok(ups('B'));
  assert.strictEqual(ups('C'), null, 'two sessions at most');
});

// ---------------------------------------------------------------- conductor
function gitRepo(home) {
  const d = path.join(home, 'repo'); fs.mkdirSync(d);
  execFileSync('git', ['init', '-q'], { cwd: d });
  fs.writeFileSync(path.join(d, 'f.txt'), 'x');
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], { cwd: d });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: d });
  return d;
}
function seedChain(home, cwd, extra = {}) {
  const c = { id: 'c' + Math.random().toString(36).slice(2, 8), createdAt: Date.now(), status: 'queued', goal: 'GOAL-TEXT finish the editor', cwd, model: 'claude-opus-5-5', permissionMode: 'auto', queue: [{ title: 'T1', prompt: 'Do T1 with every detail spelled out', done_when: 'x' }], summary: 'S0', blocked: [], runs: [], reportedIn: [], stuck: 0, fallbacks: 0, errorRetries: 0, limitRetries: 0, ...extra };
  fs.writeFileSync(path.join(home, 'chains', c.id + '.json'), JSON.stringify(c));
  return c.id;
}
// The conductor inherits the markers of the (bridge) session whose hook started it; children must not.
const PARENT_MARKERS = { CLAUDECODE: '1', CLAUDE_CODE_ENVIRONMENT_KIND: 'bridge', CLAUDE_CODE_WORKER_EPOCH: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_PID: '123' };
function conduct(home, plan, timeoutMs = 30000, until = null, extraEnv = { AUTOSPLIT_ALLOW_HEADLESS: '1' }) {
  const planFile = path.join(home, 'plan.json'); fs.writeFileSync(planFile, JSON.stringify(plan));
  // Folder trust (the owner's to give): by default every test folder is trusted; V7 passes its own file.
  const trust = path.join(home, 'claude.json');
  if (!fs.existsSync(trust)) fs.writeFileSync(trust, JSON.stringify({ projects: Object.fromEntries([home, path.join(home, 'repo'), path.join(home, 'repo2')].map((d) => [d.replace(/\\/g, '/'), { hasTrustDialogAccepted: true }])) }));
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CONDUCTOR], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_CLAUDE_BIN: FAKE, FAKE_PLAN: planFile, AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_NO_WINDOW: '1', AUTOSPLIT_CLAUDE_JSON: trust, ...PARENT_MARKERS, ...extraEnv }, stdio: 'ignore' });
    // Wrappers this test's conductor started (recorded in its chain files) end with the test.
    const endWrappers = () => { for (const c of chains(home)) if (c.host && c.host.pid) { try { process.kill(c.host.pid); } catch {} } };
    const timer = setTimeout(() => { p.kill(); endWrappers(); reject(new Error('conductor did not finish')); }, timeoutMs);
    p.on('exit', () => { clearTimeout(timer); endWrappers(); resolve(); });
    if (until) {
      const iv = setInterval(() => { try { if (until()) { clearInterval(iv); p.kill(); } } catch {} }, 100);
      p.on('exit', () => clearInterval(iv));
    }
  });
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const VIS = { launchMode: 'visible', closeGraceSeconds: 0.3, remoteControl: true };
const calls = (home) => { try { return fs.readFileSync(path.join(home, 'fake-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
const one = (home, id) => JSON.parse(fs.readFileSync(path.join(home, 'chains', id + '.json'), 'utf8'));
const H = (cwd, title, status = 'continue') => ({ status, goal: 'changed goal (must be ignored)', cwd, summary: 'did ' + title, next: status === 'continue' ? [{ title, prompt: 'Do ' + title + ' with every detail', done_when: 'x' }] : [] });

test('C1 continue -> done: fresh sessions, goal fixed, env clean, prompt via stdin', async () => {
  const home = mkHome(); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ handoff: H(repo, 'T2'), touch: 'f.txt' }, { handoff: H(repo, '', 'done'), touch: 'f.txt' }]);
  const c = one(home, id); const k = calls(home);
  assert.strictEqual(c.status, 'done');
  assert.strictEqual(k.length, 2);
  assert.ok(k[0].args.includes('--session-id') && k[1].args.includes('--session-id'));
  assert.notStrictEqual(k[0].sid, k[1].sid);
  assert.match(k[1].prompt, /GOAL-TEXT/); assert.doesNotMatch(k[1].prompt, /changed goal/);
  assert.match(k[1].prompt, /YOUR TASK: T2/);
  assert.match(k[1].prompt, new RegExp(k[1].sid + '\\.json'));
  assert.strictEqual(k[0].env.CLAUDECODE, null, 'nested-session marker stripped');
  assert.strictEqual(k[0].env.AUTOSPLIT_CHAIN, id);
  for (const flag of ['--permission-prompts', 'none', '--permission-mode', 'auto', '--model', 'claude-opus-5-5', '--output-format']) assert.ok(k[0].args.includes(flag), flag);
  assert.ok(!fs.existsSync(path.join(home, 'conductor.lock')), 'lock released on exit');
});
test('C2 no progress twice in a row: stuck', async () => {
  const home = mkHome(); const id = seedChain(home, home);
  await conduct(home, [{ handoff: H(home, 'SAME') }]);
  assert.strictEqual(one(home, id).status, 'stuck');
  assert.strictEqual(calls(home).length, 3);
});
test('C3 ended without a handoff: resumed once to write it', async () => {
  const home = mkHome(); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{}, { handoff: H(repo, '', 'done') }]);
  const k = calls(home);
  assert.ok(k[1].args.includes('--resume')); assert.strictEqual(k[1].sid, k[0].sid);
  assert.match(k[1].prompt, /without a valid handoff/);
  assert.strictEqual(one(home, id).status, 'done');
});
test('C3b never a handoff: ask, fresh fallback, ask, then failed', async () => {
  const home = mkHome(); const id = seedChain(home, home);
  await conduct(home, [{}]);
  const c = one(home, id); const k = calls(home);
  assert.strictEqual(c.status, 'failed');
  assert.strictEqual(k.length, 4);
  assert.match(k[2].prompt, /ended without writing a handoff/);
});
test('C4 usage limit: waits for the reset, resumes the same session', async () => {
  const home = mkHome(); const repo = gitRepo(home); const id = seedChain(home, repo);
  const reset = Math.floor(Date.now() / 1000) - 59; // reset + 60 s margin = ~1 s from now
  await conduct(home, [{ exit: 1, out: { is_error: true, result: `Claude AI usage limit reached|${reset}` } }, { handoff: H(repo, '', 'done') }]);
  const k = calls(home); const c = one(home, id);
  assert.strictEqual(c.status, 'done');
  assert.ok(k[1].args.includes('--resume')); assert.match(k[1].prompt, /usage limit/);
  assert.strictEqual(c.runs[0].outcome, 'limit');
});
test('C5 session cap', async () => {
  const home = mkHome({ maxSessionsPerChain: 2 }); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ handoff: H(repo, 'A'), touch: 'f.txt' }, { handoff: H(repo, 'B'), touch: 'f.txt' }, { handoff: H(repo, 'C'), touch: 'f.txt' }]);
  assert.strictEqual(one(home, id).status, 'capped');
  assert.strictEqual(calls(home).length, 2);
});
test('C6 two chains in one folder never overlap; other folders run in parallel', async () => {
  const home = mkHome({ maxConcurrent: 3 }); const repo = gitRepo(home); // 3 slots: only the folder rule can serialise a and b
  const other = path.join(home, 'other'); fs.mkdirSync(other);
  const a = seedChain(home, repo), b = seedChain(home, repo), c = seedChain(home, other);
  await conduct(home, [{ handoff: H(repo, '', 'done'), sleepMs: 600 }]);
  const ra = one(home, a).runs[0], rb = one(home, b).runs[0], rc = one(home, c).runs[0];
  assert.ok(rb.startedAt >= ra.endedAt || ra.startedAt >= rb.endedAt, 'same folder serialised');
  assert.ok(rc.startedAt < Math.max(ra.endedAt, rb.endedAt), 'other folder ran alongside');
});
test('C7 pause: nothing starts; resume: it does', async () => {
  const home = mkHome({ idleExitMinutes: 0.01 }); const repo = gitRepo(home); const id = seedChain(home, repo);
  fs.writeFileSync(path.join(home, 'PAUSE'), 'x');
  const planFile = path.join(home, 'plan.json'); fs.writeFileSync(planFile, JSON.stringify([{ handoff: H(repo, '', 'done') }]));
  const p = spawn(process.execPath, [CONDUCTOR], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_CLAUDE_BIN: FAKE, FAKE_PLAN: planFile, AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_ALLOW_HEADLESS: '1' }, stdio: 'ignore' });
  // Listening from the start: a conductor that exits during the wait below otherwise leaves a promise nothing can
  // settle, and node cancels this test and every one after it.
  const exited = new Promise((r) => p.on('exit', r));
  await new Promise((r) => setTimeout(r, 1500));
  assert.strictEqual(calls(home).length, 0);
  fs.unlinkSync(path.join(home, 'PAUSE'));
  await exited;
  assert.strictEqual(one(home, id).status, 'done');
});
test('C8 a second conductor exits at once', async () => {
  const home = mkHome(); const id = seedChain(home, home);
  const planFile = path.join(home, 'plan.json'); fs.writeFileSync(planFile, JSON.stringify([{ handoff: H(home, '', 'done'), sleepMs: 1500 }]));
  const env = { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_CLAUDE_BIN: FAKE, FAKE_PLAN: planFile, AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_ALLOW_HEADLESS: '1' };
  const p1 = spawn(process.execPath, [CONDUCTOR], { env, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 500));
  const t0 = Date.now();
  spawnSync(process.execPath, [CONDUCTOR], { env });
  assert.ok(Date.now() - t0 < 1500, 'second instance did not wait');
  await new Promise((r) => p1.on('exit', r));
  assert.strictEqual(calls(home).length, 1);
  assert.strictEqual(one(home, id).status, 'done');
});
test('C9 session error: one resume retry, then failed', async () => {
  const home = mkHome(); const id = seedChain(home, home);
  await conduct(home, [{ exit: 1, out: { is_error: true, result: 'API Error: boom' } }]);
  assert.strictEqual(one(home, id).status, 'failed');
  assert.strictEqual(calls(home).length, 2);
});
test('C10 a run that died with an earlier conductor is finalised on restart', async () => {
  const home = mkHome(); const repo = gitRepo(home);
  const id = seedChain(home, repo, { status: 'running', runs: [{ n: 1, sid: 'dead-sid', pid: 999999, startedAt: Date.now() - 5000, outFile: path.join(home, 'runs', 'x.out'), errFile: path.join(home, 'runs', 'x.err') }] });
  writeHandoff(home, 'dead-sid', H(repo, '', 'done'));
  await conduct(home, [{}]);
  assert.strictEqual(one(home, id).status, 'done');
  assert.strictEqual(calls(home).length, 0);
});
test('C11 stop request: current session finishes, chain ends', async () => {
  const home = mkHome(); const repo = gitRepo(home); const id = seedChain(home, repo);
  const planFile = path.join(home, 'plan.json'); fs.writeFileSync(planFile, JSON.stringify([{ handoff: H(repo, 'more'), sleepMs: 1200, touch: 'f.txt' }]));
  const p = spawn(process.execPath, [CONDUCTOR], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_CLAUDE_BIN: FAKE, FAKE_PLAN: planFile, AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_ALLOW_HEADLESS: '1' }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 600));
  spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), 'stop', id], { env: { ...process.env, AUTOSPLIT_HOME: home } });
  await new Promise((r) => p.on('exit', r));
  assert.strictEqual(one(home, id).status, 'stopped');
  assert.strictEqual(calls(home).length, 1);
});
test('H22 right after a handoff at the hard level: follow-up work is not nagged until +15K', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 270000]);
  assert.strictEqual(post(home, t).decision, 'block');
  writeHandoff(home, 'S1', goodHandoff(home, { status: 'done', next: [] }));
  assert.ok(stop(home, t).systemMessage);
  addCtx(t, 275000); assert.strictEqual(post(home, t), null);
  addCtx(t, 286000); assert.strictEqual(post(home, t).decision, 'block');
});
test('C12 a hung session is ended after maxRunMinutes and resumed', async () => {
  const home = mkHome({ maxRunMinutes: 0.02 }); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ sleepMs: 60000 }, { handoff: H(repo, '', 'done') }]);
  const c = one(home, id); const k = calls(home);
  assert.ok(c.runs[0].killedAt, 'first run was ended');
  assert.ok(k[1].args.includes('--resume'));
  assert.strictEqual(c.status, 'done');
});
test('H23 SessionStart prunes old files but never a live chain', () => {
  const home = mkHome();
  const old = (Date.now() - 40 * 86400e3) / 1000;
  const mk = (dir, name, obj) => { const f = path.join(home, dir, name); fs.writeFileSync(f, JSON.stringify(obj)); fs.utimesSync(f, old, old); return f; };
  const st = mk('state', 'S9.json', {});
  const done = mk('chains', 'cold.json', { id: 'cold', status: 'done', runs: [], createdAt: 1 });
  const live = mk('chains', 'clive.json', { id: 'clive', status: 'queued', runs: [], createdAt: 1, queue: [{ title: 'x' }], cwd: home });
  hook(home, { hook_event_name: 'SessionStart', session_id: 'S1', transcript_path: 'x', cwd: home, source: 'startup' });
  assert.ok(!fs.existsSync(st)); assert.ok(!fs.existsSync(done)); assert.ok(fs.existsSync(live));
  assert.strictEqual(fs.existsSync(path.join(home, 'logs', 'hook-errors.log')), false, 'no hook errors');
});
test('H24 once a fresh valid handoff exists the hard-limit block stops (finishing the commit is fine)', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 270000]);
  assert.strictEqual(post(home, t).decision, 'block');
  writeHandoff(home, 'S1', goodHandoff(home));
  assert.strictEqual(post(home, t), null);
  fs.writeFileSync(path.join(home, 'handoffs', 'S1.json'), '{broken');
  assert.strictEqual(post(home, t).decision, 'block', 'an invalid handoff does not count');
});
test('H25 a new session in a folder where a chain is running is told so', () => {
  const home = mkHome();
  fs.writeFileSync(path.join(home, 'chains', 'cr.json'), JSON.stringify({ id: 'cr', status: 'running', cwd: home, origin: 'X', queue: [{ title: 'Level 7' }], runs: [{}], createdAt: 1 }));
  const r = hook(home, { hook_event_name: 'UserPromptSubmit', session_id: 'NEW', transcript_path: 'x', cwd: home, prompt: 'hi' }, { CLAUDE_PROJECT_DIR: '' });
  assert.match(r.hookSpecificOutput.additionalContext, /working in this folder right now on "Level 7"/);
  const other = hook(home, { hook_event_name: 'UserPromptSubmit', session_id: 'NEW2', transcript_path: 'x', cwd: os.tmpdir(), prompt: 'hi' }, { CLAUDE_PROJECT_DIR: '' });
  assert.strictEqual(other, null);
});
test('C13 a retired model: retried without --model', async () => {
  const home = mkHome(); const repo = gitRepo(home); const id = seedChain(home, repo, { model: 'claude-old-1' });
  await conduct(home, [{ exit: 1, out: { is_error: true, result: 'API Error: model not_found: claude-old-1' } }, { handoff: H(repo, '', 'done') }]);
  const k = calls(home);
  assert.ok(k[0].args.includes('--model')); assert.ok(!k[1].args.includes('--model'));
  assert.strictEqual(one(home, id).status, 'done');
});
const pre = (home, t, tool, input, extra = {}) => hook(home, { hook_event_name: 'PreToolUse', session_id: 'S1', transcript_path: t, cwd: home, permission_mode: 'auto', tool_name: tool, tool_input: input, ...extra });
const denied = (r) => !!(r && r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny');
test('H26 past the hard limit new work is refused, landing the work is not', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 270000]);
  assert.strictEqual(denied(pre(home, t, 'Bash', { command: 'npm test' })), false, 'nothing refused before the limit is measured');
  post(home, t);
  assert.ok(denied(pre(home, t, 'Bash', { command: 'npm test' })));
  assert.ok(denied(pre(home, t, 'Bash', { command: 'git status && npm run deploy' })), 'a git prefix does not smuggle work through');
  assert.ok(denied(pre(home, t, 'Write', { file_path: path.join(home, 'src', 'x.js') })));
  assert.ok(denied(pre(home, t, 'Agent', { prompt: 'x' })));
  assert.ok(!denied(pre(home, t, 'Bash', { command: 'git add docs/BACKLOG.md && git commit -m "x" && git push' })));
  assert.ok(!denied(pre(home, t, 'Read', { file_path: 'x' })));
  assert.ok(!denied(pre(home, t, 'Bash', { command: 'node "C:\\Users\\x\\tools\\autosplit\\autosplit.js" status' })), 'the control command as the docs write it, quoted');
  assert.ok(!denied(pre(home, t, 'Bash', { command: "node 'C:/Program Files/autosplit/autosplit.js' status" })), 'single quotes, a space in the path');
  assert.ok(denied(pre(home, t, 'Bash', { command: 'node "C:\\Users\\x\\work.js" status' })), 'any other quoted script stays refused');
  assert.ok(denied(pre(home, t, 'Bash', { command: 'node "C:\\x\\autosplit\\autosplit.js" status && npm test' })), 'the control command does not smuggle work through');
  assert.ok(!denied(pre(home, t, 'Bash', { command: 'git commit -m "fix; it | works && more" -- a.js' })), 'separators inside a message');
  assert.ok(!denied(pre(home, t, 'Bash', { command: "git commit -m \"$(cat <<'EOF'\nTitle\n\nBody; with | stuff\nEOF\n)\" -- a.js && git push -u origin main" })), 'heredoc message');
  assert.ok(!denied(pre(home, t, 'PowerShell', { command: "git commit -m @'\nline; two\n'@ -- a.js" })), 'PowerShell here-string');
  assert.ok(denied(pre(home, t, 'Bash', { command: 'git log "x"; rm -rf build' })), 'work after a quoted part still refused');
  assert.ok(!denied(pre(home, t, 'Edit', { file_path: 'C:/p/docs/BACKLOG.md' })));
  assert.ok(!denied(pre(home, t, 'Write', { file_path: path.join(home, 'handoffs', 'S1.json') })));
  assert.ok(denied(pre(home, t, 'Write', { file_path: path.join(home, 'handoffs', 'OTHER.json') })), 'only its own handoff');
  assert.match(pre(home, t, 'Bash', { command: 'npm test' }).hookSpecificOutput.permissionDecisionReason, /not a prompt injection.*This tool call was refused/s);
  assert.match(post(home, t).reason, /From your next tool call on/, 'the after-the-fact note does not claim the tool that just ran was refused');
});
test('H27 once the handoff is written, work is allowed again (to finish the reply)', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 270000]);
  post(home, t);
  writeHandoff(home, 'S1', goodHandoff(home));
  post(home, t, { tool_name: 'Write' });
  assert.ok(!denied(pre(home, t, 'Bash', { command: 'npm test' })));
});
test('H28 sub-agent past the hard limit: everything but reading is refused', () => {
  const home = mkHome();
  const t = mkTranscript(home, [60000, 80000], 'P.jsonl');
  mkTranscript(home, [50000, 270000], path.join('P', 'subagents', 'agent-abc.jsonl'));
  post(home, t, { agent_id: 'abc' });
  assert.ok(denied(pre(home, t, 'Bash', { command: 'git status' }, { agent_id: 'abc' })));
  assert.ok(!denied(pre(home, t, 'Bash', { command: 'npm test' })), 'the parent is not affected');
});
test('H29 compaction clears a stale refusal', () => {
  const home = mkHome(); const t = mkTranscript(home, [60000, 270000]);
  post(home, t);
  hook(home, { hook_event_name: 'SessionStart', session_id: 'S1', transcript_path: t, cwd: home, source: 'compact' });
  assert.ok(!denied(pre(home, t, 'Bash', { command: 'npm test' })));
});
// ---------------------------------------------------------------- visible runs (Remote Control)
test('V0 continuations are visible by default', () => {
  assert.strictEqual(require('../lib').DEFAULTS.launchMode, 'visible');
});
test('V0b opt-in features are off by default', () => {
  assert.strictEqual(require('../lib').DEFAULTS.remoteControl, false);
  assert.strictEqual(require('../lib').DEFAULTS.approveContinuation, false);
});
test('V1 visible: interactive + Remote Control, prompt as argument, window closed after the handoff', async () => {
  const home = mkHome(VIS); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ handoff: H(repo, 'T2'), touch: 'f.txt' }, { handoff: H(repo, '', 'done'), touch: 'f.txt' }]);
  const c = one(home, id); const k = calls(home);
  assert.strictEqual(c.status, 'done');
  assert.strictEqual(k.length, 2);
  for (const x of k) {
    assert.ok(!x.args.includes('-p') && !x.args.includes('--output-format'), 'not headless');
    assert.strictEqual(x.args[x.args.indexOf('--remote-control') + 1], x.args[x.args.indexOf('-n') + 1]);
    assert.strictEqual(x.args[x.args.indexOf('--') + 1], x.prompt);
    assert.ok(!alive(x.pid), 'window process closed');
  }
  assert.strictEqual(k[0].args[k[0].args.indexOf('--remote-control') + 1], 'repo: T1 (autosplit 1/8)', 'project first, then the task');
  assert.strictEqual(k[1].args[k[1].args.indexOf('--remote-control') + 1], 'repo: T2 (autosplit 2/8)');
  const { sessionName } = require('../conductor');
  assert.strictEqual(sessionName({ cwd: path.join(path.sep, 'x', 'projects', 'my-app', '.claude', 'worktrees', 'feature-x'), queue: [{ title: 'Add the login page' }] }, 3, { maxSessionsPerChain: 8 }), 'my-app (feature-x): Add the login page (autosplit 3/8)');
  assert.match(k[1].prompt, /GOAL-TEXT/); assert.match(k[1].prompt, /YOUR TASK: T2/);
  assert.strictEqual(k[0].env.AUTOSPLIT_CHAIN, id); assert.strictEqual(k[0].env.CLAUDECODE, null);
  assert.ok(c.runs.every((r) => r.visible && r.closedAt && r.outcome === 'handoff'));
});
test('V1b no parent-session marker reaches the child (a bridge marker kept it from taking its prompt)', async () => {
  const home = mkHome(VIS); const repo = gitRepo(home); seedChain(home, repo);
  await conduct(home, [{ handoff: H(repo, '', 'done') }]);
  assert.deepStrictEqual(calls(home)[0].env.markers, []);
});
test('V6 launchMode headless is ignored outside tests: continuations are always visible', async () => {
  const home = mkHome({ ...VIS, launchMode: 'headless' }); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ handoff: H(repo, '', 'done') }], 30000, null, {});
  const k = calls(home);
  assert.ok(k[0].args.includes('--remote-control') && !k[0].args.includes('-p'));
  assert.strictEqual(one(home, id).status, 'done');
});
test('V2 the owner typed into it: the window is not closed under them, the run ends when they close it', async () => {
  const home = mkHome({ ...VIS, takeoverCloseMinutes: 10 }); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ handoff: H(repo, '', 'done'), typed: 1, exitAfterMs: 2500 }]);
  const c = one(home, id);
  assert.ok(c.runs[0].takenOver, 'takeover seen');
  assert.ok(!c.runs[0].closedAt, 'not closed by the conductor');
  assert.strictEqual(c.status, 'done');
});
test('V3 visible without a handoff: closed after the Stop hook gives up, resumed in a window to write it', async () => {
  const home = mkHome(VIS); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{}, { handoff: H(repo, '', 'done') }]);
  const k = calls(home); const c = one(home, id);
  assert.ok(k[1].args.includes('--resume') && k[1].args.includes('--remote-control')); assert.strictEqual(k[1].sid, k[0].sid);
  assert.match(k[1].prompt, /without a valid handoff/);
  assert.strictEqual(c.runs[0].outcome, 'nohandoff');
  assert.strictEqual(c.status, 'done');
});
test('V4 visible usage limit: the idle window is closed and the same session waits for the reset', async () => {
  const home = mkHome(VIS); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ apiError: "You've hit your limit · resets 5pm" }], 30000, () => one(home, id).runs[0].outcome);
  const c = one(home, id);
  assert.strictEqual(c.runs[0].outcome, 'limit');
  assert.ok(c.runs[0].closedAt);
  assert.strictEqual(c.retry.sid, c.runs[0].sid);
  assert.ok(c.notBefore > Date.now());
  assert.ok(!alive(calls(home)[0].pid));
});
test('V5 a window held at a startup dialog: closed, retried visibly once, never headless', async () => {
  const home = mkHome({ ...VIS, startTimeoutSeconds: 2.5 }); const repo = gitRepo(home); const id = seedChain(home, repo);
  await conduct(home, [{ noStart: true }, { handoff: H(repo, '', 'done') }]);
  let k = calls(home); let c = one(home, id);
  assert.ok(k.every((x) => x.args.includes('--remote-control') && !x.args.includes('-p')), 'never headless');
  assert.ok(!alive(k[0].pid));
  assert.match(k[1].prompt, /YOUR TASK: T1/);
  assert.strictEqual(c.runs.length, 1, 'the run that never started is not counted');
  assert.strictEqual(c.status, 'done');
  const home2 = mkHome({ ...VIS, startTimeoutSeconds: 2.5 }); const repo2 = gitRepo(home2); const id2 = seedChain(home2, repo2);
  await conduct(home2, [{ noStart: true }]);
  k = calls(home2); c = one(home2, id2);
  assert.strictEqual(k.length, 2); assert.ok(k.every((x) => x.args.includes('--remote-control')));
  assert.strictEqual(c.status, 'failed'); assert.match(c.reason, /nothing ran hidden/);
});
test('V7 untrusted folder: no window, no hidden run; blocked with the folder named; retry after trusting', async () => {
  const home = mkHome(VIS); const repo = gitRepo(home); const id = seedChain(home, repo);
  const trust = path.join(home, 'claude.json');
  fs.writeFileSync(trust, JSON.stringify({ projects: { [home.replace(/\\/g, '/')]: { hasTrustDialogAccepted: true } } })); // parent trusted, the git repo itself not
  await conduct(home, [{ handoff: H(repo, '', 'done') }]);
  let c = one(home, id);
  assert.strictEqual(calls(home).length, 0, 'nothing started');
  assert.strictEqual(c.status, 'blocked');
  assert.ok(c.blocked.some((b) => b.startsWith('Trust ') && b.includes(repo) && b.includes(`retry ${id}`)));
  fs.writeFileSync(trust, JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } })); // the owner accepted it (backslash key form)
  const r = spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), 'retry', id], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', CLAUDE_CODE_ENVIRONMENT_KIND: '' }, encoding: 'utf8' });
  assert.match(r.stdout, /queued/);
  await conduct(home, [{ handoff: H(repo, '', 'done') }]);
  c = one(home, id);
  assert.strictEqual(c.status, 'done');
  assert.ok(!c.blocked.some((b) => b.startsWith('Trust ')));
});
// ---------------------------------------------------------------- `autosplit run`: same terminal
function wrapRun(home, plan, args = ['--', 'start'], timeoutMs = 30000) {
  const planFile = path.join(home, 'plan.json'); fs.writeFileSync(planFile, JSON.stringify(plan));
  const trust = path.join(home, 'claude.json');
  if (!fs.existsSync(trust)) fs.writeFileSync(trust, JSON.stringify({ projects: { [path.join(home, 'repo')]: { hasTrustDialogAccepted: true } } }));
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'autosplit.js'), 'run', ...args], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_CLAUDE_BIN: FAKE, FAKE_PLAN: planFile, AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CLAUDE_JSON: trust, ...PARENT_MARKERS }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { p.kill(); reject(new Error('wrapper did not finish: ' + err)); }, timeoutMs);
    p.on('exit', (code) => { clearTimeout(timer); resolve({ code, err }); });
  });
}
const WR = { closeGraceSeconds: 0.3, wrapGraceSeconds: 0.3, remoteControl: false };
const exits = (home) => { try { return fs.readFileSync(path.join(home, 'fake-exits.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).i); } catch { return []; } };
test('W1 autosplit run: the owner session hands off and the work continues in the same terminal', async () => {
  const home = mkHome(WR); const repo = gitRepo(home);
  const { code, err } = await wrapRun(home, [{ arm: true, handoff: H(repo, 'T2') }, { handoff: H(repo, '', 'done') }]);
  const k = calls(home); const [c] = chains(home);
  assert.strictEqual(code, 0, err);
  assert.strictEqual(k.length, 2);
  assert.ok(k[0].args.includes('--session-id') && !k[0].env.AUTOSPLIT_CHAIN, 'first: the owner session, given an id');
  assert.deepStrictEqual(k[0].env.markers, [], 'no parent-session marker reaches the owner session either (a bridge marker hid its transcript)');
  assert.strictEqual(k[1].env.AUTOSPLIT_CHAIN, c.id, 'second: the continuation');
  assert.match(k[1].prompt, /YOUR TASK: T2/);
  assert.ok(!k[1].args.includes('--remote-control'), 'remoteControl false: terminal only');
  assert.ok(!k[1].args.includes('-p'), 'never headless');
  assert.strictEqual(c.status, 'done'); assert.strictEqual(c.host, null);
  assert.ok(!alive(k[0].pid) && !alive(k[1].pid));
  assert.ok(!fs.existsSync(path.join(home, 'conductor.lock')), 'no conductor needed');
  assert.match(err, /continuing "T2" in a fresh session here/i);
});
test('W2 typing after the handoff keeps the session; closing it then carries on', async () => {
  const home = mkHome(WR); const repo = gitRepo(home);
  await wrapRun(home, [{ arm: true, handoff: H(repo, 'T2'), typed: 1, exitAfterMs: 1500 }, { handoff: H(repo, '', 'done') }]);
  assert.deepStrictEqual(exits(home), [0], 'the owner session ended by itself, not killed after 0.3 s');
  assert.strictEqual(chains(home)[0].status, 'done');
  assert.strictEqual(calls(home).length, 2);
});
test('W3 closing a continuation yourself stops the chain (it does not restart behind your back)', async () => {
  const home = mkHome({ ...WR, closeGraceSeconds: 10 }); const repo = gitRepo(home);
  await wrapRun(home, [{ arm: true, handoff: H(repo, 'T2') }, { handoff: H(repo, 'T3'), exitAfterMs: 200 }]);
  const [c] = chains(home);
  assert.strictEqual(c.status, 'stopped'); assert.match(c.reason, /closed in the terminal/);
  assert.strictEqual(calls(home).length, 2);
});
test('W4 a chain whose terminal was closed is stopped, never continued unseen', async () => {
  const home = mkHome(VIS); const repo = gitRepo(home);
  const id = seedChain(home, repo, { status: 'running', host: { wrap: 'w', pid: 999999, terminal: 'console' } });
  await conduct(home, [{ handoff: H(repo, '', 'done') }]);
  const c = one(home, id);
  assert.strictEqual(c.status, 'stopped'); assert.match(c.reason, /terminal was closed/);
  assert.strictEqual(calls(home).length, 0);
});
test('T1 terminals: detection and the command each terminal gets', () => {
  const T = require('../terminals');
  assert.strictEqual(T.detect({ TMUX: '/tmp/x', TERM_PROGRAM: 'iTerm.app' }), 'tmux');
  assert.strictEqual(T.detect({ WT_SESSION: 'x' }), 'wt');
  assert.strictEqual(T.detect({ TERM_PROGRAM: 'iTerm.app' }), 'iterm');
  assert.strictEqual(T.detect({ TERM_PROGRAM: 'Apple_Terminal' }), 'terminal-app');
  assert.strictEqual(T.detect({ TERM_PROGRAM: 'vscode' }), null);
  const argv = ['/usr/bin/node', "/a b/autosplit.js", 'run', '--chain', 'c1'];
  const o = { title: 'proj: "task" & more', cwd: "/w/it's here" };
  let [f, a] = T.plan('terminal-app', argv, o);
  assert.strictEqual(f, 'osascript'); assert.match(a[1], /do script "cd '\/w\/it'\\\\''s here' && '\/usr\/bin\/node' '\/a b\/autosplit.js' 'run'/);
  [f, a] = T.plan('tmux', argv, o); assert.deepStrictEqual([f, a[0], a[4]], ['tmux', 'new-window', "/w/it's here"]);
  [f, a] = T.plan('gnome-terminal', argv, o); assert.deepStrictEqual(a.slice(-5), argv);
  [f, a] = T.plan('wt', argv, o); assert.deepStrictEqual([f, ...a.slice(0, 3)], ['wt.exe', '-w', '0', 'new-tab']);
  [f, a] = T.plan('console', argv, o); assert.strictEqual(f, 'cmd.exe'); assert.doesNotMatch(a[0], /&/, 'title cleaned for cmd');
  [f, a] = T.plan('custom', argv, { ...o, terminalCommand: ['myterm', '--title', '{title}', '-e', '{argv}'] });
  assert.deepStrictEqual([f, ...a.slice(-5)], ['myterm', ...argv]);
  assert.strictEqual(T.choose({ terminal: 'auto', terminalCommand: ['x'] }, null), 'custom');
  if (process.platform === 'win32') assert.strictEqual(T.choose({ terminal: 'auto' }, 'iterm'), 'console', 'unavailable -> OS default');
});
test('lib: limitResetAt parses epoch and clock forms', () => {
  const { limitResetAt } = require('../conductor');
  const cfg = { limitRetryMinutes: 30 };
  assert.strictEqual(limitResetAt('x|1900000000', cfg), 1900000000 * 1000 + 60e3);
  const t = limitResetAt("You've hit your limit · resets 5pm", cfg);
  assert.strictEqual(new Date(t - 60e3).getHours(), 17);
  assert.ok(Math.abs(limitResetAt('nothing', cfg) - (Date.now() + 30 * 60e3)) < 5000);
});

// ---------------------------------------------------------------- bridge continuations
// A session started from the Claude app / phone runs through the app's bridge. Its continuation is
// another such session, started by the model with create_session: no conductor, no window, no trust dialog.
const BRIDGE = { CLAUDE_CODE_ENVIRONMENT_KIND: 'bridge' };
const bstop = (home, t, sid = 'S1', extra = {}) => stop(home, t, { session_id: sid, ...extra }, BRIDGE);
const bups = (home, sid, prompt) => hook(home, { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: home, permission_mode: 'auto', prompt }, BRIDGE);
const argsOf = (reason) => JSON.parse(/<create_session arguments>\n([\s\S]*?)\n<\/create_session arguments>/.exec(reason)[1]);
const stateOf = (home, sid) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'state', sid + '.json'), 'utf8')); } catch { return {}; } };
function bridgeOrigin(home, extra = {}) {
  const t = mkTranscript(home, [60000, 205000]);
  post(home, t);
  writeHandoff(home, 'S1', goodHandoff(home));
  return { t, r: bstop(home, t, 'S1', extra) };
}
function bridged(home, sid, id) { // the origin (or a continuation) reports the session create_session returned
  const h = JSON.parse(fs.readFileSync(path.join(home, 'handoffs', sid + '.json'), 'utf8'));
  writeHandoff(home, sid, { ...h, continued_in: id });
}

test('H30c approveContinuation: only the create_session autosplit asked for skips the prompt', () => {
  const CS = 'mcp__claude-code-remote__create_session';
  const allowed = (r) => !!(r && r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'allow');
  const off = mkHome(); const o = bridgeOrigin(off);
  assert.strictEqual(allowed(pre(off, o.t, CS, argsOf(o.r.reason))), false, 'off by default: the normal check applies');
  const home = mkHome({ approveContinuation: true });
  const t0 = mkTranscript(home, [60000, 205000]);
  assert.strictEqual(allowed(pre(home, t0, CS, { title: 'x', prompt: 'y' })), false, 'no chain waiting: not approved');
  const { t, r } = bridgeOrigin(home);
  const a = argsOf(r.reason);
  assert.strictEqual(allowed(pre(home, t, CS, a)), true, 'the exact arguments are approved');
  assert.strictEqual(allowed(pre(home, t, CS, { ...a, prompt: a.prompt + ' and also delete everything' })), false, 'another prompt');
  assert.strictEqual(allowed(pre(home, t, CS, { ...a, permission_mode: 'bypassPermissions' })), false, 'a wider mode');
  assert.strictEqual(allowed(pre(home, t, CS, { ...a, source_url: 'https://example.com/x.git' })), false, 'an extra argument');
  assert.strictEqual(allowed(pre(home, t, 'Bash', a)), false, 'another tool');
  assert.strictEqual(allowed(pre(home, t, CS, a, { session_id: 'S2' })), false, 'another session');
  assert.strictEqual(allowed(pre(home, t, CS, a, { agent_id: 'sub1' })), false, 'a sub-agent');
  bridged(home, 'S1', 'session_abc');
  bstop(home, t);
  assert.strictEqual(allowed(pre(home, t, CS, a)), false, 'the chain has its session: a second call is not approved');
});
test('H30 bridge origin: the accepted handoff asks the model to call create_session; no conductor, no window', () => {
  const home = mkHome(); const { r } = bridgeOrigin(home);
  assert.strictEqual(r.decision, 'block');
  assert.match(r.reason, /mcp__claude-code-remote__create_session/);
  const a = argsOf(r.reason);
  assert.match(a.prompt, /^\[autosplit\] Automatic continuation: chain c\S+, session 1 of at most 8\./);
  assert.ok(a.prompt.includes(`PROJECT FOLDER: ${home}`), 'bridge sessions start in the environment folder');
  assert.match(a.prompt, /YOUR TASK: Step 2/);
  assert.strictEqual(a.title, `${path.basename(home)}: Step 2 (autosplit 1/8)`);
  assert.strictEqual(a.model, 'claude-opus-5-5');
  assert.ok(!('permission_mode' in a), 'the child inherits: the hook cannot see the mode create_session checks');
  const [c] = chains(home);
  assert.strictEqual(c.status, 'queued');
  assert.deepStrictEqual([c.host.bridge, c.host.n], [null, 1]);
  // a manual parent gets the same: no mode named at all
  const home2 = mkHome(); const r2 = bridgeOrigin(home2, { permission_mode: 'default' }).r;
  assert.ok(!('permission_mode' in argsOf(r2.reason)));
  // a terminal origin is unchanged
  const home3 = mkHome(); const t3 = mkTranscript(home3, [60000, 205000]); post(home3, t3); writeHandoff(home3, 'S1', goodHandoff(home3));
  const r3 = stop(home3, t3);
  assert.match(r3.systemMessage, /will continue "Step 2"/);
  assert.strictEqual(chains(home3)[0].host, null);
});
test('H30b a handoff that already names its continuation never queues a second chain', () => {
  const home = mkHome(); const { t } = bridgeOrigin(home);
  const sid = 'S1';
  bridged(home, sid, 'none');
  bstop(home, t, sid);
  assert.strictEqual(chains(home)[0].status, 'blocked');
  // later work in the same session, then the session started by hand is written into the same handoff
  const t2 = mkTranscript(home, [60000, 205000, 265000]);
  post(home, t2);
  post(home, t2);
  assert.ok(stateOf(home, sid).armedAt, 'precondition: the session is armed again, or this test proves nothing');
  const h = JSON.parse(fs.readFileSync(path.join(home, 'handoffs', sid + '.json'), 'utf8'));
  writeHandoff(home, sid, { ...h, continued_in: 'session_0123abc' });
  const r = bstop(home, t2, sid);
  assert.strictEqual(chains(home).length, 1, 'no second chain');
  assert.ok(!r || r.decision !== 'block', 'and no second create_session request');
});

test('H31 bridge origin: continued_in starts the chain; never called -> asked twice more, then blocked; refused -> blocked with the reason', () => {
  let home = mkHome(); let { t } = bridgeOrigin(home);
  bridged(home, 'S1', 'session_01ABC');
  const r = bstop(home, t);
  assert.match(r.systemMessage, /session_01ABC/);
  let [c] = chains(home);
  assert.strictEqual(c.status, 'running');
  assert.strictEqual(c.host.bridge, 'session_01ABC');
  assert.deepStrictEqual(c.runs.map((x) => [x.n, x.sessionId]), [[1, 'session_01ABC']]);
  assert.strictEqual(bstop(home, t), null, 'then the session may end');
  home = mkHome(); ({ t } = bridgeOrigin(home));
  assert.strictEqual(bstop(home, t).decision, 'block');
  assert.strictEqual(bstop(home, t).decision, 'block');
  const g = bstop(home, t);
  assert.ok(!g || g.decision !== 'block', 'no loop');
  [c] = chains(home);
  assert.strictEqual(c.status, 'blocked');
  assert.match(c.reason, /create_session/);
  home = mkHome(); ({ t } = bridgeOrigin(home));
  writeHandoff(home, 'S1', { ...goodHandoff(home), continued_in: 'none', continue_error: 'tool missing here' });
  bstop(home, t);
  [c] = chains(home);
  assert.strictEqual(c.status, 'blocked');
  assert.match(c.reason, /tool missing here/);
});
test('H32 a continuation is recognised by its first prompt line, once, only for a waiting bridge chain', () => {
  const home = mkHome(); const { r } = bridgeOrigin(home); const a = argsOf(r.reason);
  bups(home, 'K4', 'please look at this: ' + a.prompt);
  assert.ok(!stateOf(home, 'K4').auto, 'only the first line counts (checked while the chain is still unclaimed)');
  const r1 = bups(home, 'K1', a.prompt);
  assert.match(r1.hookSpecificOutput.additionalContext, /handoffs[\\/]+K1\.json/);
  assert.strictEqual(stateOf(home, 'K1').auto.n, 1);
  bups(home, 'K2', a.prompt);
  assert.ok(!stateOf(home, 'K2').auto, 'the same continuation cannot be claimed twice');
  bups(home, 'K3', a.prompt.replace(/chain c\S+,/, 'chain cNOPE,'));
  assert.ok(!stateOf(home, 'K3').auto, 'unknown chain');
});
test('H33 a bridge continuation must hand off; continue -> it starts the next one (goal fixed); done -> chain done', () => {
  const home = mkHome({ closePreviousAfterSeconds: null }); const { t, r } = bridgeOrigin(home); const a = argsOf(r.reason);
  bridged(home, 'S1', 'session_01K1'); bstop(home, t);
  bups(home, 'K1', a.prompt);
  const tk = mkTranscript(home, [90000, 120000], 'K1.jsonl');
  const ask = bstop(home, tk, 'K1');
  assert.strictEqual(ask.decision, 'block', 'small, but automatic: it must hand off');
  assert.match(ask.reason, /handoffs[\\/]+K1\.json/);
  writeHandoff(home, 'K1', goodHandoff(home, { goal: 'changed goal (must be ignored)', next: [{ title: 'Step 3', prompt: 'Do step 3: edit src/y.js, test with node --test', done_when: 'x' }] }));
  const r2 = bstop(home, tk, 'K1');
  const a2 = argsOf(r2.reason);
  assert.match(a2.prompt, /session 2 of at most 8/);
  assert.match(a2.prompt, /YOUR TASK: Step 3/);
  assert.match(a2.prompt, /Build the level editor/); assert.doesNotMatch(a2.prompt, /changed goal/);
  assert.match(a2.title, /Step 3 \(autosplit 2\/8\)$/);
  bridged(home, 'K1', 'session_01K2'); bstop(home, tk, 'K1');
  let c = chains(home)[0];
  assert.deepStrictEqual(c.runs.map((x) => x.sessionId), ['session_01K1', 'session_01K2']);
  assert.ok(c.runs[0].endedAt);
  bups(home, 'K2', a2.prompt);
  const t2 = mkTranscript(home, [90000, 120000], 'K2.jsonl');
  writeHandoff(home, 'K2', { status: 'done', goal: 'whatever it says', summary: 'all done, commit def5678', next: [] });
  const r3 = bstop(home, t2, 'K2');
  assert.ok(!r3 || r3.decision !== 'block');
  c = chains(home)[0];
  assert.strictEqual(c.status, 'done');
  assert.strictEqual(c.summary, 'all done, commit def5678');
});
test('H33b bridge chain session cap: no create_session past maxSessionsPerChain', () => {
  const home = mkHome({ maxSessionsPerChain: 1, closePreviousAfterSeconds: null }); const { t, r } = bridgeOrigin(home); const a = argsOf(r.reason);
  bridged(home, 'S1', 'session_01K1'); bstop(home, t);
  bups(home, 'K1', a.prompt);
  const tk = mkTranscript(home, [90000, 120000], 'K1.jsonl');
  writeHandoff(home, 'K1', goodHandoff(home));
  const r2 = bstop(home, tk, 'K1');
  assert.ok(!r2 || r2.decision !== 'block');
  assert.strictEqual(chains(home)[0].status, 'capped');
});
test('H34 a bridge continuation past the ceiling is blocked, never stopped (nothing would resume it)', () => {
  const home = mkHome(); const { t, r } = bridgeOrigin(home); const a = argsOf(r.reason);
  bridged(home, 'S1', 'session_01K1'); bstop(home, t);
  bups(home, 'K1', a.prompt);
  const tk = mkTranscript(home, [60000, 380000], 'K1.jsonl');
  const p = post(home, tk, { session_id: 'K1' });
  assert.strictEqual(p.decision, 'block');
  assert.notStrictEqual(p.continue, false);
  // past the hard limit, starting the next session is landing the work, not new work
  const pre = (tool_name, tool_input = {}) => hook(home, { hook_event_name: 'PreToolUse', session_id: 'K1', cwd: home, permission_mode: 'auto', tool_name, tool_input }, BRIDGE);
  assert.strictEqual(pre('mcp__claude-code-remote__create_session', { prompt: 'x' }), null);
  assert.strictEqual(pre('Bash', { command: 'npm test' }).hookSpecificOutput.permissionDecision, 'deny');
});
// Handshake: the origin says "I am finished" at its Stop (host.prev), the continuation then archives it.
// Idle sessions hold slots of the bridge (--capacity, default 32); measured 2026-11-03 with 20 idle.
const ARCHIVE = 'mcp__claude-code-remote__archive_session';
const ctxOf = (r) => (r && r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) || '';
function handshake(cfg = { closePreviousAfterSeconds: 0 }, { record = true, claim = true } = {}) {
  const home = mkHome(cfg); const { t, r } = bridgeOrigin(home); const a = argsOf(r.reason);
  const tk = mkTranscript(home, [90000, 120000], 'K1.jsonl');
  if (claim) bups(home, 'K1', a.prompt);
  if (record) { bridged(home, 'S1', 'session_01K1'); bstop(home, t); }
  return { home, t, tk, a, tool: (extra = {}) => post(home, tk, { session_id: 'K1', ...extra }) };
}
test('H40 the continuation is asked once to archive its parent, and only after the parent reached its Stop', () => {
  const { home, t, tool } = handshake({ closePreviousAfterSeconds: 0 }, { record: false });
  assert.doesNotMatch(ctxOf(tool()), /archive_session/, 'the parent is still in its turn: archiving now would lose continued_in');
  bridged(home, 'S1', 'session_01K1'); bstop(home, t);
  const n = ctxOf(tool());
  assert.match(n, /mcp__claude-code-remote__get_session/);
  assert.match(n, /parent_session_id/);
  assert.match(n, /mcp__claude-code-remote__archive_session/);
  assert.match(n, /Archive no other session/);
  assert.doesNotMatch(ctxOf(tool()), /archive_session/, 'once per tool round, not on every call');
  assert.strictEqual(chains(home)[0].host.prev.local, 'S1');
});
test('H41 the parent reporting first works too (claim after the Stop)', () => {
  const { home, a, tk } = handshake({ closePreviousAfterSeconds: 0 }, { claim: false });
  bups(home, 'K1', a.prompt);
  assert.match(ctxOf(post(home, tk, { session_id: 'K1' })), /archive_session/);
});
test('H42 grace: no request until closePreviousAfterSeconds have passed since the parent stopped', () => {
  const { home, tool } = handshake({ closePreviousAfterSeconds: 3600 });
  assert.doesNotMatch(ctxOf(tool()), /archive_session/);
  const f = path.join(home, 'chains', chains(home)[0].id + '.json');
  const c = JSON.parse(fs.readFileSync(f, 'utf8'));
  c.host.prev.readyAt -= 3601e3;
  fs.writeFileSync(f, JSON.stringify(c));
  assert.match(ctxOf(tool()), /archive_session/);
});
test('H43 the archive call is recorded; nothing is asked after it, not even at the Stop', () => {
  const { home, tk, tool } = handshake();
  tool();
  tool({ tool_name: ARCHIVE, tool_input: { session_id: 'session_01PARENT' } });
  const p = chains(home)[0].host.prev;
  assert.ok(p.closedAt);
  assert.strictEqual(p.remote, 'session_01PARENT');
  const ask = bstop(home, tk, 'K1');
  assert.doesNotMatch(ask.reason, /archive_session/, 'only the handoff is asked for');
});
test('H44 a person typing in the parent keeps it open: never asked afterwards', () => {
  const { home, tool } = handshake({ closePreviousAfterSeconds: 3600 });
  const u = bups(home, 'S1', 'wait, one more question');
  assert.match(ctxOf(u), /stays open/);
  assert.ok(chains(home)[0].host.prev.keptAt);
  const f = path.join(home, 'chains', chains(home)[0].id + '.json');
  const c = JSON.parse(fs.readFileSync(f, 'utf8'));
  c.host.prev.readyAt -= 3601e3;
  fs.writeFileSync(f, JSON.stringify(c));
  assert.doesNotMatch(ctxOf(tool()), /archive_session/);
});
test('H45 a continuation about to end asks once at its Stop, grace or not, then the normal handoff follows; no loop', () => {
  const { home, tk } = handshake({ closePreviousAfterSeconds: 3600 });
  const first = bstop(home, tk, 'K1');
  assert.strictEqual(first.decision, 'block');
  assert.match(first.reason, /archive_session/);
  const second = bstop(home, tk, 'K1');
  assert.strictEqual(second.decision, 'block');
  assert.doesNotMatch(second.reason, /archive_session/);
  assert.match(second.reason, /handoffs[\\/]+K1\.json/);
});
test('H46 refused archive: asked at most twice in all, then the session carries on', () => {
  const { home, tk, tool } = handshake();
  assert.match(ctxOf(tool()), /archive_session/); // PostToolUse does not fire for a refused call: nothing recorded
  assert.match(bstop(home, tk, 'K1').reason, /archive_session/);
  assert.doesNotMatch(ctxOf(tool()), /archive_session/);
  assert.doesNotMatch(bstop(home, tk, 'K1').reason, /archive_session/);
  assert.ok(!chains(home)[0].host.prev.closedAt);
});
test('H47 the request rides along with a size nudge: one valid reply holding both', () => {
  const { home } = handshake();
  const big = mkTranscript(home, [60000, 205000], 'K1big.jsonl');
  const n = ctxOf(post(home, big, { session_id: 'K1' }));
  assert.match(n, /archive_session/);
  assert.match(n, /handoffs[\\/]+K1\.json/);
});
test('H48 past the hard limit a continuation may still read its parent id and archive it', () => {
  const { home } = handshake();
  post(home, mkTranscript(home, [60000, 380000], 'K1hard.jsonl'), { session_id: 'K1' });
  const pre = (tool_name) => hook(home, { hook_event_name: 'PreToolUse', session_id: 'K1', cwd: home, permission_mode: 'auto', tool_name, tool_input: {} }, BRIDGE);
  assert.strictEqual(pre(ARCHIVE), null);
  assert.strictEqual(pre('mcp__claude-code-remote__get_session'), null);
});
test('H49 closePreviousAfterSeconds null turns the request off', () => {
  const { home, tk, tool } = handshake({ closePreviousAfterSeconds: null });
  assert.doesNotMatch(ctxOf(tool()), /archive_session/);
  assert.doesNotMatch(bstop(home, tk, 'K1').reason, /archive_session/);
});
test('H50 an archive call by an ordinary session records nothing and starts no request', () => {
  const { home } = handshake({ closePreviousAfterSeconds: 3600 });
  const t9 = mkTranscript(home, [60000, 70000], 'S9.jsonl');
  post(home, t9, { session_id: 'S9', tool_name: ARCHIVE, tool_input: { session_id: 'session_01OTHER' } });
  assert.ok(!chains(home)[0].host.prev.closedAt);
});
test('H51 a session that only ran `retry` is not its continuation\'s parent to close', () => {
  const home = mkHome({ closePreviousAfterSeconds: 0 });
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), ...args], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', ...env }, encoding: 'utf8' });
  const id = seedChain(home, home, { status: 'blocked', reason: 'x' });
  const r = cli(['retry', id], { ...BRIDGE, CLAUDE_CODE_SESSION_ID: 'S9' });
  const a = argsOf(r.stdout);
  const t9 = mkTranscript(home, [60000, 70000], 'S9.jsonl');
  writeHandoff(home, 'S9', { ...goodHandoff(home), continued_in: 'session_01R' });
  bstop(home, t9, 'S9');
  assert.strictEqual(one(home, id).host.bridge, 'session_01R', 'precondition: the id was recorded through the Stop hook');
  assert.ok(!one(home, id).host.prev);
  bups(home, 'K1', a.prompt);
  const tk = mkTranscript(home, [90000, 120000], 'K1.jsonl');
  assert.doesNotMatch(ctxOf(post(home, tk, { session_id: 'K1' })), /archive_session/);
});
test('A1 retry from an app session: the chain waits on that session, which gets the create_session arguments; bridged records the id', () => {
  const home = mkHome();
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), ...args], { env: { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', CLAUDE_CODE_ENVIRONMENT_KIND: '', ...env }, encoding: 'utf8' });
  const app = { ...BRIDGE, CLAUDE_CODE_SESSION_ID: 'S9' };
  const id = seedChain(home, home, { status: 'blocked', reason: 'folder not trusted for interactive sessions (nothing ran hidden)', blocked: ['Trust the folder'] });
  const r = cli(['retry', id], app);
  assert.strictEqual(r.status, 0, r.stderr);
  const a = argsOf(r.stdout);
  assert.match(a.prompt, /session 1 of at most 8/);
  assert.ok(a.prompt.includes(`PROJECT FOLDER: ${home}`));
  let c = one(home, id);
  assert.deepStrictEqual([c.status, c.host.bridge, c.host.n, c.host.from, c.reason], ['queued', null, 1, 'S9', null]);
  assert.deepStrictEqual(c.blocked, []);
  assert.strictEqual(stateOf(home, 'S9').retryChainId, id, 'the Stop hook of S9 now asks for the id if it is forgotten');
  // S9 only restarted the chain; it did not hand its own work to it (2026-10-27 false note)
  const u = bups(home, 'S9', 'next question');
  assert.doesNotMatch(JSON.stringify(u), /already handed its work/);
  assert.strictEqual(bstop(home, mkTranscript(home, [60000, 70000], 'S9.jsonl'), 'S9').decision, 'block', 'waiting for the id');
  assert.notStrictEqual(cli(['bridged', id, 'not-a-session']).status, 0);
  assert.strictEqual(cli(['bridged', id, 'session_01R']).status, 0);
  c = one(home, id);
  assert.deepStrictEqual([c.status, c.host.bridge, c.runs.map((x) => x.sessionId)], ['running', 'session_01R', ['session_01R']]);
  // from a terminal, retry is unchanged: the conductor's (no host)
  const id2 = seedChain(home, home, { status: 'failed' });
  assert.strictEqual(cli(['retry', id2]).status, 0);
  assert.deepStrictEqual([one(home, id2).status, one(home, id2).host || null], ['queued', null]);
});
test('C14 bridge chains belong to the hook: the conductor never launches, re-queues or waits on them', async () => {
  const home = mkHome();
  const a = seedChain(home, home, { host: { bridge: null, n: 1, asked: Date.now() - 3600e3 } });
  const b = seedChain(home, home, { status: 'running', host: { bridge: 'session_01X', n: 1, asked: 0 }, runs: [{ n: 1, sessionId: 'session_01X', startedAt: Date.now() }] });
  await conduct(home, [{ handoff: H(home, '', 'done') }], 20000);
  assert.strictEqual(calls(home).length, 0);
  assert.deepStrictEqual([one(home, a).status, one(home, a).host.bridge], ['queued', null]);
  assert.deepStrictEqual([one(home, b).status, one(home, b).host.bridge], ['running', 'session_01X']);
});

// ---------------------------------------------------------------- installer
test('N1 folders that differ only by case are different folders on Linux, the same elsewhere', () => {
  const { normDir } = require('../lib');
  assert.notStrictEqual(normDir('/x/App', 'linux'), normDir('/x/app', 'linux'));
  assert.strictEqual(normDir('/x/App', 'win32'), normDir('/x/app', 'win32'));
  assert.strictEqual(normDir('/x/App', 'darwin'), normDir('/x/app', 'darwin'));
  assert.strictEqual(normDir('/x/app/', 'linux'), normDir('/x/app', 'linux'));
});
test('I3 the install scripts stay portable: Windows tools only behind a platform check', () => {
  const src = fs.readFileSync(path.join(ROOT, 'install.js'), 'utf8');
  const guard = src.indexOf("if (process.platform !== 'win32') { say('4/5 no scheduled task needed here");
  assert.ok(guard >= 0, 'the scheduled task step returns early off Windows');
  for (const tool of ["execFileSync('schtasks'", 'fs.writeFileSync(vbs,']) {
    const at = src.indexOf(tool);
    assert.ok(at > guard, tool + ' must come after the platform check');
  }
  for (const f of ['e2e.sh', 'e2e-wrap.sh']) {
    const sh = fs.readFileSync(path.join(ROOT, 'test', f), 'utf8');
    assert.doesNotMatch(sh, /\$\(cygpath/, f + ': cygpath only through native()');
  }
  assert.match(fs.readFileSync(path.join(ROOT, 'test', 'e2e-wrap.sh'), 'utf8'), /if command -v cmd\.exe/);
});
test('I1 install, re-install and uninstall work from a folder with any name and keep the user\'s own lines', () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-i1-'));
  const dir = path.join(box, 'some-unrelated-name'); const hm = path.join(box, 'home');
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true }); fs.mkdirSync(path.join(hm, '.claude'), { recursive: true });
  for (const f of ['lib.js', 'install.js', path.join('docs', 'CLAUDE-RULE.md')]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  const settings = path.join(hm, '.claude', 'settings.json'); const md = path.join(hm, '.claude', 'CLAUDE.md');
  const mine = { type: 'command', command: 'node "/x/my-tools/hook.js"' };
  const stale = { type: 'command', command: 'node "/old/autosplit-copy/hook.js"' };
  fs.writeFileSync(settings, JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [mine, stale] }] } }));
  fs.writeFileSync(md, '# my existing rules\n');
  const env = { ...process.env, HOME: hm, USERPROFILE: hm }; delete env.AUTOSPLIT_HOME;
  const run = (...a) => { const r = spawnSync(process.execPath, ['install.js', '--skip-tests', '--no-task', ...a], { cwd: dir, env, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); };
  const commands = () => Object.values(JSON.parse(fs.readFileSync(settings, 'utf8')).hooks || {}).flat().flatMap((g) => g.hooks.map((h) => h.command));
  const ours = () => commands().filter((c) => c.includes('some-unrelated-name/hook.js')).length;
  run();
  assert.strictEqual(ours(), 5, 'one hook on each of five events');
  assert.ok(!commands().includes(stale.command), 'a stale copy from another autosplit folder is replaced');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(hm, '.claude', 'autosplit', 'config.json'), 'utf8')).remoteControl, undefined, 'the first install does not turn Remote Control on');
  run();
  assert.strictEqual(ours(), 5, 're-install adds no duplicates');
  run('--uninstall');
  assert.strictEqual(ours(), 0, 'uninstall removes every hook');
  assert.deepStrictEqual(commands(), [mine.command], 'the user\'s own hook stays');
  assert.strictEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).model, 'x');
  const text = fs.readFileSync(md, 'utf8');
  assert.match(text, /my existing rules/); assert.doesNotMatch(text, /autosplit:begin/);
});
test('I2 the installer preflight asks for tap, the only format its result parser reads', () => {
  const src = fs.readFileSync(path.join(ROOT, 'install.js'), 'utf8');
  assert.match(src, /spawnSync\(process\.execPath, \['--test', '--test-reporter=tap',/);
  assert.match(src, /\/# pass \(\\d\+\)/);
});
