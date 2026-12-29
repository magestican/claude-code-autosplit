// node --test test/clean.test.js : a clean-up never decides whether the tests are green.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const clean = require('./clean');

test('CU1 a folder a program still stands in is removed once that program is gone', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autosplit-clean-'));
  const p = spawn(process.execPath, ['-e', "console.log('in');setTimeout(()=>{},3000)"], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => p.kill());
  await new Promise((r) => p.stdout.once('data', r));
  assert.throws(() => clean(dir, 0), /EBUSY|EPERM/, 'busy: or this tests nothing');
  clean(dir);
  assert.ok(!fs.existsSync(dir));
});
test('CU2 no test removes its temp folder without trying again', () => {
  const bad = [];
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.test.js') && x !== 'clean.test.js')) {
    fs.readFileSync(path.join(__dirname, f), 'utf8').split('\n').forEach((l, i) => { if (/rmSync\((home|dir|d|h),/.test(l) && !/catch \{\}/.test(l)) bad.push(`${f}:${i + 1}`); });
  }
  assert.deepStrictEqual(bad, [], 'use clean() from test/clean.js');
});
