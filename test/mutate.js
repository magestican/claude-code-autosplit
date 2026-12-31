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

const { M } = require('./mutations.js');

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
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', name, path.join(ROOT, 'test', 'autosplit.test.js'), path.join(ROOT, 'test', 'done.test.js'), path.join(ROOT, 'test', 'compare.test.js'), path.join(ROOT, 'test', 'subagents.test.js'), path.join(ROOT, 'test', 'late.test.js'), path.join(ROOT, 'test', 'handshake.test.js'), path.join(ROOT, 'test', 'perm-dialog.test.js'), path.join(ROOT, 'test', 'job-pending.test.js'), path.join(ROOT, 'test', 'folder-turns.test.js'), path.join(ROOT, 'test', 'model-migrate.test.js'), path.join(ROOT, 'test', 'hook-stdin.test.js'), path.join(ROOT, 'test', 'dead-close.test.js'), path.join(ROOT, 'test', 'plugin.test.js'), path.join(ROOT, 'test', 'model-sizes.test.js'), path.join(ROOT, 'test', 'safety.test.js'), path.join(ROOT, 'test', 'notes.test.js')], { encoding: 'utf8', timeout: 900000 });
  fs.writeFileSync(f, orig);
  const failed = /(?:#|ℹ) fail [1-9]/.test(r.stdout); // tap on Node 20, spec on Node 26
  console.log(`${failed && landed ? 'PROVEN' : r.error ? 'STOPPED AT 900 s, says nothing' : 'NOT PROVEN'}  ${name.trim()}  ${file}: ${from.slice(0, 60)}${landed ? '' : ' (mutation did not land)'}`);
  if (failed && landed) ok++;
}
console.log(`${ok}/${run.length} guards proven`);
