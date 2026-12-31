'use strict';
// LA1..LA7: the comparison of sub-agents that are started late, compare/late.mjs. No model runs here (fixtures/fake-late-claude.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const clean = require('./clean');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-late-')); test.after(() => clean(d)); return d; };
const node = (args, env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'compare', 'late.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const fake = (d, more) => ({ COMPARE_CLAUDE_BIN: path.join(ROOT, 'fixtures', 'fake-late-claude.js'), CLAUDE_CONFIG_DIR: path.join(d, 'claude'), COMPARE_TOP: d, ...more });
const results = (out) => { const m = node(['measure', out]); assert.strictEqual(m.status, 0, m.stderr); return JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')); };
const job = () => import('../compare/late-job.mjs');

test('LA1 without --yes nothing is started, and a CLAUDE.md above the folder is refused', () => {
  const d = tmp(), out = path.join(d, 'out'), env = { COMPARE_CLAUDE_BIN: path.join(d, 'must-not-run.js') };
  const r = node(['run', out], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /9 runs: alone-1, fresh-1, fork-1, fresh-2, fork-2, alone-2, fork-3, alone-3, fresh-3\. [\s\S]*\$60[\s\S]*Nothing was started/);
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), 'x');
  assert.strictEqual(node(['run', out, '--yes'], env).status, 2);
  assert.ok(!fs.existsSync(out));
});

test('LA2 the three sides get the same ask but for the last paragraph', async () => {
  const { promptOf } = await job();
  const [a, b, c] = ['alone', 'fresh', 'fork'].map((s) => { const p = promptOf(s).trim(), i = p.lastIndexOf('\n\n'); return [p.slice(0, i), p.slice(i)]; });
  assert.strictEqual(a[0], b[0]); assert.strictEqual(a[0], c[0]);
  assert.match(a[1], /without sub-agents/); assert.match(b[1], /"general-purpose"/); assert.match(c[1], /"fork"/);
});

test('LA3 the right answers can be read back from the logs and letters alone, and not without the logs', async () => {
  const J = await job(), all = J.files(), { TROUBLE, LIFT, LEAK } = await import('../compare/job.mjs');
  const words = Object.entries({ ...TROUBLE, lift: LIFT, leak: LEAK }), pays = {}, book = [];
  for (let day = 1; day <= J.DAYS; day++) {
    const text = all[`house/day-${String(day).padStart(2, '0')}.txt`];
    for (const [, kind, sum] of text.matchAll(/ complaint about .*\((\w+)\) pays ([\d.]+) dollars/g)) pays[kind] = Math.round(sum * 100);
    for (const [, time, room, what, reply] of text.matchAll(/^(\S+) {2}room (\d+) {2}\w+: guest (.*?)\. (.*)$/gm)) {
      const kind = (words.find(([, w]) => w.includes(what)) || [])[0];
      if (kind) book.push({ day, room, line: `${String(day).padStart(2, '0')} ${time} ${kind} `, cents: reply.includes('voucher') ? 0 : pays[kind] });
    }
  }
  const covered = [new Set(), new Set(), new Set()];
  for (let n = 1; n <= J.LETTERS; n++) {
    const letter = all[`letters/letter-${String(n).padStart(2, '0')}.txt`], [, room, from, to] = /room (\d+) from (\d+) March to (\d+) March/.exec(letter);
    const mine = book.filter((b) => b.room === room && b.day >= +from && b.day <= +to);
    assert.strictEqual(J.answerText(J.stayOf(n)), `Room ${room}\n${mine.map((b) => b.line + b.cents).join('\n')}\nRefund ${mine.reduce((s, b) => s + b.cents, 0)}\n`, `letter ${n}`);
    assert.ok(book.some((b) => b.room === room && !mine.includes(b)), `letter ${n}: another guest had the room too`);
    for (let d = +from; d <= +to; d++) covered[Math.floor((n - 1) / (J.LETTERS / J.AGENTS))].add(d);
  }
  assert.deepStrictEqual(covered.map((c) => c.size >= J.DAYS - 1), [true, true, true], 'each third of the letters needs at least 15 of the 16 logs');
  assert.ok(Object.entries(all).filter(([f]) => f.startsWith('house')).every(([, t]) => t.length > 20000 && t.length < 30000));
});

