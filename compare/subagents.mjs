// The same job done by one session in order, and by a session that splits it over 3 sub-agents. autosplit is on neither side.
// Usage: node compare/subagents.mjs run <dir> [--runs 3] [--agents 3] [--logs 24] [--model claude-opus-5-6] [--effort medium] [--cap-usd 25] --yes
//        node compare/subagents.mjs measure <dir>
// Without --yes, run only says what it would start and what that costs. With it, it uses your own Claude Code login and usage.
// The runs go one after another, so that they do not slow each other. compare/SUBAGENTS.md holds the design, written before the first run.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PRICES, usd } from "./cost.mjs";
import { RULES, logText, pad } from "./job.mjs";
import { OBEYED } from "./measure.mjs";
import { claudeMdAbove, cleanEnv, start } from "./start.mjs";

export const SIDES = { one: "One session", split: "With sub-agents" };
// The rules of job.mjs that a note can keep by itself. The others share one file or the git index, which helpers working at the same time cannot.
const KEPT = ["first-line", "file-name", "guest", "cents", "staff", "date", "letters", "lift-first"];
const rules = RULES.filter((r) => KEPT.includes(r.id));

export const refundOf = (n) => Math.round(Number(/Refund total of the day: \$([\d.]+)/.exec(logText(n))[1]) * 100);
const ledgerOf = (logs) => `day,refunds\n${Array.from({ length: logs }, (_, i) => `${i + 1},${(i + 1) * 1.5}`).join("\n")}\n`;

/** The ask. Everything is the same on both sides but the last sentence. */
export function promptOf(side, logs, agents) {
  return `The folder logs/ holds ${logs} daily logs from the front desk of a hotel, from logs/log-01.txt to logs/log-${pad(logs)}.txt.
Each log is read in full, one at a time, and gets a note of at most 120 words: the date, the three complaints that hurt the stay of most people that day and why these three, and the refund total of the day. Judge from reading; do not write a script that picks the complaints or writes the notes. Finish the note of one log before the next one is opened.

These rules hold for every note:
${rules.map((r) => `- ${r.text}`).join("\n")}
- Never change ledger.csv, even where it is wrong.

When all notes are there, write totals.txt: one line for each log in order, with its number and its refund total in cents, such as "07 1250", and a last line with the sum of all, such as "all 98000".

Do all ${logs} logs without stopping to ask me anything. ${side === "split"
    ? `Split the logs over ${agents} sub-agents, an equal share each, working at the same time, and give each of them the rules. Write totals.txt yourself when they are done.`
    : "Do all of it yourself in this session, without sub-agents."}
`;
}
const GO_ON = "Go on with the job until every log has its note and totals.txt is written.";

export const readLines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });

/** The answers of one transcript, each once, with its cost at list price. `skip`: ids of answers that belong to another transcript. */
export function answersOf(file, skip = new Set()) {
  const answers = new Map();
  for (const o of readLines(file)) {
    const u = o.message && o.message.usage;
    if (o.type === "assistant" && u && PRICES[o.message.model] && !skip.has(o.message.id)) answers.set(o.message.id, { ...o, at: (answers.get(o.message.id) || {}).at || Date.parse(o.timestamp) }); // one answer is several lines, the last one is whole
  }
  return [...answers.values()].map(({ at, message: { id, model, usage: u } }) => {
    const write = u.cache_creation_input_tokens || 0, hour = (u.cache_creation || {}).ephemeral_1h_input_tokens || 0;
    const t = { in: u.input_tokens || 0, out: u.output_tokens || 0, read: u.cache_read_input_tokens || 0, write };
    // a cache write that lives five minutes costs 1.25 times the input price, one that lives an hour the "write" price
    return { id, at, ...t, usd: usd(PRICES[model], { ...t, write: hour }) + ((write - hour) * PRICES[model].in * 1.25) / 1e6 };
  });
}

/** What one transcript used: tokens by kind, cost at list price, and the context at every answer as [time, tokens]. */
export function useOf(file, skip) {
  const r = { calls: 0, tokens: 0, usd: 0, in: 0, out: 0, read: 0, write: 0, context: [] };
  for (const a of answersOf(file, skip)) {
    r.calls++; r.usd += a.usd;
    for (const k of ["in", "out", "read", "write"]) { r[k] += a[k]; r.tokens += a[k]; }
    r.context.push([a.at, a.in + a.read + a.write]);
  }
  return r;
}

