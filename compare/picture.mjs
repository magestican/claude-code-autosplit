// Draws the comparison picture from the results.json of compare/measure.mjs: the 12 rules of the ask, and what was left of them.
// Usage: node compare/picture.mjs <dir of run.mjs> [<where the pictures go, compare/results by default>]   (needs Chrome or Edge; CHROME=<path>)
// remembered.png (wide) and remembered-phone.png show the middle run of each side; table.md beside them has every run.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { POINTS } from "./measure.mjs";

const SIDES = [["raw", "Plain Claude", "one session; a cut is a compaction"], ["autosplit", "Claude with autosplit", "a cut is a handoff to a fresh session"]];
const dot = (inside) => `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="9.5"/>${inside}</svg>`;
const MARK = { whole: [dot('<circle cx="12" cy="12" r="9.5" fill="currentColor"/>'), "word for word"], reworded: [dot('<path d="M12 2.5a9.5 9.5 0 0 0 0 19z" fill="currentColor"/>'), "in other words"], gone: [dot(""), "gone"] };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export function page({ rules, runs, typical }, phone) {
  const panel = ([side, title, sub]) => {
    const r = runs[typical[side]];
    if (!r) return "";
    const cell = (p, id) => { const x = r.parts[p]; if (!x) return '<td class="none">–</td>'; const k = x.rules[id]; return `<td class="${k.known}">${MARK[k.known][0]}${k.broken ? '<b class="broke">✕</b>' : ""}</td>`; };
    const foot = (label, f) => `<tr class="sum"><th>${label}</th>${POINTS.map((p) => `<td>${r.parts[p] ? f(r.parts[p]) : "–"}</td>`).join("")}</tr>`;
    return `<section class="${side}"><h2>${title}</h2><p>${sub}</p><table><thead><tr><th></th>${POINTS.map((p) => `<th>${p ? `after<br>${p} cut${p > 1 ? "s" : ""}` : "start"}</th>`).join("")}</tr></thead><tbody>
${rules.map((q) => `<tr><th>${esc(q.text)}</th>${POINTS.map((p) => cell(p, q.id)).join("")}</tr>`).join("\n")}
${foot("Rules still known", (x) => `${x.known}/${rules.length}`)}${foot("Rules obeyed", (x) => (x.of ? `${x.obeyed}/${x.of}` : "–"))}</tbody></table></section>`;
  };
  return `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0}html{background:#fff}body{font:500 19px/1.3 "Segoe UI",system-ui,sans-serif;color:#1c2126;padding:28px;width:${phone ? 760 : 1800}px}
main{display:grid;gap:40px;grid-template-columns:${phone ? "1fr" : "1fr 1fr"}}h2{font-size:32px}p{font-size:21px;color:#59636e;margin:2px 0 14px}table{border-collapse:collapse;width:100%}
th{text-align:left;font-weight:500;padding:9px 12px 9px 0}thead th{color:#59636e;text-align:center;padding:6px 0;line-height:1.15;vertical-align:bottom;white-space:nowrap}td{text-align:center;width:88px;font-size:28px;line-height:1;white-space:nowrap}tr{border-bottom:1px solid #d9dee3}
.whole{color:#0b5cad}.reworded{color:#8a5a00}.gone,.none{color:#7a848e}td.gone{background:#f3e9e7}svg{vertical-align:middle}.broke{color:#b3261e;font-size:24px;margin-left:5px;vertical-align:middle}.sum th,.sum td{font-weight:700;font-size:23px;padding-top:12px;padding-bottom:12px}
.autosplit h2{color:#0b5cad}footer{margin-top:22px;font-size:21px;display:flex;flex-wrap:wrap;gap:8px 30px}footer b{font-size:24px;margin-left:0}</style>
<main>${SIDES.map(panel).join("")}</main><footer>${Object.entries(MARK).map(([k, [m, t]]) => `<span><b class="${k}">${m}</b> ${t}</span>`).join("")}<span><b class="broke">✕</b> broken in the work that followed</span></footer>`;
}

function browser() {
  const w = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const all = [process.env.CHROME, ...w.flatMap((d) => [path.join(d, "Google/Chrome/Application/chrome.exe"), path.join(d, "Microsoft/Edge/Application/msedge.exe")]),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return all.find((f) => f && fs.existsSync(f));
}
/** A picture as high as the page: the page is measured first, because Chrome cuts at the window. */
function shoot(html, width, file) {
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
  shoot(page(results, false), 1800, path.join(out, "remembered.png"));
  shoot(page(results, true), 760, path.join(out, "remembered-phone.png"));
  for (const f of ["results.json", "table.md"]) fs.copyFileSync(path.join(dir, f), path.join(out, f));
  fs.cpSync(path.join(dir, "asks"), path.join(out, "asks"), { recursive: true });
  console.log(`pictures, table, numbers and the asks in ${out}`);
}
