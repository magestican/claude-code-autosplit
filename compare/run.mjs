// Does one long job with plain Claude Code (one session that compacts by itself) and with autosplit (a fresh session each time).
// Usage: node compare/run.mjs <output dir> [--runs 3] [--at-once 2] [--model claude-opus-5-6] [--effort medium] [--limit 100000] [--cap-usd 25] [--only raw-1] --yes
// Without --yes it only says what it would start and what that costs. With it, it uses your own Claude Code login and usage.
// Then: node compare/measure.mjs <the same dir>, node compare/picture.mjs <the same dir>
// No CLAUDE.md may lie above the output dir: Claude Code reads the ones of parent folders, and then the raw side is not raw.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { plan } from "./cost.mjs";
import { GO_ON, LOGS, PROMPT, ledger, logText, pad } from "./job.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 && !!args.splice(i, 1); };
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const yes = flag("--yes"), runs = +opt("--runs", 3), atOnce = +opt("--at-once", 2), limit = +opt("--limit", 100000), cap = +opt("--cap-usd", 25);
const model = opt("--model", "claude-opus-5-6"), effort = opt("--effort", "medium"), only = opt("--only", null);
const out = args[0] && path.resolve(args[0]);
if (!out) { console.error("usage: node compare/run.mjs <output dir> [--yes]"); process.exit(2); }

const jobs = [];
for (let n = 1; n <= runs; n++) for (const side of ["raw", "autosplit"]) if (!only || only === `${side}-${n}`) jobs.push({ side, name: `${side}-${n}` });
console.log(plan({ jobs, limit, cap, model }));
if (!yes) { console.log("Nothing was started. Add --yes to start it."); process.exit(0); }
for (let d = out; ; d = path.dirname(d)) {
  const f = [path.join(d, "CLAUDE.md"), path.join(d, ".claude", "CLAUDE.md")].find((x) => fs.existsSync(x));
  if (f) { console.error(`${f} would be read by both sides. Choose an output dir that has no CLAUDE.md above it.`); process.exit(2); }
  if (path.dirname(d) === d || d === process.env.COMPARE_TOP) break; // COMPARE_TOP: only for the test, whose temp folder lies in the home folder
}

const claude = () => { // a real program, never a shell: the prompt has quotes and line ends in it
  const bin = process.env.COMPARE_CLAUDE_BIN;
  return bin ? [process.execPath, [bin]] : require("../conductor.js").claudeCommand();
};
const cleanEnv = (extra) => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PROJECT_DIR$|CLAUDE_EFFORT$|AUTOSPLIT_)/.test(k)) delete env[k];
  return { ...env, ...extra };
};
// The same for both sides: no user settings, hooks, CLAUDE.md, memory or MCP servers.
const same = (settings) => ["--effort", effort, "--setting-sources", "project", "--strict-mcp-config", "--settings", settings,
  "--allowedTools", "Bash,PowerShell,Read,Write,Edit,Glob,Grep", "--max-budget-usd", String(cap)];
const FIRST = ["--model", model, "--permission-prompts", "none", "--permission-mode", "acceptEdits"]; // autosplit's conductor adds these three itself

function makeRepo(repo) {
  fs.mkdirSync(path.join(repo, "logs"), { recursive: true });
  for (let n = 1; n <= LOGS; n++) fs.writeFileSync(path.join(repo, "logs", `log-${pad(n)}.txt`), logText(n));
  fs.writeFileSync(path.join(repo, "ledger.csv"), ledger());
  for (const a of [["init", "-q"], ["config", "user.name", "compare"], ["config", "user.email", "compare@example.invalid"], ["config", "core.autocrlf", "false"], ["config", "commit.gpgsign", "false"], ["add", "."], ["commit", "-qm", "logs"]]) {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  }
}
const notesMade = (repo) => { try { return new Set(fs.readdirSync(path.join(repo, "notes")).map((f) => (/\d+/.exec(f) || [])[0]).filter(Boolean).map(Number)).size; } catch { return 0; } };

