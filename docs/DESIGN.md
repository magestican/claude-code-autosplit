# Why autosplit works the way it does

This document records the decisions behind autosplit and the measurement behind each one. Read it before you change a limit or remove a guard. The constraint behind all of it: a session's context grows until something stops it, and each turn pays to carry that context.

## Plain code conducts, and the model plans

Only the working session knows what is finished and what matters next, so that model writes the handoff. A local model tried on real handover notes got its facts right, but it found one task out of about five. The conductor stays plain code: it starts sessions, counts them and enforces caps.

## A soft note is not enough

The first end-to-end run showed models ignoring the note. One session called it suspicious and carried on to 252K. Two things fixed that:

- The rule section in `CLAUDE.md` says that the notes are the user's own rule.
- `PreToolUse` refuses new tool calls past the hard limit until the handoff exists.

That refusal is the real guard. It reads one small state file, and the whole hook takes about 45 ms per call on the Windows machine where it was measured.

## Limits come from a simulation

`research/threshold-sim.mjs` replays real transcripts and splits them at a chosen size. In the first run, a session on a large window saved most when split near 200K to 250K, and the `large` profile comes from that. At 140K or below, a pessimistic restart made things worse, because the fresh session soon passed the limit again and handed over in a loop.

That run priced a cache read at a tenth of an input token for every model and started a fresh session at 67K. In December 2026 a cache read costs a twentieth on Opus 5.6, Opus 5.5 and Sonnet 5.6, a fortieth on Fable 5.2, and a tenth on Haiku 5.5, which also charges five times as much for prompts over 100K. On the machine it was measured on, sessions now start near 108K. Replaying newer sessions did not help either, because autosplit had already cut them. So `--endless` builds one long job per model from the growth of that model's own turns. Extra cost against the cheapest size, normal / pessimistic restart:

| Handover at | Opus 5.6 | Opus 5.5 | Fable 5.2 |
|---|---|---|---|
| 240K | 18.7 / 61.9 % | 1.9 / 15.3 % | 9.3 / 31.6 % |
| 280K | 6.8 / 24.8 % | 0.0 / 3.5 % | 2.7 / 13.3 % |
| 320K | 2.2 / 11.2 % | 1.2 / 0.3 % | 0.8 / 5.5 % |
| 350K | 0.6 / 6.0 % | 3.1 / 0.0 % | 0.0 / 3.1 % |
| 400K | 0.0 / 1.6 % | 7.3 / 1.7 % | 0.5 / 0.9 % |

The best size differs per model, which is why `config.models` exists. The Opus 5.6 column is the weakest: it rests on 4,883 turns from 3 days. Claude Code compacts near 400K by default, so a hard limit above that is never reached.

`minGrowthTokens` exists for the same reason. A fresh session can start at 67K to 90K before any work, depending on your `CLAUDE.md` files and plugins. Without a growth requirement, it would hand over at once.

The `standard` profile is a separate decision. A 200K window compacts near the top, so its limits sit below that point, even though the simulator shows little saving there. That profile protects context, not money.

## Continuations stay visible

The first version ran continuations headless. That was the wrong call for a tool working on your code while you are away: you cannot see or correct a session you cannot find. Each continuation is now an ordinary interactive session in a terminal or the Claude app, and typing into one takes it over. Headless mode exists only for tests.

## Chains stop themselves

Unattended work needs limits that do not depend on the model behaving. The conductor caps sessions per chain and per day. Chains in one folder take turns; chains in different folders run side by side, with no cap on how many. The goal is repeated word for word in every continuation so that it cannot drift. Only a person can answer `blocked_on_user`, so a chain stops there instead of guessing. A usage limit pauses the chain and retries later.

## The hook fails open

If the hook hits an error, the session carries on as though autosplit were absent. A broken tool should cost you a split and never your session. `autosplit.js disable` is the kill switch, and it works by checking for one file.

## Limits and hooks are tested by breaking them

A limit in the autosplit hook only protects a session if a test notices when it goes missing. `test/mutate.js` copies the code, removes each guard in turn, and checks that a test then fails. A new guard needs an entry there.

## What the last session writes is not the user's word

