# autosplit for Claude Code

[![Listed in buildwithclaude](https://img.shields.io/badge/listed_in-buildwithclaude-d97757)](https://buildwithclaude.com/plugin/autosplit)
[![Listed in awesome-claude-code-toolkit](https://img.shields.io/badge/listed_in-awesome--claude--code--toolkit-8a63d2)](https://github.com/rohitg00/awesome-claude-code-toolkit#ecosystem)
[![Listed on ClaudePluginHub](https://www.claudepluginhub.com/badge/magestican-autosplit)](https://www.claudepluginhub.com/plugins/magestican-autosplit)

autosplit ends a Claude Code session before its context gets expensive or compacts, then continues the remaining work in a fresh session. You do not paste a handover or re-explain anything. Each continuation is a normal interactive session that you can watch and type into.

<p><picture>
  <source media="(max-width: 600px)" srcset="docs/split-phone.png">
  <img src="docs/split.png" alt="Two terminal windows. In session 1, autosplit says the context is 104K, asks for a handoff file and accepts it. Session 2 then opens by itself with the goal, what session 1 did, and its first task: show overdue tasks in red.">
</picture></p>

The picture shows autosplit's own output from a scripted run on a small example project. I shortened it where you see "…".

autosplit is a set of Claude Code hooks written in plain Node. It has no dependencies, makes no network calls of its own and sends no telemetry. This is an independent project, not affiliated with or endorsed by Anthropic.

## Plain Claude beside Claude with autosplit

Both sides did the same job: read 40 long logs in order and write a note about each, under 12 rules given once at the start.

<p><picture>
  <source media="(max-width: 600px)" srcset="compare/results/side-by-side-phone.png">
  <img src="compare/results/side-by-side.png" alt="Two panels, each with a chart of the context size and the last note of the job. Plain Claude: 10 compactions, done at 44 minutes. Claude with autosplit: 6 handoffs, done at 61 minutes. Both made 40 of 40 notes and kept 12 of 12 rules.">
</picture></p>

The result was a tie. In all six runs every note was written and no rule was broken, however often the session was cut. autosplit was slower, with an average of 52 minutes against 40, and the cost was about the same.

<details>
<summary>All six runs</summary>

A cut is a compaction or a handoff to a new session.

| Run | Cuts | Rules still there after every cut | Rules kept in every note | Notes | Cost | Time |
|---|---|---|---|---|---|---|
| Plain Claude, run 1 | 11 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.45 | 40 min |
| Plain Claude, run 2 | 10 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.36 | 44 min |
| Plain Claude, run 3 | 13 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.82 | 36 min |
| With autosplit, run 1 | 5 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $5.57 | 43 min |
| With autosplit, run 2 | 6 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.28 | 61 min |
| With autosplit, run 3 | 6 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.83 | 51 min |

</details>

So Claude Code's own compaction kept this ask as well as autosplit did. The [comparison folder](compare/README.md) says how it was measured and what it cannot show.

## Hand over a large job once

You give Claude a large piece of work, and autosplit keeps it going in one clean session after another. In my own daily use, Claude rarely loses focus this way. That is my experience and not a result of the test above, where plain Claude also finished without being told to go on.

A chain stops after 8 sessions by default. For a longer job, raise `maxSessionsPerChain`.

## One session at a time, no sub-agents

autosplit starts no sub-agents. It works through a large job in one session after another. To see how sub-agents compare with a single session, I gave both the same job. autosplit was on neither side.

<p><picture>
  <source media="(max-width: 600px)" srcset="compare/results-subagents/side-by-side-phone.png">
  <img src="compare/results-subagents/side-by-side.png" alt="Two panels with a chart of the context size over the job. One session: 3.77 dollars, 7 minutes, 7.3 million tokens, context up to 264K. With 3 sub-agents: 2.79 dollars, 3 minutes, 3.0 million tokens, each sub-agent up to about 100K.">
</picture></p>

**The sub-agents won, on a job that was split at the very start.** Over three runs a side they cost 23 % less on average and finished in less than half the time, with no mistakes found on either side. I had expected them to cost about three times as much. [All six runs, and what they cannot show](compare/SUBAGENTS.md).

The job was 24 logs that have nothing to do with each other, so it divides cleanly. Everything a sub-agent had to know fitted in its first message, because the session had done nothing yet. The single session read its context again on every call while it grew to as much as 264K, and each sub-agent stopped near 100K.

A sub-agent started halfway or late in a session is another case, which I have not tested. It needs what the session has learned by then, so it gets a copy of that context or reads the same files again.

Sub-agents do add up when they repeat each other's reading. Each one pays for its own context, so every extra agent that loads the same material adds that cost again. In my own transcripts of the 30 days to 31 December 2026, sub-agents came on top of the main session like this:

| Sub-agents in the session | Sessions | Their cost on top of the main session (median) |
|---|---|---|
| 2 to 4 | 7 | 49 % |
| 5 to 9 | 5 | 114 % |

That table is not a comparison, because the main session would have paid something to do the same work itself. Half of the 65 sub-agents behind it started at 110K of context or more. In the test they started at 17K.

- **Use sub-agents** when the parts are independent, when you need the answer faster, or when a side task would fill your session with logs you never read again.
- **One session after another** is meant for work where each step builds on the one before. I have not tested sub-agents on that kind of job.
- **autosplit does not forbid them.** If Claude starts one, autosplit measures it and tells it to report back when it grows too large.

To measure your own, run `node research/subagent-cost.mjs 30`. It only reads `~/.claude/projects`.

## How a split works

1. A hook reads the context size of the session from its transcript after each tool call.
2. Past the soft limit, a note asks Claude to finish the current step, commit, and write a handoff file: the goal, what is done, and the next tasks.
3. Past the hard limit, the hook refuses new tool calls until that handoff exists. Models sometimes ignore the polite note, so the refusal is what makes it reliable.
4. The handoff starts a chain. A fresh session opens with the goal and its first task, works, and hands off again if it needs to.
5. The chain ends when a session reports `done`, or stops when it reports `blocked`, since only you can answer that. It also stops at the caps below.

## Why split at all

Every turn sends the whole conversation back to the model. A 300K session pays to re-read 300K on each turn, even if the turn only runs `ls`. Prompt caching makes each read cheap, but thousands of cheap reads add up.

I measured 30 days of my own Claude Code transcripts, up to late October 2026: 588 sessions and the sub-agents they started, about 105,000 turns in all. The average turn carried 237K tokens of context. At the price of Opus 5.6, where a cache read costs a twentieth of a normal input token, about 56 % of the cost was cache reads. Cache writes were about 31 % and output about 13 %. Opus 5 and older charge a tenth for a cache read, and at that price the same tokens come out at 72 % cache reads.

Splitting has a cost too, because a fresh session has to load its instructions and find its place. The simulator in this repo cuts one long job at a fixed size, with two guesses about that restart. This table uses the 30 days to 25 December 2026, 91,513 turns I ran on Opus 5.5. Each figure is the extra cost compared with the cheapest size in its column.

| Split at | Normal restart (30K reload, 8 turns) | Pessimistic restart (60K reload, 20 turns) |
|---|---|---|
| 180K | 29.4 % more | no room left to work |
| 200K | 12.6 % more | 68.3 % more |
| 240K | 1.9 % more | 15.3 % more |
| 280K | cheapest | 3.5 % more |
| 350K | 3.1 % more | cheapest |
| 400K | 7.3 % more | 1.7 % more |
| 600K | 28.8 % more | 17.3 % more |

Claude Code already compacts a conversation near 400K by default on a 1M window. Cutting at 280K instead saves about 7 % at best, and with a slow restart it costs slightly more. So on these models, price is a weak reason to split early. The better reason is that you leave with a written handoff before compaction summarises the session for you.

Read the table with care:

- It is a simulation of one heavy user, not a controlled trial. My sessions on that model start at about 108K before they do any work, and a heavy start pushes the best size up.
- It prices tokens and says nothing about whether the work got better or worse.
- Splitting far too early costs more than splitting late.

You can run the simulator on your own transcripts. It only reads `~/.claude/projects`, and it prints a table for each model you use a lot. With many transcripts it takes a few minutes:

```
node research/threshold-sim.mjs 30 --endless
```

On a 200K window, the only reason to split is to protect your context. autosplit installs with limits of 100K to 130K, so that you leave before compaction summarises your session. In the comparison above compaction lost none of the rules, so do not expect a gain on every job. Sizes that small can cost more than they save.

## Install

There are two ways: as a plugin, or with the installer.

### As a plugin

You need Node 20 or newer on your PATH, because the hooks run as `node`. On Claude Code 2.1.275 or later, one command in a session adds the marketplace and installs the plugin:

```
/plugin install autosplit --marketplace magestican/claude-code-autosplit
```

On an older version, use two:

```
/plugin marketplace add magestican/claude-code-autosplit
/plugin install autosplit@magestican
```

Then start a new session. The plugin brings the same hooks as the installer. It does not edit `settings.json` hooks or `CLAUDE.md`: the hook sends the rule at the start of each session. The first session writes `~/.claude/autosplit/config.json` with the `standard` limits for 200K windows.

`install.js` does four things that the plugin does not:

- It registers the Windows scheduled task at logon. With the plugin, a chain that was waiting before a reboot continues when you next open Claude Code.
- It runs the test suite before it installs anything.
- It takes `--profile large` and `--owner`. With the plugin, copy the Large column under [Configure](#configure) into `config.json`, and set `ownerName` there.
- It turns off compaction of idle sessions. With the plugin, that setting stays as you have it.

The commands on this page start with `node autosplit.js`, and that file is inside the plugin's folder. Ask Claude for the autosplit status and it runs the command, because the rule names the full path.

Third-party marketplaces do not update by themselves unless you turn that on in `/plugin`. To update by hand, run `claude plugin update autosplit@magestican` in your shell.

To remove it, run `/plugin uninstall autosplit@magestican`. Your data stays in `~/.claude/autosplit/`. If you ran `install.js` as well, the plugin copy does nothing, so no session is measured twice.

### With the installer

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

Read this before you install, because the hooks run in every Claude Code session you start. This is the installer's list; a plugin install changes only the third item:

- **`~/.claude/settings.json`:** adds one hook command on five events. A backup goes to `~/.claude/backups/` first.
- **`~/.claude/CLAUDE.md`:** adds a marked rule section telling Claude how to follow the notes, also backed up. The text is in `docs/CLAUDE-RULE.md`. It tells Claude that the notes are your own rule, because models otherwise treat them as a suspicious injection.
- **`~/.claude/autosplit/`:** holds config, chains, handoffs and logs. Handoffs contain task text from your sessions, and they stay on your disk.
- **Windows only:** registers a scheduled task named "Claude Autosplit Conductor" that starts at logon.

## Risks you accept

- **Continuations run without you.** A chain can spend usage while you are away. The caps are 8 sessions per chain and 30 per day, and you can change them. Chains in one folder take turns, but chains in different folders run at the same time, and nothing limits how many. (Earlier versions of this page promised at most 2 at once. That was wrong.)
- **Continuations inherit the permission mode of the session they came from.** The exception is `bypassPermissions`: a chain from such a session stops and says so, unless you set `allowBypassPermissions` to `true`. Then it keeps making changes without asking until it finishes or hits a cap.
- **A handoff can lose context.** The new session knows only what the handoff says. Good handoffs quote your decisions, but a model can still leave something out.
- **Claude Code can change underneath it.** autosplit reads transcripts and hook payloads, and an update could change either one. If the hook hits an error, it lets the session carry on normally.

To turn everything off at once, run `node autosplit.js disable`. Every hook then does nothing until you run `enable`.

<a name="use-it"></a>

## Usage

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

Sessions running through the Claude app or remote control continue as another app session, using `create_session`. The new session then archives the one before it so that idle sessions do not hold bridge slots. That call needs `mcp__claude-code-remote__archive_session` in your `permissions.allow`. The installer does not add it, so that choice stays with you. Without it, the call asks for your approval, or with `approveContinuation` on the hook answers for that one call. If it is refused, the old session simply stays open.

Each of those `create_session` calls asks for your approval, so an app chain waits until you answer. If you want it to run unattended, set `approveContinuation` to `true`. The hook then approves that one call, and only when the session, the tool and every argument match what autosplit asked for. It is off by default because it answers a permission prompt for you.

A continuation in a terminal has no `archive_session` tool, so it is closed differently: once it has
handed its work on, autosplit types `/exit` into its console (`scripts/type-exit.ps1`, Windows) and
Claude Code's own shutdown archives the session in the app. It is killed only if it has not left
after `exitGraceSeconds`. The last session of a chain and a session you typed into are not asked to
leave, so they stay listed.

## The note-taker

This part is optional and stays off unless you say yes. The installer asks you. With the plugin, Claude asks in your first session.

Chat is lost when a session closes. With the note-taker on, your requests are saved to `docs/BACKLOG.md` in your project, in your own words and dated. If a turn is about to end and one of your messages has no note yet, the hook sends Claude back to write it. That includes messages you send while Claude is working. A session does not hand its work over until the note is there, so the next session can read what you asked for.

- **It notes more than requests.** Every message counts, except a plain question and a short yes or thanks. Some remarks will end up in the file too.
- **It cannot judge the note.** It sees that the file was written after your message, not whether the note is right.
- **It gives up after three tries**, so a session that cannot write the file still ends. It does nothing in plan mode.
- **It costs a little.** Most turns get one more file edit.

To switch the note-taker on or off later, run `node autosplit.js notes on` (or `off`), or tell Claude to. If you set it in `/plugin configure`, change it there.

## Commands

```
node autosplit.js status         # chains, sessions, what needs you
node autosplit.js run [args]     # claude here, continued here
node autosplit.js retry <chain>  # start a blocked, stopped or failed chain again
node autosplit.js bridged <chain> <session_id>  # app sessions: the id create_session returned
node autosplit.js stop <chain>   # end a chain after its current session (at once, if its app session never started)
node autosplit.js release <chain>  # give a waiting chain's terminal back; it stays queued and opens a new one
node autosplit.js migrate <model>  # continuations start on this model, and sessions on another one hand over
                                 # at their next tool call (migrate off: by size only again)
node autosplit.js pause          # nothing new starts (resume: back on)
node autosplit.js disable        # kill switch: every hook becomes a no-op (enable: back on)
node autosplit.js done           # run BY THE SESSION after its handoff: checks it; when the turn ends the
                                 # session closes and the next starts at once (background tasks not waited for)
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

These four can also be set for one model: see [Limits per model](#limits-per-model).

| Key | Default | Meaning |
|---|---|---|
| `maxSessionsPerChain` | 8 | sessions in one chain |
| `maxSessionsPerDay` | 30 | continuations per day |
| `launchGapSeconds` | 30 | spacing between new chains starting; one chain per folder at a time |
| `terminal` | `auto` | or `console`, `wt`, `terminal-app`, `iterm`, `tmux`, `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty`, `xterm` |
| `terminalCommand` | null | your own opener as an argv array, with `{argv}` as an entry of its own, or `{command}`, `{title}` and `{cwd}` inside an entry |
| `wrapGraceSeconds` | 8 | `run`: quiet time after a handoff before the next session |
| `closeGraceSeconds` | 60 | new terminal: quiet time before the window closes |
| `releaseGraceSeconds` | 2 | after the session ran `autosplit.js done`: it closes and the next starts this long after its turn ends |
| `quietSeconds` | 30 | quiet time in the old transcript before the conductor starts the next session |
| `strandedMinutes` | 125 | silence before a recovery chain starts, for a session past the limit that stopped on a background task and never came back |
| `exitGraceSeconds` | 60 | terminal continuations: after `/exit` is typed, wait this long before killing; `null` = always kill |
| `closeRetrySeconds` | 45 | a closed session whose process is still alive after this is checked again: taken back if it got its prompt late, ended if not |
| `model` | null | the model every continuation starts on; `null` = the one the previous session ran |
| `models` | none | limits for one model: see [Limits per model](#limits-per-model) |
| `migrate` | false | `true`: a session on another model than `model` hands over at its next tool call (set by `migrate`) |
| `closePreviousAfterSeconds` | 60 | app sessions: wait before archiving the parent; `null` turns it off |
| `unstartedAfterMinutes` | 30 | app sessions: report a continuation whose first prompt never arrived; `null` = off |
| `jobCommand` | null | optional job queue for `wait_for.job`, as an argv prefix (see below) |
| `waitPollSeconds` | 60 | how often a waiting chain's job is asked about |
| `waitMaxHours` | 12 | a `wait_for` older than this starts the session anyway |
| `stuckBackoffMinutes` / `stuckBackoffMaxMinutes` | 15 / 120 | a session that changed nothing and kept the same next task delays the next start: 15, 30, 60, 120 min |
| `maxStuck` | 6 | that many such sessions in a row end the chain as `stuck` |
| `remoteControl` | false | `true` also lists continuations in the Claude app, and needs a claude.ai login |
| `approveContinuation` | false | `true`: the hook approves autosplit's own `create_session` call (exact arguments only); re-run `install.js` and it also wires a PermissionRequest hook that answers for that call and for closing the session before it. No allow rule is added |
| `autoTrustFolders` | false | accept the folder and project MCP prompts for you: `true` for the repo a chain began in, or a list of folders you trust |
| `answerPermissionDialog` | false | `true`, in WezTerm only: press Enter on the "This folder pre-approves" prompt while its "No" is selected |
| `allowBypassPermissions` | false | `true`: a chain from a `bypassPermissions` session goes on in that mode, unattended; `false`: it stops and says so |
| `ownerName` | `the user` | how the notes refer to you |
| `notes` | false | the note-taker, asked at install: see [The note-taker](#the-note-taker). Change it with `node autosplit.js notes on` or `off` |
| `notesFile` | `docs/BACKLOG.md` | the file it checks; the same file name in another folder of the project counts too |

`--soft <K>` and `--hard <K>` on `install.js` change the sizes without editing the file.

### Limits per model

Cache prices and window sizes differ between models, so a model can have its own limits. Add it under `models` in `~/.claude/autosplit/config.json`:

```json
"models": {
  "claude-opus-5-5": {
    "softTokens": 300000,
    "hardTokens": 350000,
    "ceilingTokens": 380000,
    "minGrowthTokens": 100000
  }
}
```

The name is a model id or the beginning of one. When two names match, the longer one wins. An entry can set the four sizes above, `renudgeTokens` and `migrate`. Anything it leaves out comes from the general settings. The `migrate <model>` command moves all sessions to one model; set `migrate` to `false` here and sessions on this model are left where they are.

The hard limit must be above the soft limit, and the ceiling above the hard limit. An entry that breaks this is not used, and `node autosplit.js status` says why. For the others, `status` prints the limits in use.

I use 300K and 350K for this model on a 1M window. Keep the hard limit below the size where Claude Code compacts your sessions.

## Waiting chains and independent items

A chain can wait with no session running. When `next[0]` can only start after a clock time or after a
job you queued elsewhere ends, the handoff says so in that item: `"not_before": "<ISO time>"` and/or
`"wait_for": {"job": "<exact job name>"}`. `status` prints what a chain waits for, and `retry` clears the wait.

`wait_for.job` is only checked when `jobCommand` is set. It is the argv prefix of your queue's CLI, for
example `["python", "/opt/jobq/jobq.py"]`. autosplit runs `<jobCommand> result <name>` every
`waitPollSeconds` and reads the exit code:

| exit | meaning |
|---|---|
| 75 | the job is still queued or running: keep waiting |
| 76 | the job is stuck or late: start a session so it can look (at most once per 15 minutes for the same job, and once per 2 hours for the chain's other jobs) |
| anything else | the job ended: start the session |

If the command prints JSON with `"phase": "done"`, the job counts as ended whatever the exit code (a queue may
exit with the job's own code, and a job can itself end with 75). A command that does not answer within 30
seconds counts as pending.

Without `jobCommand` a `wait_for` is ignored and the session starts at once (a `not_before` still waits).

While `next[0]` waits, a later item marked `"independent": true` that does not wait itself starts first.
The waiting items stay queued and are handed to that session word for word.

## Good to know

- **A chain continues while work remains.** A handoff with items in `next` must say `"continue"`; the hook
  refuses `"done"` or `"blocked"` with items left, and a `next` item parked on the owner's word.
- **`autosplit.js done`.** The session runs it after writing its handoff. It checks the handoff and reports
  what to fix; once it passes, the session closes and the next one starts `releaseGraceSeconds` after the
  turn ends, without waiting for the usual quiet time.
- **One chain per folder.** Chains in the same folder take turns; a chain in another folder starts at once.
- **Restarts.** A machine restart does not end a chain. A wrapper claimed before the last boot is treated as
  gone, the chain is queued again and the cut-off session is resumed with a note. A terminal closed while the
  machine is up still stops its chain.
- **Stuck sessions.** A session that changed nothing in its folder and kept the same next task delays the
  next start (see `stuckBackoffMinutes`); `maxStuck` such sessions in a row end the chain as `stuck`.
- **Hard limit.** Models sometimes ignore the soft note; the hard limit enforces it. Pick `hardTokens` below
  your compaction point.
- **Idle compaction.** Claude Code also compacts a large chat that sits idle for about an hour, which can happen
  while a session waits for a job. The installer sets `"idleCompaction": false` in `~/.claude/settings.json`. A value
  you set yourself is kept, and uninstall leaves the setting as it is.
- **Updates.** A `run` wrapper that finds newer code on disk hands its chain to a fresh wrapper between two sessions.
- **Startup size.** A fresh session starts with Claude Code's own system prompt and your CLAUDE.md files
  (often 50-90K); `minGrowthTokens` stops a fresh session from handing over at once.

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
- **Linux:** the test suite passes in containers on Node 20 and 22, with a fake `claude`. Those runs were made on 1.0 and have not been repeated since. Install, re-install and uninstall also ran there as a non-root user with no git identity. No real Claude session or terminal window has run on Linux yet.
- **macOS:** nothing has been run. The terminal openers have unit tests that only check the command each one builds. Reports and fixes are welcome.
- **`approveContinuation`:** tests feed the hook its input and cannot see the approval dialog, so they prove the answer it gives and not that the dialog stays away.
- **Closing a terminal continuation with `/exit`** is implemented for Windows only (`scripts/type-exit.ps1`); elsewhere the session is ended with SIGTERM.
- **Folder trust:** interactive Claude asks whether you trust a folder the first time it runs in a git repo. A chain in such a repo goes `blocked`. Open `claude` there once, accept, then run `retry`. autosplit accepts that prompt for you only if you set `autoTrustFolders`. `true` covers the repo the chain began in and its worktrees. A list such as `["C:/code"]` also covers those folders and everything below them. A handoff that names any other folder stops the chain and asks you. The setting also approves the MCP servers in that folder's `.mcp.json`.

## Tests

```
node scripts/gate.js                 # every test, seven parts at once, with a fake claude
node test/mutate.js                  # breaks each guard on purpose and proves its test then fails
sh test/e2e.sh [model]               # real sessions with tiny limits; this one spends real usage
```

The rows live in `test/mutations.js`. Suite test MU1 fails when a row's anchor is no longer in its file, so a
reworded line cannot leave a guard unproven (`mutate.js` would only print SKIP for it).

`docs/DESIGN.md` explains the decisions behind the limits. Issues and pull requests are welcome. Please change a guard together with its test.

## Files

| file | what |
|---|---|
| hook.js | the one global hook (PreToolUse, PostToolUse, Stop, UserPromptSubmit, SessionStart); fails open |
| conductor.js | runs chains: opens a terminal per chain, retries, caps, usage limits; exits when idle |
| wrap.js | `autosplit run`: sessions one after another in the current terminal |
| terminals.js | detects the terminal a session runs in and opens new windows/tabs |
| notes.js | the note-taker: what counts as a message to note, the check, the question at install |
| lib.js | config, transcript reading, handoff schema, chain/state files |
| autosplit.js | the control CLI |
| closer.js | ends a finished plain session (ran `done`, no wrapper) once its continuation has its first prompt |
| handshake.js | app sessions: the continuation archives the parent it replaced |
| permission-request.js | PermissionRequest hook, wired only when `approveContinuation` is on |
| install.js | installer / uninstaller |
| .claude-plugin/, hooks/ | the plugin manifest, its marketplace and its hooks |
| SKILL.md | what Claude needs to know to operate it |

## Licence

MIT. See `LICENSE`.
