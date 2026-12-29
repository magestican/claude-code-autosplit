// Removes a test's temp folder. A program the test started or stopped still stands in it for a moment (Windows EBUSY), longer at 100 % CPU,
// and rmSync does not try a busy folder again whatever maxRetries says.
'use strict';
const fs = require('fs');
module.exports = function clean(dir, ms = 60000) {
  for (const end = Date.now() + ms; ;) {
    try { return fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { if (Date.now() > end) throw e; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  }
};
