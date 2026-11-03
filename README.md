# autosplit for Claude Code

autosplit ends a Claude Code session before its context gets expensive or compacts, then continues the remaining work in a fresh session. You do not paste a handover or re-explain anything. Each continuation is a normal interactive session that you can watch and type into.

It is a set of Claude Code hooks written in plain Node. It has no dependencies, makes no network calls of its own and sends no telemetry. This is an independent project, not affiliated with or endorsed by Anthropic.

## How a split works

1. A hook reads the context size of the session from its transcript after each tool call.
2. Past the soft limit, a note asks Claude to finish the current step, commit, and write a handoff file: the goal, what is done, and the next tasks.
3. Past the hard limit, the hook refuses new tool calls until that handoff exists. Models sometimes ignore the polite note, so the refusal is what makes it reliable.
4. The handoff starts a chain. A fresh session opens with the goal and its first task, works, and hands off again if it needs to.
5. The chain ends when a session reports `done`, or stops when it reports `blocked`, since only you can answer that. It also stops at the caps below.

## Why split at all

Every turn re-sends the whole context. A 300K session pays to re-read 300K on each turn, even if the turn only runs `ls`. Prompt caching makes each re-read cheap, but thousands of cheap re-reads add up.

I measured this on my own Claude Code transcripts over 30 days: 588 sessions, 105,000 turns, priced by Opus API weights. Cache reads were 72 % of the weighted cost, and the average turn carried 237K of context. The carrying cost far more than the work.

I then replayed 663 of those sessions in a simulator and split each one at a fixed size. The two savings columns use different guesses about what a restart costs:

| Split at | Normal restart (30K reload, 8 turns) | Pessimistic restart (60K reload, 20 turns) |
|---|---|---|
| 120K | 6.9 % | -1166 % (handover loop) |
| 140K | 25.3 % | -73 % |
| 160K | 30.8 % | -4.5 % |
| 200K | 33.3 % | 18.9 % |
| 250K | 32.0 % | 24.4 % |
| 300K | 29.6 % | 24.4 % |

Read that table with care:

- It is a simulation of one heavy user on a 1M context window, not a controlled trial. Your numbers will differ.
- It prices tokens and says nothing about whether the work got better or worse.
- Splitting too early costs more than never splitting, because a fresh session already starts large.

You can run the same simulator on your own transcripts. It only reads `~/.claude/projects`:

```
node research/threshold-sim.mjs 30
RELOAD=60000 REORIENT=20 node research/threshold-sim.mjs 30
```

On a 200K window the main benefit is different. The installed defaults split at 100K to 130K so that you leave before compaction summarises your session and detail is lost. At those sizes the simulator shows little saving, or a loss, so treat this as protection for your context and not as a way to spend less.

## Install

You need Claude Code and Node 20 or newer.
```
git clone https://github.com/magestican/claude-code-autosplit ~/.claude/skills/autosplit
cd ~/.claude/skills/autosplit
node install.js --owner "<your first name>"
```

In PowerShell, clone to `"$HOME\.claude\skills\autosplit"` instead. The installer runs the test suite first and stops if anything fails. The name only appears in the notes Claude reads. The first install uses the `standard` profile for 200K windows. If you work on a 1M window, add `--profile large`.

To remove it, run `node install.js --uninstall`. That removes the hooks, the scheduled task and the rule section, and keeps your data in `~/.claude/autosplit/`.

On Linux and macOS the installer registers no background service. Your next session's hook starts the conductor when it is needed, so a chain queued before a reboot waits until you next open Claude Code. On a Linux machine with no desktop, such as a server over SSH, autosplit has no window to open. Run your sessions inside tmux, or start them with `autosplit.js run`, and the chain continues in that terminal. If neither applies, the chain goes `blocked` and names the command to run.

## What it changes on your machine

Read this before you install, because the hooks run in every Claude Code session you start:

- **`~/.claude/settings.json`:** adds one hook command on five events. A backup goes to `~/.claude/backups/` first.
- **`~/.claude/CLAUDE.md`:** adds a marked rule section telling Claude how to follow the notes, also backed up. The text is in `docs/CLAUDE-RULE.md`. It tells Claude that the notes are your own rule, because models otherwise treat them as a suspicious injection.
- **`~/.claude/autosplit/`:** holds config, chains, handoffs and logs. Handoffs contain task text from your sessions, and they stay on your disk.
- **Windows only:** registers a scheduled task named "Claude Autosplit Conductor" that starts at logon.

## Risks you accept

- **Continuations run without you.** A chain can spend usage while you are away. The caps are 8 sessions per chain, 30 per day and 2 at once, and you can change them.
- **Continuations inherit the permission mode of the session they came from.** If you run with `bypassPermissions`, so do they. A chain started in that mode keeps making changes without asking until it finishes or hits a cap, so start in the mode you would trust unattended.
- **A handoff can lose context.** The new session knows only what the handoff says. Good handoffs quote your decisions, but a model can still leave something out.
- **Claude Code can change underneath it.** autosplit reads transcripts and hook payloads, and an update could change either one. If the hook hits an error, it lets the session carry on normally.

To turn everything off at once, run `node autosplit.js disable`. Every hook then does nothing until you run `enable`.

## Use it

Start Claude through the wrapper if you want continuations in the same terminal:

```
node ~/.claude/skills/autosplit/autosplit.js run
```

An alias keeps that short:

```
alias cs='node ~/.claude/skills/autosplit/autosplit.js run'
```

PowerShell users can put this in `$PROFILE`:

