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

## Comparing two commits

`npm run score -- compare <base> <head>` reads both commits' scores, matches them by `scoreKey()` and gives a verdict. It exits 0 to keep, 1 when any key regressed or went missing, and 2 on bad input such as an unknown ref or an invalid record. `--json` prints rows with stable fields `key`, `base`, `head`, `delta`, `tolerance` and `status`. `npm run score -- show [commit]` lists one commit's scores.

A ref is a commit, a short sha, a git ref or a path to a `.jsonl` file. Add `:clean` or `:dirty` to compare a fix on a dirty tree with the clean commit under it, for example `HEAD:clean HEAD:dirty`.

| Status | Meaning | Fails |
| --- | --- | --- |
| `regressed` | Moved the worse way beyond the tolerance, or the head fails its own threshold or a budget limit, even if the base failed too | yes |
| `missing` | The base had a value and the head has none: the key is gone or the check skipped | yes |
| `new` | Only the head has a value, and it meets its limits | no |
| `changed` | Moved beyond the tolerance on a metric with no better direction | no |
| `improved`, `unchanged` | Moved the better way, or stayed within the tolerance | no |

Repeated records for one key at one commit are repeats. The comparison uses their median. The tolerance is the larger of the key's budget and three robust standard deviations of the difference (1.4826 × the median absolute deviation, pooled over both sides). A single record per side uses the budget alone. Budgets live in [`scripts/loop/budgets.mjs`](../scripts/loop/budgets.mjs). The first entry whose check, tool, metric and unit patterns match wins. Each entry gives an absolute or relative tolerance and optional hard limits. The proposed swap gates from [model benchmarks](model-benchmarks.md#proposed-swap-gates) are entries there. Times, bytes and memory may move 10%. Anything without a budget must not move the worse way. Pass `--budgets <file.mjs>` to try other budgets.

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

## Fast check

`npm run check:fast` runs one loop iteration in seconds to about a minute. It takes the files changed since the merge base with `origin/dev`, plus the working tree, and runs only the unit tests and checks that cover them. `npm run check` stays the gate before handoff.

- A test covers a file when it imports it or names its path in a string, directly or through other files. A string naming a folder covers every file in it. The scan is cached in `dist/check-fast/graph.json`.
- `CHECKS` in `scripts/check-fast.mjs` adds what imports cannot show: catalog and query files run the discovery bench, `src/worker/**` runs the Wrangler dry run and the MCP smoke against a local Worker, shared CLI files and `packages/tooldrawer/**` run the sync check and package tests, and `src/tools/model-files.json` runs the add-model check.
- A change that reaches the UI build rebuilds it first. A change to `package.json`, the lockfile or `scripts/build-html.mjs` runs every unit test. `tests/loop-contracts.test.mjs` always runs.
- It prints each choice and the reason, and lists changed files that nothing covers. Check those another way.
- Options: `--dry-run` lists the plan, `--files a,b` pretends only those files changed, `--all` runs everything, `--base <ref>` compares with another ref, `--json` prints the plan and results as JSON, `--no-scores` skips recording.
- Each run appends `check-fast` scores (`passed`, `failed`, `duration_ms`) to `dist/scores/<commit>.jsonl`. Each unit test file and each check counts as one step.
## Pulling production telemetry

`npm run telemetry:pull -- <dataset>` fetches a dataset with no copy step and writes `dist/telemetry/<dataset>.json` plus `<dataset>.meta.json`. Datasets: `agent-current`, `agent-baseline`, `funnel`, `sessions`, and `sentry-issues` and `cf-mcp` once their tokens exist. A loop should read the meta file first and stop unless `complete` is `true`. Exit codes: 0 pulled, 1 failed or incomplete (HTTP error, cut-off or mismatched pages, zero rows without `--allow-empty`, newest row older than `--max-age`), 2 credential not set. See [the telemetry guide](telemetry.md#pull-telemetry-without-a-copy-step).

```sh
npm run telemetry:pull -- agent-current
npm run telemetry:pull -- agent-baseline
npm run analytics:report -- dist/telemetry/agent-current.json dist/telemetry/agent-baseline.json
```

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
