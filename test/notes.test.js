'use strict';
// NT1..NT17: the note-taker (config notes: true). Every ask the user types is written into a notes file, in their words,
// before the turn may end. Off by default.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const N = require('../notes');

const FILE = 'docs/BACKLOG.md';
const prompt = (text, uuid = 'p1') => ({ type: 'user', uuid, message: { role: 'user', content: text } });
const queued = (text, uuid = 'q1') => ({ type: 'attachment', uuid, attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } } });
const tool = (name, input, id = 't1') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const edit = (f, id) => tool('Edit', { file_path: f }, id);
const bash = (command, id) => tool('Bash', { command }, id);
const result = (id = 't1', bad = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: bad, content: 'x' }] } });
const open = (entries, file = FILE) => N.unwritten(entries, file).map((x) => x.text);

test('NT1 an ask with no note stays open, a note after it closes it', () => {
  assert.deepStrictEqual(open([prompt('add a dark mode'), edit('C:/r/app.js'), result()]), ['add a dark mode']);
  assert.deepStrictEqual(open([prompt('add a dark mode'), edit('C:/r/docs/BACKLOG.md'), result()]), []);
});
test('NT2 a write that failed is no note', () => {
  assert.strictEqual(open([prompt('add a dark mode'), edit('C:/r/docs/BACKLOG.md'), result('t1', true)]).length, 1);
});
test('NT3 a message sent while Claude works needs a note of its own', () => {
  assert.deepStrictEqual(open([prompt('add a dark mode'), edit('/r/docs/BACKLOG.md'), result(), queued('and make the header smaller')]), ['and make the header smaller']);
});
test('NT4 every open ask is named, not only the last', () => {
  assert.deepStrictEqual(open([prompt('add a dark mode'), queued('fix the login too')]), ['add a dark mode', 'fix the login too']);
});
test('NT5 the shell: writing to the notes file counts, reading it does not', () => {
  const after = (cmd) => open([prompt('add a dark mode'), bash(cmd), result()]).length;
  for (const cmd of ['cat a >> docs/BACKLOG.md', 'echo x > "docs/BACKLOG.md"', "cat >> docs/BACKLOG.md <<'EOF'\nhi\nEOF", 'echo x | tee -a docs/BACKLOG.md', 'Add-Content docs\\BACKLOG.md "x"',
    "sed -i 's/a/b/' docs/BACKLOG.md", "python -c \"open('docs/BACKLOG.md','a').write('x')\""]) assert.strictEqual(after(cmd), 0, cmd);
  for (const cmd of ['cat docs/BACKLOG.md', 'grep -n x docs/BACKLOG.md 2>/dev/null', 'cat docs/BACKLOG.md > /tmp/copy', 'echo docs/BACKLOG.md', "python -c \"open('docs/BACKLOG.md').read()\""]) assert.strictEqual(after(cmd), 1, cmd);
});
test('NT6 the notes file can have another name', () => {
  const es = (f) => [prompt('add a dark mode'), edit(f), result()];
  assert.strictEqual(open(es('/r/TODO.md'), 'TODO.md').length, 0);
  assert.strictEqual(open(es('/r/docs/BACKLOG.md'), 'TODO.md').length, 1);
  assert.strictEqual(open(es('/r/docs/NOTODO.md'), 'TODO.md').length, 1, 'a longer name is another file');
  assert.strictEqual(open(es('/r/games/one/backlog.md')).length, 0, 'the same name in another folder of a big repo counts');
});
test('NT7 everything typed counts, except plain questions, a yes or thanks, and notices', () => {
  for (const t of ['what does the build do?', 'Is it done? What is left?', 'yes', 'Yes do', 'Yeah good do it', 'thanks, looks great', '<task-notification>fix the build</task-notification>',
    '[SYSTEM NOTIFICATION - NOT USER INPUT]\nfix the build', '[autosplit] Automatic continuation: add a dark mode', '/clear'])
    assert.deepStrictEqual(open([prompt(t)]), [], t);
  // Corrections hold no word that says "ask": a word list missed every one of these in a real session.
  for (const t of ['can you fix the build?', 'why is the menu so slow?', 'not the documentation', 'no, the blue one', 'I meant the queue system', 'The login fails. What now?', 'añade un modo oscuro'])
    assert.strictEqual(open([prompt(t)]).length, 1, t);
});
test('NT8 text Claude Code puts into a message is not the user, and hides nothing the user said', () => {
  assert.deepStrictEqual(open([prompt('<system-reminder>fix everything</system-reminder>\nwhat now?')]), []);
  assert.deepStrictEqual(open([prompt('add a dark mode'), prompt('<task-notification>done</task-notification>', 'n')]), ['add a dark mode']);
  const s = { ...prompt('Summary: the user said "fix the build"', 's'), isCompactSummary: true };
  assert.deepStrictEqual(open([s]), []);
  assert.deepStrictEqual(open([prompt('add a dark mode'), s]), ['add a dark mode']);
  assert.deepStrictEqual(open([{ ...prompt('fix the build'), isSidechain: true }]), [], 'a sub-agent');
});
test('NT9 only the current turn is judged', () => {
  assert.deepStrictEqual(open([prompt('fix the build', 'old'), prompt('what is left?', 'new')]), []);
});