function session(dir, k, prompt, a, env) {
  const [cmd, pre] = claude();
  return new Promise((done, no) => {
    const p = spawn(cmd, [...pre, "-p", ...FIRST, ...a, "--output-format", "json"], { cwd: path.join(dir, "repo"), env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let o = "", e = "";
    p.stdout.on("data", (d) => { o += d; }); p.stderr.on("data", (d) => { e += d; });
    p.on("error", no);
    p.stdin.on("error", () => {});
    p.stdin.end(prompt);
    p.on("close", (code) => {
      fs.writeFileSync(path.join(dir, `result-${k}.json`), o);
      if (e) fs.writeFileSync(path.join(dir, `result-${k}.err.txt`), e);
      let r = {}; try { r = JSON.parse(o); } catch {}
      done({ code, usd: r.total_cost_usd ?? null, subtype: r.subtype || null });
    });
  });
}

// autosplit exactly as it is in this repo: its hook on the five events, its rule, its conductor. Two things differ from an install:
// the sessions run without a window, and the limits are set so that both sides cut near the same size.
function autosplitSetup(dir) {
  const home = path.join(dir, "autosplit");
  fs.mkdirSync(home, { recursive: true });
  const cfg = { softTokens: Math.round(limit * 0.85), hardTokens: limit, ceilingTokens: limit + 30000, minGrowthTokens: 30000, renudgeTokens: 8000,
    launchMode: "headless", quietSeconds: 2, launchGapSeconds: 1, idleExitMinutes: 1, maxSessionsPerChain: 14, maxSessionsPerDay: 200, notes: false };
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify(cfg, null, 1));
  const hook = (timeout, matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: "node", args: [path.join(ROOT, "hook.js")], timeout }] }];
  const settings = path.join(dir, "settings.json"), rule = path.join(dir, "rule.md");
  fs.writeFileSync(settings, JSON.stringify({ autoMemoryEnabled: false, hooks: { PreToolUse: hook(20, "*"), PostToolUse: hook(20, "*"), Stop: hook(30), UserPromptSubmit: hook(20), SessionStart: hook(20) } }));
  const r = spawnSync(process.execPath, ["-e", 'const L=require("./lib.js");process.stdout.write(L.renderRule(L.config()))'], { cwd: ROOT, env: cleanEnv({ AUTOSPLIT_HOME: home }), encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(r.stderr);
  fs.writeFileSync(rule, r.stdout);
  const a = [...same(settings), "--append-system-prompt-file", rule, "--add-dir", home];
  const env = cleanEnv({ AUTOSPLIT_HOME: home, AUTOSPLIT_NO_TASK: "1", AUTOSPLIT_ALLOW_HEADLESS: "1", AUTOSPLIT_EXTRA_ARGS: JSON.stringify(a) });
  if (process.env.COMPARE_CLAUDE_BIN) env.AUTOSPLIT_CLAUDE_BIN = process.env.COMPARE_CLAUDE_BIN;
  return { a, env, home };
}
const chainOf = (home) => { try { const d = path.join(home, "chains"); return JSON.parse(fs.readFileSync(path.join(d, fs.readdirSync(d).filter((f) => f.endsWith(".json")).sort().pop()), "utf8")); } catch { return null; } };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function chainEnd(home) {
  for (let gone = 0; ; await sleep(1000)) {
    const c = chainOf(home);
    if (!c || !["queued", "running"].includes(c.status)) return c;
    // the conductor holds a lock while it works; without one for a minute the chain will not go on by itself
    gone = fs.existsSync(path.join(home, "conductor.lock")) ? 0 : gone + 1;
    if (gone > 60) return c;
  }
}
function keepTranscripts(dir, sids) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
  const to = path.join(dir, "transcripts");
  fs.mkdirSync(to, { recursive: true });
  const folders = fs.existsSync(root) ? fs.readdirSync(root) : [];
  sids.forEach((sid, i) => {
    const f = folders.map((d) => path.join(root, d, `${sid}.jsonl`)).find((x) => fs.existsSync(x));
    if (f) fs.copyFileSync(f, path.join(to, `${pad(i + 1)}.jsonl`)); else console.log(`${path.basename(dir)}: no transcript of session ${sid}`);
  });
}

async function one({ side, name }) {
  const dir = path.join(out, name), info = path.join(dir, "run.json"), repo = path.join(dir, "repo");
  if (fs.existsSync(info)) return console.log(`${name}: already run, kept`); // a run is never thrown away for a better one
  if (fs.existsSync(dir)) return console.log(`${name}: a run that did not end is in ${dir}. Look at it, then move it away yourself.`);
  fs.mkdirSync(dir, { recursive: true });
  makeRepo(repo);
  const started = Date.now(), sid = crypto.randomUUID();
  const auto = side === "autosplit" && autosplitSetup(dir);
  const plain = path.join(dir, "settings.json");
  if (!auto) fs.writeFileSync(plain, JSON.stringify({ autoMemoryEnabled: false }));
  const a = auto ? auto.a : [...same(plain), "--autocompact", String(limit)];
  const env = auto ? auto.env : cleanEnv({});
  const results = [];
  let chain = null, goOn = 0;
  for (let k = 1; ; k++) { // a session that stops early is told to go on, on both sides, at most 3 times
    results.push(await session(dir, k, k === 1 ? PROMPT : GO_ON, [k === 1 ? "--session-id" : "--resume", sid, ...a], env));
    if (auto) chain = await chainEnd(auto.home);
    if (chain || results.at(-1).code !== 0 || notesMade(repo) >= LOGS || k === 4) break;
    goOn++;
  }
  const later = chain ? chain.runs : [];
  keepTranscripts(dir, [sid, ...new Set(later.map((r) => r.sid))]);
  const costs = [...results.map((r) => r.usd), ...later.map((r) => r.costUsd ?? null)];
  const usd = costs.reduce((s, x) => s + (x || 0), 0), seconds = Math.round((Date.now() - started) / 1000);
  fs.writeFileSync(info, JSON.stringify({ side, model, effort, limit, seconds, usd: +usd.toFixed(4),
    costsMissing: costs.filter((x) => x == null).length, // said, not taken as nothing
    goOn, exits: results.map((r) => r.subtype || r.code), chain: chain && { status: chain.status, reason: chain.reason || null, goal: chain.goal } }, null, 1));
  console.log(`${name}: ${notesMade(repo)} of ${LOGS} notes, ${Math.round(seconds / 60)} min, $${usd.toFixed(2)}${chain ? `, chain ${chain.status}` : ""}`);
}
fs.mkdirSync(out, { recursive: true });
await Promise.all(Array.from({ length: atOnce }, async () => { for (let j = jobs.shift(); j; j = jobs.shift()) await one(j); }));
