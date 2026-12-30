// The whole suite, in seven parts at the same time: node scripts/gate.js
// Every test runs, once. test/autosplit.test.js holds most of the time and ran one test after another; its tests each have
// their own temp home, so its V tests, its C tests, its H tests in two halves, N to Z and all the others run beside each other.
// "<" is left out: Node also matches the pattern against its own <root>, and then every test runs in that part.
// The count is checked: a test that ran in no part, or in two, is red.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const T = path.join(ROOT, 'test');
const BIG = 'autosplit.test.js';
const others = fs.readdirSync(T).filter((f) => f.endsWith('.test.js') && f !== BIG).map((f) => path.join(T, f));
const PARTS = [
  ['V tests', ['--test-name-pattern', '/^V/', path.join(T, BIG)]],
  ['C tests', ['--test-name-pattern', '/^C/', path.join(T, BIG)]],
  ['H tests, even', ['--test-name-pattern', '/^H\\d*[02468]\\D/', path.join(T, BIG)]],
  ['H tests, the others', ['--test-name-pattern', '/^H(?!\\d*[02468]\\D)/', path.join(T, BIG)]],
  ['N to Z', ['--test-name-pattern', '/^[N-UW-Z]/', path.join(T, BIG)]],
  ['rest of autosplit.test.js', ['--test-name-pattern', '/^[^VCHN-Z<]/', path.join(T, BIG)]],
  ['other files', others],
];
// A hook call of a stand-in session that never came back is shown, also when all is green (fixtures/fake-claude.js).
const HANGS = path.join(require('os').tmpdir(), `autosplit-gate-hangs-${process.pid}.log`);
// Other programs the tests start get 110 s to answer, not 30 s: on a full computer a slow answer is no fault. Below the 120 s
// without progress after which a test counts as hung.
const ASK_MS = '110000';
const n = (out, k) => Number((new RegExp(`^(?:#|ℹ) ${k} (\\d+)`, 'm').exec(out) || [])[1] || 0);

function part([name, args]) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, ['--test', '--test-reporter=tap', ...args], { cwd: ROOT, env: { ...process.env, AUTOSPLIT_TEST_HANG_LOG: HANGS, AUTOSPLIT_ASK_MS: ASK_MS }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => {
      const r = { name, code, out, pass: n(out, 'pass'), fail: n(out, 'fail'), s: Math.round((Date.now() - t0) / 1000) };
      console.log(`${name}: exit ${code}, ${r.pass} passed, ${r.fail} failed, ${r.s} s`);
      resolve(r);
    });
  });
}

(async () => {
  const t0 = Date.now();
  const rs = await Promise.all(PARTS.map(part));
  for (const r of rs.filter((x) => x.code || x.fail)) console.log(`\n===== ${r.name}\n${r.out.split(/^(?=# Subtest: )/m).filter((b) => /^not ok/m.test(b)).join('') || r.out}`);
  try { console.log(`NOTE, hooks that never came back:\n${fs.readFileSync(HANGS, 'utf8')}`); fs.unlinkSync(HANGS); } catch {}
  const defined = (fs.readFileSync(path.join(T, BIG), 'utf8').match(/^test\(/gm) || []).length;
  const ran = rs.slice(0, -1).reduce((a, r) => a + r.pass + r.fail, 0);
  if (ran !== defined) console.log(`RED: ${BIG} has ${defined} tests, ${ran} ran`);
  const red = ran !== defined || rs.some((r) => r.code || r.fail || !r.pass);
  console.log(`${red ? 'RED' : 'GREEN'}: ${rs.reduce((a, r) => a + r.pass, 0)} passed, ${rs.reduce((a, r) => a + r.fail, 0)} failed, ${Math.round((Date.now() - t0) / 1000)} s`);
  process.exit(red ? 1 : 0);
})();
