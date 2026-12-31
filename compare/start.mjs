// Starts one `claude -p` session for the comparisons, without anything of the user's own session around it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

/** The CLAUDE.md that a session started in this folder would read, or null. */
export function claudeMdAbove(out) {
  for (let d = out; ; d = path.dirname(d)) {
    const f = [path.join(d, "CLAUDE.md"), path.join(d, ".claude", "CLAUDE.md")].find((x) => fs.existsSync(x));
    if (f) return f;
    if (path.dirname(d) === d || d === process.env.COMPARE_TOP) return null; // COMPARE_TOP: only for the test, whose temp folder lies in the home folder
  }
}

const claude = () => { // a real program, never a shell: the prompt has quotes and line ends in it
  const bin = process.env.COMPARE_CLAUDE_BIN;
  return bin ? [process.execPath, [bin]] : require("../conductor.js").claudeCommand();
};

export const cleanEnv = (extra) => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PROJECT_DIR$|CLAUDE_EFFORT$|AUTOSPLIT_)/.test(k)) delete env[k];
  return { ...env, ...extra };
};

export function start(dir, k, prompt, a, env) {
  const [cmd, pre] = claude();
  return new Promise((done, no) => {
    const p = spawn(cmd, [...pre, "-p", ...a, "--output-format", "json"], { cwd: path.join(dir, "repo"), env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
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
