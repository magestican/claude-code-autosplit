// What a handoff may not do. A model writes handoffs, so their text must never reach a shell, and the folder they name must
// not become trusted by itself. From the review on davepoon/buildwithclaude#1253 (2026-12-27).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIRS = [];
process.on('exit', () => { for (const d of DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function mkHome(cfg = {}) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-safe-'))); DIRS.push(home);
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ launchMode: 'headless', exitGraceSeconds: null, ...cfg }));
  return home;
}
process.env.AUTOSPLIT_HOME = mkHome();
const C = require('../conductor');
const T = require('../terminals');
const mk = (...p) => { const d = path.join(...p); fs.mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });

// ---- no handoff text through cmd.exe
const npmShim = (line) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\n${line}\r\n`;
test('SF1 an npm .cmd shim is read for the program behind it, never run through cmd.exe', () => {
  const dir = mkHome(); const pkg = mk(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  const js = path.join(pkg, 'cli.js'); const exe = path.join(mk(pkg, 'bin'), 'claude.exe'); const shim = path.join(dir, 'claude.cmd');
  fs.writeFileSync(js, ''); fs.writeFileSync(exe, ''); fs.writeFileSync(path.join(dir, 'node.exe'), '');
  const as = (line) => { fs.writeFileSync(shim, npmShim(line)); return C.shimProgram(shim); };
  assert.deepStrictEqual(as('endLocal & goto #_undefined_# 2>NUL || "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*'), [process.execPath, [js]]);
  assert.deepStrictEqual(as('"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*'), [exe, []]);
  assert.deepStrictEqual(as('@"%~dp0\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*'), [exe, []], 'pnpm writes %~dp0 itself');
  assert.strictEqual(as('"%dp0%\\gone\\claude.exe" %*'), null, 'a program that is not there');
  assert.strictEqual(as('something else'), null, 'a shim that cannot be read: nothing is guessed, node.exe beside it least of all');
  assert.strictEqual(C.shimProgram(path.join(dir, 'missing.cmd')), null);
});
test('SF2 claude found only as a .cmd: its program is started, or the chain stops and says so', { skip: process.platform !== 'win32' }, () => {
  const dir = mkHome(); const exe = path.join(mk(dir, 'node_modules', 'c'), 'claude.exe'); fs.writeFileSync(exe, '');
  const shim = path.join(dir, 'claude.cmd');
  const env = { ...process.env, APPDATA: dir, USERPROFILE: dir, HOME: dir, AUTOSPLIT_HOME: mkHome(), AUTOSPLIT_ALLOW_HEADLESS: '1' };
  for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
  env.Path = `${dir};${process.env.SystemRoot}\\System32`; delete env.AUTOSPLIT_CLAUDE_BIN;
  const run = (body) => JSON.parse(execFileSync(process.execPath, ['-e', `const C=require(${JSON.stringify(path.join(ROOT, 'conductor.js'))});const L=require(${JSON.stringify(path.join(ROOT, 'lib.js'))});${body}`], { env, encoding: 'utf8' }).trim().split('\n').pop());
  fs.writeFileSync(shim, npmShim('"%dp0%\\node_modules\\c\\claude.exe" %*'));
  assert.deepStrictEqual(run('console.log(JSON.stringify(C.claudeCommand()))'), [exe, []]);
  fs.writeFileSync(shim, npmShim('odd'));
  const c = run(`const c={id:'c1',status:'queued',goal:'g',cwd:${JSON.stringify(dir)},permissionMode:'auto',queue:[{title:'a & calc',prompt:'p & calc'}],runs:[],blocked:[]};L.saveChain(c);C.launch(c,L.config());console.log(JSON.stringify(L.loadChain('c1')))`);
  assert.strictEqual(c.status, 'blocked'); assert.strictEqual(c.runs.length, 0);
  assert.match(c.blocked.join(), /claude\.exe.*retry c1/s);
});
test('SF3 the line for a new console window takes no path that would end its quotes or name a variable', () => {
  const o = { title: 't', cwd: 'C:/w' };
  assert.throws(() => T.plan('console', ['C:/n.exe', 'a" & calc & "'], o), /cannot be opened in a console window/);
  assert.throws(() => T.plan('console', ['C:/n.exe', 'C:/%USERNAME%/x'], o), /cannot be opened in a console window/);
  assert.ok(T.plan('console', ['C:/Program Files/a & b/100%/n.exe'], o), 'quoted & and a lone % are plain text');
});

// ---- autoTrustFolders does not follow a handoff anywhere
test('SF4 autoTrustFolders true reaches the repo the chain began in and its worktrees, a list reaches the folders named', () => {
  const dir = mkHome(); const repo = mk(dir, 'repo'); const other = mk(dir, 'other'); const code = mk(dir, 'code'); const plain = mk(dir, 'plain');
  git(repo, 'init', '-q'); git(other, 'init', '-q'); fs.writeFileSync(path.join(repo, 'a'), 'a'); git(repo, 'add', 'a'); git(repo, 'commit', '-qm', 'a');
  const wt = path.join(dir, 'wt'); git(repo, 'worktree', 'add', '-q', '--detach', wt);
  const sub = mk(repo, 'sub'); const cloned = mk(repo, 'vendor', 'cloned'); git(cloned, 'init', '-q');
  const may = (cwd, autoTrustFolders, trustFrom = repo) => C.mayAutoTrust({ cwd, trustFrom }, { autoTrustFolders });
  assert.deepStrictEqual([repo, sub, wt].map((d) => may(d, true)), [true, true, true]);
  assert.deepStrictEqual([other, code, cloned, dir].map((d) => may(d, true)), [false, false, false, false], 'another repo, a clone inside this one included');
  assert.strictEqual(may(plain, true, plain), true, 'a plain folder the chain began in');
  assert.strictEqual(may(mk(plain, 'x'), true, plain), false, 'plain folders: only that one');
  assert.strictEqual(may(repo, false), false); assert.strictEqual(may(repo, undefined), false);
  assert.strictEqual(C.mayAutoTrust({ cwd: repo }, { autoTrustFolders: true }), false, 'a chain that does not say where it began');
  assert.deepStrictEqual([mk(code, 'p'), code, repo, other, mk(dir, 'code2')].map((d) => may(d, [code])), [true, true, true, false, false]);
  assert.strictEqual(may(other, ['.', '', null, 5]), false, 'only absolute paths count');
  const link = path.join(code, 'link'); fs.symlinkSync(other, link, 'junction');
  assert.strictEqual(may(link, [code]), false, 'a link inside a named folder leads out of it');
});
test('SF5 a folder autoTrustFolders does not reach is not accepted, its MCP servers neither', () => {
  const dir = mkHome(); const repo = mk(dir, 'repo'); const other = mk(dir, 'other'); const file = path.join(dir, 'claude.json');
  for (const d of [repo, other]) { git(d, 'init', '-q'); fs.writeFileSync(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { s: { command: 'x' } } })); }
  const key = (d) => d.replace(/\\/g, '/');
  const trusted = (cwd, projects) => {
    fs.writeFileSync(file, JSON.stringify({ projects })); const was = process.env.AUTOSPLIT_CLAUDE_JSON; process.env.AUTOSPLIT_CLAUDE_JSON = file;
    const c = { id: 'c1', cwd, trustFrom: repo, queue: [], runs: [], status: 'queued' };
    try { return [C.ensureTrusted(c, { autoTrustFolders: true }), c]; } finally { if (was === undefined) delete process.env.AUTOSPLIT_CLAUDE_JSON; else process.env.AUTOSPLIT_CLAUDE_JSON = was; }
  };
  const local = (d) => fs.existsSync(path.join(d, '.claude', 'settings.local.json'));
  let [ok, c] = trusted(other, {});
  assert.strictEqual(ok, false); assert.strictEqual(c.status, 'blocked'); assert.match(c.blocked.join(), /^Trust .*other/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).projects, {}, 'nothing accepted');
  [ok, c] = trusted(other, { [key(other)]: { hasTrustDialogAccepted: true } }); // the owner trusts the folder, not yet its servers
  assert.strictEqual(ok, false); assert.match(c.blocked.join(), /MCP servers/); assert.strictEqual(local(other), false);
  [ok] = trusted(repo, {});
  assert.strictEqual(ok, true); assert.strictEqual(local(repo), true, 'the chain\'s own repo as before');
});

// ---- the hook: where a chain began, and bypassPermissions in the Claude app
function stop(home, mode, cwd, h = {}, extra = {}, state = {}) {
  fs.writeFileSync(path.join(home, 'state', 'S1.json'), JSON.stringify({ armedAt: Date.now() - 1000, toolsSinceHandoff: 1, lastCtx: 200000, ...state }));
  fs.writeFileSync(path.join(home, 'handoffs', 'S1.json'), JSON.stringify({ status: 'continue', goal: 'Build the level editor', cwd, summary: 'did step 1', next: [{ title: 'Step 2', prompt: 'Do step 2: edit src/x.js and test it', done_when: 'green' }], blocked_on_user: [], ...h }));
  fs.writeFileSync(path.join(home, 't.jsonl'), '');
  const env = { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_CHAIN: '', AUTOSPLIT_WRAP: '', CLAUDE_CODE_ENVIRONMENT_KIND: 'bridge', AUTOSPLIT_CLAUDE_JSON: path.join(home, 'none.json'), ...extra };
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'S1', transcript_path: path.join(home, 't.jsonl'), cwd: home, permission_mode: mode, stop_hook_active: false, background_tasks: [], session_crons: [], last_assistant_message: 'bye' }), env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const files = fs.readdirSync(path.join(home, 'chains'));
  return { out: r.stdout, c: files.length ? JSON.parse(fs.readFileSync(path.join(home, 'chains', files[0]), 'utf8')) : null };
}
test('SF6 a chain remembers the folder its first session ran in, whatever folder the handoff names', () => {
  const home = mkHome(); const other = mk(home, 'other');
  const { c } = stop(home, 'auto', other);
  assert.strictEqual(c.cwd, other); assert.strictEqual(c.trustFrom, home);
});
test('SF7 an app session with bypassPermissions is not asked to start the next one, unless allowBypassPermissions is on', () => {
  const off = stop(mkHome(), 'bypassPermissions', os.tmpdir());
  assert.doesNotMatch(off.out, /create_session/); assert.match(off.out, /will NOT start by itself.*allowBypassPermissions/s);
  assert.strictEqual(off.c.host, null, 'left to the conductor, which stops it');
  assert.match(stop(mkHome({ allowBypassPermissions: true }), 'bypassPermissions', os.tmpdir()).out, /create_session/);
  assert.match(stop(mkHome(), 'auto', os.tmpdir()).out, /create_session/, 'other modes as before');
});
test('SF8 the same for a later app session of the chain, and for retry', () => {
  const run = (cfg) => {
    const home = mkHome(cfg); const runs = [{ n: 1, sid: 'session_a', bridge: true, local: 'S1' }];
    fs.writeFileSync(path.join(home, 'chains', 'c1.json'), JSON.stringify({ id: 'c1', status: 'running', goal: 'g', cwd: home, permissionMode: 'auto', queue: [{ title: 'a', prompt: 'b' }], runs, blocked: [], host: { bridge: 'session_a', n: 1, local: 'S1' } }));
    const { out, c } = stop(home, 'bypassPermissions', home, {}, {}, { auto: { chain: 'c1', n: 1, startedAt: Date.now() - 1000 } });
    const env = { ...process.env, AUTOSPLIT_HOME: home, AUTOSPLIT_NO_CONDUCTOR: '1', CLAUDE_CODE_ENVIRONMENT_KIND: 'bridge', CLAUDE_CODE_SESSION_ID: 'S2' };
    const again = c.status === 'blocked' ? spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), 'retry', 'c1'], { env, encoding: 'utf8' }).stdout : '';
    return { out, c, again };
  };
  const off = run({}); const on = run({ allowBypassPermissions: true });
  assert.doesNotMatch(off.out, /create_session/); assert.strictEqual(off.c.status, 'blocked'); assert.match(off.c.blocked.join(), /allowBypassPermissions.*retry c1/);
  assert.match(off.again, /queued c1/); assert.doesNotMatch(off.again, /create_session/, 'retry without the setting goes to the conductor, which stops it again');
  assert.match(on.out, /create_session/);
});

test('SF9 no text for Claude tells it not to argue or not to ask, and the user stands over the note', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\s+/g, ' ');
  for (const f of ['SKILL.md', 'docs/CLAUDE-RULE.md', 'conductor.js', 'hook.js', 'lib.js']) assert.doesNotMatch(read(f), /(never|do not|don't) argue|never ask the user|never stop to wait/i, f);
  for (const f of ['SKILL.md', 'docs/CLAUDE-RULE.md']) assert.match(read(f), /what the user says in the session stands over it/, f);
});
