// What a run is expected to cost, from the list price and sizes that were measured. It is a plan, not a result.
import { LOGS, logText } from "./job.mjs";

// $ per million tokens: input, output, cache read, cache write for one hour (what `claude -p` used).
export const PRICES = { "claude-opus-5-6": { in: 4, out: 20, read: 0.2, write: 8 }, "claude-sonnet-5-6": { in: 2, out: 10, read: 0.1, write: 4 } };
// The Opus 5.6 prices are the public list, and they give the cost Claude Code reported for a real session to the cent (test CP6).
export const usd = (p, t) => (t.in * p.in + t.out * p.out + t.read * p.read + t.write * p.write) / 1e6;

const START = 24400; // context of the first call of a plain `claude -p` session with these flags, measured on 2.1.358
const CHARS_PER_TOKEN = 2.5; // Opus 5.6, from its model page
// Assumed, not measured: model calls for one log, tokens it writes for one log, what a cut writes and leaves in the context.
const GUESS = { calls: 4, out: 1500, cutOut: 4000, left: 6000 };

export function estimate(side, limit, model = "claude-opus-5-6") {
  const p = PRICES[model];
  if (!p) return null;
  const at = side === "raw" ? limit : limit * 0.85;
  const t = { in: 0, out: 0, read: 0, write: START };
  let ctx = START, cuts = 0;
  for (let n = 1; n <= LOGS; n++) {
    const grow = logText(n).length / CHARS_PER_TOKEN + GUESS.out;
    t.read += ctx * GUESS.calls + (grow - GUESS.out) * (GUESS.calls - 1);
    t.write += grow; t.out += GUESS.out; ctx += grow;
    if (ctx >= at && n < LOGS) { // the cut reads everything once more, writes the summary or the handoff, and the next part starts from it
      cuts++; t.read += ctx; t.out += GUESS.cutOut; ctx = START + GUESS.left; t.write += ctx;
    }
  }
  return { usd: usd(p, t), cuts, tokens: t };
}

export function plan({ jobs, limit, cap, model }) {
  const rows = ["raw", "autosplit"].map((s) => [s, jobs.filter((j) => j.side === s).length, estimate(s, limit, model)]).filter((r) => r[1]);
  if (rows.some((r) => !r[2])) return `${jobs.length} runs on ${model}: no price list for it here, so no estimate.`;
  const sum = rows.reduce((a, [, n, e]) => a + n * e.usd, 0);
  return [...rows.map(([s, n, e]) => `${s}: ${n} runs, about $${e.usd.toFixed(2)} each, about ${e.cuts} cuts`),
    `Together about $${sum.toFixed(0)} at list price; plan for up to $${(sum * 2).toFixed(0)}, because the number of calls and the length of the answers are assumed. A single session stops at $${cap}.`].join("\n");
}
