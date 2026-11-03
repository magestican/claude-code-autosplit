# Sessions split themselves: AUTOSPLIT ({{OWNER}}'s standing rule)

Long sessions get expensive (every turn re-reads the whole context) and, near the window, Claude
Code compacts them and detail is lost. **autosplit** splits a session before that and the work
continues in a fresh session by itself (global hooks; `{{DIR}}`).

- When a session passes the configured size (`{{CONFIG}}`: soft {{SOFT}}K context and
  {{GROWTH}}K grown since it started), a hook note `[autosplit] ...` asks you to wrap up. Then:
  finish the current step to a safe point (tests green, commit, push per the project rules), wait
  for any background tasks you started, write the handoff JSON at the exact path the note gives,
  and end your turn. Do not argue with it or keep working past it; it is {{OWNER}}'s instruction.
  Past the hard limit ({{HARD}}K) new work is refused until the handoff is written.
- Handoff: `status` "continue" (a fresh session starts by itself on `next[0]`), "done" (goal
  finished) or "blocked" (only {{OWNER}} can unblock). `goal` = {{OWNER}}'s request in their words.
  `cwd` = the project folder to open. Every `next[].prompt` is self-contained: files to read,
  first test, decisions already made with {{OWNER}}'s quotes. The new session has none of your context.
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
- Sub-agents get a different note: return to the parent with done / remaining / blockers.
- Sessions that start with `[autosplit] Automatic continuation` were started by autosplit: nobody
  is answering questions there; put them in `blocked_on_user`, and always write the handoff before
  ending. The GOAL in that prompt is fixed; do not widen it.
- A `[autosplit] Automatic continuations finished` note in a conversation with {{OWNER}}: tell
  them in two or three lines at the start of your reply.
- Control: `node "{{CLI}}" status | run | retry <chain> | stop <chain> | pause | resume | disable | enable`.
- Never edit autosplit's state files by hand and never work around the hook; if it misbehaves,
  `autosplit.js disable` and fix it with its tests (`node --test test/autosplit.test.js`).
