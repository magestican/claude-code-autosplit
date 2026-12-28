// Installs autosplit for every Claude Code session of this user. Idempotent; safe to re-run.
//   node install.js [--profile standard|large] [--owner <name>] [--soft <K>] [--hard <K>] [--notes on|off] [--skip-tests]
//        preflight (syntax + full test suite), then wire everything
//        --profile standard  limits for a 200K context window (the default on a first install)
//        --profile large     limits for a 1M context window
//        --owner <name>    the name the notes use for you (default "the user")
//        --notes on|off    the optional note-taker (notes.js). Not given: asked once, and off when nobody can answer
//        --preflight-only  run step 1 and stop; nothing is wired
//        --rule-only       run step 5 only: re-render docs/CLAUDE-RULE.md into ~/.claude/CLAUDE.md after the rule
//                          text changed; hooks, the scheduled task and config.json are not touched
//   node install.js --uninstall   remove the hooks, the scheduled task and the CLAUDE.md section (data kept)
// Steps: 1 preflight  2 runtime dirs + config  3 global hooks in ~/.claude/settings.json (backup first)
//        4 Windows: scheduled task (conductor outside any session's process tree)  5 CLAUDE.md rule
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const L = require('./lib');
const N = require('./notes');

const DIR = __dirname;
const { PROFILES, renderRule } = L;
const HOOK_CMD = `node "${DIR.replace(/\\/g, '/')}/hook.js"`;
const PERMISSION_CMD = `node "${DIR.replace(/\\/g, '/')}/permission-request.js"`;
const SESSION_TOOLS = ['mcp__claude-code-remote__create_session', 'mcp__claude-code-remote__archive_session'];
const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const CLAUDE_MD = path.join(CLAUDE_DIR, 'CLAUDE.md');
const BEGIN = '<!-- autosplit:begin -->', END = '<!-- autosplit:end -->';
const argv = process.argv.slice(2);
const uninstall = argv.includes('--uninstall');
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const say = (m) => console.log(m);

function preflight() {
  for (const f of ['lib.js', 'hook.js', 'conductor.js', 'autosplit.js', 'wrap.js', 'terminals.js', 'notes.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(DIR, f)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`syntax error in ${f}:\n${r.stderr}`);
  }
  say('1/5 syntax ok; running the test suite (~40 s)...');
  const t = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(DIR, 'test', 'autosplit.test.js')], { encoding: 'utf8', timeout: 600000 });
  const m = /# pass (\d+)[\s\S]*# fail (\d+)/.exec(t.stdout || '');
  if (!m || m[2] !== '0') throw new Error(`test suite failed; not installing.\n${(t.stdout || '').split('\n').filter((l) => /^not ok/.test(l)).join('\n')}`);
  say(`    tests: ${m[1]} passed, 0 failed`);
}

