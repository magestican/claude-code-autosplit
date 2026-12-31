# One session beside a session with 3 sub-agents

Design, written on 31 December 2026 before the first of the six runs. The results come below it, whatever they show.

**The question.** Does the same job cost more when it is split over sub-agents, how much more for each one, and how much time does it save?

**The job.** 24 made-up daily logs of a hotel front desk, about 23,000 characters each. Every log gets a short note under 9 rules, and at the end one file lists all refund totals. The logs do not depend on each other, so the job can really be split.

**The two sides.** Same prompt, model (Opus 5.6), effort (medium), files and settings. autosplit is on neither side. Neither side sees your settings, hooks, `CLAUDE.md`, memory or MCP servers, and both compact where Claude Code does it by default.

- **One session** is told to do all of it itself. The Agent tool is off.
- **With sub-agents** is told to split the logs over 3 sub-agents working at the same time. The kind of sub-agent is left to Claude.

**The runs.** 3 a side, one after another, and the side that goes first changes. Every run counts. None is dropped or repeated for a better result.

**What is measured.**

- **Tokens and cost** of the main session and every sub-agent, read from the transcripts at list price and checked against the cost that Claude Code reports.
- **Time** from start to end. The computer does other work too, so the minutes are rough.
- **Mistakes:** the rules and the refund total in each note, `totals.txt`, and whether `ledger.csv` was left alone. A script checks them. Whether the best three complaints were chosen is not checked.

The picture shows the run with the middle cost on each side.

## Run it

```
node compare/subagents.mjs run <folder>          # says what it would start; starts nothing
node compare/subagents.mjs run <folder> --yes    # starts it, with your own Claude Code login and usage
node compare/subagents.mjs measure <folder>
```

`test/subagents.test.js` runs this with a fake `claude`, so it costs nothing.
