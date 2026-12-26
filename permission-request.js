#!/usr/bin/env node
// PermissionRequest hook, wired only when approveContinuation is on: chains must not wait on an approval card to start a
// new session. It answers for the exact create_session or archive_session call autosplit asked for (hook.js,
// onPermissionRequest). For any other call, and on any error, it prints nothing and the normal prompt appears.
require('./hook.js');
