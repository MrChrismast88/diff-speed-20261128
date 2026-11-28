# diff-speed-20261128

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/MrChrismast88/diff-speed-20261128/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/MrChrismast88/diff-speed-20261128/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for **makefun-diff 1.0.0**: for every `{ old, new }` pair of texts, `run(input)` returns exactly the patch makefun-diff returns, as one JSON string — and does it with far less CPU time (~3.4x faster than the house baseline on the practice set, byte-identical on all 4 practice cases and 415 differential test cases).

## How it works

- **Lines** are cut after every `\n` (`\r` is part of its line; a last line with no `\n` is a line too), and are interned once per case to small integer ids, so comparisons in the hot loop are integer comparisons.
- **The edit script** is Myers's greedy search exactly as makefun-diff states it: common prefix, then common suffix, then the greedy search over the middle, keeping on each diagonal the path furthest into the old text, the deletion winning a tie, no edge diagonal pruned, every run of equal lines followed as far as it goes. The search stores its furthest-reached point per `(d, k)` in typed arrays (one small array per `d`) instead of allocating a linked path object per diagonal per `d`, and the script is recovered by backtracking through those arrays, re-applying the same choice rule at each step.
- **The patch** is rendered in makefun-diff's own format: a header line `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, hunks with 3 context lines, runs at most 6 kept lines apart sharing a hunk, deletions before insertions within a run, and a `%` line after a line that ends its text with no newline. Identical texts are the header line alone.

## Run it

```sh
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

## Layout

- `solve.js` — dependency-free ES module; `run(input)` is the entry point.
- `main.ts` — the program the harness runs: reads every case from `/input/cases.json`, answers each with `run`, writes `/output/answers.json`.

## License

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?ref=r623rkgn&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
