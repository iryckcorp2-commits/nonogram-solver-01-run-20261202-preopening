# nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/iryckcorp2-commits/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/iryckcorp2-commits/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Nonogram Solver is a deterministic nonogram (paint-by-numbers) solver. It
combines exact line propagation (forward/backward DP over each line's
placements, iterated to a fixed point) with single-cell probing at every
search node and depth-first branching on the most-constrained line, under a
deterministic node budget shared across the set's 10 instances. It reads
`puzzle.txt` for every instance and writes a `solution.txt` grid (`#`
filled, `.` empty) for each, always in the stated format, so every instance
is answered even when a large puzzle resists full search.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The entry program is `main.ts` (Node 22, standard library only). It budgets
by work, never by the wall clock, so two runs write byte-identical output.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
