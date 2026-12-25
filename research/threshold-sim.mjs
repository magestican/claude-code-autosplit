// Replays every main session of the last N days and simulates splitting it at context C.
// A split costs: the handover turn (HANDOVER_OUT output tokens), a fresh session that starts
// at START + RELOAD tokens (written to cache at 2x, 1h TTL) and REORIENT extra turns.
// After a split, context = start + (original context - context at the split point), i.e. the
// growth since the split is carried, the history before it is not.
// Weights, in units of one input token: cache write 2 (1h), output 5, and a cache read that differs per model
// (prices of 2026-12-25): 0.1 Haiku 5.5, 0.05 Opus 5.6/5.5 and Sonnet 5.6/5.5, 0.025 Fable 5.2.
// Haiku 5.5 also costs 5 times as much for a prompt over 100K tokens.
//
// node research/threshold-sim.mjs [days] [--save sizes.json] [--load sizes.json] [--model <beginning of a model id>]
//                                    [--until YYYY-MM-DD] [--start <K>] [--endless]
// --until: the N days before that date. Sessions a splitter already cut cannot show what a larger size would do, so
// measure on sessions from before you installed one, or use --endless.
// --endless: one job per model that never ends, built from the growth and output of that model's own turns (from turn 20
// on), restarted at the size its sessions really start with. It has no session ends in it, so earlier cuts do not bend it.
// --save keeps the sizes only (no text), so a second question does not read the transcripts again.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv.splice(i, 2)[1]; };
const save = opt('--save'), load = opt('--load'), model = opt('--model'), until = opt('--until');
const START = Number(opt('--start') || 67) * 1000, ENDLESS = argv.includes('--endless') && !!argv.splice(argv.indexOf('--endless'), 1), HANDOVER_OUT = 5000, WRITE = 2, OUTPUT = 5;
const days = Number(argv[0] || 30);
const SIZES = [100, 120, 140, 160, 180, 200, 240, 300, 350, 400, 500, 600, 700].map((k) => k * 1000);
const RESTARTS = [{ name: 'normal', reload: 30000, reorient: 8 }, { name: 'pessimistic', reload: 60000, reorient: 20 }];
const PRICES = [
  { name: 'read 0.1 (one price at any size)', read: 0.1 },
  { name: 'read 0.05 (Opus 5.6, Opus 5.5, Sonnet 5.6)', read: 0.05 },
  { name: 'read 0.025 (Fable 5.2)', read: 0.025 },
  { name: 'read 0.1, five times the price over 100K (Haiku 5.5)', read: 0.1, stepAt: 100000, step: 5 },
];

function readTranscripts() {
  const end = until ? Date.parse(until) : Date.now(), since = end - days * 86400e3;
  const root = path.join(os.homedir(), '.claude', 'projects');
  const found = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const p = path.join(dir, f);
      const at = fs.statSync(p).mtimeMs;
      if (at < since || at > end) continue;
      const seen = new Set(); const ctx = []; const out = []; const models = {};
      for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
        if (!line.includes('"usage"')) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        const m = j.message; if (!m?.usage || j.type !== 'assistant') continue;
        const k = (m.id || '') + (j.requestId || ''); if (seen.has(k)) continue; seen.add(k);
        const u = m.usage;
        ctx.push((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0));
        out.push(u.output_tokens || 0);
        models[m.model] = (models[m.model] || 0) + 1;
      }
      if (ctx.length > 5) found.push({ ctx, out, model: Object.keys(models).sort((a, b) => models[b] - models[a])[0] });
    }
  }
  return found;
}

// One turn: the part already in the cache, the new part, the output. Parts are kept apart for the cost split.
function turn(sum, price, x, prev, out) {
  const k = price.step && x > price.stepAt ? price.step : 1;
  sum.read += k * price.read * Math.min(prev, x);
  sum.write += k * WRITE * Math.max(0, x - prev);
  sum.out += k * OUTPUT * out;
}

function costActual(t, price, sum) {
  let prev = 0; // new tokens written this turn = growth (a compaction resets prev)
  for (let i = 0; i < t.ctx.length; i++) { turn(sum, price, t.ctx[i], prev, t.out[i]); prev = t.ctx[i]; }
}

function costSplit(t, C, price, restart, sum) {
  const fresh = START + restart.reload;
  let base = 0, offset = 0, prev = 0, splits = 0;
  for (let i = 0; i < t.ctx.length; i++) {
    const orig = t.ctx[i];
    if (orig < base) { base = orig; offset = 0; } // a real compaction happened
    let x = orig - base + offset;
    if (x > C) {
      // hand over: one output-heavy turn at the current size, then a fresh session
      turn(sum, price, x, x, HANDOVER_OUT);
      splits++;
      base = orig; offset = fresh;
      turn(sum, price, fresh, 0, 0);
      for (let n = 0; n < restart.reorient; n++) turn(sum, price, fresh, fresh, 300);
      x = offset; prev = x;
    }
    turn(sum, price, x, prev, t.out[i]);
    prev = x;
  }
  return splits;
}

