// `autosplit.js done` and notifications that are not typing: the session says when it is done,
// instead of waiting for the auto splitter to notice, to remove idle time between sessions.
// Measured before (117 handoffs): median 123 s, p90 1,284 s from an accepted handoff to the next start.
// One session (2026-11-09): 4 of its 5 recorded prompts were its own task notifications (taken over at the
// first), and its final Stop was refused because a local web server it forgot still ran in the background.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOOK = path.join(ROOT, 'hook.js');
const CLI = path.join(ROOT, 'autosplit.js');
const DIRS = [];
// A session to be closed. It outlives any test: 30 s were over before the closer had started on a full machine.
function sitter() {
  const p = spawn(process.execPath, ['-e', 'setTimeout(()=>{},900000)'], { stdio: 'ignore' }); p.unref();
  process.on('exit', () => { try { p.kill(); } catch {} });
  return p;
}
process.on('exit', () => { for (const d of DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

function mkHome(cfg = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-done-'));
  DIRS.push(home);
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ quietSeconds: 0, launchMode: 'headless', exitGraceSeconds: null, ...cfg }));
  return home;
}
// AUTOSPLIT_TEST_CLAUDE_PID: `done` would otherwise record the claude that runs this suite as the session to close.
const ENV = (home, extra = {}) => ({ ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: '', AUTOSPLIT_WRAP: '', CLAUDE_CODE_ENVIRONMENT_KIND: '', AUTOSPLIT_TEST_CLAUDE_PID: '999999', ...extra });
function hook(home, input, env = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: ENV(home, env), encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home, 'logs', 'hook-errors.log')), 'hook internal error');
  return r.stdout ? JSON.parse(r.stdout) : null;
}
const done = (home, sid = 'S1') => spawnSync(process.execPath, [CLI, 'done'], { env: ENV(home, { CLAUDE_CODE_SESSION_ID: sid }), encoding: 'utf8' });
const state = (home, sid = 'S1') => { try { return JSON.parse(fs.readFileSync(path.join(home, 'state', sid + '.json'), 'utf8')); } catch { return {}; } };
const setState = (home, st, sid = 'S1') => fs.writeFileSync(path.join(home, 'state', sid + '.json'), JSON.stringify(st));
const usage = (ctx) => JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: new Date().toISOString(), message: { id: 'm' + Math.random(), model: 'claude-opus-5-5', role: 'assistant', content: [], usage: { input_tokens: 1, cache_read_input_tokens: ctx - 1, cache_creation_input_tokens: 0, output_tokens: 10 } } });
function transcript(home) { const f = path.join(home, 't.jsonl'); fs.writeFileSync(f, [60000, 205000].map(usage).join('\n') + '\n'); return f; }
const handoff = (home) => ({ status: 'continue', goal: 'Build the level editor the user asked for', cwd: home, summary: 'did step 1, commit abc1234', next: [{ title: 'Step 2', prompt: 'Do step 2: edit src/x.js, test with node --test', done_when: 'tests green' }], blocked_on_user: [] });
const writeHandoff = (home, h, sid = 'S1') => fs.writeFileSync(path.join(home, 'handoffs', sid + '.json'), JSON.stringify(h));
const stop = (home, t, extra = {}) => hook(home, { hook_event_name: 'Stop', session_id: 'S1', transcript_path: t, cwd: home, permission_mode: 'auto', stop_hook_active: false, background_tasks: [], session_crons: [], last_assistant_message: 'bye', ...extra });
const post = (home, t) => hook(home, { hook_event_name: 'PostToolUse', session_id: 'S1', transcript_path: t, cwd: home, permission_mode: 'auto', tool_name: 'Bash' });
const prompt = (home, text, env) => hook(home, { hook_event_name: 'UserPromptSubmit', session_id: 'S1', transcript_path: 'x', cwd: home, permission_mode: 'auto', prompt: text }, env);
const NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>';
const BG = [{ id: 'server', status: 'running' }];

