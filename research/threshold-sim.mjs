// Replays every main session of the last N days and simulates splitting it at context C.
// A split costs: the handover turn (HANDOVER_OUT output tokens), a fresh session that starts
// at START + RELOAD tokens (written to cache at 2x, 1h TTL) and REORIENT extra turns.
// After a split, context = start + (original context - context at the split point), i.e. the
// growth since the split is carried, the history before it is not.
// Weights as audit.mjs: cache read 0.1, cache write 2 (1h), output 5.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const days = Number(process.argv[2] || 30);
const START = 67000, RELOAD = Number(process.env.RELOAD || 30000), REORIENT = Number(process.env.REORIENT || 8), HANDOVER_OUT = 5000;
const since = Date.now() - days * 86400e3;
const root = path.join(os.homedir(), '.claude', 'projects');
const trajectories = [];
for (const d of fs.readdirSync(root)) {
  const dir = path.join(root, d);
  if (!fs.statSync(dir).isDirectory()) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue;
    const p = path.join(dir, f);
    if (fs.statSync(p).mtimeMs < since) continue;
    const seen = new Set(); const ctx = []; const out = [];
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      if (!line.includes('"usage"')) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const m = j.message; if (!m?.usage || j.type !== 'assistant') continue;
      const k = (m.id || '') + (j.requestId || ''); if (seen.has(k)) continue; seen.add(k);
      const u = m.usage;
      ctx.push((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0));
      out.push(u.output_tokens || 0);
    }
    if (ctx.length > 5) trajectories.push({ ctx, out });
  }
}

function costActual(t) {
  let c = 0, prev = 0;
  for (let i = 0; i < t.ctx.length; i++) {
    const x = t.ctx[i];
    const growth = Math.max(0, x - prev); // new tokens written this turn (compaction resets prev)
    c += 0.1 * Math.min(prev, x) + 2 * growth + 5 * t.out[i];
    prev = x;
  }
  return c;
}

function costSplit(t, C) {
  let c = 0, base = 0, offset = 0, prev = 0, splits = 0;
  for (let i = 0; i < t.ctx.length; i++) {
    const orig = t.ctx[i];
    if (orig < base) { base = orig; offset = 0; } // a real compaction happened
    let x = orig - base + offset;
    if (x > C) {
      // hand over: one output-heavy turn at the current size, then a fresh session
      c += 0.1 * x + 5 * HANDOVER_OUT;
      splits++;
      base = orig; offset = START + RELOAD;
      c += 2 * (START + RELOAD) + REORIENT * (0.1 * (START + RELOAD) + 5 * 300);
      x = offset; prev = x;
    }
    const growth = Math.max(0, x - prev);
    c += 0.1 * Math.min(prev, x) + 2 * growth + 5 * t.out[i];
    prev = x;
  }
  return { c, splits };
}

const actual = trajectories.reduce((n, t) => n + costActual(t), 0);
console.log(`${trajectories.length} main sessions, last ${days} days. RELOAD ${RELOAD / 1000}K, REORIENT ${REORIENT} turns. actual = ${(actual / 1e6).toFixed(0)}M weighted`);
for (const C of [100e3, 120e3, 140e3, 160e3, 180e3, 200e3, 250e3, 300e3, 400e3]) {
  let c = 0, s = 0;
  for (const t of trajectories) { const r = costSplit(t, C); c += r.c; s += r.splits; }
  console.log(`split at ${C / 1000}K: ${(c / 1e6).toFixed(0)}M  (${((1 - c / actual) * 100).toFixed(1)}% saved)  ${s} handovers`);
}
