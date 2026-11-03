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

`research/threshold-sim.mjs` replays real transcripts and splits them at a chosen size. A session on a large window saved most when split near 200K to 250K. At 140K or below, a pessimistic restart made things worse, because the fresh session soon passed the limit again and handed over in a loop.

`minGrowthTokens` exists for the same reason. A fresh session can start at 67K to 90K before any work, depending on your `CLAUDE.md` files and plugins. Without a growth requirement, it would hand over at once.

The `standard` profile is a separate decision. A 200K window compacts near the top, so its limits sit below that point, even though the simulator shows little saving there. That profile protects context, not money.

## Continuations stay visible

The first version ran continuations headless. That was the wrong call for a tool working on your code while you are away: you cannot see or correct a session you cannot find. Each continuation is now an ordinary interactive session in a terminal or the Claude app, and typing into one takes it over. Headless mode exists only for tests.

## Chains stop themselves

Unattended work needs limits that do not depend on the model behaving. The conductor caps sessions per chain, per day and at once. The goal is repeated word for word in every continuation so that it cannot drift. Only a person can answer `blocked_on_user`, so a chain stops there instead of guessing. A usage limit pauses the chain and retries later.

## The hook fails open

If the hook hits an error, the session carries on as though autosplit were absent. A broken tool should cost you a split and never your session. `autosplit.js disable` is the kill switch, and it works by checking for one file.

## Limits and hooks are tested by breaking them

A limit in the autosplit hook only protects a session if a test notices when it goes missing. `test/mutate.js` copies the code, removes each guard in turn, and checks that a test then fails. A new guard needs an entry there.

## Approving its own continuation is opt-in

An app chain calls `create_session` to continue, and that call asks for approval even when nobody is watching. With `approveContinuation` on, the PreToolUse hook answers `allow`, but only when the session, the tool and every argument match what the chain is waiting for. A changed prompt, an added permission mode, a sub-agent or a second call all get the normal check. A blanket `permissions.allow` rule would have been simpler, and it would also have approved any other session the model chose to start. It stays off by default, because a tool you install should not answer permission prompts until you have asked it to.

## What is not done

- App-path chains have no stuck detection, so a continuation that never starts sits there until you look.
- Folder trust is left to you. autosplit will not accept that prompt on your behalf, so a chain in an untrusted repo goes `blocked`.
- No study shows whether work done across a split is better or worse than work done in one long session. The simulator only prices tokens.
- The Linux test suite runs in containers with a fake `claude`, and no real terminal window has been opened there. macOS has not been run at all.
