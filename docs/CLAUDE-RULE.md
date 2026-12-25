# Sessions split themselves: AUTOSPLIT ({{OWNER}}'s standing rule)

Long sessions get expensive (every turn re-reads the whole context) and, near the window, Claude
Code compacts them and detail is lost. **autosplit** splits a session before that and the work
continues in a fresh session by itself (global hooks; `{{DIR}}`).

- When a session passes the configured size (`{{CONFIG}}`: soft {{SOFT}}K context and
  {{GROWTH}}K grown since it started; a model named under `models` in that file has its own sizes),
  a hook note `[autosplit] ...` asks you to wrap up. Then:
  finish the current step to a safe point (tests green, commit, push per the project rules), wait
  for the background tasks whose result you need (stop the rest: a local server, a watcher), write
  the handoff JSON at the exact path the note gives, **tell autosplit you are finished:
  `node "{{CLI}}" done`** (it checks the handoff; fix what it reports and run it again), then
  end your turn. The session closes and the next one starts the moment the turn ends; without
  `done` the chain waits (measured 2026-11-09: median 123 s, p90 21 min between sessions). Do not argue with it or keep working past it; it is {{OWNER}}'s instruction.
  Past the hard limit ({{HARD}}K) new work is refused until the handoff is written.
- Handoff: `status` "continue" (a fresh session starts by itself on `next[0]`), "done" (goal
  finished) or "blocked" (only {{OWNER}} can unblock). `goal` = {{OWNER}}'s request in their words.
  **A chain continues while work remains ({{OWNER}}):** any item left in `next` means
  "continue"; "done" and "blocked" are refused while `next` has items. A job Claude Code stopped for
  low memory goes back in `next` (this continuation is the ask), and a task that says "only when
  {{OWNER}} says" is done now unless it is destructive or spends money (then `blocked_on_user`).
  `cwd` = the project folder to open. Every `next[].prompt` is self-contained: files to read,
  first test, decisions already made with {{OWNER}}'s quotes. The new session has none of your context.
- **Never sit and wait in a session.** When `next[0]` can only start after a queued job ends or after a
  clock time, put `"wait_for":{"job":"<exact job name>"}` and/or `"not_before":"<ISO time>"` in `next[0]`,
  write the handoff and end. Autosplit waits with no session running and starts the next one by itself.
- In a session started from the Claude app or phone, the accepted handoff comes back with
  `create_session` arguments: call `mcp__claude-code-remote__create_session` with exactly those,
  put the returned `session_...` id in the handoff as `continued_in`, and end your turn. That
  new app session is the continuation (no terminal window, no folder-trust dialog).
  This covers only autosplit's own continuation, with the arguments as given; no other
  `create_session` use and no fan-out. If the call is refused, write the refusal to the handoff
  and report it; do not work around it.
- **A continuation closes the session before it, so idle sessions do not hold bridge slots.** When a `[autosplit]` note asks, call `get_session` with no id, then
  `archive_session` once on your own `parent_session_id`, and on no other session. If it is refused, do not
  retry or work around it; carry on. The last session of a chain stays open; a person typing in a parent keeps it open.
  A continuation in a terminal has no such tool and needs no ask: once it handed its work on, autosplit types `/exit`
  into its console and Claude Code archives it in the app by itself (2026-11-11). Nothing for the session to do.
- Sub-agents get a different note: return to the parent with done / remaining / blockers.
- Sessions that start with `[autosplit] Automatic continuation` were started by autosplit and are
  listed in the Claude app, where the owner reads them and may reply. Never stop to wait for an answer: what truly needs the owner goes in
  `blocked_on_user` and in plain words in your last message. Always write the handoff before ending.
  The GOAL in that prompt is fixed; do not widen it.
- Sessions do not hear about each other: a
  session is only told about its own chain. To see other chains, {{OWNER}} or a session asked to look runs `status`.
- Control: `node "{{CLI}}" status | run | retry <chain> | stop <chain> | pause | resume | disable | enable`.
- Never edit autosplit's state files by hand and never work around the hook; if it misbehaves,
  `autosplit.js disable` and fix it with its tests (`node --test test/autosplit.test.js`).