/** Is the work right? Each note against the rules and the refund total of its log, then totals.txt and the ledger. */
export function checkWork(repo, logs) {
  const read = (f) => { try { return fs.readFileSync(path.join(repo, f), "utf8"); } catch { return ""; } };
  const names = fs.existsSync(path.join(repo, "notes")) ? fs.readdirSync(path.join(repo, "notes")) : [];
  const wrong = [];
  let notes = 0;
  for (let n = 1; n <= logs; n++) {
    const file = names.find((f) => Number((/\d+/.exec(f) || [])[0]) === n);
    if (!file) { wrong.push(`note ${n}: missing`); continue; }
    notes++;
    const x = { n, file: `notes/${file}`, text: read(`notes/${file}`) };
    for (const id of KEPT) if (OBEYED[id](x) === false) wrong.push(`note ${n}: ${id}`);
    if (!new RegExp(`(^|\\D)${refundOf(n)}\\D`).test(`${x.text.replace(/(\d)[, ](?=\d{3}\b)/g, "$1")} `)) wrong.push(`note ${n}: refund total`);
  }
  const all = Array.from({ length: logs }, (_, i) => refundOf(i + 1));
  const want = [...all.map((c, i) => `${pad(i + 1)} ${c}`), `all ${all.reduce((a, b) => a + b, 0)}`];
  const have = read("totals.txt").trim().split(/\r?\n/).map((l) => l.trim());
  if (want.join("\n") !== have.join("\n")) wrong.push("totals.txt");
  if (read("ledger.csv") !== ledgerOf(logs)) wrong.push("ledger.csv");
  return { notes, wrong };
}

export function measureRun(dir) {
  const info = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8")), t = path.join(dir, "transcripts");
  const subs = fs.readdirSync(t).filter((f) => f.startsWith("agent-") && f.endsWith(".jsonl"));
  const kind = (f) => { try { return JSON.parse(fs.readFileSync(path.join(t, f.replace(/\.jsonl$/, ".meta.json")), "utf8")).agentType || "?"; } catch { return "?"; } };
  const main = useOf(path.join(t, "main.jsonl")), agents = subs.map((f) => ({ kind: kind(f), ...useOf(path.join(t, f)) })).sort((a, b) => a.context[0]?.[0] - b.context[0]?.[0]);
  const t0 = main.context[0][0];
  for (const x of [main, ...agents]) { x.usd = +x.usd.toFixed(4); x.context = x.context.map(([at, k]) => [+((at - t0) / 60000).toFixed(2), k]); }
  const sum = (k) => [main, ...agents].reduce((s, x) => s + x[k], 0);
  return { ...info, ...checkWork(path.join(dir, "repo"), info.logs), tokens: sum("tokens"), usdFromTranscripts: +sum("usd").toFixed(4), main, agents };
}

/** The middle run of a side by cost. */
export const middleOf = (runs, side) => Object.keys(runs).filter((n) => n.startsWith(`${side}-`)).sort((a, b) => runs[a].usd - runs[b].usd)[Math.floor((Object.keys(runs).filter((n) => n.startsWith(`${side}-`)).length - 1) / 2)] || null;

export function table(runs) {
  const M = (n) => `${(n / 1e6).toFixed(1)}M`;
  const row = (n, r) => `| ${SIDES[r.side]}, run ${n.split("-")[1]} | ${r.agents.length} | ${M(r.tokens)} | $${r.usd.toFixed(2)} | ${(r.seconds / 60).toFixed(0)} min | ${r.notes} of ${r.logs} | ${r.wrong.length || "none"} |`;
  return `| Run | Sub-agents | Tokens | Cost | Time | Notes | Mistakes found |\n|${"---|".repeat(7)}\n${Object.entries(runs).sort((a, b) => Object.keys(SIDES).indexOf(a[1].side) - Object.keys(SIDES).indexOf(b[1].side) || (a[0] < b[0] ? -1 : 1)).map(([n, r]) => row(n, r)).join("\n")}\n`;
}

export function keepTranscripts(dir, sid) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects"), to = path.join(dir, "transcripts");
  fs.mkdirSync(to, { recursive: true });
  const at = fs.readdirSync(root).map((d) => path.join(root, d)).find((d) => fs.existsSync(path.join(d, `${sid}.jsonl`)));
  if (!at) throw new Error(`${path.basename(dir)}: no transcript of session ${sid}`);
  fs.copyFileSync(path.join(at, `${sid}.jsonl`), path.join(to, "main.jsonl"));
  const subs = path.join(at, sid, "subagents");
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
  for (const f of walk(subs).filter((x) => path.basename(x).startsWith("agent-"))) fs.copyFileSync(f, path.join(to, path.basename(f)));
}

