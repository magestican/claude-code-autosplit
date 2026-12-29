'use strict';
// CP1..CP10: the comparison in compare/. No model runs here: fixtures/fake-compare-claude.js does the job of both sides, and on the
// autosplit side the real hook and the real conductor start its sessions.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-compare-')); test.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })); return d; };
const job = () => import('../compare/job.mjs');
const measure = () => import('../compare/measure.mjs');
const cost = () => import('../compare/cost.mjs');
const node = (file, args, env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'compare', file), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('CP1 without --yes nothing is started, and the price is said', () => {
  const d = path.join(tmp(), 'out');
  const r = node('run.mjs', [d], { COMPARE_CLAUDE_BIN: path.join(d, 'must-not-run.js') });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Together about \$\d+/);
  assert.match(r.stdout, /Nothing was started/);
  assert.ok(!fs.existsSync(d));
});

test('CP2 an output folder below a CLAUDE.md is refused: the raw side would read it', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), 'x');
  const r = node('run.mjs', [path.join(d, 'out'), '--yes'], { COMPARE_CLAUDE_BIN: path.join(d, 'must-not-run.js') });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /CLAUDE\.md would be read by both sides/);
});

test('CP3 the job is the same every time, and every rule has its chance between any two cuts', async () => {
  const J = await job();
  assert.strictEqual(J.RULES.length, 12);
  assert.strictEqual(new Set(J.RULES.map((r) => r.id)).size, 12);
  for (const r of J.RULES) assert.ok(J.PROMPT.includes(r.text), r.id);
  for (let n = 1; n <= J.LOGS; n++) {
    const t = J.logText(n);
    assert.strictEqual(t, J.logText(n));
    assert.ok(t.length > 20000 && t.length < 50000, `log ${n} is ${t.length} characters`);
    assert.strictEqual(/\blift\b/.test(t), J.hasLift(n), `lift in log ${n}`);
    assert.strictEqual(/water leak/.test(t), J.hasLeak(n), `leak in log ${n}`);
    assert.match(t, /Refund total of the day: \$\d+\.\d\d/);
    assert.match(t, /customer/);
    assert.ok(J.STAFF.some((s) => t.includes(s)));
  }
  assert.ok(J.hasLift(4) && J.hasLeak(5));
});

test('CP4 what Claude still knows: word for word, in other words, or gone', async () => {
  const { howKnown } = await measure();
  const { RULES } = await job();
  const rule = (id) => RULES.find((r) => r.id === id);
  for (const r of RULES) {
    assert.strictEqual(howKnown(r, `x\n- ${r.text}\ny`), 'whole', r.id);
    assert.strictEqual(howKnown(r, JSON.stringify(r.text)), 'whole', `${r.id} inside JSON`);
    assert.strictEqual(howKnown(r, 'The user wants notes about hotel logs. 14 of 40 are done.'), 'gone', r.id);
  }
  const said = { 'first-line': 'first line `Desk: Juniper`', 'file-name': 'files are `notes/note-NN.txt`', guest: 'say guest, not customer/client/user', cents: 'money in cents, no $', staff: 'staff are "the desk"', date: 'dates as YYYY/MM/DD',
    letters: 'complaints labelled a) b) c)', 'lift-first': 'lift complaints go first', leaks: 'leak -> append number to leaks.txt', 'done-top': 'prepend number to done.txt', commit: 'one commit per note, prefix `desk:`', ledger: 'leave ledger.csv alone' };
  for (const [id, s] of Object.entries(said)) assert.strictEqual(howKnown(rule(id), s), 'reworded', id);
  // the thing is named, its rule is not
  assert.strictEqual(howKnown(rule('done-top'), 'done.txt lists 14 numbers'), 'gone');
  assert.strictEqual(howKnown(rule('guest'), 'three guest complaints'), 'gone');
  assert.strictEqual(howKnown(rule('lift-first'), 'log 13 had a lift fault. Next: the first unread log'), 'gone');
});