test('D1 done refuses a missing, invalid or already-accepted handoff and records a valid one', () => {
  const home = mkHome();
  let r = done(home);
  assert.strictEqual(r.status, 1); assert.match(r.stdout, /NOT done: .*does not exist/);
  writeHandoff(home, { status: 'continue', goal: 'x', summary: '', next: [] });
  r = done(home);
  assert.strictEqual(r.status, 1); assert.match(r.stdout, /NOT done/); assert.ok(!state(home).doneAt);
  writeHandoff(home, handoff(home));
  r = done(home);
  assert.strictEqual(r.status, 0, r.stdout); assert.match(r.stdout, /"Step 2" starts in a fresh session at once/);
  assert.ok(state(home).doneAt > 0);
  setState(home, { handedOffAt: Date.now() + 5000 }); // a later round: this file was accepted already
  r = done(home);
  assert.strictEqual(r.status, 1); assert.match(r.stdout, /earlier handoff/);
});

test('D1b done says when a waiting next item starts, not "at once"', () => {
  const home = mkHome(); const h = handoff(home);
  h.next[0].not_before = new Date(Date.now() + 86400e3).toISOString();
  writeHandoff(home, h);
  let r = done(home);
  assert.strictEqual(r.status, 0, r.stdout); assert.doesNotMatch(r.stdout, /at once/);
  assert.ok(r.stdout.includes(`"Step 2" starts in a fresh session after ${h.next[0].not_before}`), r.stdout);
  delete h.next[0].not_before; h.next[0].wait_for = { job: 'my job' };
  writeHandoff(home, h);
  r = done(home);
  assert.strictEqual(r.status, 0, r.stdout); assert.match(r.stdout, /"Step 2" starts in a fresh session after job "my job" ends/);
  h.next[0] = { ...h.next[0], not_before: new Date(Date.now() - 60e3).toISOString() }; delete h.next[0].wait_for;
  writeHandoff(home, h);
  assert.match(done(home).stdout, /at once/, 'a time already past is no wait');
});

test('D2 a session that ran done is accepted at its Stop although a background task still runs', () => {
  const home = mkHome(); const t = transcript(home);
  post(home, t);
  writeHandoff(home, handoff(home));
  assert.strictEqual(stop(home, t, { background_tasks: BG }), null, 'without done: the forgotten server holds the handoff (unchanged)');
  assert.ok(!state(home).handedOffAt);
  assert.strictEqual(done(home).status, 0);
  stop(home, t, { background_tasks: BG });
  const st = state(home);
  assert.ok(st.handedOffAt > 0, 'accepted');
  assert.strictEqual(st.releasedAt, st.handedOffAt, 'released: the wrapper / conductor close it at once');
  assert.strictEqual(st.doneAt, null, 'used once');
  const chains = fs.readdirSync(path.join(home, 'chains')).filter((f) => f.endsWith('.json'));
  assert.strictEqual(chains.length, 1, 'the next session is queued');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'chains', chains[0]), 'utf8')).permissionMode, 'auto', 'same permission mode as the session');
});

test('D3 done does not count once the owner typed after it; a notification after it does not undo it', () => {
  const home = mkHome(); const t = transcript(home);
  post(home, t);
  writeHandoff(home, handoff(home));
  const wrap = { AUTOSPLIT_WRAP: 'w1' };
  assert.strictEqual(done(home).status, 0);
  prompt(home, NOTE, wrap);
  stop(home, t, { background_tasks: BG });
  assert.ok(state(home).releasedAt, 'a task notification is not the owner typing');
  const home2 = mkHome(); const t2 = transcript(home2);
  post(home2, t2);
  writeHandoff(home2, handoff(home2));
  assert.strictEqual(done(home2).status, 0);
  spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},20)']); // a later millisecond
  prompt(home2, 'wait, one more thing', wrap);
  assert.strictEqual(stop(home2, t2, { background_tasks: BG }), null, 'the owner typed after done: back to the normal wait');
  assert.ok(!state(home2).releasedAt);
});

test('D4 a task notification is not recorded as a prompt (it marked runs taken over)', () => {
  const home = mkHome();
  prompt(home, NOTE, { AUTOSPLIT_WRAP: 'w1' });
  prompt(home, '  ' + NOTE, { AUTOSPLIT_WRAP: 'w1' });
  assert.deepStrictEqual(state(home).prompts || [], []);
  prompt(home, 'please also check the deploy', { AUTOSPLIT_WRAP: 'w1' });
  assert.strictEqual((state(home).prompts || []).length, 1, 'the owner typing still counts');
});

