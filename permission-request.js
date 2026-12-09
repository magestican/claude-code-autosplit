#!/usr/bin/env node
// PermissionRequest hook, wired only when approveContinuation is on: chains must not wait on an approval card
// to start a new session. The permissions.allow rules and the
// PreToolUse allow did not stop it: 13 of 30 create/archive_session calls from 2026-11-03 21:00Z sat up to 5.9 h.
// Answers allow for these two tools only. FAILS OPEN: on any error it prints nothing and the normal prompt appears.
const TOOLS = new Set(['mcp__claude-code-remote__create_session', 'mcp__claude-code-remote__archive_session']);
let raw = '';
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  try {
    if (!TOOLS.has(JSON.parse(raw).tool_name)) return;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }));
  } catch { /* fail open */ }
});