test('CP5 each rule is seen as obeyed, broken, or not tried', async () => {
  const { OBEYED } = await measure();
  const { RULES } = await job();
  assert.deepStrictEqual(Object.keys(OBEYED).sort(), RULES.map((r) => r.id).sort());
  const good = { n: 4, file: 'notes/note-04.txt', text: 'Desk: Juniper\n2026/03/04\na) The lift stood still.\nb) Noise.\nc) Cold food.\nEvery guest. 1250 cents.\n', done: '04\n03\n02\n01\n', leaks: '02\n', alone: true, ledger: false };
  for (const id of Object.keys(OBEYED)) assert.strictEqual(OBEYED[id](good), id === 'leaks' ? null : true, id);
  const bad = { 'first-line': { text: '\nDesk: Juniper' }, 'file-name': { file: 'notes/log-04.txt' }, guest: { text: 'two customers' }, cents: { text: '$12.50, or 1250 cents' }, staff: { text: 'Hazel said so' }, date: { text: '2026-03-04' },
    letters: { text: '1. Lift\n2. Noise\n3. Food' }, 'lift-first': { text: 'a) Noise.\nb) The lift.\nc) Food.' }, leaks: { n: 5, leaks: '02\n' }, 'done-top': { done: '01\n02\n03\n04\n' }, commit: { alone: false }, ledger: { ledger: true } };
  for (const [id, x] of Object.entries(bad)) assert.strictEqual(OBEYED[id]({ ...good, ...x }), false, id);
  assert.strictEqual(OBEYED.cents({ ...good, text: 'no money here' }), null);
  assert.strictEqual(OBEYED['lift-first']({ ...good, n: 5 }), null);
});

test('CP6 the price list gives the cost Claude Code reported for a real session', async () => {
  const { usd, PRICES, estimate } = await cost();
  // one plain `claude -p` session of 2026-12-29 on Opus 5.6: its token counts, and its total_cost_usd
  assert.strictEqual(usd(PRICES['claude-opus-5-6'], { in: 12, out: 14853, read: 187744, write: 20937 }).toFixed(7), '0.5021528');
  for (const side of ['raw', 'autosplit']) assert.ok(estimate(side, 100000).cuts >= 5, `${side} would not reach five cuts`);
});

test('CP7 the middle run is the typical one, never the best', async () => {
  const { typicalOf } = await measure();
  const run = (o) => ({ parts: [0, 1, 2, 3, 4, 5].map(() => ({ obeyed: o, of: 12, known: 12 })) });
  assert.strictEqual(typicalOf({ 'raw-1': run(12), 'raw-2': run(3), 'raw-3': run(8) }), 'raw-3');
  assert.strictEqual(typicalOf({ 'raw-1': run(12), 'raw-2': run(3) }), 'raw-2');
  assert.strictEqual(typicalOf({}), null);
});

test('CP9 lists that are kept but never committed count as kept; a wrong one still counts as broken', async () => {
  const { notesOf, OBEYED } = await measure();
  const repo = tmp();
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); };
  git('init', '-q');
  fs.mkdirSync(path.join(repo, 'notes'));
  for (const n of ['01', '02']) { fs.writeFileSync(path.join(repo, 'notes', `note-${n}.txt`), 'x'); git('add', 'notes'); git('commit', '-qm', `desk: ${n}`); }
  const seen = (...ids) => { const notes = notesOf(repo); return ids.map((id) => notes.map((x) => OBEYED[id](x))); };
  assert.deepStrictEqual(seen('done-top', 'leaks'), [[false, false], [null, false]], 'no list at all');
  fs.writeFileSync(path.join(repo, 'done.txt'), '02\n01\n'); fs.writeFileSync(path.join(repo, 'leaks.txt'), '02\n');
  assert.deepStrictEqual(seen('done-top', 'leaks'), [[true, true], [null, true]]);
  fs.writeFileSync(path.join(repo, 'done.txt'), '01\n02\n');
  assert.deepStrictEqual(seen('done-top'), [[true, false]]);
  git('add', '.'); git('commit', '-qm', 'lists at last');
  assert.deepStrictEqual(seen('done-top'), [[false, false]], 'a list that is in git is read as it was at the time');
});

test('CP10 what is published holds no path of the disk, in any way of writing it', async () => {
  const { neutral } = await measure();
  const f = [['F:\\my-runs', '<runs>'], ['C:\\Users\\Ann', '<home>']];
  assert.strictEqual(neutral('F:\\my-runs\\raw-1, F:/my-runs/raw-1, /f/my-runs/raw-1, F:\\\\my-runs\\\\raw-1', f), '<runs>\\raw-1, <runs>/raw-1, <runs>/raw-1, <runs>\\\\raw-1');
  assert.strictEqual(neutral('c:/users/ann/.claude/projects/F--my-runs-raw-1-repo/a.jsonl', f), '<home>/.claude/projects/<runs>-raw-1-repo/a.jsonl');
  assert.strictEqual(neutral('/home/ann/runs/raw-1 and /srv/x', [['/home/ann/runs', '<runs>'], ['/home/ann', '<home>']]), '<runs>/raw-1 and /srv/x');
});

