// Claude Code 2.1.326's "This folder pre-approves N tool permissions" dialog (2026-11-17). It shows even in a trusted folder
// whose .claude/settings.json pre-approves risky tools, answering it stores nothing, and a chain window sat there until the
// start timeout: chains two worktree chains failed "no prompt within 120, 240 and
// 480 s". The wrapper answers the selected safe No in its own wezterm pane, and nothing else.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIRS = [];
process.on('exit', () => { for (const d of DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

// The screen as seen on 2026-11-17 in a probe window (abridged).
const DIALOG = (sel) => [
  ' Quick safety check',
  '',
  ' This folder pre-approves 10 tool permissions in .claude/settings.json:',
  '   Bash(pulumi up*), Bash(gcloud builds submit*), PowerShell(& *) ...',
  '',
  `${sel === 'no' ? ' ❯ ' : '   '}No, continue without these permissions`,
  `${sel === 'yes' ? ' ❯ ' : '   '}Yes, I trust this folder`,
  '',
].join('\n');

function setup(screen, cfg = { answerPermissionDialog: true }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-perm-'));
  DIRS.push(home);
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ launchMode: 'headless', exitGraceSeconds: null, ...cfg }));
  const screenFile = path.join(home, 'screen.txt');
  const sent = path.join(home, 'sent.jsonl');
  fs.writeFileSync(screenFile, screen);
  // The stub wezterm: get-text prints the screen, send-text records its arguments.
  const stub = path.join(home, 'wezterm-stub.js');
  fs.writeFileSync(stub, `const fs=require('fs');const a=process.argv.slice(2);
if(a[1]==='get-text'){process.stdout.write(fs.readFileSync(${JSON.stringify(screenFile)},'utf8'));}
else if(a[1]==='send-text'){fs.appendFileSync(${JSON.stringify(sent)},JSON.stringify(a)+'\\n');}
else process.exit(2);`);
  const sentLines = () => (fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
  return { home, stub, sentLines };
}

// watchVisible in a child, as the wrapper calls it, once per tick (ticks spaced past the 3 s read throttle by a fake clock).
function watch(s, { env = {}, run = {}, ticks = 1 } = {}) {
  const r0 = { n: 1, sid: 'S1', pid: 999999, inline: true, visible: true, startedAt: Date.now(), ...run };
  const code = `const C=require(${JSON.stringify(path.join(ROOT, 'conductor.js'))});const L=require(${JSON.stringify(path.join(ROOT, 'lib.js'))});` +
    `const c={id:'c1',runs:[${JSON.stringify(r0)}],queue:[{title:'T'}]};L.saveChain(c);const real=Date.now;` +
    `(async()=>{for(let i=0;i<${ticks};i++){Date.now=()=>real()+i*5000;C.watchVisible(c,c.runs[0],L.config());await new Promise((ok)=>setTimeout(ok,1500));}` +
    `console.log(JSON.stringify(L.loadChain('c1').runs[0]));})();`;
  const r = spawnSync(process.execPath, ['-e', code], {
    env: { ...process.env, AUTOSPLIT_HOME: s.home, AUTOSPLIT_NO_CONDUCTOR: '1', AUTOSPLIT_WEZTERM: s.stub, WEZTERM_PANE: '7', WEZTERM_UNIX_SOCKET: 'sock', ...env },
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('PD1 the pre-approved-permissions dialog with No selected gets one Enter in the own pane, logged', () => {
  const s = setup(DIALOG('no'));
  watch(s, { ticks: 3 });
  const sent = s.sentLines();
  assert.strictEqual(sent.length, 1, 'exactly one Enter over three ticks');
  assert.deepStrictEqual(sent[0], ['cli', 'send-text', '--pane-id', '7', '--no-paste', '\r']);
  assert.match(fs.readFileSync(path.join(s.home, 'logs', 'wrap.log'), 'utf8'), /No, continue without these permissions/);
});

test('PD4 without answerPermissionDialog, the default, nothing is read or pressed', () => {
  const s = setup(DIALOG('no'), {});
  watch(s);
  assert.deepStrictEqual(s.sentLines(), []);
});

test('PD2 Yes selected or another dialog: nothing is pressed', () => {
  const yes = setup(DIALOG('yes'));
  watch(yes);
  assert.deepStrictEqual(yes.sentLines(), [], 'never answers Yes');
  const other = setup(' Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit\n');
  watch(other);
  assert.deepStrictEqual(other.sentLines(), [], 'any other dialog is left as it is');
});

test('PD3 not in wezterm, not an inline run, or a prompt already taken: nothing is read or pressed', () => {
  const a = setup(DIALOG('no'));
  watch(a, { env: { WEZTERM_PANE: '' } });
  assert.deepStrictEqual(a.sentLines(), [], 'no WEZTERM_PANE');
  const b = setup(DIALOG('no'));
  watch(b, { env: { WEZTERM_UNIX_SOCKET: '' } });
  assert.deepStrictEqual(b.sentLines(), [], 'no WEZTERM_UNIX_SOCKET');
  const c = setup(DIALOG('no'));
  watch(c, { run: { inline: false } });
  assert.deepStrictEqual(c.sentLines(), [], 'a run the conductor watches from outside its pane');
  const d = setup(DIALOG('no'));
  fs.writeFileSync(path.join(d.home, 'state', 'S1.json'), JSON.stringify({ prompts: [Date.now() + 1000] }));
  watch(d);
  assert.deepStrictEqual(d.sentLines(), [], 'the session already took its prompt');
});