A handoff is written by a model, and its text goes into the next session's prompt. The prompt puts that text between marks, says who wrote it, and says that it gives no permission the user or the project rules have not given. This lowers the risk of an instruction riding along in a handoff. It cannot remove it, because the next session still has to act on the task it is given. A step the user kept for themselves goes in `blocked_on_user`, and a handoff that lists such a step as a next task is refused. A handoff title also reaches the command that opens a terminal, so only letters, digits and plain punctuation pass.

## Going on in bypassPermissions is opt-in

A continuation never gets a wider permission mode than the session it came from. `bypassPermissions` still deserves its own switch: choosing it for a session you are watching is not the same as choosing it for one you are not. Without `allowBypassPermissions` such a chain stops with status `blocked` and names the setting. A session in the Claude app gives its own mode to the next one, so the same switch is read before autosplit asks for that next session.

## Approving its own continuation is opt-in

An app chain calls `create_session` to continue, and that call asks for approval even when nobody is watching. With `approveContinuation` on, the PreToolUse hook answers `allow`, but only when the session, the tool and every argument match what the chain is waiting for. A changed prompt, an added permission mode, a sub-agent or a second call all get the normal check. A blanket `permissions.allow` rule would have been simpler, and it would also have approved any other session the model chose to start. It stays off by default, because a tool you install should not answer permission prompts until you have asked it to.

A permission dialog can also come from Claude Code's own `PermissionRequest` path rather than `PreToolUse`. A PreToolUse allow was measured not to stop that card: 13 of 30 such calls waited up to 5.9 hours. So with `approveContinuation` on, the installer also wires a `PermissionRequest` hook. It makes the same exact check for `create_session`. For `archive_session` it answers only when autosplit asked this session to close the one before it, and only for that session's id. The id of a chain's very first session is not known to autosplit, so there it accepts any id except the session's own. Until 1.3.0 this hook looked at the tool name alone, and the installer added allow rules for both tools; a security review by the maintainer of buildwithclaude pointed that out.

## A chain waits without a session

A session that can only wait for a queued job or a clock time used to hand off the same task unchanged, and each such session cost a full start. Chains that did this twice ended as `stuck` although nothing was wrong. The handoff now carries the wait (`next[0].not_before`, `next[0].wait_for.job`), and the conductor waits with no session running. Checking a job goes through `jobCommand`, an argv prefix, so autosplit knows nothing about any particular queue: exit 75 means pending, 76 means look at it, anything else means ended. A checkup starts at most one session per 15 minutes for the same job, because a queue may report it for several minutes in a row.

A later item marked `independent` runs while `next[0]` waits, so a wait does not block work that does not depend on it.

## A session says when it is finished

Waiting for a quiet transcript before starting the next session is safe but slow, since the session may still be talking. `autosplit.js done` lets the session say it is finished. It checks the handoff first and reports what is wrong, so a broken handoff is fixed while the session can still fix it. After it passes, the next session starts `releaseGraceSeconds` after the turn ends.

## Sessions that stopped are made visible and recovered

- A session past the limit that stopped on a background task may never be woken. After `strandedMinutes` of silence a recovery chain starts; a handoff from the session replaces it.
- A same-task, no-change session delays the next start with a growing backoff, and only `maxStuck` in a row end the chain. A fixed cap of two with no delay ended chains that were only waiting.
- After a machine restart a wrapper claimed before the boot is treated as gone and the chain is queued again; the cut-off session is resumed with a note.
- One folder is taken in turns: two chains in one checkout would write over each other's work, so the chain that waited longest goes first.
- In the app, the continuation archives its parent (`handshake.js`) so idle sessions do not hold slots; a continuation whose first prompt never arrives is reported after `unstartedAfterMinutes`.

## What is not done

- Folder trust is left to you unless you set `autoTrustFolders`. Without it autosplit will not accept that prompt on your behalf, so a chain in an untrusted repo goes `blocked`. A model writes the handoff, and the handoff names the next folder. So `true` covers only the repo the chain began in and its worktrees. Any other folder has to be in the list you write yourself.
- No text from a handoff goes through `cmd.exe`. Where npm installed `claude` as a `.cmd` file, autosplit reads that file for the program it starts and starts the program itself. If it cannot read one, the chain stops and says so.
- No study shows whether work done across a split is better or worse than work done in one long session. The simulator only prices tokens.
- The Linux test suite runs in containers with a fake `claude`, and no real terminal window has been opened there. macOS has not been run at all.