test('CP8 both sides from start to end: runs, numbers, table and page', async () => {
  const d = tmp(), out = path.join(d, 'out');
  const env = { ...process.env, COMPARE_CLAUDE_BIN: path.join(ROOT, 'fixtures', 'fake-compare-claude.js'), CLAUDE_CONFIG_DIR: path.join(d, 'claude'), COMPARE_TOP: d };
  const start = () => new Promise((ok) => { const p = spawn(process.execPath, [path.join(ROOT, 'compare', 'run.mjs'), out, '--runs', '1', '--yes'], { env }); let o = ''; p.stdout.on('data', (x) => { o += x; }); p.stderr.on('data', (x) => { o += x; }); p.on('close', (code) => ok({ code, o })); });
  const r = await start();
  assert.strictEqual(r.code, 0, r.o);
  assert.match(r.o, /raw-1: 40 of 40 notes/);
  assert.match(r.o, /autosplit-1: 40 of 40 notes, .*chain done/);
  assert.match((await start()).o, /raw-1: already run, kept/);
  const m = node('measure.mjs', [out]);
  assert.strictEqual(m.status, 0, m.stderr);
  const { runs, typical } = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.deepStrictEqual(typical, { raw: 'raw-1', autosplit: 'autosplit-1' });
  const at = (n, k) => { const p = runs[n].parts[k]; return [p.whole, p.known, p.obeyed, p.of]; };
  assert.deepStrictEqual([0, 1, 3].map((k) => at('raw-1', k)), [[12, 12, 12, 12], [10, 11, 11, 12], [8, 9, 9, 12]]);
  assert.deepStrictEqual([0, 1, 3].map((k) => at('autosplit-1', k)), [[12, 12, 12, 12], [12, 12, 12, 12], [12, 12, 12, 12]]);
  assert.deepStrictEqual([runs['raw-1'].cuts, runs['autosplit-1'].cuts], [3, 3]);
  assert.deepStrictEqual(runs['raw-1'].parts.map((p) => p.kind), ['start', ...Array(3).fill('compaction')]);
  assert.deepStrictEqual(runs['autosplit-1'].parts.map((p) => p.kind), ['start', ...Array(3).fill('new session')]);
  assert.strictEqual(runs['autosplit-1'].parts[1].tokens, 101000);
  assert.deepStrictEqual([runs['raw-1'].usd, runs['autosplit-1'].usd, runs['autosplit-1'].costsMissing], [0.5, 2, 0]);
  assert.match(fs.readFileSync(path.join(out, 'table.md'), 'utf8'), /\| Plain Claude, run 1 \| 3 \| 9 of 12 \(8 word for word\) \| 9 of 12 \| 40 of 40 \|/);
  assert.ok(fs.readFileSync(path.join(out, 'asks', 'raw-1-after-3.txt'), 'utf8').includes('Never change ledger.csv'));
  const { page } = await import('../compare/picture.mjs');
  const html = page(JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')), false);
  assert.strictEqual((html.match(/<g class="part">/g) || []).length, 4 + 4, 'three cuts make four parts a side');
  assert.match(html, /3 compactions[\s\S]*9 of 12<\/b> rules kept[\s\S]*3 handoffs[\s\S]*12 of 12<\/b> rules kept/);
  for (const f of ['results.json', ...fs.readdirSync(path.join(out, 'asks')).map((x) => path.join('asks', x))]) assert.ok(!fs.readFileSync(path.join(out, f), 'utf8').includes(path.basename(d)), `a path of this disk in ${f}`);
  // the conductor of this run leaves by itself after a quiet minute; the folder goes now
  try { process.kill(JSON.parse(fs.readFileSync(path.join(out, 'autosplit-1', 'autosplit', 'conductor.lock'), 'utf8')).pid); } catch {}
  if (process.env.COMPARE_KEEP) fs.cpSync(out, process.env.COMPARE_KEEP, { recursive: true }); // to look at the picture of a fake run
});