```
function cs { node "$HOME\.claude\skills\autosplit\autosplit.js" run @args }
```

After a handoff, the session closes about 8 seconds later and the next one starts in place. Type something in that gap to keep talking. If you close a session with `/exit`, the chain stops until you run `retry`.

Sessions started with plain `claude` continue in a new window of the same terminal instead, one window per chain. autosplit detects Windows Terminal, iTerm, Terminal.app, tmux, WezTerm, kitty, gnome-terminal, konsole and alacritty, and otherwise uses the operating system default.

Sessions running through the Claude app or remote control continue as another app session, using `create_session`. The new session then archives the one before it so that idle sessions do not hold bridge slots. That call needs `mcp__claude-code-remote__archive_session` in your `permissions.allow`. The installer does not add it, so that choice stays with you. Without it, the old session simply stays open.

Each of those `create_session` calls asks for your approval, so an app chain waits until you answer. If you want it to run unattended, set `approveContinuation` to `true`. The hook then approves that one call, and only when the session, the tool and every argument match what autosplit asked for. It is off by default because it answers a permission prompt for you.

## Commands

```
node autosplit.js status         # chains, sessions, what needs you
node autosplit.js run [args]     # claude here, continued here
node autosplit.js retry <chain>  # start a blocked, stopped or failed chain again
node autosplit.js bridged <chain> <session_id>  # app sessions: the id create_session returned
node autosplit.js stop <chain>   # end a chain after its current session
node autosplit.js pause          # nothing new starts (resume: back on)
node autosplit.js disable        # kill switch (enable: back on)
```

To read any continuation, run `claude --resume <session id>`. The current state is in `~/.claude/autosplit/STATUS.md`, with logs beside it.

## Configure

Settings live in `~/.claude/autosplit/config.json`, which every hook call reads.

| Key | Standard | Large | Meaning |
|---|---|---|---|
| `softTokens` | 100000 | 200000 | ask for a handoff past this size |
| `minGrowthTokens` | 30000 | 100000 | ...once the session has grown this much |
| `hardTokens` | 130000 | 260000 | refuse new work past this; keep it below compaction |
| `ceilingTokens` | 150000 | 360000 | continuations are stopped here |

| Key | Default | Meaning |
|---|---|---|
| `maxSessionsPerChain` | 8 | sessions in one chain |
| `maxSessionsPerDay` | 30 | continuations per day |
| `maxConcurrent` | 2 | chains running at once |
| `terminal` | `auto` | or `console`, `wt`, `terminal-app`, `iterm`, `tmux`, `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty`, `xterm` |
| `terminalCommand` | null | your own opener as an argv array, with `{node}`, `{launcher}`, `{spec}`, `{title}`, `{cwd}` |
| `wrapGraceSeconds` | 8 | `run`: quiet time after a handoff before the next session |
| `closeGraceSeconds` | 60 | new terminal: quiet time before the window closes |
| `closePreviousAfterSeconds` | 60 | app sessions: wait before archiving the parent; `null` turns it off |
| `remoteControl` | false | `true` also lists continuations in the Claude app, and needs a claude.ai login |
| `ownerName` | `the user` | how the notes refer to you |

`--soft <K>` and `--hard <K>` on `install.js` change the sizes without editing the file.

## When not to use it

- **Short sessions.** If you rarely pass 100K, the hook will never do anything for you.
- **Work that depends on a long conversation.** Exploratory design talk does not survive a handoff as well as a task list does.
- **Machines where unattended sessions are not acceptable.** Use compaction, or split by hand.

## Alternatives

- **Built-in compaction** needs nothing installed and keeps you in one session. You do not control what survives, and the session still pays to carry the summary.
- **`/clear` and a handwritten handover** gives you full control, and you have to remember to do it.
- **[claude-auto-handoff](https://github.com/alexknowshtml/claude-auto-handoff)** is a mod that replaces auto-compact: Haiku writes a brief and the session clears in place. Use it if you want one continuous terminal session and your build supports mods. autosplit differs in that the working model writes the handoff, and a chain can run through several sessions until the goal is done.
- **[claude-code-context-handoff](https://github.com/who96/claude-code-context-handoff)** saves context in a PreCompact hook and restores it afterwards, so you stay in the same session.

## What is proven and what is not

- **Used daily on Windows** with interactive, terminal and app sessions. That is where all the real mileage comes from.
- **Linux:** the test suite passes in containers on Node 20 and 22, with a fake `claude`. Install, re-install and uninstall also ran there as a non-root user with no git identity. No real Claude session or terminal window has run on Linux yet.
- **macOS:** nothing has been run. The terminal openers have unit tests that only check the command each one builds. Reports and fixes are welcome.
- **`approveContinuation`:** tests feed the hook its input and cannot see the approval dialog, so they prove the answer it gives and not that the dialog stays away.
- **Sessions that never start** cannot close their parent, and a continuation stuck at startup has no stuck detection on the app path yet.
- **Folder trust:** interactive Claude asks whether you trust a folder the first time it runs in a git repo. A chain in such a repo goes `blocked`. Open `claude` there once, accept, then run `retry`. autosplit will not accept that prompt for you.

## Tests

```
node --test test/autosplit.test.js   # hook, conductor, wrapper and terminals, with a fake claude
node test/mutate.js                  # breaks each guard on purpose and proves its test then fails
sh test/e2e.sh [model]               # real sessions with tiny limits; this one spends real usage
```

`docs/DESIGN.md` explains the decisions behind the limits. Issues and pull requests are welcome. Please change a guard together with its test.

## Licence

MIT. See `LICENSE`.
