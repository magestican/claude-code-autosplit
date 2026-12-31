// Draws the picture of the sub-agent comparison from the results.json of `subagents.mjs measure`: every context over the time of the job.
// Usage: node compare/subagents-picture.mjs <dir of the runs> [<where the pictures go, compare/results-subagents by default>]   (needs Chrome or Edge)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shoot } from "./picture.mjs";

const K = (n) => `${Math.round(n / 1000)}K`;

/** One lane for each context, all on one scale: as high as the context is big, as long as it was worked in. */
function chart(r, W, mins, px) {
  const L = 8, R = 8, HEAD = 34, GAP = 16, AXIS = 40;
  const lanes = [[r.agents.length ? "Main session" : "The session", r.main], ...r.agents.map((a, i) => [`Sub-agent ${i + 1}`, a])];
  const x = (m) => +(L + (m / mins) * (W - L - R)).toFixed(1);
  let y = 0;
  const drawn = lanes.map(([name, a], i) => {
    const top = Math.max(...a.context.map((p) => p[1])), h = top * px;
    y += HEAD + h + (i ? GAP : 0);
    const line = a.context.map(([m, t]) => `${x(m)},${(y - t * px).toFixed(1)}`).join(" "), from = x(a.context[0][0]), to = x(a.context.at(-1)[0]);
    return `<text class="name" x="${from}" y="${(y - h - 10).toFixed(1)}">${name}, up to ${K(top)}</text><g class="lane${i ? " sub" : ""}"><polygon points="${from},${y.toFixed(1)} ${line} ${to},${y.toFixed(1)}"/><polyline points="${line}"/></g>`;
  });
  const step = mins > 12 ? 5 : 2, H = Math.ceil(y + AXIS);
  const ticks = Array.from({ length: Math.floor(mins / step) + 1 }, (_, i) => `<path class="tick" d="M${x(i * step)} ${y}v7"/><text x="${x(i * step)}" y="${(y + 30).toFixed(1)}" text-anchor="${i ? "middle" : "start"}">${i * step}${i ? "" : " min"}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path class="base" d="M${L} ${y}H${W - R}"/>${drawn.join("")}${ticks}</svg>`;
}

export function page({ runs, middle }, phone) {
  const shown = ["one", "split"].map((s) => runs[middle[s]]), all = shown.flatMap((r) => [r.main, ...r.agents]);
  const mins = Math.max(...all.map((a) => a.context.at(-1)[0])) * 1.03, px = 340 / Math.max(...all.flatMap((a) => a.context.map((p) => p[1])));
  const panel = (r, title, sub, cls) => `<section class="${cls}"><h2>${title}</h2><p>${sub}</p>
<div class="big"><span><b>$${r.usd.toFixed(2)}</b>cost</span><span><b>${(r.seconds / 60).toFixed(0)} min</b>time</span><span><b>${(r.tokens / 1e6).toFixed(1)}M</b>tokens</span></div>
<h3>Tokens in context over the job</h3>${chart(r, phone ? 704 : 850, mins, px)}</section>`;
  return `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0}html{background:#fff}body{font:500 21px/1.4 "Segoe UI",system-ui,sans-serif;color:#1c2126;padding:28px;width:${phone ? 760 : 1800}px}
main{display:grid;gap:44px;grid-template-columns:${phone ? "1fr" : "1fr 1fr"}}section{min-width:0}h2{font-size:36px;line-height:1.2}p{font-size:23px;color:#59636e;margin:4px 0 20px}h3{font-size:23px;font-weight:600;margin:0 0 12px}
.big{display:flex;gap:48px;margin-bottom:28px;color:#59636e;font-size:23px}.big b{display:block;font-size:46px;line-height:1.15;color:#1c2126}
svg{display:block}svg text{font:500 19px "Segoe UI",system-ui,sans-serif;fill:#59636e}svg .name{fill:#1c2126;font-weight:600}.base,.tick{stroke:#aab2ba;fill:none}.lane polygon{fill:#7a848e;opacity:.22}.lane polyline{fill:none;stroke:#59636e;stroke-width:3;stroke-linejoin:round}
.sub polygon{fill:#b4540a}.sub polyline{stroke:#b4540a}</style>
<main>${panel(shown[0], "One session", `It does all ${shown[0].logs} logs in order.`, "one")}${panel(shown[1], `With ${shown[1].agents.length} sub-agents`, `They share the ${shown[1].logs} logs and work at the same time.`, "split")}</main>`;
}

if (process.argv[1] && path.basename(process.argv[1]) === "subagents-picture.mjs") {
  const dir = process.argv[2] && path.resolve(process.argv[2]);
  if (!dir) { console.error("usage: node compare/subagents-picture.mjs <dir of the runs> [<out>]"); process.exit(2); }
  const out = path.resolve(process.argv[3] || path.join(path.dirname(fileURLToPath(import.meta.url)), "results-subagents"));
  const results = JSON.parse(fs.readFileSync(path.join(dir, "results.json"), "utf8"));
  fs.mkdirSync(out, { recursive: true });
  shoot(page(results, false), 1800, path.join(out, "side-by-side.png"));
  shoot(page(results, true), 760, path.join(out, "side-by-side-phone.png"));
  for (const f of ["results.json", "table.md"]) fs.copyFileSync(path.join(dir, f), path.join(out, f));
  console.log(`pictures, table and numbers in ${out}`);
}