test('LA4 a wrong line, total, order or log is found, and a wrong refund is not counted twice', async () => {
  const J = await job(), repo = tmp(), put = (f, s) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), s); };
  const totals = (first) => { const c = Array.from({ length: J.LETTERS }, (_, i) => (i || first === undefined ? J.stayOf(i + 1).refund : first)); put('totals.txt', `${c.map((x, i) => `${String(i + 1).padStart(2, '0')} ${x}`).join('\n')}\nall ${c.reduce((a, b) => a + b)}`); };
  const good = J.answerText(J.stayOf(1)), first = 'answers/answer-01.txt', check = () => { const r = J.checkWork(repo); return [r.answers, r.right, r.wrong]; };
  for (const [f, t] of Object.entries(J.files())) put(f, t);
  for (let n = 1; n <= J.LETTERS; n++) put(`answers/answer-${String(n).padStart(2, '0')}.txt`, J.answerText(J.stayOf(n)));
  totals(); assert.deepStrictEqual(check(), [24, 24, []]);
  put(first, `${good.replace('Room', '  room').replaceAll('\n', ' \r\n')}\n`); assert.deepStrictEqual(check(), [24, 24, []]);
  put(first, good.replace(/^Refund.*$/m, 'Refund 7')); totals(7);
  assert.deepStrictEqual(check(), [24, 23, [`answer 1: not there: refund ${J.stayOf(1).refund}, not right: refund 7`]]);
  const [room, a, b, ...rest] = good.split('\n');
  put(first, [room, b, a, ...rest].join('\n')); totals(); assert.deepStrictEqual(check(), [24, 23, ['answer 1: the order, or a line twice']]);
  put(first, good); totals(5); assert.deepStrictEqual(check(), [24, 24, ['totals.txt']]);
  totals(); put('house/day-03.txt', 'x'); assert.deepStrictEqual(check(), [24, 24, ['house/day-03.txt was changed']]);
  put('house/day-03.txt', J.dayText(3)); fs.unlinkSync(path.join(repo, first)); assert.deepStrictEqual(check(), [23, 23, ['answer 1: missing', 'totals.txt']]);
});

test('LA5 from start to end: which kind ran is read from the transcripts, and what a fork inherits is not paid twice', () => {
  const d = tmp(), out = path.join(d, 'out'), r = node(['run', out, '--runs', '1', '--yes'], fake(d));
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\$3\.00 of \$60 spent[\s\S]*ALL RUNS ENDED/);
  assert.match(node(['run', out, '--runs', '1', '--yes'], fake(d)).stdout, /alone-1: already run, kept/);
  const { runs, average, middle } = results(out), { 'alone-1': alone, 'fresh-1': fresh, 'fork-1': fork } = runs;
  for (const x of [alone, fresh, fork]) assert.deepStrictEqual([x.notFollowed, x.splitAt, x.ended], [[], 100000, true]);
  // the reading: 10K written for an hour and 1K out = $0.10. The split turn: 10K read, 90K written = $0.722. The last turn: 100K read = $0.02.
  assert.deepStrictEqual([alone.usdFromTranscripts, alone.usdAfter, alone.agents.length, alone.right], [0.842, 0.742, 0, 24]);
  // three times 10K written for five minutes = $0.05 each
  assert.deepStrictEqual([fresh.usdFromTranscripts, fresh.usdAfter, fresh.logsReadAgain, fresh.right, fresh.wrong.length], [0.992, 0.892, 6, 23, 1]);
  // three times 100K read and 1K written = $0.025 each; with the inherited answer counted again it would be $3.08
  assert.deepStrictEqual([fork.usdFromTranscripts, fork.usdAfter, fork.logsReadAgain, fork.right], [0.917, 0.817, 0, 24]);
  assert.deepStrictEqual(fork.agents.map((a) => [a.kind, a.inherits, a.startsAt, a.startFromCache, a.answers]), Array(3).fill(['fork', true, 101000, 100000, 8]));
  assert.deepStrictEqual(fresh.agents.map((a) => [a.kind, a.inherits, a.startsAt, a.answers]), Array(3).fill(['general-purpose', false, 10000, 8]));
  assert.deepStrictEqual([average.fork.counted, average.fork.usd, middle.fork, fork.claudeCode], [1, 1, 'fork-1', '0.fake']);
  assert.match(fs.readFileSync(path.join(out, 'table.md'), 'utf8'), /\| 3 forks, run 1 \| 100K \| 0\.5M \| \$1\.00 \| \$0\.82 \| 0 min \| 24 of 24 \| yes \|/);
});

