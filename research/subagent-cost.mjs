// What sub-agents cost on this machine: node subagent-cost.mjs [days]. Reads ~/.claude/projects only, prints totals, no names or text.
// Prices are weights of a normal input token at Opus 5.6 list price: cache read 0.05, cache write 1.25 (5 min) or 2 (1 h), output 5.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import readline from 'node:readline';

const days = Number(process.argv[2]) || 30;
const root = path.join(os.homedir(), '.claude', 'projects');
const since = Date.now() - days * 864e5;

async function read(file) {
  const seen = new Map();
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
    if (!line.includes('"usage"')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const u = j.message?.usage; if (j.type !== 'assistant' || !u || j.message.model === '<synthetic>') continue;
    if (j.isSidechain && !file.includes(`${path.sep}subagents${path.sep}`)) continue;
    if (Date.parse(j.timestamp) < since) continue;
    seen.set(j.message.id, u); // one answer is written on several lines; the last one is whole
  }
  const r = { turns: 0, tokens: 0, cost: 0, startCost: 0, first: 0, firstFresh: 0 };
  for (const u of seen.values()) {
    const read = u.cache_read_input_tokens || 0; const write = u.cache_creation_input_tokens || 0; const input = u.input_tokens || 0;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
    const cost = input + read * 0.05 + (write - w1h) * 1.25 + w1h * 2 + (u.output_tokens || 0) * 5;
    if (!r.turns) { r.first = input + read + write; r.firstFresh = input + write; r.startCost = cost - (u.output_tokens || 0) * 5; }
    r.turns++; r.tokens += input + read + write + (u.output_tokens || 0); r.cost += cost;
  }
  return r;
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.jsonl') && e.name.startsWith('agent-') ? [path.join(d, e.name)] : []));

// web-fetch is the agent Claude Code itself uses to read a page; nobody delegates work to it.
const kind = (f) => { try { return JSON.parse(fs.readFileSync(f.replace(/\.jsonl$/, '.meta.json'), 'utf8')).agentType; } catch { return ''; } };

const jobs = []; // [parent file, sub-agent files]
for (const p of fs.readdirSync(root)) {
  const dir = path.join(root, p); if (!fs.statSync(dir).isDirectory()) continue;
  for (const s of fs.readdirSync(dir)) {
    const sub = path.join(dir, s, 'subagents'); if (!fs.existsSync(sub)) continue;
    const files = walk(sub).filter((f) => fs.statSync(f).mtimeMs >= since && kind(f) !== 'web-fetch');
    if (files.length) jobs.push([`${path.join(dir, s)}.jsonl`, files]);
  }
}
const subs = []; const pairs = [];
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let j; (j = jobs.pop());) {
    const kids = []; for (const f of j[1]) { const r = await read(f); if (r.turns) kids.push(r); }
    const main = fs.existsSync(j[0]) ? await read(j[0]) : null;
    subs.push(...kids); if (kids.length && main?.turns) pairs.push({ main, kids });
  }
}));
const sum = (a, k) => a.reduce((n, x) => n + x[k], 0); const M = (n) => `${(n / 1e6).toFixed(1)}M`; const K = (n) => `${Math.round(n / 1e3)}K`;
const mains = pairs.map((p) => p.main); const kids = pairs.flatMap((p) => p.kids);
console.log(`${days} days: ${subs.length} sub-agents (web-fetch left out), ${pairs.length} sessions that started them and still have a transcript`);
console.log(`a sub-agent, median: starts at ${K(median(subs.map((s) => s.first)))} context (${K(median(subs.map((s) => s.firstFresh)))} of it not from cache), ${median(subs.map((s) => s.turns))} turns, ${M(median(subs.map((s) => s.tokens)))} tokens in all`);
console.log(`all sub-agents: ${M(sum(subs, 'tokens'))} tokens, average context per turn ${K(sum(subs, 'tokens') / sum(subs, 'turns'))}; first turn's input is ${(100 * sum(subs, 'startCost') / sum(subs, 'cost')).toFixed(1)} % of their cost`);
console.log(`in those sessions: main ${M(sum(mains, 'tokens'))} tokens, average context per turn ${K(sum(mains, 'tokens') / sum(mains, 'turns'))}; sub-agents ${M(sum(kids, 'tokens'))}`);
console.log(`cost of the sub-agents for each 1.00 of the main session: ${(sum(kids, 'cost') / sum(mains, 'cost')).toFixed(2)} overall, median session ${median(pairs.map((p) => sum(p.kids, 'cost') / p.main.cost)).toFixed(2)}`);
for (const [a, b] of [[1, 1], [2, 4], [5, 9], [10, 1e9]]) {
  const g = pairs.filter((p) => p.kids.length >= a && p.kids.length <= b);
  if (g.length) console.log(`  ${b > 1e6 ? `${a}+` : a === b ? a : `${a}-${b}`} sub-agents: ${g.length} sessions, median ${median(g.map((p) => sum(p.kids, 'cost') / p.main.cost)).toFixed(2)} on top, per sub-agent ${K(median(g.map((p) => sum(p.kids, 'cost') / p.kids.length)))} weighted tokens`);
}
