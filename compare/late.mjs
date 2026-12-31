// The same job done three ways after a long reading: the session goes on alone, or hands the rest to 3 fresh sub-agents, or to 3 forks of itself.
// autosplit is on no side.
// Usage: node compare/late.mjs run <dir> [--runs 3] [--model claude-opus-5-6] [--effort medium] [--cap-usd 15] [--total-usd 60] --yes
//        node compare/late.mjs measure <dir>
// Without --yes, run only says what it would start. With it, it uses your own Claude Code login and usage.
// The runs go one after another. compare/LATE.md holds the design, written before the first run.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AGENTS, DAYS, GO_ON, LETTERS, checkWork, files, promptOf } from "./late-job.mjs";
import { claudeMdAbove, cleanEnv, start } from "./start.mjs";
import { answersOf, keepTranscripts, middleOf, readLines, useOf } from "./subagents.mjs";

export const SIDES = { alone: "Goes on alone", fresh: `${AGENTS} fresh sub-agents`, fork: `${AGENTS} forks` };
const KIND = { fresh: "general-purpose", fork: "fork" };
const NAMES = Object.keys(SIDES);
/** Every run in the order it is started. Each side goes first, second and third as often as the others. */
export const planOf = (runs) => Array.from({ length: runs }, (_, i) => NAMES.map((_, k) => `${NAMES[(i + k) % 3]}-${i + 1}`)).flat();
const dirsOf = (out) => (fs.existsSync(out) ? fs.readdirSync(out).filter((n) => /^(alone|fresh|fork)-\d+$/.test(n)) : []);
const json = (f, or) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return or; } };

/** What one run cost. A session that is told to go on reports the cost of its earlier parts too, so the last report counts and not their sum. A start without a report counts as all it was allowed to spend. */
export function costOf(dir) {
  let known = 0, unknown = 0;
  for (let k = 1; fs.existsSync(path.join(dir, `budget-${k}.json`)); k++) {
    const usd = json(path.join(dir, `result-${k}.json`), {}).total_cost_usd;
    if (usd == null) unknown += json(path.join(dir, `budget-${k}.json`), {}).usd ?? 0; else known = Math.max(known, usd);
  }
  return known + unknown;
}
export const spentIn = (out) => dirsOf(out).reduce((s, n) => s + costOf(path.join(out, n)), 0);

/** The tool calls of one transcript, each once: when, in which answer, which tool, what it was given. */
export function toolsOf(file, skip = new Set()) {
  const calls = new Map();
  for (const o of readLines(file)) {
    if (o.type !== "assistant" || !o.message || skip.has(o.message.id) || !Array.isArray(o.message.content)) continue;
    for (const c of o.message.content) if (c.type === "tool_use") calls.set(c.id, { at: Date.parse(o.timestamp), answer: o.message.id, name: c.name, input: c.input || {} });
  }
  return [...calls.values()];
}
const isFile = (c, folder) => new RegExp(`(^|[\\\\/])${folder}[\\\\/][^\\\\/]+$`).test(c.input.file_path || "");
const readsOf = (calls, folder) => calls.filter((c) => c.name === "Read" && isFile(c, folder));
const writesOf = (calls) => calls.filter((c) => ["Write", "Edit"].includes(c.name) && isFile(c, "answers"));
const count = (calls) => new Set(calls.map((c) => path.basename(c.input.file_path.replaceAll("\\", "/")))).size;

