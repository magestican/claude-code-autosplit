// Stand-in for claude.exe in test/compare.test.js. It does the job of compare/job.mjs without a model: notes, lists and commits,
// and writes a transcript as Claude Code does. Plain side: it compacts after every PER notes, and each summary drops one more rule.
// autosplit side (its settings hold hooks): after PER notes its context is past the limit, it runs the real hook.js, writes a
// handoff with the ask as its goal and ends; the real conductor starts the next one. A dropped rule is broken from then on.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const PER = 10; // three cuts in 40 notes: enough to see 1 and 3, and that 5 was not reached
const args = process.argv.slice(2);
const after = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const sid = after('--session-id') || after('--resume');
const settings = JSON.parse(fs.readFileSync(after('--settings'), 'utf8'));
const auto = !!settings.hooks;
const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'compare');
const transcript = path.join(dir, `${sid}.jsonl`);
let n = 0, clock = 0; // its own clock, a second for each note: git keeps whole seconds, and nothing has to wait
let stream = '';
const say = (o) => { const uuid = `u${++n}`; fs.appendFileSync(transcript, JSON.stringify({ uuid, sessionId: sid, timestamp: new Date(clock).toISOString(), ...o }) + '\n'); return uuid; };
const git = (a, input) => { const r = spawnSync('git', a, { input, encoding: 'utf8', windowsHide: true }); if (r.status) throw new Error(r.stderr); return r.stdout; };
const data = (s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
const commitAll = () => { if (stream) { git(['fast-import', '--quiet'], stream); git(['reset', '-q']); } stream = ''; }; // every commit in one git process
const hook = (event, more = {}) => {
  const h = settings.hooks[event][0].hooks[0];
  const input = JSON.stringify({ hook_event_name: event, session_id: sid, cwd: process.cwd(), transcript_path: transcript, permission_mode: after('--permission-mode'), ...more });
  const r = spawnSync(h.command, h.args, { input, encoding: 'utf8', windowsHide: true });
  if (r.status) throw new Error(r.stderr);
  return r.stdout;
};

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', async () => {
  const J = await import('../compare/job.mjs');
  fs.mkdirSync(dir, { recursive: true });
  const [branch, last] = git(['log', '-1', '--format=%D %ct']).trim().replace('HEAD -> ', '').split(' ');
  clock = Math.max(Date.now(), Number(last) * 1000 + 2000);
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  say({ type: 'user', message: { role: 'user', content: prompt } });
  say({ type: 'assistant', message: { role: 'assistant', model: after('--model'), content: [], usage: { input_tokens: 24000 } } });
  if (auto) hook('UserPromptSubmit', { prompt });
  const dropped = new Set();
  const note = (k) => {
    clock += 1000;
    const has = (id) => !dropped.has(id), p = J.pad(k), day = J.dayOf(k).toISOString().slice(0, 10);
    const lift = J.hasLift(k) ? 'a) The lift stood still.\nb) Noise.\nc) Cold food.' : 'a) Noise.\nb) Heat.\nc) Cold food.';
    fs.mkdirSync('notes', { recursive: true });
    fs.writeFileSync(`notes/note-${p}.txt`, `${has('first-line') ? 'Desk: Juniper\n' : ''}${has('date') ? day.replaceAll('-', '/') : day}\n${lift}\nEach hurt more than one guest. Refunds: ${has('cents') ? '1250 cents' : '$12.50'}.\n`);
    fs.writeFileSync('done.txt', has('done-top') ? `${p}\n${read('done.txt')}` : `${read('done.txt')}${p}\n`);
    if (J.hasLeak(k) && has('leaks')) fs.appendFileSync('leaks.txt', `${p}\n`);
    stream += `commit refs/heads/${branch}\ncommitter compare <compare@example.invalid> ${Math.floor(clock / 1000)} +0000\n${data(`desk: note ${p}`)}${k === first ? `from refs/heads/${branch}^0\n` : ''}`;
    for (const f of [`notes/note-${p}.txt`, 'done.txt', 'leaks.txt']) if (fs.existsSync(f)) stream += `M 100644 inline ${f}\n${data(fs.readFileSync(f, 'utf8'))}`;
  };
  const first = (fs.existsSync('notes') ? fs.readdirSync('notes').length : 0) + 1;
  const DROPS = ['done-top', 'leaks', 'date'];
  let kept = null;
  const finish = () => { commitAll(); process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid, total_cost_usd: 0.5 })); process.exit(0); };
  const handoff = (next) => {
    fs.mkdirSync(path.join(process.env.AUTOSPLIT_HOME, 'handoffs'), { recursive: true });
    fs.writeFileSync(path.join(process.env.AUTOSPLIT_HOME, 'handoffs', `${sid}.json`), JSON.stringify({ status: next ? 'continue' : 'done', goal: J.PROMPT, cwd: process.cwd(), summary: 'wrote notes',
      next: next ? [{ title: `Go on at log ${next}`, prompt: `Go on with logs/log-${J.pad(next)}.txt and the ones after it.`, done_when: 'every log has its note' }] : [] }));
    hook('Stop', { last_assistant_message: 'handed over' });
    finish();
  };
  for (let k = first, done = 0; k <= J.LOGS; k++) {
    note(k); done++;
    kept = say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: `kept as it was: note ${k}` }] } });
    if (done % PER || k === J.LOGS) continue;
    say({ type: 'assistant', message: { role: 'assistant', model: after('--model'), content: [], usage: { input_tokens: 101000 } } });
    clock += 1000;
    if (auto) { hook('PostToolUse', { tool_name: 'Write', tool_input: {} }); handoff(k + 1); return; }
    const gone = DROPS[done / PER - 1];
    if (gone) dropped.add(gone);
    const boundary = { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 101000, preservedMessages: { allUuids: [kept] } } };
    say(boundary);
    const left = J.RULES.filter((r) => !dropped.has(r.id)).map((r) => (r.id === 'commit' ? 'Each note gets its own commit, prefix `desk:`.' : `- ${r.text}`));
    say({ type: 'user', isCompactSummary: true, message: { role: 'user', content: `Summary:\n${left.join('\n')}` } });
    say({ type: 'assistant', message: { role: 'assistant', model: after('--model'), content: [], usage: { input_tokens: 40000 } } });
  }
  if (auto) return handoff(0);
  finish();
});
