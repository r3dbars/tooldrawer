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

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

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
