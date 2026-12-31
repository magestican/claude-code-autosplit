// Draws the comparison picture from the results.json of compare/measure.mjs: the context over the job, and the last note each side made.
// Usage: node compare/picture.mjs <dir of run.mjs> [<where the pictures go, compare/results by default>]   (needs Chrome or Edge; CHROME=<path>)
// side-by-side.png (wide) and side-by-side-phone.png show the middle run of each side; table.md beside them has every run.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LOGS } from "./job.mjs";
import { keptOf } from "./measure.mjs";

const SIDES = [["raw", "Plain Claude", "compaction", "One session, which Claude Code compacts by itself."], ["autosplit", "Claude with autosplit", "handoff", "A fresh session each time, with the ask handed on."]];
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** The context over the job, on the same scale for both sides: it grows, it is cut, it grows again. */
function chart(r, W, mins, top) {
  const H = 320, L = 62, R = 8, T = 34, B = 40, x = (m) => +(L + (m / mins) * (W - L - R)).toFixed(1), y = (t) => +(T + (1 - t / top) * (H - T - B)).toFixed(1);
  const parts = Object.values(Object.groupBy(r.context, (p) => p[2]));
  const line = (p) => p.map(([m, t]) => `${x(m)},${y(t)}`).join(" ");
  const ticks = [0, 50000, 100000].filter((t) => t <= top), end = r.context.at(-1)[0];
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${ticks.map((t) => `<path class="grid" d="M${L} ${y(t)}H${W - R}"/><text x="${L - 10}" y="${y(t) + 6}" text-anchor="end">${t ? `${t / 1000}K` : 0}</text>`).join("")}
${Array.from({ length: Math.floor(mins / 20) + 1 }, (_, i) => `<text x="${x(i * 20)}" y="${H - 10}" text-anchor="${i ? "middle" : "start"}">${i * 20}${i ? "" : " min"}</text>`).join("")}
${parts.map((p) => `<g class="part"><polygon points="${x(p[0][0])},${y(0)} ${line(p)} ${x(p.at(-1)[0])},${y(0)}"/><polyline points="${line(p)}"/></g>`).join("")}<path class="end" d="M${x(end)} ${y(0)}V${T - 20}"/><text class="done" x="${x(end) - 6}" y="${T - 6}" text-anchor="end">done at ${Math.round(end)} min</text></svg>`;
}

export function page({ runs, typical }, phone) {
  const shown = SIDES.map(([side]) => runs[typical[side]]).filter(Boolean);
  const mins = Math.max(...shown.map((r) => r.context.at(-1)[0])) * 1.02, top = Math.max(100000, ...shown.flatMap((r) => r.context.map((p) => p[1]))) * 1.04;
  const panel = ([side, title, cut, sub]) => {
    const r = runs[typical[side]];
    if (!r) return "";
    const k = keptOf(r), many = `${r.cuts} ${cut}${r.cuts === 1 ? "" : "s"}`;
    return `<section class="${side}"><h2>${title}</h2><p>${sub}</p>
<h3>Tokens in context over the job: ${many}</h3>${chart(r, phone ? 704 : 850, mins, top)}
<h3>The last note, after ${many}</h3><pre>${esc(r.lastNote.text.trim())}</pre>
<div class="kept"><span><b>${r.notes} of ${LOGS}</b> notes made</span><span><b>${k.obeyed} of ${k.of}</b> rules kept in every note</span></div></section>`;
  };
  return `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0}html{background:#fff}body{font:500 21px/1.4 "Segoe UI",system-ui,sans-serif;color:#1c2126;padding:28px;width:${phone ? 760 : 1800}px}
main{display:grid;gap:44px;grid-template-columns:${phone ? "1fr" : "1fr 1fr"}}section{display:grid;grid-template-rows:subgrid;grid-row:span 7;gap:0;min-width:0}h2{font-size:36px;line-height:1.2}p{font-size:23px;color:#59636e;margin:4px 0 20px}h3{font-size:23px;font-weight:600;margin:0 0 10px}
svg{display:block;margin-bottom:24px}svg text{font:500 19px "Segoe UI",system-ui,sans-serif;fill:#59636e}.grid{stroke:#d9dee3}.end{stroke:#1c2126;stroke-width:2}svg .done{fill:#1c2126;font-weight:600}.part polygon{fill:#7a848e;opacity:.2}.part polyline{fill:none;stroke:#59636e;stroke-width:3;stroke-linejoin:round}
.autosplit .part polygon{fill:#0b5cad}.autosplit .part polyline{stroke:#0b5cad}.autosplit h2{color:#0b5cad}
pre{font:500 ${phone ? 23 : 21}px/1.45 "Segoe UI",system-ui,sans-serif;white-space:pre-wrap;background:#f6f7f8;border:1px solid #d9dee3;border-radius:10px;padding:20px 24px}
.kept{display:flex;flex-wrap:wrap;gap:6px 36px;font-size:23px;margin-top:20px}.kept b{font-size:30px}</style>
<main>${SIDES.map(panel).join("")}</main>`;
}

function browser() {
  const w = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const all = [process.env.CHROME, ...w.flatMap((d) => [path.join(d, "Google/Chrome/Application/chrome.exe"), path.join(d, "Microsoft/Edge/Application/msedge.exe")]),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return all.find((f) => f && fs.existsSync(f));
}
/** A picture as high as the page: the page is measured first, because Chrome cuts at the window. */
export function shoot(html, width, file) {
  const exe = browser();
  if (!exe) throw new Error("no Chrome or Edge found: set CHROME to its path");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "compare-pic-"));
  const f = path.join(tmp, "page.html");
  const run = (...a) => spawnSync(exe, ["--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run", `--user-data-dir=${path.join(tmp, "profile")}`, ...a, pathToFileURL(f).href], { encoding: "utf8", timeout: 90000, windowsHide: true });
  try {
    fs.writeFileSync(f, `${html}<script>document.title=document.body.getBoundingClientRect().height</script>`);
    const h = Math.ceil(Number((/<title>([\d.]+)/.exec(run(`--window-size=${width},900`, "--dump-dom").stdout) || [])[1]));
    if (!h) throw new Error("the page could not be measured");
    run(`--window-size=${width},${h}`, `--screenshot=${file}`);
    if (!fs.existsSync(file)) throw new Error(`no picture at ${file}`);
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} }
}

if (process.argv[1] && path.basename(process.argv[1]) === "picture.mjs") {
  const dir = process.argv[2] && path.resolve(process.argv[2]);
  if (!dir) { console.error("usage: node compare/picture.mjs <dir of run.mjs> [<out>]"); process.exit(2); }
  const out = path.resolve(process.argv[3] || path.join(path.dirname(fileURLToPath(import.meta.url)), "results"));
  const results = JSON.parse(fs.readFileSync(path.join(dir, "results.json"), "utf8"));
  fs.mkdirSync(out, { recursive: true });
  shoot(page(results, false), 1800, path.join(out, "side-by-side.png"));
  shoot(page(results, true), 760, path.join(out, "side-by-side-phone.png"));
  for (const f of ["results.json", "table.md"]) fs.copyFileSync(path.join(dir, f), path.join(out, f));
  fs.cpSync(path.join(dir, "asks"), path.join(out, "asks"), { recursive: true });
  console.log(`pictures, table, numbers and the asks in ${out}`);
}