export function measureRun(dir) {
  const info = json(path.join(dir, "run.json")), t = path.join(dir, "transcripts"), mainFile = path.join(t, "main.jsonl");
  const answers = answersOf(mainFile), ids = new Set(answers.map((a) => a.id)), tools = toolsOf(mainFile);
  // The turn that is counted from: the session starts the first sub-agent, or, alone, opens the first letter.
  const cut = info.side === "alone" ? readsOf(tools, "letters")[0] : tools.find((c) => c.name === "Agent");
  const at = answers.findIndex((a) => cut && a.id === cut.answer), context = (a) => (a ? a.in + a.read + a.write : 0);
  const splitAt = context(answers[at]);
  const main = useOf(mainFile);
  main.usdAfter = at < 0 ? 0 : answers.slice(at).reduce((s, a) => s + a.usd, 0);
  const agents = fs.readdirSync(t).filter((f) => /^agent-.*\.jsonl$/.test(f)).map((f) => {
    const meta = json(path.join(t, f.replace(/\.jsonl$/, ".meta.json")), {}), file = path.join(t, f);
    // the transcript of a fork begins with the last answer of its parent, which the main session has paid already
    const use = useOf(file, ids), own = answersOf(file, ids), calls = toolsOf(file, ids);
    return { kind: meta.agentType || "?", inherits: readLines(file).some((o) => o.type === "fork-context-ref"), ...use, startsAt: context(own[0]), startFromCache: own[0] ? own[0].read : 0, logsRead: count(readsOf(calls, "house")), answers: count(writesOf(calls)) };
  }).sort((a, b) => (a.context[0]?.[0] || 0) - (b.context[0]?.[0] || 0));

  // Did the run do what its side says? The rules stand in LATE.md, written before the runs.
  const not = [], cutAt = cut ? cut.at : Infinity, opened = readsOf(tools, "letters").filter((c) => c.at <= cutAt);
  const next = opened[0] || cut || { at: Infinity }; // a session may open letters to tell its sub-agents what they need, but only after the logs
  const whole = new Set(readsOf(tools, "house").filter((c) => c.at <= next.at && c.answer !== next.answer && !c.input.offset && !c.input.limit).map((c) => path.basename(c.input.file_path.replaceAll("\\", "/"))));
  if (whole.size < DAYS) not.push(`${whole.size} of ${DAYS} logs were read in full before ${next === cut && info.side !== "alone" ? "the split" : "a letter was opened"}`);
  if (info.side === "alone") { if (agents.length) not.push(`${agents.length} sub-agents were started`); }
  else {
    if (agents.length !== AGENTS) not.push(`${agents.length} sub-agents, not ${AGENTS}`);
    const other = agents.filter((a) => a.kind !== KIND[info.side] || a.inherits !== (info.side === "fork"));
    if (other.length) not.push(`${other.length} of them not ${KIND[info.side]}`);
    if (info.side === "fork" && agents.some((a) => a.startsAt < splitAt * 0.9)) not.push("a fork began without the context of the session");
    if (agents.some((a) => !a.answers)) not.push("a sub-agent wrote no answer");
    if (writesOf(tools).some((c) => c.at <= cutAt)) not.push("the main session wrote answers before the split");
  }

  const t0 = main.context[0][0], sum = (k) => [main, ...agents].reduce((s, x) => s + x[k], 0);
  const last = Math.max(...[main, ...agents].flatMap((x) => x.context.map((c) => c[0])));
  const r = {
    ...info, ...checkWork(path.join(dir, "repo")), claudeCode: (readLines(mainFile).find((o) => o.version) || {}).version || null, notFollowed: not, splitAt,
    minutesAfter: at < 0 ? null : +((last - answers[at].at) / 60000).toFixed(2), usdAfter: +(main.usdAfter + agents.reduce((s, a) => s + a.usd, 0)).toFixed(4),
    lettersBeforeSplit: info.side === "alone" ? 0 : count(opened), answersByMain: count(writesOf(tools)), logsReadAgain: agents.reduce((s, a) => s + a.logsRead, 0), tokens: sum("tokens"), usdFromTranscripts: +sum("usd").toFixed(4),
  };
  for (const x of [main, ...agents]) { x.usd = +x.usd.toFixed(4); x.context = x.context.map(([m, k]) => [+((m - t0) / 60000).toFixed(2), k]); }
  main.usdAfter = +main.usdAfter.toFixed(4);
  return { ...r, main, agents };
}

const good = (r) => r.ended && !r.notFollowed.length;
/** The averages of a side, over the runs that ended and did what their side says. */
export function averageOf(runs, side) {
  const mine = Object.values(runs).filter((r) => r.side === side), of = mine.filter(good), avg = (k) => (of.length ? +(of.reduce((s, r) => s + k(r), 0) / of.length).toFixed(3) : null);
  return { runs: mine.length, counted: of.length, usd: avg((r) => r.usd), usdAfter: avg((r) => r.usdAfter), minutes: avg((r) => r.seconds / 60), minutesAfter: avg((r) => r.minutesAfter), tokens: avg((r) => r.tokens), right: avg((r) => r.right), splitAt: avg((r) => r.splitAt) };
}