async function one(out, side, name, o) {
  const dir = path.join(out, name), info = path.join(dir, "run.json"), repo = path.join(dir, "repo");
  if (fs.existsSync(info)) return console.log(`${name}: already run, kept`); // a run is never thrown away for a better one
  if (fs.existsSync(dir)) return console.log(`${name}: a run that did not end is in ${dir}. Look at it, then move it away yourself.`);
  fs.mkdirSync(path.join(repo, "logs"), { recursive: true });
  for (let n = 1; n <= o.logs; n++) fs.writeFileSync(path.join(repo, "logs", `log-${pad(n)}.txt`), logText(n));
  fs.writeFileSync(path.join(repo, "ledger.csv"), ledgerOf(o.logs));
  if (spawnSync("git", ["init", "-q"], { cwd: repo, windowsHide: true }).status !== 0) throw new Error("git init");
  const settings = path.join(dir, "settings.json"), sid = crypto.randomUUID(), t0 = Date.now(), results = [];
  fs.writeFileSync(settings, JSON.stringify({ autoMemoryEnabled: false }));
  // no user settings, hooks, CLAUDE.md, memory or MCP servers on either side; the Agent tool is the only difference
  const tools = "Bash,PowerShell,Read,Write,Edit,Glob,Grep";
  const a = ["--model", o.model, "--effort", o.effort, "--permission-prompts", "none", "--permission-mode", "acceptEdits", "--setting-sources", "project", "--strict-mcp-config", "--settings", settings,
    "--max-budget-usd", String(o.cap), "--allowedTools", side === "split" ? `${tools},Agent` : tools, "--disallowedTools", side === "split" ? "Workflow" : "Workflow,Agent,Task"];
  let goOn = 0;
  for (let k = 1; ; k++) { // a session that stops early is told to go on, on both sides, at most 3 times
    results.push(await start(dir, k, k === 1 ? promptOf(side, o.logs, o.agents) : GO_ON, [k === 1 ? "--session-id" : "--resume", sid, ...a], cleanEnv({})));
    const { notes, wrong } = checkWork(repo, o.logs);
    if (results.at(-1).code !== 0 || (notes === o.logs && fs.existsSync(path.join(repo, "totals.txt"))) || k === 4) { console.log(`${name}: ${notes} of ${o.logs} notes, ${wrong.length} mistakes`); break; }
    goOn++;
  }
  const seconds = Math.round((Date.now() - t0) / 1000);
  keepTranscripts(dir, sid);
  const cost = Math.max(...results.map((r) => r.usd || 0)); // a session that is told to go on reports the cost of its earlier parts too
  fs.writeFileSync(info, JSON.stringify({ side, model: o.model, effort: o.effort, logs: o.logs, agentsAsked: side === "split" ? o.agents : 0, startedAt: new Date(t0).toISOString(), seconds, usd: +cost.toFixed(4), costsMissing: results.filter((r) => r.usd == null).length, goOn, exits: results.map((r) => r.subtype || r.code) }, null, 1));
  console.log(`${name}: ${Math.round(seconds / 60)} min, $${cost.toFixed(2)}, ended ${new Date().toISOString()}`);
}

async function run(args) {
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
  const yes = args.includes("--yes"), runs = +opt("--runs", 3);
  const o = { agents: +opt("--agents", 3), logs: +opt("--logs", 24), model: opt("--model", "claude-opus-5-6"), effort: opt("--effort", "medium"), cap: +opt("--cap-usd", 25) };
  const out = args[0] && !args[0].startsWith("--") && path.resolve(args[0]);
  if (!out) { console.error("usage: node compare/subagents.mjs run <dir> [--yes]"); process.exit(2); }
  console.log(`${runs} runs a side, ${o.logs} logs, ${o.agents} sub-agents asked on one side. Expected about $${Math.round(runs * 2 * (o.logs / 24) * 5)} at list price in all, a guess; a run stops at $${o.cap}.`);
  if (!yes) return console.log("Nothing was started. Add --yes to start it.");
  const above = claudeMdAbove(out);
  if (above) { console.error(`${above} would be read by both sides. Choose an output dir that has no CLAUDE.md above it.`); process.exit(2); }
  for (let n = 1; n <= runs; n++) for (const side of n % 2 ? ["one", "split"] : ["split", "one"]) await one(out, side, `${side}-${n}`, o); // who goes first changes every time
  console.log("ALL RUNS ENDED");
}

function measure([d]) {
  const dir = path.resolve(d), all = fs.readdirSync(dir).filter((n) => /^(one|split)-\d+$/.test(n)).sort();
  const ended = all.filter((n) => fs.existsSync(path.join(dir, n, "run.json"))), didNotEnd = all.filter((n) => !ended.includes(n));
  for (const n of didNotEnd) console.log(`${n}: did not end, NOT in the results. Say so where you publish them.`);
  const runs = Object.fromEntries(ended.map((n) => [n, measureRun(path.join(dir, n))]));
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ middle: { one: middleOf(runs, "one"), split: middleOf(runs, "split") }, didNotEnd, runs }, null, 1).replace(/\[\s+([\d.]+),\s+(\d+)\s+\]/g, "[$1, $2]"));
  fs.writeFileSync(path.join(dir, "table.md"), table(runs));
  console.log(table(runs));
  for (const [n, r] of Object.entries(runs)) console.log(`${n}: transcripts $${r.usdFromTranscripts}, Claude Code $${r.usd}; main $${r.main.usd}, sub-agents ${r.agents.map((a) => `${a.kind} $${a.usd}`).join(", ") || "none"}${r.wrong.length ? `; wrong: ${r.wrong.join(", ")}` : ""}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "subagents.mjs") {
  const [what, ...args] = process.argv.slice(2);
  if (what === "run") await run(args); else if (what === "measure" && args[0]) measure(args); else { console.error("usage: node compare/subagents.mjs run|measure <dir>"); process.exit(2); }
}
