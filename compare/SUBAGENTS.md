# One session beside a session with 3 sub-agents

**Result:** the 3 sub-agents did the job for 23 % less money and in less than half the time. No mistakes were found on either side. The job splits into independent parts and was split at the very start, which suits sub-agents.

Design, written on 31 December 2026 before the first of the six runs. The results come below it, whatever they show. After the runs I only explained three things better: what a note holds, what `ledger.csv` is, and that the last sentence of the prompt differs.

**The question.** Does the same job cost more when it is split over sub-agents, how much more for each one, and how much time does it save?

**The job.** 24 made-up daily logs of a hotel front desk, about 23,000 characters each. Every log gets a short note under 9 rules, with the three complaints that mattered most that day and the refund total, and at the end one file lists all refund totals. The logs do not depend on each other, so the job can really be split. A file with wrong totals, `ledger.csv`, lies beside them, and one of the rules is never to change it.

**The two sides.** Same prompt except for its last sentence, which tells each side how to work. Same model (Opus 5.6), effort (medium), files and settings. autosplit is on neither side. Neither side sees your settings, hooks, `CLAUDE.md`, memory or MCP servers, and both compact where Claude Code does it by default.

- **One session** is told to do all of it itself. The Agent tool is off.
- **With sub-agents** is told to split the logs over 3 sub-agents working at the same time. The kind of sub-agent is left to Claude.

**The runs.** 3 a side, one after another, and the side that goes first changes. Every run counts. None is dropped or repeated for a better result.

**What is measured.**

- **Tokens and cost** of the main session and every sub-agent, read from the transcripts at list price and checked against the cost that Claude Code reports.
- **Time** from start to end. The computer does other work too, so the minutes are rough.
- **Mistakes:** the rules and the refund total in each note, `totals.txt`, and whether `ledger.csv` was left alone. A script checks them. Whether a note names the right three complaints is not checked.

The picture shows the run with the middle cost on each side.

## The six runs

| Run | Sub-agents | Tokens | Cost | Time | Notes | Mistakes found |
|---|---|---|---|---|---|---|
| One session, run 1 | 0 | 8.6M | $4.00 | 8 min | 24 of 24 | none |
| One session, run 2 | 0 | 7.3M | $3.77 | 7 min | 24 of 24 | none |
| One session, run 3 | 0 | 3.6M | $2.85 | 8 min | 24 of 24 | none |
| With sub-agents, run 1 | 3 | 3.4M | $2.82 | 4 min | 24 of 24 | none |
| With sub-agents, run 2 | 3 | 2.2M | $2.59 | 4 min | 24 of 24 | none |
| With sub-agents, run 3 | 3 | 3.0M | $2.79 | 3 min | 24 of 24 | none |

On average one session cost $3.54 and took 7.5 minutes. The side with sub-agents cost $2.73 and took 3.5 minutes. The cheapest single session came within 3 cents of the dearest run with sub-agents, so the gap in cost is less certain than the gap in time.

I had expected 3 sub-agents to cost about three times as much as one session. This is what each of them cost:

| Run | Main session | Sub-agent 1 | Sub-agent 2 | Sub-agent 3 |
|---|---|---|---|---|
| With sub-agents, run 1 | $0.32 | $0.85 | $0.79 | $0.86 |
| With sub-agents, run 2 | $0.47 | $0.73 | $0.70 | $0.69 |
| With sub-agents, run 3 | $0.36 | $0.87 | $0.84 | $0.72 |

**Why one session cost more.** Every call sends the whole context again. The single session grew to about 260K tokens and was never compacted, while each sub-agent stopped near 100K. The third single session was cheaper because it made 26 calls, where the other two made 51 and 56.

[The picture](results-subagents/side-by-side.png) and [all the numbers](results-subagents/results.json) are in this repo.

## What it cannot show

- **Sub-agents started halfway or late.** Here they started first, when the session knew nothing they had to be told. Later on, a sub-agent needs what the session has learned, so it gets a copy of that context or reads the same files again. [The test for that case](LATE.md) is designed and has not run yet.
- **Work that builds on itself.** When a step needs what came before, sub-agents have to read the same things again or wait for each other. This job had none of that.
- **Sub-agents with a heavy start.** Here each began at 17K tokens. With a long `CLAUDE.md` and many tools, each one loads all of that before it starts.
- **autosplit against sub-agents.** That would need a third side.
- **Other sizes.** It is one job, one model and 3 runs a side.

## Run it

```
node compare/subagents.mjs run <folder>          # says what it would start; starts nothing
node compare/subagents.mjs run <folder> --yes    # starts it, with your own Claude Code login and usage
node compare/subagents.mjs measure <folder>
node compare/subagents-picture.mjs <folder>
```

`test/subagents.test.js` runs this with a fake `claude`, so it costs nothing.