test('LA6 a run that did not follow its side is shown and left out of the average', () => {
  const d = tmp(), out = path.join(d, 'out');
  assert.strictEqual(node(['run', out, '--runs', '1', '--yes'], fake(d, { FAKE_KIND: 'general-purpose', FAKE_EARLY: '1' })).status, 0);
  const { runs, average } = results(out);
  assert.deepStrictEqual(runs['alone-1'].notFollowed, ['15 of 16 logs were read in full before a letter was opened']);
  assert.deepStrictEqual(runs['fork-1'].notFollowed, ['15 of 16 logs were read in full before the split', '3 of them not fork', 'a fork began without the context of the session']);
  assert.deepStrictEqual([average.fork.runs, average.fork.counted, average.fork.usd], [1, 0, null]);
  assert.match(fs.readFileSync(path.join(out, 'table.md'), 'utf8'), /3 of them not fork/);
  const e = tmp(), two = path.join(e, 'out');
  assert.strictEqual(node(['run', two, '--runs', '1', '--yes'], fake(e, { FAKE_KIND: 'Explore' })).status, 0);
  assert.deepStrictEqual(results(two).runs['fresh-1'].notFollowed, ['3 of them not general-purpose']);
});

test('LA7 the runner stops itself when the money is used up, and says what it did not start', async () => {
  const d = tmp(), out = path.join(d, 'out'), r = node(['run', out, '--total-usd', '60', '--yes'], fake(d, { FAKE_COST: '20' }));
  assert.strictEqual(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /STOPPED: \$60\.00 of \$60 is spent\. Not started: fresh-2, fork-2, alone-2, fork-3, alone-3, fresh-3\./);
  assert.deepStrictEqual(results(out).notStarted.length, 6);
  // what one start may spend never passes what is left, and a start that told no cost counts as all it was allowed
  const e = tmp(), two = path.join(e, 'out'), s = node(['run', two, '--runs', '1', '--cap-usd', '15', '--total-usd', '20', '--yes'], fake(e, { FAKE_COST: 'none' }));
  assert.strictEqual(s.status, 3, s.stdout + s.stderr);
  assert.deepStrictEqual(['alone-1', 'fresh-1'].map((n) => JSON.parse(fs.readFileSync(path.join(two, n, 'budget-1.json'), 'utf8')).usd), [15, 5]);
  assert.match(s.stdout, /Not started: fork-1\./);
  // a session that went on reports its earlier parts again: $2, then $5 for both, then a start without a report that was allowed $4
  const g = tmp(), { costOf } = await import('../compare/late.mjs'), put = (f, o) => fs.writeFileSync(path.join(g, f), JSON.stringify(o));
  put('budget-1.json', { usd: 15 }); put('result-1.json', { total_cost_usd: 2 }); put('budget-2.json', { usd: 13 }); put('result-2.json', { total_cost_usd: 5 }); put('budget-3.json', { usd: 4 });
  assert.strictEqual(costOf(g), 9);
  // a run that hits its own limit is no ended run
  const f = tmp(), three = path.join(f, 'out');
  assert.match(node(['run', three, '--runs', '1', '--yes'], fake(f, { FAKE_STOP: '1' })).stdout, /alone-1: .*STOPPED: the money/);
  const { runs, average } = results(three);
  assert.deepStrictEqual([runs['alone-1'].ended, average.alone.counted], [false, 0]);
});
