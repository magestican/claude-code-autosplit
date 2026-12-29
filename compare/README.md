# The comparison: plain Claude Code beside autosplit

No results are published here yet. This folder holds the test, so that you can read it or run it yourself.

**The job.** Claude reads 40 made-up daily logs of a hotel front desk, one at a time, and writes a short note about each. The ask holds 12 rules, such as "Never change ledger.csv, even where it is wrong". A script can check every one of them. The ask and the rules are in `job.mjs`.

**The two sides.** They get the same prompt, model, effort, files and tools. Neither sees your settings, hooks, `CLAUDE.md`, memory or MCP servers.

- Plain Claude Code works in one session, which compacts by itself with its window set to 100K tokens.
- autosplit asks for a handoff at 85K and refuses new work at 100K. The rest is the code in this repo, except that its sessions run without a window.

**What is counted.** A cut is a compaction or a new session. After each cut, `measure.mjs` answers two questions:

- **Known:** is the rule still in the words Claude was given after the cut? It can be there word for word, in other words, or gone. Claude is not asked, because the question would remind it.
- **Obeyed:** did the notes and commits made before the next cut keep the rule?

There are 3 runs a side. All of them go in the table, and the picture shows the middle one.

**What it does not show.** Rules that you want in every session belong in `CLAUDE.md`, which survives both kinds of cut. This test is about what you say in the chat. "In other words" is found by matching key words, so check the texts in `asks/` when a number matters to you. Claude can also see its own earlier notes, on both sides, and copy their form.

## Run it

```
node compare/run.mjs <folder>            # says what it would start and what that costs; starts nothing
node compare/run.mjs <folder> --yes      # starts it, with your own Claude Code login and usage
node compare/measure.mjs <folder>
node compare/picture.mjs <folder>
```

Choose a folder outside your home folder, because Claude Code reads the `CLAUDE.md` of every folder above it.

`test/compare.test.js` runs all of this with a fake `claude`, so it costs nothing.