const total = (s) => s.read + s.write + s.out;
const zero = () => ({ read: 0, write: 0, out: 0 });
const all = load ? JSON.parse(fs.readFileSync(load, 'utf8')) : readTranscripts();
if (save) fs.writeFileSync(save, JSON.stringify(all));
const sessions = model ? all.filter((t) => String(t.model).startsWith(model)) : all;
if (!sessions.length) { console.log('no sessions with more than 5 turns in that period'); process.exit(1); }
const turns = sessions.reduce((n, t) => n + t.ctx.length, 0);
const mean = sessions.reduce((n, t) => n + t.ctx.reduce((a, b) => a + b, 0), 0) / turns;
const byModel = {};
for (const t of all) byModel[t.model] = (byModel[t.model] || 0) + 1;
console.log(`${sessions.length} main sessions${model ? ` on ${model}` : ''}, ${turns} turns, ${days} days${until ? ` before ${until}` : ''}, ${(mean / 1000).toFixed(0)}K of context in an average turn`);
console.log(`by model: ${Object.entries(byModel).map(([k, n]) => `${k} ${n}`).join(', ')}`);

const median = (v) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)];
const priceOf = (m) => PRICES[/haiku-5-5/.test(m) ? 3 : /fable-5-[12]/.test(m) ? 2 : /(opus|sonnet)-5-[56]/.test(m) ? 1 : 0];
function endless(name, turnsOf, price) {
  const long = sessions.filter((t) => t.model === turnsOf && t.ctx.length >= 30);
  const work = long.flatMap((t) => t.ctx.map((x, i) => ({ d: x - t.ctx[i - 1], out: t.out[i] })).slice(20)).filter((w) => w.d >= 0);
  if (work.length < 1000) return console.log(`\n${name}: only ${work.length} turns on record, too few`);
  const start = median(long.map((t) => t.ctx[0]));
  console.log(`\n${name}, ${price.name}: ${work.length} turns of ${long.length} sessions, start ${(start / 1000).toFixed(0)}K, growth ${(work.reduce((n, w) => n + w.d, 0) / work.length / 1000).toFixed(1)}K a turn`);
  const rows = SIZES.concat([260000, 280000, 320000, 450000, 800000]).sort((a, b) => a - b).map((C) => RESTARTS.map((restart) => {
    const fresh = start + restart.reload;
    if (fresh + 20000 > C) return null;
    const sum = zero(); let x = 0, n = 0;
    for (const w of work) {
      if (!x || x + w.d > C) {
        if (x) { turn(sum, price, x, x, HANDOVER_OUT); n++; }
        turn(sum, price, fresh, 0, 0);
        for (let i = 0; i < restart.reorient; i++) turn(sum, price, fresh, fresh, 300);
        x = fresh;
      }
      turn(sum, price, x + w.d, x, w.out); x += w.d;
    }
    return { C, cost: total(sum) / work.length, turns: work.length / Math.max(1, n) };
  }));
  const best = RESTARTS.map((_, i) => Math.min(...rows.map((r) => (r[i] ? r[i].cost : Infinity))));
  console.log('split at   ' + RESTARTS.map((r) => `${r.name} restart: above the cheapest`.padEnd(42)).join(''));
  for (const r of rows) if (r[0]) console.log(`${String(r[0].C / 1000).padStart(5)}K     ` + r.map((c, i) => (c ? `+${((c.cost / best[i] - 1) * 100).toFixed(1)} %, ${c.turns.toFixed(0)} turns of work each` : '-').padEnd(42)).join(''));
}
if (ENDLESS) {
  for (const m of Object.keys(byModel).filter((m) => m.startsWith(model || '') && byModel[m] > 20)) endless(m, m, priceOf(m));
  // no sessions of their own on record: the work of the model with most turns, at their price
  const most = Object.keys(byModel).sort((a, b) => byModel[b] - byModel[a])[0];
  if (!model) endless(`Haiku 5.5 doing the work of ${most}`, most, PRICES[3]);
}

for (const price of ENDLESS ? [] : PRICES) {
  const now = zero();
  for (const t of sessions) costActual(t, price, now);
  const pc = (v) => ((v / total(now)) * 100).toFixed(0);
  console.log(`\n${price.name}: as it was = ${(total(now) / 1e6).toFixed(0)}M weighted; cache reads ${pc(now.read)} %, cache writes ${pc(now.write)} %, output ${pc(now.out)} %`);
  console.log('split at   ' + RESTARTS.map((r) => `${r.name} restart (${r.reload / 1000}K, ${r.reorient} turns)`.padEnd(42)).join(''));
  for (const C of SIZES) {
    const cells = RESTARTS.map((restart) => {
      const sum = zero(); let n = 0;
      for (const t of sessions) n += costSplit(t, C, price, restart, sum);
      return `${((1 - total(sum) / total(now)) * 100).toFixed(1)} % saved, ${n} handovers`.padEnd(42);
    });
    console.log(`${String(C / 1000).padStart(5)}K     ${cells.join('')}`);
  }
}
