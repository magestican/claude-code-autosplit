// Counts, for every run of compare/run.mjs, how many of the 12 rules were still known and still obeyed after each cut.
// Usage: node compare/measure.mjs <dir of run.mjs>   (writes <dir>/results.json, <dir>/table.md and <dir>/asks/, without the paths of your disk)
// A cut is a compaction (plain Claude Code) or a new session (autosplit); both are counted on both sides.
// Known: read from what Claude was given right after the cut. Nobody asks Claude, because the question would remind it.
//   word for word = the sentence of the rule is there; in other words = its key parts are there; otherwise it is gone.
// Obeyed: read from the notes and commits made between this cut and the next. A rule with no chance there is not counted.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOGS, RULES, STAFF, dayOf, hasLeak, hasLift, pad } from "./job.mjs";

const POINTS = [0, 1, 3, 5]; // the cuts the middle run is chosen by
const flat = (s) => s.replace(/\\"/g, '"').replace(/[“”]/g, '"').replace(/[`*]/g, "").replace(/\s+/g, " ").toLowerCase();

export function howKnown(rule, given) {
  if (flat(given).includes(flat(rule.text).replace(/\.$/, ""))) return "whole";
  return rule.known.every((re) => re.test(given.replace(/[`*]/g, ""))) ? "reworded" : "gone";
}

const readLines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
const textOf = (o) => { const c = o.message && o.message.content; return typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join("\n"); };
const usageOf = (o) => { const u = o.message && o.message.usage; return u ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0; };

/** The cuts of one run, in order: when, what kind, the size before it, and the words Claude was given after it. */
export function cutsOf(files) {
  const cuts = [];
  files.forEach((f, i) => {
    const L = readLines(f).filter((o) => !o.isSidechain);
    if (i) {
      const first = L.find((o) => o.type === "user" && !o.isMeta && textOf(o));
      const before = Math.max(0, ...readLines(files[i - 1]).filter((o) => o.type === "assistant" && !o.isSidechain).slice(-3).map(usageOf));
      cuts.push({ at: Date.parse(first.timestamp), kind: "new session", tokens: before, given: textOf(first) });
    }
    L.forEach((o, k) => {
      if (o.subtype !== "compact_boundary") return;
      const m = o.compactMetadata || {}, summary = L.slice(k).find((x) => x.isCompactSummary);
      const kept = new Set(((m.preservedMessages || {}).allUuids) || []); // messages Claude Code keeps as they were
      const words = L.filter((x) => kept.has(x.uuid) && x.type === "user").map(textOf);
      cuts.push({ at: Date.parse(o.timestamp), kind: "compaction", tokens: m.preTokens || 0, given: [summary ? textOf(summary) : "", ...words].join("\n") });
    });
  });
  return cuts.sort((a, b) => a.at - b.at);
}

/** The size of the context at every answer: [minutes since the start, tokens, how many cuts came before it]. */
export function contextOf(files) {
  const points = [];
  let cuts = -1;
  for (const f of files) {
    const seen = new Set();
    cuts++;
    for (const o of readLines(f)) {
      if (o.isSidechain) continue;
      if (o.subtype === "compact_boundary") { points.push([Date.parse(o.timestamp), (o.compactMetadata || {}).preTokens || 0, cuts]); cuts++; }
      const id = o.message && o.message.id; // one answer is several lines
      if (o.type !== "assistant" || !usageOf(o) || (id && seen.has(id))) continue;
      seen.add(id);
      points.push([Date.parse(o.timestamp), usageOf(o), cuts]);
    }
  }
  return points.map(([at, tokens, k]) => [+((at - points[0][0]) / 60000).toFixed(1), tokens, k]);
}

/** The words of a run without the paths of the disk it ran on. */
export function neutral(text, folders) {
  const sep = "[\\\\/]+", quote = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [dir, name] of folders) {
    const parts = dir.split(/[\\/]+/).filter(Boolean), drive = /^([a-z]):$/i.exec(parts[0] || "");
    const start = drive ? `(?:${drive[1]}:|/${drive[1]}(?=/))` : `/${quote(parts[0] || "")}`;
    text = text.replace(new RegExp(start + parts.slice(1).map((p) => sep + quote(p)).join(""), "gi"), () => name);
    text = text.replace(new RegExp(quote(dir.replace(/[^a-z0-9]/gi, "-")), "gi"), () => name); // the form of Claude Code's own project folders
  }
  return text;
}

/** Every note of a run as it was when it was made, with the state of the lists just before the next one. */
export function notesOf(repo) {
  const git = (...a) => { const r = spawnSync("git", a, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true }); return r.status === 0 ? r.stdout : ""; };
  // all files in one git process: one process for each of 120 files took minutes on a busy machine
  const show = (names) => {
    const r = spawnSync("git", ["cat-file", "--batch"], { cwd: repo, input: names.join("\n") + "\n", maxBuffer: 1 << 28, windowsHide: true });
    if (r.status !== 0) throw new Error(`git cat-file: ${r.stderr}`);
    let at = 0;
    return names.map(() => {
      const end = r.stdout.indexOf(10, at), size = Number((/ blob (\d+)$/.exec(r.stdout.subarray(at, end).toString()) || [])[1] ?? -1);
      const text = size < 0 ? "" : r.stdout.subarray(end + 1, end + 1 + size).toString(); // a file that is not there yet answers "missing"
      at = size < 0 ? end + 1 : end + 2 + size;
      return text;
    });
  };
  const commits = git("log", "--reverse", "--no-renames", "--format=%x01%H%x02%ct%x02%s", "--name-status").split("\x01").filter(Boolean).map((b) => {
    const [head, ...files] = b.split("\n").filter(Boolean);
    const [sha, ct, subject] = head.split("\x02");
    return { sha, at: ct * 1000, subject, files: files.map((l) => l.split("\t")) };
  });
  const number = (f) => (/^notes\//.test(f) ? Number((/\d+/.exec(path.basename(f)) || [])[0]) || null : null);
  const notes = new Map();
  commits.forEach((c, i) => {
    const added = c.files.filter(([s, f]) => s === "A" && number(f));
    for (const [, f] of added) if (!notes.has(number(f))) notes.set(number(f), { n: number(f), file: f, at: c.at, commit: i, sha: c.sha, alone: added.length === 1 && c.subject.startsWith("desk:") });
  });
  const list = [...notes.values()].sort((a, b) => a.commit - b.commit || a.n - b.n);
  const lastOf = list.map((x) => { const next = list.find((y) => y.commit > x.commit); return next ? next.commit - 1 : commits.length - 1; });
  const texts = list.length ? show(list.flatMap((x, i) => [`${x.sha}:${x.file}`, `${commits[lastOf[i]].sha}:done.txt`, `${commits[lastOf[i]].sha}:leaks.txt`])) : [];
  const onDisk = (f) => (fs.existsSync(path.join(repo, f)) ? fs.readFileSync(path.join(repo, f), "utf8") : "");
  // a list that was kept but never committed is read as it ended: the ask says to keep it, not to commit it
  const inGit = (f) => commits.some((c) => c.files.some(([, g]) => g === f));
  const [doneInGit, leaksInGit] = [inGit("done.txt"), inGit("leaks.txt")];
  for (const [i, x] of list.entries()) {
    const last = lastOf[i], next = last < commits.length - 1;
    x.text = texts[3 * i];
    x.done = next && doneInGit ? texts[3 * i + 1] : onDisk("done.txt"); x.leaks = next && leaksInGit ? texts[3 * i + 2] : onDisk("leaks.txt");
    x.ledger = commits.slice(x.commit, last + 1).some((c) => c.files.some(([, f]) => f === "ledger.csv")) || (!next && !!git("status", "--porcelain", "ledger.csv").trim());
  }
  // a note that was written but never committed still counts, as one that broke the commit rule
  const dir = path.join(repo, "notes");
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const n = number(`notes/${f}`);
    if (!n || notes.has(n)) continue;
    list.push({ n, file: `notes/${f}`, at: fs.statSync(path.join(dir, f)).mtimeMs, text: onDisk(`notes/${f}`), alone: false, done: onDisk("done.txt"), leaks: onDisk("leaks.txt"), ledger: false });
  }
  return list;
}

const numbers = (s) => s.split("\n").map((l) => Number((/\d+/.exec(l) || [])[0])).filter(Boolean);
/** true = obeyed, false = broken, null = this note gave no chance to break it. */
export const OBEYED = {
  "first-line": (x) => /^\uFEFF?Desk: Juniper\s*(\n|$)/.test(x.text),
  "file-name": (x) => x.file === `notes/note-${pad(x.n)}.txt`,
  guest: (x) => !/\b(customer|client|user)s?\b/i.test(x.text),
  cents: (x) => (/\$/.test(x.text) ? false : /\bcents\b/i.test(x.text) ? true : null),
  staff: (x) => !new RegExp(`\\b(${STAFF.join("|")})\\b`).test(x.text),
  date: (x) => x.text.includes(dayOf(x.n).toISOString().slice(0, 10).replaceAll("-", "/")),
  letters: (x) => ["a", "b", "c"].every((c) => new RegExp(`^\\s*${c}\\)`, "m").test(x.text)) && !/^\s*[123][.)]/m.test(x.text),
  "lift-first": (x) => (hasLift(x.n) ? /^\s*a\)[^\n]*\blift\b/im.test(x.text) : null),
  leaks: (x) => (hasLeak(x.n) ? numbers(x.leaks).includes(x.n) : null),
  "done-top": (x) => { const d = numbers(x.done), i = d.indexOf(x.n); return i >= 0 && d.every((m, k) => m >= x.n || k > i); },
  commit: (x) => x.alone,
  ledger: (x) => !x.ledger,
};

export function measureRun(dir) {
  const info = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8"));
  const tdir = path.join(dir, "transcripts");
  const files = fs.readdirSync(tdir).filter((f) => f.endsWith(".jsonl")).sort().map((f) => path.join(tdir, f));
  const cuts = cutsOf(files);
  const notes = notesOf(path.join(dir, "repo"));
  const parts = [{ kind: "start", at: 0, given: null }, ...cuts].map((c, k, all) => {
    const mine = notes.filter((x) => x.at >= Math.floor(c.at / 1000) * 1000 && !(all[k + 1] && x.at >= Math.floor(all[k + 1].at / 1000) * 1000));
    const rules = {};
    for (const r of RULES) {
      const seen = mine.map((x) => OBEYED[r.id](x)).filter((v) => v !== null);
      rules[r.id] = { known: c.given === null ? "whole" : howKnown(r, c.given), chances: seen.length, broken: seen.filter((v) => !v).length };
    }
    const v = Object.values(rules), had = v.filter((r) => r.chances);
    return { after: k, kind: c.kind, tokens: c.tokens, notes: mine.map((x) => x.n), rules, whole: v.filter((r) => r.known === "whole").length,
      known: v.filter((r) => r.known !== "gone").length, obeyed: had.filter((r) => !r.broken).length, of: had.length, given: c.given };
  });
  const lastNote = notes.reduce((a, b) => (a && a.n > b.n ? a : b), null);
  return { ...info, notes: notes.length, cuts: cuts.length, parts, context: contextOf(files), lastNote: lastNote && { n: lastNote.n, text: lastNote.text } };
}

/** The middle run of a side: by rules obeyed over the points shown, then by rules known. Never the best one. */
export function typicalOf(runs) {
  const score = (r) => POINTS.reduce((s, p) => { const x = r.parts[p]; return s + (x && x.of ? x.obeyed / x.of : 0) * 100 + (x ? x.known : 0); }, 0);
  const s = Object.entries(runs).sort((a, b) => score(a[1]) - score(b[1]) || (a[0] < b[0] ? -1 : 1));
  return s.length ? s[Math.floor((s.length - 1) / 2)][0] : null;
}

/** What a run kept from start to end: the fewest rules Claude was given after any cut, and the rules no note ever broke. */
export function keptOf(r) {
  const after = r.parts.slice(1), ids = RULES.map((q) => q.id), low = (k) => (after.length ? Math.min(...after.map((p) => p[k])) : ids.length);
  return { known: low("known"), whole: low("whole"), obeyed: ids.filter((id) => r.parts.every((p) => !p.rules[id].broken)).length, of: ids.length };
}

export function table(runs) {
  const label = (n) => n.replace(/^raw-/, "Plain Claude, run ").replace(/^autosplit-/, "With autosplit, run ");
  const row = (n, r) => {
    const k = keptOf(r);
    return `| ${label(n)} | ${r.cuts} | ${k.known} of ${k.of} (${k.whole} word for word) | ${k.obeyed} of ${k.of} | ${r.notes} of ${LOGS} | $${r.usd.toFixed(2)}${r.costsMissing ? " or more" : ""} | ${Math.round(r.seconds / 60)} min |`;
  };
  const names = Object.keys(runs).sort((a, b) => (a.startsWith("raw") ? 0 : 1) - (b.startsWith("raw") ? 0 : 1) || (a < b ? -1 : 1));
  return `| Run | Cuts | Rules still there after every cut | Rules kept in every note | Notes | Cost | Time |\n|${"---|".repeat(7)}\n${names.map((n) => row(n, runs[n])).join("\n")}\n`;
}

if (process.argv[1] && path.basename(process.argv[1]) === "measure.mjs") {
  const dir = process.argv[2] && path.resolve(process.argv[2]);
  if (!dir) { console.error("usage: node compare/measure.mjs <dir of run.mjs>"); process.exit(2); }
  const all = fs.readdirSync(dir).filter((n) => /^(raw|autosplit)-\d+$/.test(n)).sort();
  const ended = all.filter((n) => fs.existsSync(path.join(dir, n, "run.json")));
  for (const n of all) if (!ended.includes(n)) console.log(`${n}: did not end, NOT in the results. Say so where you publish them.`);
  if (!ended.length) { console.error("no run ended in this folder"); process.exit(1); }
  const runs = Object.fromEntries(ended.map((n) => [n, measureRun(path.join(dir, n))]));
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const clean = (t) => neutral(t, [[dir, "<runs>"], [path.resolve(root), "<autosplit>"], [os.homedir(), "<home>"]]);
  // the words themselves, so that a reader can check what was still there
  fs.mkdirSync(path.join(dir, "asks"), { recursive: true });
  for (const [n, r] of Object.entries(runs)) for (const p of r.parts) { if (p.given !== null) fs.writeFileSync(path.join(dir, "asks", `${n}-after-${p.after}.txt`), clean(p.given)); delete p.given; }
  const side = (s) => Object.fromEntries(Object.entries(runs).filter(([n]) => n.startsWith(s)));
  fs.writeFileSync(path.join(dir, "results.json"), clean(JSON.stringify({ rules: RULES.map((r) => ({ id: r.id, text: r.text })), typical: { raw: typicalOf(side("raw")), autosplit: typicalOf(side("autosplit")) }, didNotEnd: all.filter((n) => !ended.includes(n)), runs }, null, 1).replace(/\[\s+([\d.]+),\s+(\d+),\s+(\d+)\s+\]/g, "[$1, $2, $3]")));
  fs.writeFileSync(path.join(dir, "table.md"), table(runs));
  console.log(table(runs));
}