// This install's own command, whatever its folder is called, or one left by a copy in another autosplit* folder.
function isOurHook(h) {
  const c = String(h.command || '');
  return c === HOOK_CMD || c === PERMISSION_CMD || /autosplit[^"'\/\\]*[\/\\](hook|permission-request)\.js/.test(c);
}

function wireHooks() {
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  const raw = fs.existsSync(SETTINGS) ? fs.readFileSync(SETTINGS, 'utf8') : '{}';
  const s = JSON.parse(raw);
  const backupDir = path.join(CLAUDE_DIR, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, `settings.json.before-autosplit-${Date.now()}`);
  fs.writeFileSync(backup, raw);
  s.hooks = s.hooks || {};
  for (const ev of Object.keys(s.hooks)) {
    s.hooks[ev] = (s.hooks[ev] || []).map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurHook(h)) })).filter((g) => g.hooks.length);
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  const allowed = SESSION_TOOLS.filter((t) => ((s.permissions || {}).allow || []).includes(t));
  // Opt-in (config approveContinuation): the continuation of an app session is a create_session call, and closing its
  // parent an archive_session call. The hook answers for those exact calls only. No permissions.allow rule is written: a
  // rule would also approve any other session the model starts. Rules that are there stay (they are the user's).
  const approve = !uninstall && !!L.config().approveContinuation;
  if (approve) {
    (s.hooks.PermissionRequest = s.hooks.PermissionRequest || []).push({ matcher: `mcp__claude-code-remote__(${SESSION_TOOLS.map((t) => t.split('__').pop()).join('|')})`, hooks: [{ type: 'command', command: PERMISSION_CMD, timeout: 10 }] });
  }
  if (!uninstall) {
    // Claude Code compacts a large chat after about an hour idle: a session waiting for a job lost its context before the
    // split could hand it over. Only when the setting is absent: a value the user chose stands.
    if (s.idleCompaction === undefined) s.idleCompaction = false;
    const add = (ev, matcher, timeout) => {
      const g = { hooks: [{ type: 'command', command: HOOK_CMD, timeout }] };
      if (matcher) g.matcher = matcher;
      (s.hooks[ev] = s.hooks[ev] || []).push(g);
    };
    add('PreToolUse', '*', 10); // refuses new work past the hard limit (cheap: reads one small state file)
    add('PostToolUse', '*', 10);
    add('Stop', null, 20);
    add('UserPromptSubmit', null, 10);
    add('SessionStart', null, 15);
  }
  const txt = JSON.stringify(s, null, 2) + '\n';
  JSON.parse(txt);
  fs.writeFileSync(SETTINGS, txt);
  say(`3/5 hooks ${uninstall ? 'removed from' : 'wired into'} ${SETTINGS} (backup ${backup})`);
  if (approve) say(`    PermissionRequest entry for create_session / archive_session wired: it answers for autosplit's own calls only`);
  if (allowed.length) say(`    permissions.allow holds ${allowed.join(' and ')}, which approves every such call, not only autosplit's. Versions before 1.3.0 added it. Remove it by hand if you did not choose it`);
}

