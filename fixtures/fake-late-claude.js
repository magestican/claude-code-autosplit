// Stand-in for claude.exe in test/late.test.js: it does the job of compare/late.mjs without a model and writes the transcripts as Claude Code 2.1.358 does.
// The transcript of a fork begins with a pointer to its parent and the parent's last answer, usage and all; seen with the real program against a local stand-in for the API.
// FAKE_COST: what a run says it cost. FAKE_KIND: the kind of sub-agent that is really started. FAKE_EARLY: the split comes before the last log is read. FAKE_STOP: ends at its budget.
'use strict';
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const after = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const sid = after('--session-id'), dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'late'), t0 = Date.now();
let ask = '';
process.stdin.on('data', (d) => { ask += d; });
process.stdin.on('end', async () => {
  const J = await import('../compare/late-job.mjs');
  const side = /subagent_type "fork"/.test(ask) ? 'fork' : /subagent_type "general-purpose"/.test(ask) ? 'fresh' : 'alone';
  if ((side === 'alone') === after('--tools').includes('Agent')) throw new Error('the Agent tool is on the wrong side');
  let calls = 0;
  const use = (name, input) => ({ type: 'tool_use', id: `t${sid}${++calls}`, name, input });
  const file = (f) => ({ file_path: path.resolve(f) });
  const line = (id, min, content, usage) => JSON.stringify({ type: 'assistant', version: '0.fake', timestamp: new Date(t0 + min * 60000).toISOString(), message: { id, role: 'assistant', model: after('--model'), content, usage } }) + '\n';
  const usage = (read, write, out, ttl) => ({ input_tokens: 0, output_tokens: out, cache_read_input_tokens: read, cache_creation_input_tokens: write, cache_creation: { [`ephemeral_${ttl}_input_tokens`]: write } });
  fs.mkdirSync('answers');
  const answer = (n) => {
    const s = J.stayOf(n);
    let text = J.answerText(s);
    if (side === 'fresh' && n === 2) text = text.replace(/^Refund.*$/m, 'Refund 1');
    fs.writeFileSync(`answers/answer-${String(n).padStart(2, '0')}.txt`, text);
    return use('Write', file(`answers/answer-${String(n).padStart(2, '0')}.txt`));
  };
  const reads = Array.from({ length: J.DAYS }, (_, i) => use('Read', file(`house/day-${String(i + 1).padStart(2, '0')}.txt`)));
  if (process.env.FAKE_EARLY) reads.pop();
  let main = line('m1', 0, reads.slice(0, 1), usage(0, 10000, 1, '1h')) + line('m1', 0, reads.slice(1), usage(0, 10000, 1000, '1h')); // one answer on two lines
  const share = (k) => Array.from({ length: J.LETTERS }, (_, i) => i + 1).filter((n) => n % J.AGENTS === k);
  const subs = path.join(dir, sid, 'subagents');
  fs.mkdirSync(side === 'alone' ? dir : subs, { recursive: true });
  if (side === 'alone') {
    const all = [0, 1, 2].flatMap(share);
    main += line('m2', 1, all.map((n) => use('Read', file(`letters/letter-${String(n).padStart(2, '0')}.txt`))), usage(10000, 90000, 0, '1h')) + line('m3', 3, all.map(answer), usage(100000, 0, 0, '1h'));
  } else {
    const kind = process.env.FAKE_KIND || (side === 'fork' ? 'fork' : 'general-purpose');
    const split = line('m2', 1, [0, 1, 2].map((k) => use('Agent', { subagent_type: kind, prompt: `part ${k}` })), usage(10000, 90000, 0, '1h'));
    main += split;
    for (const k of [0, 1, 2]) {
      const again = kind === 'fork' ? [] : [use('Read', file('house/day-01.txt')), use('Read', file('house/day-02.txt'))];
      fs.writeFileSync(path.join(subs, `agent-${k}.jsonl`), (kind === 'fork' ? `${JSON.stringify({ type: 'fork-context-ref', parentSessionId: sid })}\n${split}` : '')
        + line(`a${k}`, 1.1 + k / 10, [...again, ...share(k).map(answer)], kind === 'fork' ? usage(100000, 1000, 0, '5m') : usage(0, 10000, 0, '5m')));
      fs.writeFileSync(path.join(subs, `agent-${k}.meta.json`), JSON.stringify({ agentType: kind, isFork: kind === 'fork' || undefined }));
    }
    main += line('m3', 2, [], usage(100000, 0, 0, '1h'));
  }
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), main);
  const cents = Array.from({ length: J.LETTERS }, (_, i) => (side === 'fresh' && i === 1 ? 1 : J.stayOf(i + 1).refund));
  fs.writeFileSync('totals.txt', `${cents.map((c, i) => `${String(i + 1).padStart(2, '0')} ${c}`).join('\n')}\nall ${cents.reduce((a, b) => a + b, 0)}\n`);
  const stop = process.env.FAKE_STOP;
  process.stdout.write(JSON.stringify({ type: 'result', subtype: stop ? 'error_max_budget_usd' : 'success', session_id: sid, total_cost_usd: process.env.FAKE_COST === 'none' ? undefined : +(process.env.FAKE_COST || 1) }));
  process.exitCode = stop ? 1 : 0;
});
