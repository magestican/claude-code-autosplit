# Sub-agents started late, beside forks and a session that goes on alone

**No results yet.** I wrote this design on 31 December 2026. The nine runs are planned for 4 January 2027, and their results will be added below it, whatever they show.

**The question.** [The first test](SUBAGENTS.md) split its job at the very start, when the session knew nothing that a sub-agent had to be told. Late in a session that is different. The rest of the work depends on what the session has read, so a fresh sub-agent has to be told about it or read it again. A fork is a sub-agent that starts with a copy of the whole conversation. Which of them is worth it by then, and is either better than going on alone?

**The job.** A made-up hotel has 16 daily desk logs of about 24,000 characters each. All of them are read first. Then 24 letters arrive from guests who ask what they get back. A letter gives only the room and the dates. The answer lists each complaint the desk wrote down during that stay, with the day, the time, the kind and the amount. The amounts are set by the manager, whose notes also stand in the logs and change 13 times over the month. At the end the main session writes `totals.txt`, a list of all 24 refunds and their sum. When the letters are shared out in order, no third can be answered from fewer than 15 of them.

**The three sides.** The prompt is the same except for its last paragraph, which says how to do the letters:

- **Alone:** the session goes on and answers all 24 itself. The Agent tool is off.
- **Fresh:** it starts 3 fresh sub-agents of the `general-purpose` kind, at the same time, and shares the letters out. It decides what to tell them, and they may read any file again.
- **Fork:** it starts 3 forks of itself at the same time and shares the letters out.

Everything else is the same: Opus 5.6 at medium effort, the files and the settings. No side sees your settings, hooks, `CLAUDE.md`, memory or MCP servers. autosplit, the tool in this repo that moves a long job into a fresh session, is switched off on all three. Claude can read and write files but has no shell and no search, so the logs have to be read.

**The split.** I expect the session to hold about 170K tokens when it starts the sub-agents. That is an estimate from the size of the logs. The real number will be in the table for every run.

**The runs.** There are 3 a side, one after another. Each side goes first once, second once and third once.

## What is measured

- **Tokens and cost** of the main session and of each sub-agent, at list price, checked against the cost that Claude Code reports. The table also shows the cost from the split on, because the reading before it is the same work on every side.
- **Time** from start to end. The computer does other work too, so the minutes are rough.
- **Right answers** out of 24. A script knows every answer. One is right only when each line of it is right. Three other mistakes are listed apart: `totals.txt` does not match the answers, a log or letter was changed, or an answer is missing.
- **Logs read again** by the sub-agents.

## When a run counts

Every run is published, and none is repeated for a better result. The averages use only the runs that ended and did what their side says. The transcripts have to show all of this:

- The main session read all 16 logs in full before it opened a letter or started a sub-agent.
- Alone, it started no sub-agents.
- On the other two sides it started exactly 3, all of the kind that was asked for, and each wrote answers. The main session wrote none before they started.
- Each fork began with at least 90 % of the context that the session had at the split.

A session that stops early is told to go on, at most 3 times, on every side.

I checked beforehand that Claude Code 2.1.358 starts real forks in the print mode used here. For that check a small local program answered in place of the API, so no model has seen this job yet.

**The money.** A run stops at $15. When all runs together reach $60, the script stops and names the ones it did not start.

## What it cannot show

- **Work where each step needs the one before.** The letters depend on the logs but not on each other.
- **Material that can be searched.** With a search tool, a fresh sub-agent might find its lines without reading every log.
- **Other sizes.** It is one job, one model, one size of context and 3 runs a side.

## Run it

```
node compare/late.mjs run <folder>          # says what it would start; starts nothing
node compare/late.mjs run <folder> --yes    # starts it, with your own Claude Code login and usage
node compare/late.mjs measure <folder>
```

`test/late.test.js` runs this with a fake `claude`, so it costs nothing. The logs, letters and prompts are in `late-job.mjs`.