function scheduledTask(cfg) {
  if (process.platform !== 'win32') { say('4/5 no scheduled task needed here (the hook starts the conductor detached)'); return; }
  if (argv.includes('--no-task')) { say('4/5 scheduled task skipped (--no-task): the hook starts the conductor detached'); return; }
  const vbs = path.join(DIR, 'launch-conductor.vbs');
  if (uninstall) {
    try { execFileSync('schtasks', ['/delete', '/tn', cfg.taskName, '/f'], { stdio: 'ignore' }); } catch {}
    say('4/5 scheduled task removed');
    return;
  }
  // wscript runs node with a hidden window; the task itself ends at once, so no time limit kills the conductor.
  fs.writeFileSync(vbs, `Set sh = CreateObject("WScript.Shell")\r\nsh.CurrentDirectory = "${DIR}"\r\nsh.Run """${process.execPath}"" ""${path.join(DIR, 'conductor.js')}""", 0, False\r\n`);
  const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>autosplit conductor: continues Claude Code work in fresh sessions (tools\\autosplit). Started on demand by the autosplit hook and at logon.</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${user}</UserId><Delay>PT10S</Delay></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>wscript.exe</Command><Arguments>//B //Nologo "${vbs}"</Arguments><WorkingDirectory>${DIR}</WorkingDirectory></Exec></Actions>
</Task>`;
  const xmlFile = path.join(L.P.home, 'conductor-task.xml');
  fs.writeFileSync(xmlFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
  execFileSync('schtasks', ['/create', '/tn', cfg.taskName, '/xml', xmlFile, '/f'], { stdio: 'pipe' });
  execFileSync('schtasks', ['/query', '/tn', cfg.taskName], { stdio: 'pipe' });
  say(`4/5 scheduled task "${cfg.taskName}" registered (logon + on demand)`);
}

function claudeMd(cfg) {
  let md = fs.existsSync(CLAUDE_MD) ? fs.readFileSync(CLAUDE_MD, 'utf8') : '';
  const i = md.indexOf(BEGIN), j = md.indexOf(END);
  if (i >= 0 && j > i) md = md.slice(0, i).replace(/\n+$/, '\n') + md.slice(j + END.length).replace(/^\n+/, '\n');
  if (!uninstall) md = md.replace(/\n*$/, md ? '\n\n' : '') + renderRule(cfg).trim().replace(/^/, BEGIN + '\n') + '\n' + END + '\n';
  fs.mkdirSync(path.join(CLAUDE_DIR, 'backups'), { recursive: true }); // wireHooks makes it on a full install; --rule-only skips wireHooks
  if (fs.existsSync(CLAUDE_MD)) fs.copyFileSync(CLAUDE_MD, path.join(CLAUDE_DIR, 'backups', `CLAUDE.md.before-autosplit-${Date.now()}`));
  fs.writeFileSync(CLAUDE_MD, md);
  say(`5/5 rule ${uninstall ? 'removed from' : 'written to'} ${CLAUDE_MD}`);
}

(async () => { try {
  // --rule-only: the rule text changed (a merge of docs/CLAUDE-RULE.md), nothing else. Re-running the whole install for
  // that would rewrite settings.json and re-create the scheduled task; this path writes only the CLAUDE.md section.
  if (argv.includes('--rule-only')) {
    if (uninstall) throw new Error('--rule-only cannot be combined with --uninstall');
    claudeMd(L.config());
    say('rule re-rendered only (--rule-only): hooks, scheduled task and config untouched');
    process.exit(0);
  }
  if (!uninstall && !argv.includes('--skip-tests')) preflight();
  if (argv.includes('--preflight-only')) process.exit(0);
  L.ensureDirs();
  const firstInstall = !fs.existsSync(L.P.config);
  const profile = opt('--profile') || (firstInstall && !uninstall ? 'standard' : null);
  if (profile && !PROFILES[profile]) throw new Error(`unknown profile "${profile}" (${Object.keys(PROFILES).join(', ')})`);
  const current = L.readJson(L.P.config) || { enabled: true };
  // --soft/--hard <K>: change the split sizes without hand-editing config.json (same checks as lib.config)
  const sizes = {};
  for (const [flag, key] of [['--soft', 'softTokens'], ['--hard', 'hardTokens']]) {
    if (opt(flag) == null) continue;
    const n = Number(opt(flag)) * 1000;
    if (!Number.isFinite(n) || n < 50000 || n > 900000) throw new Error(`${flag} wants thousands of tokens, e.g. ${flag} 200`);
    sizes[key] = n;
  }
  const next = { ...current, ...(profile ? PROFILES[profile] : {}), ...sizes, ...(opt('--owner') ? { ownerName: opt('--owner') } : {}) };
  if (next.hardTokens && next.softTokens && next.hardTokens <= next.softTokens) throw new Error(`hard (${next.hardTokens}) must be above soft (${next.softTokens})`);
  const badModels = L.modelProblems({ ...L.DEFAULTS, ...next });
  if (!uninstall && badModels.length) throw new Error(`config.models: ${badModels.join('; ')}`);
  const notes = uninstall ? undefined : await N.choose(argv, current, { input: process.stdin, output: process.stdout, tty: !!(process.stdin.isTTY && process.stdout.isTTY) });
  if (notes !== undefined) next.notes = notes;
  if (!uninstall) L.writeJson(L.P.config, next);
  say(`2/5 runtime folder ${L.P.home}; config ${L.P.config}${profile ? ` (profile ${profile})` : ''}`);
  const cfg = L.config();
  wireHooks();
  scheduledTask(cfg);
  claudeMd(cfg);
  const unasked = '. It is optional and nobody was asked: if you are an agent, ask the user whether Claude should write what they ask for into docs/BACKLOG.md';
  if (!uninstall) say(`note-taker: ${notes ? 'on' : 'off'}${notes === undefined ? unasked : ''}. Change it with: node install.js --skip-tests --notes ${notes ? 'off' : 'on'}`);
  say(uninstall ? 'autosplit uninstalled (data kept in ' + L.P.home + ')' : 'autosplit installed. New and already-open sessions use it from their next hook call.');
} catch (e) {
  console.error('INSTALL FAILED: ' + e.message);
  process.exit(1);
} })();