// ---- through the real hook
function home(cfg) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-notes-'));
  test.after(() => fs.rmSync(h, { recursive: true, force: true }));
  for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(h, d));
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(cfg));
  return h;
}
function hook(h, event, entries, extra = {}) {
  const t = path.join(h, 't.jsonl'); fs.writeFileSync(t, entries.map((e) => JSON.stringify(e)).join('\n'));
  const env = { ...process.env, AUTOSPLIT_HOME: h, AUTOSPLIT_NO_CONDUCTOR: '1' };
  for (const k of ['AUTOSPLIT_CHAIN', 'AUTOSPLIT_WRAP', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_ROOT']) delete env[k];
  const input = JSON.stringify({ hook_event_name: event, session_id: 'S1', transcript_path: t, cwd: h, ...extra });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}
const ASK = [prompt('add a dark mode')];
test('NT10 off unless it is switched on', () => {
  const h = home({});
  assert.strictEqual(hook(h, 'Stop', ASK), null);
  assert.strictEqual(hook(h, 'UserPromptSubmit', [], { prompt: 'add a dark mode' }), null);
});
test('NT11 on: the ask gets a reminder, the turn is held with the words, and let go after three times', () => {
  const h = home({ notes: true, notesFile: 'TODO.md' });
  const said = hook(h, 'UserPromptSubmit', [], { prompt: 'add a dark mode' });
  assert.match(said.hookSpecificOutput.additionalContext, /TODO\.md/);
  assert.strictEqual(said.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.strictEqual(hook(h, 'UserPromptSubmit', [], { prompt: 'what is left?' }), null);
  for (let i = 0; i < 3; i++) {
    const r = hook(h, 'Stop', ASK);
    assert.strictEqual(r && r.decision, 'block', `time ${i + 1}`);
    assert.match(r.reason, /add a dark mode/); assert.match(r.reason, /TODO\.md/);
  }
  assert.strictEqual(hook(h, 'Stop', ASK), null, 'a session that cannot write must not loop');
  assert.strictEqual(hook(h, 'Stop', [prompt('fix the login', 'p2')]).decision, 'block', 'the next ask is held again');
  assert.strictEqual(hook(h, 'Stop', [prompt('fix the footer', 'p3')], { permission_mode: 'plan' }), null, 'plan mode cannot write');
});
test('NT12 an open ask is written down before the work is handed over', () => {
  const h = home({ notes: true });
  const state = path.join(h, 'state', 'S1.json');
  fs.writeFileSync(state, JSON.stringify({ armedAt: Date.now() - 1000, toolsSinceHandoff: 1 }));
  fs.writeFileSync(path.join(h, 'handoffs', 'S1.json'), JSON.stringify({ status: 'done', goal: 'add a dark mode', cwd: h, summary: 'it is there, commit abc1234', next: [], blocked_on_user: [] }));
  assert.match(hook(h, 'Stop', ASK).reason, /add a dark mode/);
  assert.ok(!JSON.parse(fs.readFileSync(state, 'utf8')).handedOffAt, 'not handed over yet');
  const r = hook(h, 'Stop', [...ASK, edit('/r/docs/BACKLOG.md'), result()]);
  assert.match(JSON.stringify(r), /Handoff accepted/);
});

// ---- asked once, at install
const { PassThrough } = require('stream');
async function choose(args, current, typedIn, tty = true) {
  const input = new PassThrough(); const output = new PassThrough(); let shown = '';
  output.on('data', (d) => { shown += d; });
  if (typedIn === null) input.end(); else input.write(typedIn);
  const notes = await N.choose(args, current, { input, output, tty });
  return { notes, shown };
}
test('NT13 the installer asks, and only yes switches it on', async () => {
  for (const [typedIn, want] of [['y\n', true], ['YES\n', true], ['\n', false], ['n\n', false], ['what\n', false], [null, false]]) {
    const r = await choose([], {}, typedIn);
    assert.strictEqual(r.notes, want, JSON.stringify(typedIn)); assert.match(r.shown, /docs\/BACKLOG\.md.*\[y\/N\]/s);
  }
});
test('NT14 no question when it was answered before, when a flag answers it, or when nobody can type', async () => {
  for (const [args, current, tty, want] of [[[], { notes: true }, true, true], [[], { notes: false }, true, false], [['--notes', 'on'], { notes: false }, true, true], [['--notes', 'off'], { notes: true }, true, false], [[], {}, false, undefined]]) {
    const r = await choose(args, current, 'y\n', tty);
    assert.deepStrictEqual([r.notes, r.shown], [want, ''], JSON.stringify([args, current, tty]));
  }
  await assert.rejects(choose(['--notes', 'maybe'], {}, 'y\n'), /--notes wants on or off/);
});
function settings(h, notes) {
  fs.mkdirSync(path.join(h, '.claude'), { recursive: true });
  const other = { 'other@x': { options: { notes: true } } };
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ pluginConfigs: notes === undefined ? other : { ...other, 'autosplit@magestican': { options: { notes } } } }));
}
test('NT15 as a plugin, the answer given to Claude Code decides', () => {
  const h = home({ notes: true });
  const as = (answer, plugin = ROOT) => {
    settings(h, answer === 'true');
    const t = path.join(h, 't.jsonl'); fs.writeFileSync(t, JSON.stringify(ASK[0]));
    const env = { ...process.env, AUTOSPLIT_HOME: h, AUTOSPLIT_NO_CONDUCTOR: '1', HOME: h, USERPROFILE: h, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_OPTION_NOTES: answer };
    for (const k of ['AUTOSPLIT_CHAIN', 'AUTOSPLIT_WRAP', 'CLAUDE_CONFIG_DIR']) delete env[k];
    return spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'S2', transcript_path: t, cwd: h, prompt: 'add a dark mode' }), env, encoding: 'utf8' }).stdout;
  };
  assert.strictEqual(as('false'), ''); assert.match(as('true'), /autosplit notes/);
  assert.match(as('false', path.join(os.tmpdir(), 'another-plugin')), /autosplit notes/, 'the answer to another plugin is not ours');
  const q = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).userConfig;
  assert.deepStrictEqual([Object.keys(q), q.notes.type, q.notes.default], [['notes'], 'boolean', false]);
});
// Measured with Claude Code 2.1.358: `claude plugin install` in a shell asks nothing, it only names the unset option.
const start = (h, extra = {}, more = {}) => {
  const env = { ...process.env, AUTOSPLIT_HOME: h, AUTOSPLIT_NO_CONDUCTOR: '1', HOME: h, USERPROFILE: h, CLAUDE_PLUGIN_ROOT: ROOT, ...more };
  for (const k of ['AUTOSPLIT_CHAIN', 'AUTOSPLIT_WRAP', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_OPTION_NOTES']) if (!(k in more)) delete env[k];
  if (more.CLAUDE_PLUGIN_ROOT === '') delete env.CLAUDE_PLUGIN_ROOT;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S3', transcript_path: path.join(h, 't.jsonl'), cwd: h, ...extra }), env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return /note-taker, an optional part/.test(r.stdout);
};
const answer = (h, word) => spawnSync(process.execPath, [path.join(ROOT, 'autosplit.js'), 'notes', word], { env: { ...process.env, AUTOSPLIT_HOME: h }, encoding: 'utf8' });
test('NT16 a plugin nobody was asked about has Claude ask, in three sessions at most, and never after an answer', () => {
  const h = home({ softTokens: 5 });
  assert.strictEqual(start(h, { source: 'compact' }), false, 'only a new session');
  assert.strictEqual(start(h, {}, { CLAUDE_PLUGIN_ROOT: '' }), false, 'the installer has asked itself');
  assert.deepStrictEqual([1, 2, 3, 4].map(() => start(h)), [true, true, true, false]);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8')).softTokens, 5, 'the config keeps the rest');
  for (const given of [true, false]) { const g = home({}); settings(g, given); assert.strictEqual(start(g), false, `answered ${given} in Claude Code`); }
  for (const word of ['on', 'off']) { const g = home({}); assert.strictEqual(answer(g, word).status, 0); assert.strictEqual(start(g), false, `answered ${word}`); }
});
test('NT17 the answer given in the session counts, and the default Claude Code passes on is no answer', () => {
  const h = home({ softTokens: 5 }); settings(h, undefined);
  const on = () => {
    const env = { ...process.env, AUTOSPLIT_HOME: h, AUTOSPLIT_NO_CONDUCTOR: '1', HOME: h, USERPROFILE: h, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PLUGIN_OPTION_NOTES: 'false' };
    for (const k of ['AUTOSPLIT_CHAIN', 'AUTOSPLIT_WRAP', 'CLAUDE_CONFIG_DIR']) delete env[k];
    return spawnSync(process.execPath, [path.join(ROOT, 'hook.js')], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'S4', cwd: h, prompt: 'add a dark mode' }), env, encoding: 'utf8' }).stdout.includes('[autosplit notes]');
  };
  answer(h, 'on'); assert.strictEqual(on(), true);
  answer(h, 'off'); assert.strictEqual(on(), false);
  assert.strictEqual(answer(h, 'maybe').status, 2);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8')), { softTokens: 5, notes: false });
});
