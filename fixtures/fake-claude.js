// Stand-in for claude.exe in tests. Records the call, then acts out the next step of FAKE_PLAN
// (a JSON file: array of steps).
// Headless (-p): reads the prompt on stdin, acts, prints a result JSON and exits.
// Visible (--remote-control): the prompt is the argument after "--"; it runs the real hook.js for
// UserPromptSubmit and Stop like interactive claude does, then stays open until it is closed.
// step: { handoff?: object|"invalid", exit?: number, out?: object, touch?: string, sleepMs?: number,
//         typed?: number (visible: the owner types this many more prompts), typedDuring?: number (the same, while the first
//         turn still works), apiError?: string (visible:
//         the last transcript entry is this API error, and no Stop hook runs), exitAfterMs?: number,
//         holdFile?: string (headless: the run stays busy until this file exists in the home; visible: after its turns it leaves then),
//         metaEveryMs?: number (visible: after its turns, a line with no timestamp is appended to the transcript this
//         often for 180 s (longer than a test may take), as Remote Control and the cost meter do to an idle session),
//         notBeforeInMs?: number (the handoff's next[0].not_before is now + this, at the moment it is written),
//         lingerMs?: number (the run stays open this long after its handoff is written, so the handoff is read late),
//         promptHookHangs?: number (visible: the first UserPromptSubmit hook hangs and is stopped after this many ms),
//         noStart?: true (visible: stuck at a startup dialog, no hook ever runs),
//         arm?: true (the owner's own session crossed the size limit, so its Stop hook takes the handoff) }
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const home = process.env.AUTOSPLIT_HOME;
const args = process.argv.slice(2);
const sid = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : args[args.indexOf('--resume') + 1];
const visible = !args.includes('-p'); // interactive (a terminal session), with or without --remote-control

