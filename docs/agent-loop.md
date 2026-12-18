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

`npm run analytics:report` builds findings from what it already computes (`scripts/analytics/findings.mjs`) and prints them under `findings`. `--findings-out <file>` writes `{v, generated_at, window, baseline_window, findings}`. `--fail-on high|medium|low` exits 1 when any finding at or above that severity has direction `regressed`; the report still prints first.

| Field | Meaning |
| --- | --- |
| `id` | Metric plus a hash of the cohort, so the same problem keeps the same id week to week |
| `source` | The report section it came from: `regressions`, `runs`, `quality`, `demand`, `handoffs`, `journeys`, `performance`, `experiments`, `chatgpt_voice` |
| `metric` | A rate where higher is worse (`failed_rate`, `unfinished_rate`, `unhelpful_rate`, `issue_rate.<check>`, `handoff_no_start_rate`, `search_no_follow_up_rate`, `voice_startup.<outcome>_rate`), a p95 in ms (`ms_p95.cold.uncached`), or a count (`discovery_miss.<category>`) |
| `current`, `baseline` | The value in each window. For the experiment, current is treatment and baseline is control. Null when unknown |
| `lower`, `upper` | Confidence bounds on the change (current minus baseline). Null when the report has no bound |
| `n` | Runs, votes, offers or searches behind `current` |
| `window` | First and last accepted event in the current export |
| `repro` | `url_path` from the tool's page and `host_app` when the cohort names one. Mapping to a QA flow is left to the repro step |

Directions:

- `regressed`: the bound shows the metric got worse, a p95 rose past the latency threshold, or discovery misses in a category at least doubled.
- `improved`: the bound shows it got better. Never a next step and never fails the gate.
- `new`: a problem crossed the evidence threshold and the baseline did not have it (no baseline export, or none of that problem before). Never fails the gate.
- `persistent`: a problem crossed the evidence threshold, the baseline had it too, and there is no measurable move (or fewer than 30 runs in a window to test one). Never fails the gate.
- `gone`: a discovery miss category with at least three misses before and none now.

Severity rule for rates, with `bound` the conservative end of the interval (the lower bound of a rise):

- `high`: bound of at least 5 percentage points.
- `medium`: bound of at least 1 point, or the rate at least doubled with the bound above zero.
- `low`: any other bound above zero, and every rise that the regression screen found concentrated in one temporary group.

The regression screen keeps its own Bonferroni-corrected one-sided bound. Other rate comparisons need 30 runs in each window and three problems, and use a two-sided 99% Newcombe interval. Latency needs 30 timings in each window, a p95 rise of 200 ms and 25%, and is `medium` at 50% or more, otherwise `low`, since it has no bound. A `new` or `persistent` finding is `medium` with ten or more problems at a rate of 10% or more, otherwise `low`. Only unfinished runs, negative votes, ChatGPT blocked playback and discovery misses are reported without a move, matching the report's earlier advice. Discovery misses are always `low`, because they have no denominator.

The report's `next` lists data-health notes first (unconfirmed delivery, stale panels, no events, no linked starts), then one line per `regressed`, `new` or `persistent` finding in priority order.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
