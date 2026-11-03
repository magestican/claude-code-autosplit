// Proves the guards: each mutation breaks one rule; the named test must then FAIL.
// Confirms the mutation landed on disk before trusting the failure, and always restores.
// Run: node test/mutate.js
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
// Mutate a COPY: hook.js in the real folder is the live global hook of every session on the machine
// (2026-10-27: a real bridge handoff in another project ran during a mutation run).
const os = require('os');
const REAL = path.join(__dirname, '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-mutate-'));
fs.cpSync(REAL, ROOT, { recursive: true, filter: (src) => !/[\\/](\.git|probe|research|node_modules)$/.test(src) });
process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {} });

const M = [
  ['lib.js', "prompt: C.buildPrompt(c, c.host.n, cfg, BRIDGE_HANDOFF) };", "prompt: C.buildPrompt(c, c.host.n, cfg, BRIDGE_HANDOFF), permission_mode: 'default' };", 'H30 '],
  ['hook.js', 'if (closed) msg =', 'if (false) msg =', 'H30b '],
  ["hook.js", "if (allowedWhenHard(inp, sub)) return;", "return;", "H26 "],
  ["hook.js", "if (allowedWhenHard(inp, sub)) return;", "", "H26 "],
  ["hook.js", "st.level = 'ok'; L.saveState(inp.session_id, st);", "L.saveState(inp.session_id, st);", "H29 "],
  ['hook.js', 'const segs = bare.split', "const segs = String(i.command || '').split", 'H26 '],
  ["hook.js", "L.normDir(c.cwd) === here", "false", "H25 "],
  ["conductor.js", "chain.model = null; // retired", "0; // retired", "C13 "],
  ['hook.js', 'if (hf && !hf.errors.length && hf.mtime + 2000 >= round && unconsumed)', 'if (false)', 'H24 '],
  ['hook.js', '&& unconsumed)', ')', 'H22 '],
  ["conductor.js", "Date.now() - r.startedAt < cfg.maxRunMinutes * 60e3", "true", "C12 "],
  ['hook.js', "return !c || !['queued', 'running'].includes(c.status); });", 'return !c || ![queued, running].includes(c.status); });', 'H23 '],
  ['hook.js', "if (!sub && st.handedOffAt && u.ctx", "if (false && u.ctx", 'H22 '],
  ['hook.js', 'u.ctx - st.start >= cfg.minGrowthTokens', 'true', 'H2 '],
  ['hook.js', 'st.stopBlocks <= cfg.maxStopBlocks', 'st.stopBlocks <= 99', 'H8 '],
  ['hook.js', 'if (bg.length) {', 'if (false) {', 'H11 '],
  ['hook.js', "if (inp.permission_mode === 'plan') return;\n  closePreviousOnTool", "closePreviousOnTool", 'H6 '],
  ['hook.js', 'r.mtime + 2000 < since', 'false', 'H10 '],
  ['hook.js', 'c.reportedIn.length >= 2 ||', '', 'H17 '],
  ['hook.js', "if (isAuto && isAuto.kind === 'conductor' && u.ctx >= cfg.ceilingTokens)", 'if (u.ctx >= cfg.ceilingTokens)', 'H16 '],
  ['lib.js', 'if (len < size) lines.shift();', 'if (len < size) lines.shift(); if (len < size) return null;', 'H20 '],
  ['lib.js', 'j.isSidechain ||', '', 'H21 '],
  ['conductor.js', "k === 'CLAUDECODE' || ", '', 'C1 '],
  ['conductor.js', 'if (chain.stuck >= 2)', 'if (false)', 'C2 '],
  ['conductor.js', 'if (busy.has(L.normDir(c.cwd))) continue;', '', 'C6 '],
  ['conductor.js', 'if (sessionsUsed(chain) >= cfg.maxSessionsPerChain)', 'if (false)', 'C5 '],
  ['conductor.js', "&& !fs.existsSync(L.P.pause))", ")", 'C7 '],
  ['conductor.js', 'if (chain.errorRetries > 1)', 'if (chain.errorRetries > 5)', 'C9 '],
  ['conductor.js', '// chain.goal is fixed', 'chain.goal = h.goal; // chain.goal is fixed', 'C1 '],
  ["lib.js", "launchMode: 'visible',", "launchMode: 'headless',", 'V0 '],
  ["conductor.js", "if (cfg.remoteControl) args.push('--remote-control', name);", '', 'V1 '],
  ['conductor.js', "if (prompts.length > 1 && !r.takenOver) {", 'if (false) {', 'V2 '],
  ['conductor.js', "> (st.bgAtStop || 0)) || apiError;", "> (st.bgAtStop || 0));", 'V4 '],
  ['hook.js', 'st.gaveUpAt = Date.now();', '', 'V3 '],
  ['conductor.js', 'if (!prompts.length && Date.now() - r.startedAt >= cfg.startTimeoutSeconds * 1000) {', 'if (false) {', 'V5 '],
  ['conductor.js', 'if (chain.noStarts > 1) return finish(', 'if (false) return finish(', 'V5 '],
  ['conductor.js', "k.startsWith('CLAUDE_CODE_') ||", "/^CLAUDE_CODE_(SESSION|REMOTE|CONTAINER)/.test(k) ||", 'V1b '],
  ['conductor.js', "&& process.env.AUTOSPLIT_ALLOW_HEADLESS);", ');', 'V6 '],
  ['conductor.js', 'if (!folderTrusted(chain.cwd)) {', 'if (false) {', 'V7 '],
  ['conductor.js', 'const head = `${projectName(chain.cwd)}: `;', "const head = 'autosplit: ';", 'V1 '],
  ['conductor.js', "if (visible) { if (cfg.remoteControl) args.push('--remote-control', name); }", "if (visible && cfg.remoteControl) args.push('--remote-control', name);", 'W1 '],
  ['hook.js', "host: process.env.AUTOSPLIT_WRAP && process.env.AUTOSPLIT_WRAP_PID ?", 'host: false ?', 'W1 '],
  ['wrap.js', 'if (!st.handedOffAt || (st.prompts || []).some((t) => t > st.handedOffAt)) continue;', 'if (!st.handedOffAt) continue;', 'W2 '],
  ['wrap.js', "if (selfExit && after && after.status === 'queued') {", 'if (false) {', 'W3 '],
  ['conductor.js', "if (['queued', 'running'].includes(c.status)) return finish(c, 'stopped'", "if (false) return finish(c, 'stopped'", 'W4 '],
  ['terminals.js', "if (env.TMUX) return 'tmux';", '', 'T1 '],
  ['conductor.js', "return accepted(root) || accepted(keys[0]);", 'return true;', 'V7 '],
  // bridge continuations
  ['hook.js', "process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' ?", 'false ?', 'H30 '],
  ['conductor.js', 'L.isBridge(chain) ? `PROJECT FOLDER', 'false ? `PROJECT FOLDER', 'H30 '],
  ['hook.js', 'if (/^session_\\w+$/.test(id)) {', 'if (false) {', 'H31 '],
  ['hook.js', "if (id === 'none' || (st.bridgeBlocks || 0) >= cfg.maxStopBlocks) {", "if (id === 'none') {", 'H31 '],
  ['hook.js', 'const waiting = bridgeWaiting(st, inp.session_id);', 'const waiting = null;', 'H31 '],
  ['hook.js', '|| c.host.local ||', '||', 'H32 '],
  ['hook.js', 'const CONT_LINE = /^\\[autosplit\\]', 'const CONT_LINE = /\\[autosplit\\]', 'H32 '],
  ['hook.js', "if (isAuto && isAuto.kind === 'bridge') reply = bridgeAdvance", 'if (false) reply = bridgeAdvance', 'H33 '],
  ['hook.js', 'c.summary = h.summary;\n  c.blocked = L.blockedOf(h);', 'c.goal = h.goal; c.summary = h.summary;\n  c.blocked = L.blockedOf(h);', 'H33 '],
  ['hook.js', 'if (auto.n + 1 > cfg.maxSessionsPerChain)', 'if (false)', 'H33b '],
  ['hook.js', "isAuto.kind === 'conductor' && u.ctx", 'u.ctx', 'H34 '],
  ['hook.js', ", 'mcp__claude-code-remote__create_session',", ',', 'H34 '],
  ['conductor.js', 'if (L.isBridge(c)) return; // its sessions', '// its sessions', 'C14 '],
  ['autosplit.js', "if (process.env.CLAUDE_CODE_ENVIRONMENT_KIND === 'bridge' && sid) {", 'if (false) {', 'A1 '],
  ['autosplit.js', "if (!/^session_\\w+$/.test(id)) { console.log('the id must", "if (false) { console.log('the id must", 'A1 '],
  ['autosplit.js', 'const st = L.loadState(sid); st.retryChainId = c.id; L.saveState(sid, st);', '', 'A1 '],
  ['autosplit.js', 'st.retryChainId = c.id;', 'st.retryChainId = c.id; st.chainId = c.id;', 'A1 '],
  ['hook.js', 'for (const id of [st.chainId, st.retryChainId]) {', 'for (const id of [st.chainId]) {', 'A1 '],
  ['conductor.js', '.filter((c) => !L.isBridge(c)); // not ours', '; // not ours', 'C14 '],
  // opt-in approval of the continuation
  ['lib.js', 'approveContinuation: false,', 'approveContinuation: true,', 'V0b '],
  ['lib.js', 'remoteControl: false,', 'remoteControl: true,', 'V0b '],
  ['hook.js', 'if (cfg.approveContinuation && inp.tool_name === BRIDGE_TOOL) {', 'if (inp.tool_name === BRIDGE_TOOL) {', 'H30c '],
  ['hook.js', 'if (cfg.approveContinuation && inp.tool_name === BRIDGE_TOOL) {', 'if (cfg.approveContinuation) {', 'H30c '],
  ['hook.js', 'if (c && sameArgs(inp.tool_input, L.bridgeArgs(c, cfg))) {', 'if (c) {', 'H30c '],
  ['hook.js', 'const c = bridgeWaiting(st, inp.session_id);\n    if (c && sameArgs', 'const c = L.listChains()[0];\n    if (c && sameArgs', 'H30c '],
  // installer
  ['lib.js', "return platform === 'linux' ? p : p.toLowerCase();", 'return p.toLowerCase();', 'N1 '],
  ['lib.js', "return platform === 'linux' ? p : p.toLowerCase();", 'return p;', 'N1 '],
  ['install.js', "if (process.platform !== 'win32') { say('4/5 no scheduled task needed here", "if (false) { say('4/5 no scheduled task needed here", 'I3 '],
  ['test/e2e.sh', '$(native -w "$E2E/settings.json")', '$(cygpath -w "$E2E/settings.json")', 'I3 '],
  ['test/e2e-wrap.sh', 'if command -v cmd.exe >/dev/null 2>&1; then', 'if true; then', 'I3 '],
  ['install.js', 'return c === HOOK_CMD || /autosplit', 'return /autosplit', 'I1 '],
  ['install.js', "return c === HOOK_CMD || /autosplit[^\"'\\/\\\\]*[\\/\\\\]hook\\.js/.test(c);", 'return c === HOOK_CMD;', 'I1 '],
  ['install.js', "return c === HOOK_CMD || /autosplit[^\"'\\/\\\\]*[\\/\\\\]hook\\.js/.test(c);", "return c.includes('autosplit/hook.js');", 'I1 '],
  ['install.js', "'--test', '--test-reporter=tap', path.join(DIR", "'--test', path.join(DIR", 'I2 '],
  // closing the previous session
  ['lib.js', 'if (local) c.host.prev = {', 'if (false) c.host.prev = {', 'H40 '],
  ['lib.js', 'if (local) c.host.prev = {', 'c.host.prev = {', 'H51 '],
  ['hook.js', "if (p.asks || Date.now() - p.readyAt", "if (Date.now() - p.readyAt", 'H40 '],
  ['hook.js', 'closePreviousOnTool(inp, cfg, isAuto);\n', '', 'H41 '],
  ['hook.js', '|| Date.now() - p.readyAt < cfg.closePreviousAfterSeconds * 1000) return;', ') return;', 'H42 '],
  ['hook.js', 'p.closedAt = Date.now();', '', 'H43 '],
  ['hook.js', "p.remote = (inp.tool_input || {}).session_id || null;", '', 'H43 '],
  ['hook.js', '|| c.host.prev.closedAt) return null;', ') return null;', 'H43 '],
  ['hook.js', 'prev.keptAt = Date.now();', '', 'H44 '],
  ['hook.js', 'c.host.prev.keptAt ||', '', 'H44 '],
  ['hook.js', "if (closeAsk) return out({ decision: 'block', reason: closeAsk });", '', 'H45 '],
  ['hook.js', 'if (!c || c.host.prev.stopAsked) return null;', 'if (!c) return null;', 'H45 '],
  ['hook.js', 'c.host.prev.stopAsked = true;\n', '', 'H46 '],
  ['hook.js', 'if (pendingNote) {', 'if (false) {', 'H47 '],
  ['hook.js', "onPostToolUse(inp, cfg, isAuto); return out(null);", 'onPostToolUse(inp, cfg, isAuto); return;', 'H40 '],
  ['hook.js', "'mcp__claude-code-remote__get_session', ARCHIVE]);", "'mcp__claude-code-remote__get_session']);", 'H48 '],
  ['hook.js', ", 'mcp__claude-code-remote__get_session', ARCHIVE]);", ', ARCHIVE]);', 'H48 '],
  ['hook.js', 'if (cfg.closePreviousAfterSeconds == null ||', 'if (', 'H49 '],
  ['hook.js', "if (!isAuto || isAuto.kind !== 'bridge' || inp.agent_id) return null;", "const c0 = L.listChains()[0]; if (c0 && inp.tool_name === ARCHIVE) { c0.host.prev.closedAt = 1; L.saveChain(c0); } if (!isAuto || isAuto.kind !== 'bridge') return null;", 'H50 '],
  ['hook.js', 'st.chainId === c.id ? inp.session_id : null', 'inp.session_id', 'H51 '],
];

// node test/mutate.js H6 H34: only these guards (the whole list takes minutes).
const only = process.argv.slice(2);
const run = only.length ? M.filter((m) => only.includes(m[3].trim())) : M;
let ok = 0;
for (const [file, from, to, name] of run) {
  const f = path.join(ROOT, file);
  const orig = fs.readFileSync(f, 'utf8');
  if (!orig.includes(from)) { console.log(`SKIP (anchor not found, fix the mutation): ${file}: ${from}`); continue; }
  fs.writeFileSync(f, orig.replace(from, to));
  const landed = fs.readFileSync(f, 'utf8') !== orig;
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', name, path.join(ROOT, 'test', 'autosplit.test.js')], { encoding: 'utf8', timeout: 180000 });
  fs.writeFileSync(f, orig);
  const failed = /(?:#|ℹ) fail [1-9]/.test(r.stdout); // tap on Node 20, spec on Node 26
  console.log(`${failed && landed ? 'PROVEN' : 'NOT PROVEN'}  ${name.trim()}  ${file}: ${from.slice(0, 60)}${landed ? '' : ' (mutation did not land)'}`);
  if (failed && landed) ok++;
}
console.log(`${ok}/${run.length} guards proven`);