export function table(runs) {
  const M = (n) => `${(n / 1e6).toFixed(1)}M`, K = (n) => `${Math.round(n / 1000)}K`;
  const names = Object.keys(runs).sort((a, b) => NAMES.indexOf(runs[a].side) - NAMES.indexOf(runs[b].side) || (a < b ? -1 : 1));
  const row = (n, r) => `| ${SIDES[r.side]}, run ${n.split("-")[1]} | ${K(r.splitAt)} | ${M(r.tokens)} | $${r.usd.toFixed(2)} | $${r.usdAfter.toFixed(2)} | ${(r.seconds / 60).toFixed(0)} min | ${r.right} of ${LETTERS} | ${[r.ended ? "" : "did not end", ...r.notFollowed].filter(Boolean).join("; ") || "yes"} |`;
  return `| Run | Context at the split | Tokens | Cost | Of it after the reading | Time | Right answers | Did what its side says |\n|${"---|".repeat(8)}\n${names.map((n) => row(n, runs[n])).join("\n")}\n`;
}

/** One run. True when it was started or is there already, false when the money for all runs is used up. */
async function one(out, name, o) {
  const side = name.split("-")[0], dir = path.join(out, name), info = path.join(dir, "run.json"), repo = path.join(dir, "repo");
  if (fs.existsSync(info)) { console.log(`${name}: already run, kept`); return true; } // a run is never thrown away for a better one
  if (fs.existsSync(dir)) { console.log(`${name}: a run that did not end is in ${dir}. It is kept, counted as spent, and not started again.`); return true; }
  if (spentIn(out) >= o.total) return false;
  for (const [f, text] of Object.entries(files())) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  if (spawnSync("git", ["init", "-q"], { cwd: repo, windowsHide: true }).status !== 0) throw new Error("git init");
  const settings = path.join(dir, "settings.json"), sid = crypto.randomUUID(), t0 = Date.now(), results = [];
  fs.writeFileSync(settings, JSON.stringify({ autoMemoryEnabled: false }));
  // no user settings, hooks, CLAUDE.md, memory or MCP servers on any side. No shell and no search, so the logs are read and not searched. The Agent tool is the only difference.
  const tools = `Read,Write,Edit${side === "alone" ? "" : ",Agent"}`;
  const a = ["--model", o.model, "--effort", o.effort, "--permission-prompts", "none", "--permission-mode", "acceptEdits", "--setting-sources", "project", "--strict-mcp-config", "--settings", settings, "--tools", tools, "--allowedTools", tools];
  const env = cleanEnv({ CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "3600000" }); // sub-agents may work for longer than the ten minutes that `claude -p` waits by itself
  let goOn = 0, stopped = null;
  for (let k = 1; ; k++) { // a session that stops early is told to go on, on every side, at most 3 times
    const left = Math.min(o.cap - costOf(dir), o.total - spentIn(out));
    if (left <= 0) { stopped = "the money"; break; }
    fs.writeFileSync(path.join(dir, `budget-${k}.json`), JSON.stringify({ usd: left }));
    const r = await start(dir, k, k === 1 ? promptOf(side) : GO_ON, [k === 1 ? "--session-id" : "--resume", sid, ...a, "--max-budget-usd", left.toFixed(2)], env);
    results.push(r);
    if (/budget/.test(r.subtype || "")) { stopped = "the money"; break; }
    if (r.code !== 0) { stopped = r.subtype || `exit ${r.code}`; break; }
    if (checkWork(repo).answers === LETTERS && fs.existsSync(path.join(repo, "totals.txt"))) break;
    if (k === 4) { stopped = "told to go on 3 times"; break; }
    goOn++;
  }
  const seconds = Math.round((Date.now() - t0) / 1000), cost = costOf(dir), { right } = checkWork(repo);
  keepTranscripts(dir, sid);
  fs.writeFileSync(info, JSON.stringify({ side, model: o.model, effort: o.effort, startedAt: new Date(t0).toISOString(), seconds, usd: +cost.toFixed(4), costsMissing: results.filter((r) => r.usd == null).length, goOn, ended: !stopped, stopped, exits: results.map((r) => r.subtype || r.code) }, null, 1));
  console.log(`${name}: ${Math.round(seconds / 60)} min, $${cost.toFixed(2)}, ${right} of ${LETTERS} right${stopped ? `, STOPPED: ${stopped}` : ""}, ended ${new Date().toISOString()}; $${spentIn(out).toFixed(2)} of $${o.total} spent`);
  return true;
}

