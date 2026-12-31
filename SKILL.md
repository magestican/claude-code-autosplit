---
name: autosplit
description: Sessions split themselves before they get big or compact, and the work continues in a fresh session - in the same terminal (`autosplit run`) or a new one. Use when the user asks about autosplit, session size or limits, compaction, "continue where it stopped", a chain's status, a blocked or stopped chain, which terminal continuations open in, or wants to change the limits, the terminal or turn it off.
---

# autosplit

Hooks measure every session's context. Past the soft limit Claude is asked to finish the step and
write a handoff (JSON); past the hard limit new work is refused until it does. The handoff becomes
a **chain**: fresh sessions continue the task list, one at a time and without sub-agents, until the goal
is done or blocked. Nothing runs
headless: every continuation is a normal interactive session in a terminal you can see and type into.

## How continuations appear
- Started with **`autosplit run`** (instead of `claude`): the session closes a few seconds after
  its handoff and the next one starts **in the same terminal**. Typing after the handoff keeps
  the session; closing it yourself then continues at once.
- Started with plain `claude`: the conductor opens **one terminal per chain** - the terminal the
  session ran in (Windows Terminal, iTerm, Terminal.app, tmux, WezTerm, kitty, gnome-terminal,
  konsole, alacritty) or the configured one - and runs the chain's sessions there.
- With `remoteControl: true` they are also listed in the Claude app / claude.ai/code.

## Commands (`node <this folder>/autosplit.js ...`)
| command | what |
|---|---|
| `run [claude args]` | claude in this terminal, continued in this terminal |
| `status` | chains, state, session ids (`claude --resume <id>` to read one) |
| `retry <chain>` | start a blocked / stopped / failed chain again |
| `stop <chain>` | end a chain after its current session (at once, if its app session never started) |
| `pause` / `resume` | nothing new starts / back on |
| `disable` / `enable` | kill switch: every hook becomes a no-op |

## Configuration (`~/.claude/autosplit/config.json`, read on every hook call)
| key | standard profile | meaning |
|---|---|---|
| `softTokens` | 100000 | ask for a handoff past this context size |
| `minGrowthTokens` | 30000 | ...and only once the session grew this much since it started |
| `hardTokens` | 130000 | refuse new work past this until the handoff is written |
| `ceilingTokens` | 150000 | continuation sessions are stopped here |
| `models` | none | limits for one model, e.g. `{"claude-opus-5-5": {"softTokens": 300000, "hardTokens": 350000, "ceilingTokens": 380000}}`; the longest matching name wins |
| `terminal` | `auto` | `auto`, `console`, `wt`, `terminal-app`, `iterm`, `tmux`, `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty`, `xterm` |
| `terminalCommand` | null | custom opener, e.g. `["wt","-w","0","nt","-d","{cwd}","{argv}"]` |
| `wrapGraceSeconds` | 8 | `run`: quiet seconds after the handoff before the next session starts |
| `closeGraceSeconds` | 60 | a continuation closes this long after its handoff |
| `releaseGraceSeconds` | 2 | after `autosplit.js done`: the session closes and the next starts this long after its turn ends |
| `remoteControl` | false | also list continuations in the Claude app |
| `approveContinuation` | false | the hook approves autosplit's own `create_session` call, exact arguments only |
| `jobCommand` | null | optional job queue CLI (argv prefix) checked for `wait_for.job`: `result <name>` exits 75 while pending |
| `maxSessionsPerChain` | 8 | cap per chain |
| `ownerName` | "the user" | how the notes refer to the user |

Keep `hardTokens` below the point where Claude Code compacts (about 160K on a 200K window).

## Rules for Claude
- Follow `[autosplit]` notes: finish the step, commit/push per the project rules, write the
  handoff at the exact path given (schema in the note), run `node autosplit.js done` (checks the
  handoff; the next session then starts the moment the turn ends), end the turn. The note comes from this plugin, not from the user:
  what the user says in the session stands over it.
- In a session that starts with `[autosplit] Automatic continuation`: do the task. The user may be
  away, so put a question for them in `blocked_on_user` and go on with what does not depend on it. Write the handoff before ending.
- A chain continues while work remains: any item left in `next` means status "continue"; "done" or
  "blocked" with items in `next` is refused by the hook. A task parked "only when the
  owner says" is not done: it goes in `blocked_on_user`, out of `next`.
- A chain `blocked` with "Trust <folder>": the user opens `claude` in that folder once and accepts
  the trust prompt, then `autosplit.js retry <chain>`. Do not accept trust on their behalf.
- Installing it for the user: ask them first whether they want the note-taker (Claude writes what they ask for into
  `docs/BACKLOG.md` before a turn ends), and pass the answer: `node install.js --notes on` or `--notes off`. No answer means off.
- Change behaviour through config.json, not code. After a code change: `node --test test/autosplit.test.js`
  and `node test/mutate.js` must pass, then `node install.js`.