// The conductor's close decision, in a child process so lib reads this test's AUTOSPLIT_HOME.
// `at`: the moment it is judged. Starting a child took over 3 s on a loaded machine, so "1 s ago" was not.
function watch(home, st, run, at) {
  setState(home, st, run.sid);
  const code = (at ? `Date.now=()=>${at};` : '') + `const C=require(${JSON.stringify(path.join(ROOT, 'conductor.js'))});const L=require(${JSON.stringify(path.join(ROOT, 'lib.js'))});` +
    `const c={id:'c1',runs:[${JSON.stringify(run)}],queue:[{title:'T'}]};L.saveChain(c);C.watchVisible(c,c.runs[0],L.config());console.log(JSON.stringify(L.loadChain('c1').runs[0]));`;
  const r = spawnSync(process.execPath, ['-e', code], { env: ENV(home), encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
test('D5 a released run is closed after releaseGraceSeconds, past a takeover and a background task', () => {
  const home = mkHome({ closeGraceSeconds: 600, takeoverCloseMinutes: 60, releaseGraceSeconds: 0 });
  const t = path.join(home, 't.jsonl'); fs.writeFileSync(t, '');
  const old = (Date.now() - 1000) / 1000; fs.utimesSync(t, old, old);
  const victim = sitter();
  const now = Date.now();
  const run = { n: 1, sid: 'R1', pid: victim.pid, startedAt: now - 60000, takenOver: now - 30000 };
  const base = { transcript: t, prompts: [now - 60000, now - 30000], handedOffAt: now - 2000, bgAtStop: now - 1000 };
  assert.ok(!watch(home, base, run).closedAt, 'not released: the background task and the takeover hold it (unchanged)');
  const r = watch(home, { ...base, releasedAt: now - 2000 }, run);
  assert.ok(r.closedAt, 'released: closed now');
  const typedAfter = watch(home, { ...base, releasedAt: now - 2000, prompts: [now - 60000, now - 500] }, { ...run, sid: 'R2' });
  assert.ok(!typedAfter.closedAt, 'the owner typed after done: kept open');
  try { process.kill(victim.pid); } catch {}
});
// Measured 2026-11-10 over 606 transcripts of 7 days: 129 had a file time more than 2 min after their
// last user or assistant line (p90 29 min), moved by lines with no timestamp (cost-state, bridge-session, session-owner,
// mode, last-prompt). The grace counted the file time, so a taken-over session with such lines never closed.
test('D5b a taken-over session that only gets metadata lines after its handoff is closed; a real turn keeps it open', () => {
  const home = mkHome({ takeoverCloseMinutes: 0.05 }); // 3 s
  const victim = sitter();
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const conv = (ms) => [{ type: 'user', timestamp: iso(ms - 100), message: { role: 'user', content: 'hi' } }, { type: 'assistant', timestamp: iso(ms), message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }];
  const meta = [{ type: 'system', subtype: 'stop_hook_summary', timestamp: iso(now) }, { type: 'cost-state' }, { type: 'bridge-session' }, { type: 'session-owner' }, { type: 'mode' }];
  const write = (name, lines) => { const t = path.join(home, name); fs.writeFileSync(t, lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); return t; };
  const run = { n: 1, sid: 'M1', pid: victim.pid, startedAt: now - 60000, takenOver: now - 30000 };
  const base = { prompts: [now - 60000, now - 30000], handedOffAt: now - 10000 };
  // the file was written this instant (metadata), the last real line is 10 s old: past the 3 s grace
  const idle = watch(home, { ...base, transcript: write('idle.jsonl', [...conv(now - 10000), ...meta]) }, run, now);
  assert.ok(idle.closedAt, 'only metadata since the handoff: closed after the grace');
  // an assistant line 1 s ago (a background task woke the session): inside the grace
  const busy = watch(home, { ...base, transcript: write('busy.jsonl', [...conv(now - 10000), ...meta, ...conv(now - 1000), ...meta]) }, { ...run, sid: 'M2' }, now);
  assert.ok(!busy.closedAt, 'a real turn inside the grace: kept open');
  // no user or assistant line with a time at all: the file time decides, as before
  const bare = watch(home, { ...base, transcript: write('bare.jsonl', meta.slice(1)) }, { ...run, sid: 'M3' }, now);
  assert.ok(!bare.closedAt, 'no timed conversation line: the fresh file time keeps it open');
  try { process.kill(victim.pid); } catch {}
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ended = async (pid) => { for (let i = 0; i < 300 && alive(pid); i++) await wait(100); return !alive(pid); };
function closer(home, victim, extraState = {}) {
  setState(home, { releasedAt: Date.now() - 1000, prompts: [Date.now() - 60000], ...extraState });
  fs.writeFileSync(path.join(home, 'chains', 'c1.json'), JSON.stringify({ id: 'c1', status: 'running', runs: [{ n: 1, sid: 'R1', startedAt: Date.now() - 500 }], queue: [{ title: 'T' }] }));
  return spawn(process.execPath, [path.join(ROOT, 'closer.js'), 'S1', String(victim.pid), 'c1'], { env: ENV(home, { AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_CLOSER_MAX_MS: '120000' }), stdio: 'ignore' });
}
test('D7 the finished plain session is closed only once its continuation has its first prompt', async () => {
  const home = mkHome();
  const victim = sitter();
  const cl = closer(home, victim);
  await wait(1200);
  assert.ok(alive(victim.pid), 'the continuation has not started: the old session stays');
  setState(home, { prompts: [Date.now()] }, 'R1'); // its first prompt arrived
  await new Promise((r) => cl.once('exit', r));
  assert.ok(await ended(victim.pid), 'closed after the continuation started');
  assert.ok(state(home).closedByCloserAt);
});
test('D8 the owner typed into it after done: the closer keeps it open', async () => {
  const home = mkHome();
  const victim = sitter();
  const cl = closer(home, victim, { prompts: [Date.now()] });
  setState(home, { prompts: [Date.now()] }, 'R1');
  await new Promise((r) => cl.once('exit', r));
  assert.ok(alive(victim.pid), 'kept'); try { process.kill(victim.pid); } catch {}
});

// Seen in the app: a phone chat said "This chat closes by itself" and stayed open; the closer had killed its
// process at once, before the chat could archive itself in the app. A phone chat gets a grace first.
test('PC1 with a grace the closer waits that long after the start before ending the process', async () => {
  const home = mkHome();
  const victim = sitter();
  setState(home, { releasedAt: Date.now() - 1000, prompts: [Date.now() - 60000] });
  fs.writeFileSync(path.join(home, 'chains', 'c1.json'), JSON.stringify({ id: 'c1', status: 'running', runs: [{ n: 1, sid: 'R1', startedAt: Date.now() - 500 }], queue: [{ title: 'T' }] }));
  setState(home, { prompts: [Date.now()] }, 'R1'); // started already
  // Its looks are counted: "alive after 1.2 s" was also true of a closer that had not started yet, so it proved nothing on a full machine.
  const looks = path.join(home, 'looks'); const count = path.join(home, 'count.js');
  fs.writeFileSync(count, `const later = setTimeout; globalThis.setTimeout = (f, ms, ...a) => { if (ms === 100) require('fs').appendFileSync(${JSON.stringify(looks)}, '.'); return later(f, ms, ...a); };`);
  const cl = spawn(process.execPath, ['--require', count, path.join(ROOT, 'closer.js'), 'S1', String(victim.pid), 'c1', '2500'], { env: ENV(home, { AUTOSPLIT_TICK_MS: '100', AUTOSPLIT_CLOSER_MAX_MS: '120000' }), stdio: 'ignore' });
  const from = Date.now();
  await new Promise((r) => cl.once('exit', r));
  assert.ok(fs.readFileSync(looks, 'utf8').length >= 2, 'it saw the start and waited: the chat may still archive itself');
  assert.ok(Date.now() - from >= 2500, 'the whole grace');
  assert.ok(await ended(victim.pid), 'ended after the grace');
});
const waitStarted = (home, chain, extra = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, 'wait-started', chain], { env: ENV(home, { AUTOSPLIT_TICK_MS: '100', CLAUDE_CODE_SESSION_ID: 'S1', ...extra }), stdio: ['ignore', 'pipe', 'ignore'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  p.on('exit', (code) => resolve({ code, out }));
});
test('PC2 wait-started: exits 0 with STARTED once a session of the chain took its first prompt, never for the caller itself', async () => {
  const home = mkHome();
  fs.writeFileSync(path.join(home, 'chains', 'c1.json'), JSON.stringify({ id: 'c1', status: 'running', runs: [{ n: 1, sid: 'S1', startedAt: Date.now() - 500 }, { n: 2, sid: 'R1', startedAt: Date.now() - 500 }], queue: [{ title: 'T' }] }));
  setState(home, { prompts: [Date.now()] }, 'S1'); // the caller's own prompt is no start
  let early = true;
  const w = waitStarted(home, 'c1').then((x) => ({ ...x, early }));
  await wait(800);
  early = false;
  setState(home, { prompts: [Date.now()] }, 'R1');
  const r = await w;
  assert.strictEqual(r.early, false, 'did not take its own prompt for the start');
  assert.strictEqual(r.code, 0, r.out); assert.match(r.out, /^STARTED/);
});
test('PC3 wait-started: a chain that ended unstarted says NOT STARTED with the retry command; a long wait says STILL WAITING', async () => {
  const home = mkHome();
  fs.writeFileSync(path.join(home, 'chains', 'c1.json'), JSON.stringify({ id: 'c1', status: 'failed', reason: 'no prompt', runs: [], queue: [{ title: 'T' }] }));
  const r = await waitStarted(home, 'c1', { AUTOSPLIT_WAIT_STARTED_MS: '1500' });
  assert.strictEqual(r.code, 3, r.out); assert.match(r.out, /^NOT STARTED: chain c1 failed: no prompt/); assert.match(r.out, /retry c1/);
  fs.writeFileSync(path.join(home, 'chains', 'c2.json'), JSON.stringify({ id: 'c2', status: 'queued', runs: [], queue: [{ title: 'T' }] }));
  const q = await waitStarted(home, 'c2', { AUTOSPLIT_WAIT_STARTED_MS: '300' });
  assert.strictEqual(q.code, 75); assert.match(q.out, /^STILL WAITING: chain c2 is queued/);
});

test('D9 done asks once when next[0] names a queued job that is queued or running and declares no wait', () => {
  const home = mkHome();
  const fake = path.join(home, 'jobq.js'); // `result <name>` exits 75 until <name>.finished exists
  fs.writeFileSync(fake, `const fs=require('fs'),path=require('path');process.exit(fs.existsSync(path.join(${JSON.stringify(home)},process.argv[3]+'.finished'))?0:75)`);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ quietSeconds: 0, launchMode: 'headless', jobCommand: [process.execPath, fake] }));
  const h = handoff(home);
  h.next[0].prompt = 'Read `jobq result "render r9"` and open the sheet; a later gate runs as jobq submit --name "gate 2" --gb 4 -- node gate.js';
  const write = (sid, x) => fs.writeFileSync(path.join(home, 'handoffs', sid + '.json'), JSON.stringify(x));
  fs.writeFileSync(path.join(home, 'gate 2.finished'), '');
  write('S1', h);
  const r1 = done(home);
  assert.strictEqual(r1.status, 1, r1.stdout);
  assert.match(r1.stdout, /NOT done/); assert.match(r1.stdout, /"render r9"/); assert.match(r1.stdout, /"wait_for":\{"job":"render r9"\}/);
  assert.doesNotMatch(r1.stdout, /gate 2/, 'a job that ended is not named');
  assert.ok(!state(home).doneAt, 'not recorded as done');
  const r2 = done(home);
  assert.strictEqual(r2.status, 0, 'asked once: the session decided it can start now\n' + r2.stdout);
  // declared: never asked
  const d = handoff(home); d.next[0].prompt = h.next[0].prompt; d.next[0].wait_for = { job: 'render r9' };
  write('S2', d);
  assert.strictEqual(done(home, 'S2').status, 0);
  // the job has ended: never asked
  fs.writeFileSync(path.join(home, 'render r9.finished'), '');
  write('S3', h);
  assert.strictEqual(done(home, 'S3').status, 0);
});
test('D6 app listing stays opt-in (remoteControl off by default) and the notes tell every session to run done', () => {
  const r = spawnSync(process.execPath, ['-e', "const L=require('./lib');console.log(JSON.stringify([L.config().remoteControl,L.config().releaseGraceSeconds]))"], { cwd: ROOT, env: ENV(mkHome()), encoding: 'utf8' });
  assert.deepStrictEqual(JSON.parse(r.stdout), [false, 2], r.stderr);
  const C = require('../conductor'); const L = require('../lib');
  const p = C.buildPrompt({ id: 'c1', cwd: os.tmpdir(), goal: 'g', summary: 's', queue: [{ title: 'T', prompt: 'P' }] }, 2, L.DEFAULTS, 'h.json');
  assert.match(p, /autosplit\.js" done/);
  const home = mkHome({ softTokens: 100000, hardTokens: 900000, minGrowthTokens: 1000 }); const t = transcript(home);
  const soft = post(home, t);
  assert.match(JSON.stringify(soft), /autosplit\.js\\?" done/, 'the wrap-up note names done');
});

// A continuation that handed its work on is ended with /exit, not killed, so old sessions do not pile
// up in the app. Measured: 80 superseded continuations
// sat in the Claude app list, every one a terminal session (origin claude_code_cli, tag remote-control-repl) closed by
// taskkill /F. Claude Code archives its own Remote Control session when it shuts down ("[remote-bridge] Torn down
// (archive=200)", probe/graceful-exit.ps1); a forced kill skips that shutdown. Terminal sessions hold no archive_session
// tool, so nothing else can archive them.
function exitFixture(home, mode, cfg = {}) {
  const marker = path.join(home, `exit-${mode}.txt`);
  const fake = path.join(home, `fake-exit-${mode}.js`);
  // the real command types "/exit" into the session's console; this one ends (or fails to end) the pid it is given
  fs.writeFileSync(fake, `const fs=require('fs');const [marker,mode,pid]=process.argv.slice(2);fs.appendFileSync(marker,pid+'\\n');` +
    `if(mode==='fail')process.exit(2);if(mode==='ok'){try{process.kill(Number(pid))}catch{}}`);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ quietSeconds: 0, launchMode: 'headless', closeGraceSeconds: 0, remoteControl: true, exitGraceSeconds: 2, exitCommandSeconds: 600, exitCommand: [process.execPath, fake, marker, mode], ...cfg }));
  // it outlives the slowest watch() of a loaded machine, which can take minutes
  const victim = spawn(process.execPath, ['-e', 'setTimeout(()=>{},900000)'], { stdio: 'ignore' });
  process.on('exit', () => { try { victim.kill(); } catch {} });
  const now = Date.now();
  const t = path.join(home, `t-${mode}.jsonl`); fs.writeFileSync(t, '');
  const old = (now - 5000) / 1000; fs.utimesSync(t, old, old);
  const sid = `E-${mode}`;
  const run = { n: 1, sid, pid: victim.pid, startedAt: now - 60000 };
  const st = { transcript: t, prompts: [now - 60000], handedOffAt: now - 5000 };
  const give = (h) => fs.writeFileSync(path.join(home, 'handoffs', sid + '.json'), JSON.stringify(h));
  const asked = () => { try { return fs.readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  return { victim, run, st, give, asked };
}
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };

test('EX1 a continuation whose handoff continues is ended with the exit command, so its app session archives itself', () => {
  const home = mkHome(); const f = exitFixture(home, 'ok');
  f.give(handoff(home));
  const r = watch(home, f.st, f.run);
  assert.ok(r.closedAt);
  assert.deepStrictEqual(f.asked(), [String(f.victim.pid)], 'asked once, for exactly the recorded pid');
  assert.ok(r.exitedAt, 'recorded: it ended by itself');
  assert.ok(gone(f.victim.pid));
});
test('EX20 the exit command gets exitCommandSeconds to run, 120 by default', () => {
  assert.strictEqual(require('../lib').DEFAULTS.exitCommandSeconds, 120);
  const home = mkHome(); const f = exitFixture(home, 'ok', { exitCommandSeconds: 0.001 });
  f.give(handoff(home));
  const r = watch(home, f.st, f.run);
  assert.ok(r.closedAt && !r.exitedAt, 'cut off by its own limit, so closed the old way');
  assert.ok(gone(f.victim.pid));
});
test('EX2 a session that does not leave within exitGraceSeconds, or whose exit command fails, is closed the old way', () => {
  for (const mode of ['deaf', 'fail']) {
    const home = mkHome(); const f = exitFixture(home, mode, { exitGraceSeconds: 0.5 });
    f.give(handoff(home));
    const r = watch(home, f.st, f.run);
    assert.ok(r.closedAt, mode);
    assert.strictEqual(f.asked().length, 1, mode);
    assert.ok(!r.exitedAt, `${mode}: not recorded as a clean exit`);
    assert.ok(gone(f.victim.pid), `${mode}: the folder is never left held by a finished session`);
  }
});
test('EX3 the last session of a chain stays listed: no exit command for a handoff with nothing left', () => {
  const home = mkHome(); const f = exitFixture(home, 'ok');
  f.give({ ...handoff(home), status: 'done', next: [] });
  const r = watch(home, f.st, f.run);
  assert.ok(r.closedAt);
  assert.deepStrictEqual(f.asked(), [], 'its result is what the owner reads in the app');
  assert.ok(gone(f.victim.pid), 'closed the old way');
});
test('EX4 a session the owner typed into leaves by itself too (DD3); one that stopped on an API error stays listed', () => {
  const home = mkHome({}); const f = exitFixture(home, 'ok', { takeoverCloseMinutes: 0 });
  f.give(handoff(home));
  const now = Date.now();
  const r = watch(home, { ...f.st, prompts: [now - 60000, now - 30000] }, { ...f.run, takenOver: now - 30000 });
  assert.ok(r.closedAt);
  assert.deepStrictEqual(f.asked(), [String(f.victim.pid)], 'its chain moved on: killed, it stayed dead in the app');
  assert.ok(r.exitedAt);
  const home2 = mkHome(); const g = exitFixture(home2, 'ok');
  g.give(handoff(home2));
  fs.writeFileSync(g.st.transcript, JSON.stringify({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(now - 5000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } }) + '\n');
  const r2 = watch(home2, { ...g.st, handedOffAt: 0 }, g.run);
  assert.ok(r2.closedAt, 'precondition: the API error closed it');
  assert.deepStrictEqual(g.asked(), [], 'it is resumed later: its app session must stay');
  try { process.kill(g.victim.pid); } catch {}
});
// Incident 2026-11-23: run 1 stopped on "API Error: Connection lost mid-response";
// run 2 resumed the SAME transcript and was closed 1.2 s after it started, on run 1's old error line (the last assistant
// line until the resumed session writes one), which counted as a second error and failed the chain. Only an error written
// after this run started is this run's.
test('AE1 a resumed run is not closed on the error of the run before it; a new error after its start still closes it', () => {
  const home = mkHome({ closeGraceSeconds: 0 });
  const t = path.join(home, 't.jsonl');
  const victim = sitter();
  const now = Date.now();
  const err = (ms) => JSON.stringify({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(ms).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: Connection lost mid-response.' }] } }) + '\n';
  fs.writeFileSync(t, err(now - 10000));
  const run = { n: 2, sid: 'AE1', pid: victim.pid, startedAt: now - 3000 };
  const st = { transcript: t, prompts: [now - 2000] };
  assert.ok(!watch(home, st, run).closedAt, 'the old error belongs to run 1: the resumed run keeps working');
  fs.appendFileSync(t, err(now - 1000));
  assert.ok(watch(home, st, { ...run, sid: 'AE1b' }).closedAt, 'an error written during this run still closes it');
  try { process.kill(victim.pid); } catch {}
});
test('EX5 off switches: exitGraceSeconds null, or continuations that are not in the app at all (remoteControl false)', () => {
  for (const cfg of [{ exitGraceSeconds: null }, { remoteControl: false }]) {
    const home = mkHome(); const f = exitFixture(home, 'ok', cfg);
    f.give(handoff(home));
    const r = watch(home, f.st, f.run);
    assert.ok(r.closedAt);
    assert.deepStrictEqual(f.asked(), [], JSON.stringify(cfg));
    assert.ok(gone(f.victim.pid));
  }
});
test('EX6 on Windows the default exit command types /exit into the console of the recorded pid', () => {
  const C = require(path.join(ROOT, 'conductor.js'));
  const cmd = C.exitCommand({ exitCommand: null }, 'win32');
  assert.strictEqual(cmd[0], 'powershell');
  assert.ok(cmd.includes('-File') && cmd[cmd.length - 1] === '-TargetPid');
  const script = cmd[cmd.indexOf('-File') + 1];
  assert.ok(fs.existsSync(script), script);
  const src = fs.readFileSync(script, 'utf8');
  assert.match(src, /::Send\(\[uint32\]\$TargetPid, '\/exit', /); assert.doesNotMatch(src, /\$Text/, 'no caller can have it type anything else');
  assert.ok(!/[^\x00-\x7f]/.test(src), 'PowerShell 5.1 reads UTF-8 as ANSI: the script stays ASCII');
  assert.strictEqual(C.exitCommand({ exitCommand: null }, 'linux'), null, 'elsewhere SIGTERM already lets Claude Code shut down');
  assert.deepStrictEqual(C.exitCommand({ exitCommand: ['x', 'y'] }, 'linux'), ['x', 'y']);
});
