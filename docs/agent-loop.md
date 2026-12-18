# Agent loops

An agent loop notices a metric move, finds who it affects, reproduces it, scores a fix against a baseline, keeps or reverts, and remembers the result. This page holds the shared contracts. Each piece of the loop reads and writes these shapes, so a loop never needs to know which script produced a number.

## Score records

`scripts/loop/contracts.mjs` defines one score per measured value. Build them with `score({...})`, which fills in the commit, dirty flag, environment and verdict. `appendScores()` writes them to `dist/scores/<commit>.jsonl`.

| Field | Meaning |
| --- | --- |
| `check` | The gate or benchmark, such as `discovery`, `bench.transcribe`, `voice-gate` |
| `tool` | Tool id, or null for app-wide values |
| `metric` | What was measured, such as `top1_rate`, `wer_clean`, `p95_ms`, `passed` |
| `value`, `unit` | A finite number, or null when the check could not measure |
| `better` | `higher`, `lower` or `none` |
| `threshold`, `verdict` | `{op, value}` and `pass`, `fail`, `info` (no threshold) or `skip` |
| `commit`, `dirty`, `source`, `env`, `at` | Where and when the value came from |
| `n`, `seed`, `run_id` | Sample count, seed and QA run, when known |

Two scores measure the same thing when `scoreKey()` matches: check, tool, metric and host (or OS).

## Score history and baselines

`dist/` is wiped between runs, so `npm run score:history` keeps scores in a local store outside Git: `~/.local/share/tooldrawer-loop/scores/<commit>.jsonl`, or `$TOOLDRAWER_LOOP_HOME/scores`. The store is append-only. Identical records are dropped and nothing is ever deleted.

| Command | Does |
| --- | --- |
| `score:history -- save [<commit> \| --all]` | Copies `dist/scores` into the store (default: HEAD). Exits 1 when there was nothing to save |
| `score:history -- baseline [--baseline <sha\|tag>]` | Picks the newest `live-*` release tag reachable from HEAD (not HEAD itself), else `git merge-base HEAD origin/main`. Exits 1 when the baseline has no stored scores: a missing baseline is never a pass |
| `score:history -- trend <check> <metric> [--tool x] [--host h] [--last N]` | The key's latest run per tool and host across the newest N commits on HEAD that have one, with the change from the previous one |
| `score:history -- list` | Stored commits and record counts |

Each takes `--json`. It never fetches, so run `git fetch --tags` first when the newest release matters. Scripts read a commit's scores with `loadScores(commit)` from `scripts/loop/history.mjs`, which merges `dist/scores` and the store and accepts short or full shas. Save after a gate run you may want to compare against later, and always on a release commit.

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