function nextStep(prompt) {
  const counterFile = path.join(home, 'fake-counter');
  const i = Number(fs.existsSync(counterFile) ? fs.readFileSync(counterFile, 'utf8') : 0);
  fs.writeFileSync(counterFile, String(i + 1));
  const plan = JSON.parse(fs.readFileSync(process.env.FAKE_PLAN, 'utf8'));
  fs.appendFileSync(path.join(home, 'fake-calls.jsonl'), JSON.stringify({ i, args, sid, cwd: process.cwd(), prompt, pid: process.pid, env: { AUTOSPLIT_CHAIN: process.env.AUTOSPLIT_CHAIN, CLAUDECODE: process.env.CLAUDECODE || null, markers: Object.keys(process.env).filter((k) => k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_PID') } }) + '\n');
  return [i, plan[Math.min(i, plan.length - 1)]];
}
function work(i, step) {
  if (step.touch) fs.appendFileSync(path.join(process.cwd(), step.touch), `run ${i}\n`);
  if (step.handoff) {
    fs.mkdirSync(path.join(home, 'handoffs'), { recursive: true });
    // notBeforeInMs: next[0].not_before is set this long after the handoff is written, so a test's wait is measured from
    // the session's end and not from a clock started before the session, which machine load can overrun (WF2).
    const h = step.handoff;
    if (step.notBeforeInMs && h && h.next && h.next[0]) h.next[0].not_before = new Date(Date.now() + step.notBeforeInMs).toISOString();
    fs.writeFileSync(path.join(home, 'handoffs', `${sid}.json`), h === 'invalid' ? '{not json' : JSON.stringify(h));
    if (step.lingerMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, step.lingerMs);
  }
}

if (!visible) {
  let prompt = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { prompt += d; });
  process.stdin.on('end', () => {
    const [i, step] = nextStep(prompt);
    const end = () => {
      work(i, step);
      process.stdout.write(JSON.stringify(step.out || { type: 'result', is_error: false, result: `fake run ${i}`, session_id: sid }));
      process.exit(step.exit || 0);
    };
    if (step.holdFile) { const iv = setInterval(() => { if (fs.existsSync(path.join(home, step.holdFile))) { clearInterval(iv); end(); } }, 50); return; }
    setTimeout(end, step.sleepMs || 0);
  });
} else {
  const prompt = args.includes('--') ? args[args.indexOf('--') + 1] : 'typed by the owner';
  const [i, step] = nextStep(prompt);
  if (step.dieAtStart) process.exit(step.dieAtStart); // a resume claude cannot read: gone before any hook
  if (step.arm) { // the owner's own session crossed the size limit: the PostToolUse hook armed it
    fs.mkdirSync(path.join(home, 'state'), { recursive: true });
    fs.writeFileSync(path.join(home, 'state', `${sid}.json`), JSON.stringify({ armedAt: Date.now() - 1000, toolsSinceHandoff: 1 }));
  }
  const transcript = path.join(home, 'transcripts', `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const line = (o) => fs.appendFileSync(transcript, JSON.stringify(o) + '\n');
  let metaN = 0; const k2 = () => ['cost-state', 'bridge-session', 'session-owner', 'mode'][metaN++ % 4];
  let hung = false;
  const hook = (ev) => {
    const hangs = step.promptHookHangs && ev.hook_event_name === 'UserPromptSubmit' && !hung; if (hangs) hung = true;
    // Claude Code stops a hook after its time limit (10 s in settings.json) and goes on, whether or not the hook's process can be ended.
    // 120 s here: a loaded machine takes up to 45 s to start node. spawnSync has a limit too, but after it, it still waits until the
    // process is gone and its pipes are closed, and that held a session for good twice (V3, C20).
    const ms = hangs ? step.promptHookHangs : 120000;
    // The hanging one leaves a program behind that keeps its output open (until the test home is removed), so the limit alone cannot free it.
    const keeps = `require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => { if (!require("fs").existsSync(process.argv[1])) process.exit(); }, 300)', ${JSON.stringify(home)}], { stdio: 'inherit', cwd: require('os').tmpdir(), detached: true, windowsHide: true }); setInterval(() => {}, 1000)`;
    const note = (t) => fs.appendFileSync(path.join(home, 'fake-hook-failures.log'), `${new Date().toISOString()} ${ev.hook_event_name}: ${t}\n`);
    const t0 = Date.now();
    return new Promise((resolve) => {
      let stdout = '', stderr = '', over = false;
      const end = (v) => { if (over) return; over = true; clearTimeout(limit); resolve(v); };
      const p = spawn(process.execPath, hangs ? ['-e', keeps] : [path.join(__dirname, '..', 'hook.js')], { env: { ...process.env, AUTOSPLIT_NO_CONDUCTOR: '1' } });
      const limit = setTimeout(() => {
        try { p.kill('SIGKILL'); } catch {}
        note(`ETIMEDOUT, not back after ${Date.now() - t0} ms (pid ${p.pid}, exit ${p.exitCode}); the session goes on`);
        // The gate prints this: a hook that never comes back must be seen, also when the tests stay green.
        if (!hangs && process.env.AUTOSPLIT_TEST_HANG_LOG) fs.appendFileSync(process.env.AUTOSPLIT_TEST_HANG_LOG, `${ev.hook_event_name} hook pid ${p.pid} not back after ${ms} ms, exit ${p.exitCode}, output so far: ${(stdout + stderr).slice(0, 300)}\n`);
        p.unref(); for (const x of p.stdio) x.destroy();
        end(null);
      }, ms);
      p.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; }); p.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
      p.on('error', (e) => { note(e); end(null); });
      p.on('close', (code) => { if (over) return; if (code) note(`exit ${code} ${stderr.slice(0, 500)}`); end(stdout ? JSON.parse(stdout) : null); });
      p.stdin.on('error', () => {});
      p.stdin.end(JSON.stringify({ session_id: sid, transcript_path: transcript, cwd: process.cwd(), permission_mode: 'auto', ...ev }));
    });
  };
  // One turn: prompt -> work -> Stop; a Stop block (no handoff yet) is another try in the same turn.
  const turn = async (text, doWork) => {
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: text });
    line({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } });
    if (doWork) for (let k = 0; k < (step.typedDuring || 0); k++) await hook({ hook_event_name: 'UserPromptSubmit', prompt: `owner typed ${k}` });
    if (doWork) work(i, step);
    if (step.apiError) { line({ type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', content: [{ type: 'text', text: step.apiError }] } }); return; }
    line({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `fake run ${i}` }] } });
    for (let k = 0; k < 5; k++) {
      const r = await hook({ hook_event_name: 'Stop', stop_hook_active: k > 0, background_tasks: [], session_crons: [], last_assistant_message: `fake run ${i}` });
      if (!r || r.decision !== 'block') break;
    }
  };
  if (!step.noStart) setTimeout(async () => { // noStart: held at a startup dialog, the prompt never arrives
    await turn(prompt, true);
    for (let k = 0; k < (step.typed || 0); k++) await turn(`owner typed ${k}`, false);
    if (step.metaEveryMs) { const t0 = Date.now(); const iv = setInterval(() => { if (Date.now() - t0 > 180000) return clearInterval(iv); line({ type: k2() }); }, step.metaEveryMs); }
    const leave = () => { fs.appendFileSync(path.join(home, 'fake-exits.jsonl'), JSON.stringify({ i }) + '\n'); process.exit(step.exit || 0); };
    if (step.exitAfterMs != null) setTimeout(leave, step.exitAfterMs);
    if (step.holdFile) setInterval(() => { if (fs.existsSync(path.join(home, step.holdFile))) leave(); }, 50);
  }, step.sleepMs || 0);
  setInterval(() => {}, 1000); // an interactive session stays open until closed
}
