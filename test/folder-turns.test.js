// FT: one folder is taken in turns (2026-12-08). A chain queued into a folder where a wrapper ran another chain waited 43-99 min, then started in the
// 1-2 s between two of that chain's runs, beside its next run: two sessions in one checkout, three times. Its own AUTOSPLIT_HOME: these tests write state and handoff files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-ft-')));
for (const d of ['state', 'handoffs', 'chains', 'runs', 'logs']) fs.mkdirSync(path.join(home, d));
fs.writeFileSync(path.join(home, 'config.json'), '{}');
process.env.AUTOSPLIT_HOME = home;
process.env.AUTOSPLIT_NO_WINDOW = '1';
const { folderHold } = require('../conductor');
const L = require('../lib');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const cfg = { strandedMinutes: 125 };

test('FT1 one folder is taken in turns: the chain that waited longest goes first, a waiting or app chain holds nothing', () => {
  const now = Date.now();
  const q = (id, endedAt, extra = {}) => ({ id, cwd: home, configDir: null, status: 'queued', createdAt: 1, runs: endedAt ? [{ n: 1, sid: 'none-' + id, startedAt: endedAt - 1000, endedAt }] : [], ...extra });
  const a = q('a', now - 60e3), b = q('b', now - 5e3), fresh = q('n', 0, { createdAt: now - 30e3 });
  // b's run just ended and its wrapper is about to start the next one: a waited longer, so b waits for a.
  assert.match(folderHold(b, [a, b], cfg, now), /waits its turn in this folder: chain a has waited longer/);
  assert.strictEqual(folderHold(a, [a, b], cfg, now), null, 'the longest waiter starts');
  // A newly queued chain (no runs) waited since it was queued: before b, after a.
  assert.match(folderHold(fresh, [a, b, fresh], cfg, now), /chain a has waited longer/);
  assert.match(folderHold(b, [b, fresh], cfg, now), /chain n has waited longer/);
  // Chains that are not ready to start do not take a turn.
  assert.strictEqual(folderHold(b, [b, q('w', now - 9e5, { waitFor: { job: 'job' } })], cfg, now), null, 'waits for a queued job');
  assert.strictEqual(folderHold(b, [b, q('t', now - 9e5, { notBefore: now + 60e3 })], cfg, now), null, 'waits for a time');
  assert.strictEqual(folderHold(b, [b, q('app', now - 9e5, { host: { bridge: 'x' } })], cfg, now), null, 'app chain: not ours');
  assert.strictEqual(folderHold(b, [b, q('d', now - 9e5, { status: 'done' })], cfg, now), null, 'finished');
  assert.strictEqual(folderHold(b, [b, { ...a, cwd: path.join(home, 'other') }], cfg, now), null, 'another folder');
  // A terminal already opening for a chain holds the folder like a running one.
  assert.match(folderHold(a, [a, q('p', now, { host: { wrap: 'w', pending: now } })], cfg, now), /waits for chain p in this folder/);
});

test('FT2 a session that handed off and stays open only for a wait does not hold its folder; one typed into after it does', () => {
  const now = Date.now();
  const sid = 'ft2sess';
  const t = path.join(home, sid + '.jsonl');
  fs.writeFileSync(t, JSON.stringify({ type: 'assistant', timestamp: new Date(now - 60e3).toISOString() }) + '\n');
  fs.writeFileSync(L.handoffPath(sid), JSON.stringify({ status: 'continue', goal: 'Make the folder wait visible', cwd: home, summary: 's', next: [{ title: 'x', prompt: 'Read the BACKLOG and carry on with the next item.', done_when: 'd' }] }));
  L.saveState(sid, { transcript: t, prompts: [now - 300e3], handedOffAt: now - 120e3 });
  const held = { id: 'h', cwd: home, status: 'running', runs: [{ n: 1, sid, startedAt: now - 300e3 }] };
  const me = { id: 'n', cwd: home, configDir: null, status: 'queued', createdAt: now, runs: [] };
  assert.strictEqual(folderHold(me, [held, me], cfg, now), null);
  L.saveState(sid, { transcript: t, prompts: [now - 300e3, now - 30e3], handedOffAt: now - 120e3 });
  assert.match(folderHold(me, [held, me], cfg, now), /waits for chain h in this folder/, 'the owner typed after the handoff');
});
