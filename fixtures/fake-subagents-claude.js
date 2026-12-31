// Stand-in for claude.exe in test/subagents.test.js: it does the job of compare/subagents.mjs without a model and writes the transcripts
// as Claude Code does, with one file for each sub-agent when the Agent tool is allowed. The split side forgets one rule in one note.
'use strict';
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const after = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const split = after('--allowedTools').includes('Agent');
const sid = after('--session-id'), dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'subagents');
const t0 = Date.now();
const line = (id, min, usage) => JSON.stringify({ type: 'assistant', timestamp: new Date(t0 + min * 60000).toISOString(), message: { id, role: 'assistant', model: after('--model'), content: [], usage } }) + '\n';
process.stdin.resume();
process.stdin.on('end', async () => {
  const J = await import('../compare/job.mjs'), S = await import('../compare/subagents.mjs');
  const logs = fs.readdirSync('logs').length;
  fs.mkdirSync('notes');
  let all = 0, totals = '';
  for (let n = 1; n <= logs; n++) {
    const c = S.refundOf(n); all += c; totals += `${J.pad(n)} ${c}\n`;
    const who = split && n === 2 ? 'customer' : 'guest';
    fs.writeFileSync(`notes/note-${J.pad(n)}.txt`, `Desk: Juniper\n${J.dayOf(n).toISOString().slice(0, 10).replaceAll('-', '/')}\na) The lift stood still.\nb) Noise.\nc) Cold food.\nEach hurt more than one ${who}. Refunds: ${c} cents.\n`);
  }
  fs.writeFileSync('totals.txt', `${totals}all ${all}\n`);
  const subs = path.join(dir, sid, 'subagents');
  fs.mkdirSync(split ? subs : dir, { recursive: true });
  // the same answer on two lines: the first is not whole yet
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), line('m1', 0, { input_tokens: 1000, output_tokens: 1 }) + line('m1', 0, { input_tokens: 1000, output_tokens: 1000, cache_creation_input_tokens: 10000, cache_creation: { ephemeral_1h_input_tokens: 10000 } }) + line('m2', 2, { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 100000 }));
  if (split) for (const k of [1, 2, 3]) {
    fs.writeFileSync(path.join(subs, `agent-${k}.jsonl`), line(`a${k}`, k / 10, { input_tokens: 0, output_tokens: 1000, cache_creation_input_tokens: 10000 }));
    fs.writeFileSync(path.join(subs, `agent-${k}.meta.json`), '{"agentType":"general-purpose"}');
  }
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'done', session_id: sid, total_cost_usd: split ? 0.334 : 0.124 }));
});
