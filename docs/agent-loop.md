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

## Scores from existing gates

`npm run score:collect -- <kind> [file ...]` reads what a gate already wrote and appends scores at the commit that report describes (`--all` reads every default location, `--dry-run --json` prints without writing). Rerunning skips records already stored. A file that cannot be read or is malformed is named and fails the command; the other files are still stored. The discovery benchmark writes its own scores with `--scores`, which `npm run check` passes. Adapters live in `scripts/loop/collect.mjs`.

| Gate and its output | `check` | `tool` | Metrics (`unit`, `better`) | Threshold |
| --- | --- | --- | --- | --- |
| `tests/discovery-bench.mjs --scores` | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, `holdout_` prefix for `--holdout` (ratio, higher) | all tools: ≥ 0.90 and ≥ 0.95 |
| `bench` · `dist/bench-<port>/results.json` | `bench.<task>` | `voice`, `transcribe`, `cutout`, `clean-audio`; null for OCR | `<adapter>.completed` (bool); `.cold_bytes`; `.first_ms`, `.repeat_ms`; `.rss_delta_mib`; quality `.wer`, `.cer`, `.roundtrip_wer` (pooled edits ÷ words), `.iou`, `.alpha_mae`, `.snr_gain_db`, each also per clip as `.<metric>.<clip>` | `completed == 1` |
| `mcp-perf` · `dist/mcp-perf/<sha>.json` | `mcp-perf` | tool name for per-call rows | `module_init.median_ms`; `server.<endpoint>.<method>.{median_ms,p95_ms,cold_ms,gzip_bytes}`; `server.<endpoint>.call_<variant>.*` per tool; `tools_call.max_*`; `app.<app\|directory>.<rate>x.{ready_ms,median_fcp_ms,median_ready_ms,median_long_task_ms,not_ready}`; `voice\|transcribe.<run>.*_ms`, `.error` (all lower) | `not_ready <= 0`, `error == 0` |
| `fleet` · `dist/fleet/<id>/summary.json`, or `hosts/*/report.json` | `fleet.<suite>` | null; `env.host` is the target, `env.os/arch/node` the host's own, `seed` per run, `run_id` the fleet id | `host_passed` (bool); `passed`, `failed`, `missing` (count); `duration_ms` | `host_passed == 1`, `passed >= total`, `failed`/`missing <= 0` |
| `local-package` · `dist/local-package/report-<os>-<arch>.json` | `local-package` | package tool name (`speak`, `transcribe`, …), null for `cli`, `mcp`, `npm` | each perf key as reported, such as `speak.cli` (ms) or `speak.rtf` (x, lower); `checks_passed`, `checks_failed`, `checks_skipped` | each step's budget (`<=`), `checks_failed <= 0` |
| `voice` · `dist/qa*/voice-<mode>.json` | `voice-qa` | `voice` | `<mode>.passed` (count, higher); bench: `bench.<phase>.{p50_ms,p95_ms}` for navigation, `warm.*` and `not_warm.*` (`play` is the whole play) | `passed >= required` |
| `voice` with one quick, sweep and bench receipt | `voice-gate` | `voice` | `ok` (bool), `problems` (count) at HEAD, the same check as `npm run qa:voice:gate` | `ok == 1` |

The local-package report does not record its commit, so its scores go to the checkout's HEAD (or `--commit`). mcp-perf files name a short SHA; the collector expands it when the commit is known locally.

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
