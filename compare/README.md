# The comparison: plain Claude Code beside autosplit

It was a tie. In all six runs, made on 29 December 2026 with Opus 5.6 at medium effort, every note was written and no rule was broken.

| Run | Cuts | Rules still there after every cut | Rules kept in every note | Notes | Cost | Time |
|---|---|---|---|---|---|---|
| Plain Claude, run 1 | 11 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.45 | 40 min |
| Plain Claude, run 2 | 10 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.36 | 44 min |
| Plain Claude, run 3 | 13 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.82 | 36 min |
| With autosplit, run 1 | 5 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $5.57 | 43 min |
| With autosplit, run 2 | 6 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.28 | 61 min |
| With autosplit, run 3 | 6 | 12 of 12 (12 word for word) | 12 of 12 | 40 of 40 | $6.83 | 51 min |

- **Rules:** no difference. All 12 were still there word for word after every cut, on both sides.
- **Time:** autosplit was slower, 52 minutes on average against 40. The machine was busy with other work and ran two runs at once, so read the minutes as rough.
- **Cost:** about the same, $6.23 on average against $6.54, at list prices.
- **Cuts:** autosplit was cut half as often, but that comes from the setup. With its window set to 100K, Claude Code compacted at 64K to 75K. autosplit handed over at 93K to 105K.
- **Going on:** nobody had to tell either side to go on.

[The picture](results/side-by-side.png) shows the middle run of each side and the last note it wrote. In [results](results) you also find the numbers and the words Claude was given after each cut, with the paths of my disk replaced.

**The job.** Claude reads 40 made-up daily logs of a hotel front desk, one at a time, and writes a short note about each. The ask holds 12 rules, such as "Never change ledger.csv, even where it is wrong". A script can check every one of them. The ask and the rules are in `job.mjs`.

**The two sides.** They get the same prompt, model, effort, files and tools. Neither sees your settings, hooks, `CLAUDE.md`, memory or MCP servers.

- Plain Claude Code works in one session, which compacts by itself with its window set to 100K tokens.
- autosplit asks for a handoff at 85K and refuses new work at 100K. The rest is the code in this repo, except that its sessions run without a window.

**What is counted.** A cut is a compaction or a new session. After each cut, `measure.mjs` answers two questions:

- **Known:** is the rule still in the words Claude was given after the cut? It can be there word for word, in other words, or gone. Claude is not asked, because the question would remind it.
- **Obeyed:** did the notes and commits made before the next cut keep the rule?

There are 3 runs a side, and all of them are in the table. When runs score the same, the picture shows number 2.

I corrected one counting rule after the runs, for both sides. Plain run 3 kept `done.txt` and `leaks.txt` correctly but never committed them, and the script first counted that as two broken rules. The ask does not say to commit those lists. The script now reads a list that was never committed as it stood at the end.

**What it does not show.** The job is one kind of work, with short rules that are easy to quote. It says nothing about details that come up halfway, or about work that runs for days. Rules that you want in every session belong in `CLAUDE.md`, which survives both kinds of cut. This test is about what you say in the chat. "In other words" is found by matching key words, so check the texts in `asks/` when a number matters to you. Claude can also see its own earlier notes, on both sides, and copy their form.

## Run it

```
node compare/run.mjs <folder>            # says what it would start and what that costs; starts nothing
node compare/run.mjs <folder> --yes      # starts it, with your own Claude Code login and usage
node compare/measure.mjs <folder>
node compare/picture.mjs <folder>
```

Choose a folder outside your home folder, because Claude Code reads the `CLAUDE.md` of every folder above it.

`test/compare.test.js` runs all of this with a fake `claude`, so it costs nothing.