async function run(args) {
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
  const yes = args.includes("--yes"), plan = planOf(+opt("--runs", 3));
  const o = { model: opt("--model", "claude-opus-5-6"), effort: opt("--effort", "medium"), cap: +opt("--cap-usd", 15), total: +opt("--total-usd", 60) };
  const out = args[0] && !args[0].startsWith("--") && path.resolve(args[0]);
  if (!out || !(o.cap > 0) || !(o.total > 0)) { console.error("usage: node compare/late.mjs run <dir> [--yes]"); process.exit(2); }
  console.log(`${plan.length} runs: ${plan.join(", ")}. One run stops at $${o.cap}, all of them together at $${o.total}.`);
  if (!yes) return console.log("Nothing was started. Add --yes to start it.");
  const above = claudeMdAbove(out);
  if (above) { console.error(`${above} would be read by every side. Choose an output dir that has no CLAUDE.md above it.`); process.exit(2); }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "plan.json"), JSON.stringify(plan));
  for (const name of plan) if (!(await one(out, name, o))) {
    console.log(`STOPPED: $${spentIn(out).toFixed(2)} of $${o.total} is spent. Not started: ${plan.filter((n) => !dirsOf(out).includes(n)).join(", ")}.`);
    process.exit(3);
  }
  console.log("ALL RUNS ENDED");
}

function measure([d]) {
  const dir = path.resolve(d), all = dirsOf(dir).sort(), plan = json(path.join(dir, "plan.json"), all);
  const noResult = all.filter((n) => !fs.existsSync(path.join(dir, n, "run.json"))), notStarted = plan.filter((n) => !all.includes(n));
  for (const [what, names] of [["did not end and left no numbers", noResult], ["not started", notStarted]]) if (names.length) console.log(`${names.join(", ")}: ${what}. Say so where you publish the results.`);
  const runs = Object.fromEntries(all.filter((n) => !noResult.includes(n)).map((n) => [n, measureRun(path.join(dir, n))]));
  const counted = Object.fromEntries(Object.entries(runs).filter(([, r]) => good(r)));
  const results = { average: Object.fromEntries(NAMES.map((s) => [s, averageOf(runs, s)])), middle: Object.fromEntries(NAMES.map((s) => [s, middleOf(counted, s)])), noResult, notStarted, spent: +spentIn(dir).toFixed(2), runs };
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(results, null, 1).replace(/\[\s+([\d.]+),\s+(\d+)\s+\]/g, "[$1, $2]"));
  fs.writeFileSync(path.join(dir, "table.md"), table(runs));
  console.log(table(runs));
  console.log(JSON.stringify(results.average, null, 1));
  for (const [n, r] of Object.entries(runs)) console.log(`${n}: transcripts $${r.usdFromTranscripts}, Claude Code $${r.usd}; main $${r.main.usd}, sub-agents ${r.agents.map((a) => `${a.kind} $${a.usd}, starts at ${a.startsAt} (${a.startFromCache} from cache), read ${a.logsRead} logs again`).join("; ") || "none"}${r.wrong.length ? `\n   wrong: ${r.wrong.join(" | ")}` : ""}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "late.mjs") {
  const [what, ...args] = process.argv.slice(2);
  if (what === "run") await run(args); else if (what === "measure" && args[0]) measure(args); else { console.error("usage: node compare/late.mjs run|measure <dir>"); process.exit(2); }
}
