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

## Score sources

Every gate writes its own score records when its run ends, pass or fail, through `writeGateScores()` in [`scripts/loop/gate-scores.mjs`](../scripts/loop/gate-scores.mjs). `GATES` there is the one list of gates. `tests/gate-scores.test.mjs` walks it and fails when a gate's entry point stops calling the writer with its id, or when a gate has no proof that it writes records (a real run for the cheap gates, injected runners or the gate's adapter on a fixture report for the heavy ones). To add a gate, add it to `GATES` and give it a proof there.

Records go to `dist/scores/<commit>.jsonl` in the checkout (`$TOOLDRAWER_SCORES_DIR` overrides it). A step or flow that did not run is `skip`, never `pass`. A run that broke before it could measure is `fail` with no value. `npm run check` also saves the commit's scores to the durable store when it finishes (see [score history](#score-history-and-baselines)).

| Gate and what writes the records | `check` | `tool` | Metrics (`unit`, `better`) | Threshold |
| --- | --- | --- | --- | --- |
| `npm run check` · `scripts/check.mjs` | `check` | null | `step.<step>.passed` (bool) and `step.<step>.duration_ms` (ms, none) for each step in `STEPS`; `passed`, `failed`, `skipped` (count); `duration_ms` (ms, none) | each step `== 1`, `passed >= steps`, `failed <= 0` |
| `npm run check:fast` · `scripts/check-fast.mjs` | `check-fast` | null | `passed`, `failed` (count); `duration_ms` (ms, lower) | `failed <= 0` |
| `tests/discovery-bench.mjs --set <set>` (writes by default; `--no-scores` skips) | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, prefixed by set (`holdout_`, `holdout_v2_`, `adversarial_`, `adversarial_dev_`, `dev2_`, …; none for `queries`); `<prefix>unsupported_rate` for requests no tool can do (ratio, higher) | per set: `DISCOVERY_SETS` in the bench ([search measurement](search-measurement.md)) |
| Every Playwright run with the QA config (`npm run qa`, the e2e families, `qa:voice`, fleet hosts) · `tests/qa/score-reporter.mjs` | `qa.<flow>`, such as `qa.e2e-audio` or `qa.perf:voice-loop` | null for the spec file; a registry tool id for each tool the spec covers (from its tags and file name) | `passed`, `failed`, `flaky` (count); `skipped` (count, none); `duration_ms` (ms, none) | `passed >= ran`, `failed <= 0`; a flow with no test run is `skip` |
| `npm run bench:models` · `scripts/bench/run.mjs` | `bench.<task>` for the shipped adapter, `bench.<task>.<adapter>` for a candidate | tool id from `scripts/bench/tool-metrics.mjs`; null for OCR | `completed` (bool); `first_ms`, `repeat_ms` (ms), `cold_bytes`; quality from `scripts/bench/scores.mjs`, such as `roundtrip_wer`, `wer.<clip>`, `cer`, `iou`, `alpha_mae`, `aligned_gain_db.<clip>`, `cell_f1.<case>`, `face_recall`, `chrf.<case>` | `completed >= 1`; the shipped adapter's thresholds in `tool-metrics.mjs`; budgets in `scripts/loop/budgets.mjs` |
| `scripts/bench/mcp-perf.mjs` (also `dist/mcp-perf/<sha>.json`) | `mcp-perf` | tool name for per-call rows | `module_init.median_ms`; `server.<endpoint>.<method>.{median_ms,p95_ms,cold_ms,gzip_bytes}`; `server.<endpoint>.call_<variant>.*` per tool; `tools_call.max_*`; `app.<app\|directory>.<rate>x.{ready_ms,median_fcp_ms,median_ready_ms,median_long_task_ms,not_ready}`; `voice\|transcribe.<run>.*_ms`, `.error` (all lower) | `not_ready <= 0`, `error == 0` |
| `npm run qa:fleet` · `scripts/fleet/run.mjs` (also `dist/fleet/<id>/summary.json`) | `fleet.<suite>` | null; `env.host` is the target, `env.os/arch/node` the host's own, `seed` per run, `run_id` the fleet id | `host_passed` (bool); `passed`, `failed`, `missing` (count); `duration_ms` | `host_passed == 1`, `passed >= total`, `failed`/`missing <= 0` |
| `npm run verify:local-package` · `scripts/verify-local-package.mjs` (also `dist/local-package/report-<os>-<arch>.json`) | `local-package` | package tool name (`speak`, `transcribe`, …), null for `cli`, `mcp`, `npm` | each perf key as reported, such as `speak.cli` (ms) or `speak.rtf` (x, lower); `checks_passed`, `checks_failed`, `checks_skipped` | each step's budget (`<=`), `checks_failed <= 0` |
| `npm run qa:voice` · `scripts/voice/qa.mjs` (also `dist/qa*/voice-<mode>.json`) | `voice-qa` | `voice` | `<mode>.passed` (count, higher); bench: `bench.<phase>.{p50_ms,p95_ms}` for navigation, `warm.*` and `not_warm.*` (`play` is the whole play) | `passed >= required`; a run that left no receipt is `fail` |
| `npm run qa:voice:gate` · `scripts/voice/gate.mjs` | `voice-gate` | `voice` | `ok` (bool), `problems` (count) at HEAD | `ok == 1` |
| `npm run qa:voice:loop` · `scripts/voice/loop.mjs` | `voice-loop` | null | the step records of `check`, for steps `check`, `quick`, `sweep`, `bench`, `gate` | as `check` |
| `npm run release` · `scripts/release.mjs` | `release` | null | `score_gate`, `allow_regression`, `published` (bool); `baseline_records`, `required_missing`, `compared`, `regressed`, `missing` (count) | `score_gate == 1`, `required_missing <= 0` |
| `tests/discovery-bench.mjs --set <set>` | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, prefixed by set (`holdout_`, `holdout_v2_`, `adversarial_`, `adversarial_dev_`, `dev2_`, …; none for `queries`); `<prefix>unsupported_rate` for requests no tool can do (ratio, higher) | per set: `DISCOVERY_SETS` in the bench ([search measurement](search-measurement.md)) |
| `bench` · `dist/bench-<port>/results.json` (a fresh `npm run bench:models` appends the same scores itself) | `bench.<task>` for the shipped adapter, `bench.<task>.<adapter>` for a candidate | tool id from `scripts/bench/tool-metrics.mjs`; null for OCR | `completed` (bool); `first_ms`, `repeat_ms` (ms), `cold_bytes`; quality from `scripts/bench/scores.mjs`, such as `roundtrip_wer`, `wer.<clip>`, `cer`, `iou`, `alpha_mae`, `aligned_gain_db.<clip>`, `cell_f1.<case>`, `face_recall`, `chrf.<case>`, `psnr_gain_db.<case>`, `line_f.<case>`, `speaker_accuracy.<case>`, `pair_f1.<case>`, `top1_words.<case>`, `mrr_related.<case>` | `completed >= 1`; the shipped adapter's thresholds in `tool-metrics.mjs`; budgets in `scripts/loop/budgets.mjs` |
| `tests/discovery-bench.mjs --scores` | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, `holdout_` prefix for `--holdout` (ratio, higher) | all tools: ≥ 0.90 and ≥ 0.95 |
| `bench` · `dist/bench-<port>/results.json` (a fresh `npm run bench:models` appends the same scores itself) | `bench.<task>` for the shipped adapter, `bench.<task>.<adapter>` for a candidate | tool id from `scripts/bench/tool-metrics.mjs`; null for OCR | `completed` (bool); `first_ms`, `repeat_ms` (ms), `cold_bytes`; quality from `scripts/bench/scores.mjs`, such as `roundtrip_wer`, `wer.<clip>`, `cer`, `iou`, `alpha_mae`, `aligned_gain_db.<clip>`, `cell_f1.<case>`, `face_recall`, `chrf.<case>`, `psnr_gain_db.<case>`, `line_f.<case>`, `speaker_accuracy.<case>`, `pair_f1.<case>`, `top1_words.<case>`, `mrr_related.<case>`, and for the text tools `change_f1.<case>`, `name_recall.<case>`, `span_recall.<case>`, `leaked.<case>`, `excerpt_recall.<case>`, `ari.<case>`, `quotes_verbatim.<case>` | `completed >= 1`; the shipped adapter's thresholds in `tool-metrics.mjs`; budgets in `scripts/loop/budgets.mjs` |
| `mcp-perf` · `dist/mcp-perf/<sha>.json` | `mcp-perf` | tool name for per-call rows | `module_init.median_ms`; `server.<endpoint>.<method>.{median_ms,p95_ms,cold_ms,gzip_bytes}`; `server.<endpoint>.call_<variant>.*` per tool; `tools_call.max_*`; `app.<app\|directory>.<rate>x.{ready_ms,median_fcp_ms,median_ready_ms,median_long_task_ms,not_ready}`; `voice\|transcribe.<run>.*_ms`, `.error` (all lower) | `not_ready <= 0`, `error == 0` |
| `fleet` · `dist/fleet/<id>/summary.json`, or `hosts/*/report.json` | `fleet.<suite>` | null; `env.host` is the target, `env.os/arch/node` the host's own, `seed` per run, `run_id` the fleet id | `host_passed` (bool); `passed`, `failed`, `missing` (count); `duration_ms` | `host_passed == 1`, `passed >= total`, `failed`/`missing <= 0` |
| `local-package` · `dist/local-package/report-<os>-<arch>.json` | `local-package` | package tool name (`speak`, `transcribe`, …), null for `cli`, `mcp`, `npm` | each perf key as reported, such as `speak.cli` (ms) or `speak.rtf` (x, lower); `checks_passed`, `checks_failed`, `checks_skipped` | each step's budget (`<=`), `checks_failed <= 0` |
| `voice` · `dist/qa*/voice-<mode>.json` | `voice-qa` | `voice` | `<mode>.passed` (count, higher); bench: `bench.<phase>.{p50_ms,p95_ms}` for navigation, `warm.*` and `not_warm.*` (`play` is the whole play) | `passed >= required` |
| `voice` with one quick, sweep and bench receipt | `voice-gate` | `voice` | `ok` (bool), `problems` (count) at HEAD, the same check as `npm run qa:voice:gate` | `ok == 1` |

`npm run score:collect -- <kind> [file ...]` reads the files older runs left behind and appends scores at the commit that report describes, with the same adapters (`scripts/loop/collect.mjs`). Kinds: `bench`, `mcp-perf`, `fleet`, `local-package`, `voice` and `qa` (`dist/qa*/results.json`). `--all` reads every default location, `--dry-run --json` prints without writing. Rerunning skips records already stored. A file that cannot be read or is malformed is named and fails the command; the other files are still stored.

The local-package and Playwright reports do not record their commit, so collected scores go to the checkout's HEAD (or `--commit`). mcp-perf files name a short SHA; the collector expands it when the commit is known locally.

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

Repeated records for one key at one commit are repeats. The comparison uses their median. The tolerance is

```
tolerance = max(budget, 3 × √(σ_base² + σ_head²))
```

where each side's σ is:

1. its own robust standard deviation (1.4826 × the median absolute deviation) when it has two or more records at the commit;
2. else the stored σ for its key from the [noise table](#noise), so one record a side is still judged against measured noise. For a timing that also has a session spread, it is the larger of the repeats' σ and `session_rel_sigma` × the side's own value, because a single record is one draw at some other time;
3. else the other side's σ. With none on either side the noise term is 0 and the budget alone applies.

With one record a side and a stored σ, that is 3 × √2 × σ ≈ 4.24 σ. For example, a timing with a stored σ of 10 ms allows 42 ms either way; a key stored as exact (σ 0 in five or more repeats) fails on any worse move. A key measured on another host uses that entry's relative σ times its own value. `--json` rows add `sigma_base`, `sigma_head` and `noise` (`repeats`, `stored`, `mixed` or null), and the text output has a `sigma` column. `--noise <file>` reads another table and `--no-noise` ignores it.

Budgets live in [`scripts/loop/budgets.mjs`](../scripts/loop/budgets.mjs). The first entry whose check, tool, metric and unit patterns match wins. Each entry gives an absolute or relative tolerance and optional hard limits. The proposed swap gates from [model benchmarks](model-benchmarks.md#proposed-swap-gates) are entries there. A `gate: "noise"` entry is a tolerance derived from the noise table for a family of keys, such as bench timings: 3 × √2 × the 90th percentile relative σ over the keys it judges, the larger of repeats and sessions. It covers keys with no entry of their own and repeats taken in one sitting, which understate drift between sittings. Every entry is applied as `max(budget, noise)`. Entries with `scope: "swap"`, such as the 10% cost rule for a candidate model, apply only to `scorecard.mjs --budgets`, not to `score compare`. Anything without a budget must not move the worse way beyond its noise. Pass `--budgets <file.mjs>` to try other budgets.

## Noise

Better or worse is only a change when it is bigger than the run-to-run wobble of the same code. Every key's wobble is measured from at least five repeats at one clean commit and kept in [`scripts/loop/noise.json`](../scripts/loop/noise.json), one entry per line, keyed by `scoreKey()` (check, tool, metric and host): `unit`, `better`, `n`, `median`, `sigma`, `rel_sigma` (σ over the median), `min`, `max`, `exact` when every repeat agreed, `commit` and `date`. It holds labels and numbers only.

`sigma` is 1.4826 × the median absolute deviation. When more than half the repeats tie, that is 0 although the rest moved, so the table uses 1.2533 × the mean absolute deviation from the median instead. Only a metric that never varied is stored as 0, with its `n` as the evidence.

Five repeats in one sitting share one machine state, so for timings they understate how far a run at another time lands. On the shared Mac, bench `repeat_ms` moved 18% (90th percentile) within a sitting and 30% between sittings, and one task ran twice as slow in one sitting as in three others. So a timing that varies in its repeats (unit `ms`, not exact) also gets `sessions` and `session_rel_sigma`: 1.2533 × the mean absolute log ratio of each stored commit's median to the median of those medians, over at least three commits. Commits may differ in code too, so this errs wide. A metric that never varied in its repeats never gets it: a different value at another commit is a real change.

Measure repeats, inside one heavy-job slot, at a clean commit:

| Gate | Command |
| --- | --- |
| Bench tasks | `QA_PORT=<port> npm run bench:models -- --run <task ...> --repeat 5 [--shipped]`, then `npm run score:history -- save`. `--shipped` skips candidate adapters |
| `mcp-perf`, `local-package`, `discovery`, `check`, `check-fast`, `qa` | `npm run score:repeat -- 5 <gate> [-- extra args]`. For `qa` pass the spec after `--`. `check-fast` runs a fixed file set so every repeat runs the same plan |
| Anything else that writes score records | `npm run score:repeat -- 5 -- <command ...>` |

`score:repeat` refuses a dirty tree, collects a gate's report with `score:collect` when the gate did not write records itself, fails when HEAD moves during the runs, and saves the commit's scores to the durable store.

| Command | Does |
| --- | --- |
| `score -- noise build [--min 5] [--fresh] [--dry-run]` | Reads `dist/scores` and the durable store, keeps keys with at least five non-null clean repeats at one commit (the newest such commit; never pooled across commits), and merges them into the table. Keys with no new evidence stay unless `--fresh` |
| `score -- noise show [pattern]` | Lists entries, with `tolerance 1v1` = 3 × √2 × σ |
| `score -- noise missing` | Required keys with fewer than five repeats, and the command that fills each. Exits 1 when any |
| `score -- noise budgets` | Each budget next to the noise of the keys it judges (90th percentile σ and relative σ) and whether it cites a measurement. Exits 1 when one does not |

`tests/noise.test.mjs` keeps it honest. It fails when a metric with a threshold in `TOOL_METRICS`, the `completed`, timing and byte keys and at least one quality key of each shipped bench task, or a required check of the release gate (`requiredChecks()` in `scripts/loop/release-scores.mjs`, when the checkout has it) has no entry with five or more repeats. It also fails when a non-zero `drift` or `noise` budget has no `measured` field (σ or relative σ, n, number of keys), when no table entry backs it, or when the budget is tighter than 3 × √2 × the σ it cites (the larger of its repeat and session σ). `UNMEASURED` in `budgets.mjs` lists the budgets still waiting for a measurement, each with the reason and the command. A new bench task or gated metric therefore lands with its repeats: run it five times, `npm run score -- noise build`, and commit `noise.json`.

## Score history and baselines

`dist/` is wiped between runs, so `npm run score:history` keeps scores in a local store outside Git: `~/.local/share/tooldrawer-loop/scores/<commit>.jsonl`, or `$TOOLDRAWER_LOOP_HOME/scores`. The store is append-only. Identical records are dropped and nothing is ever deleted.

| Command | Does |
| --- | --- |
| `score:history -- save [<commit> \| --all]` | Copies `dist/scores` into the store (default: HEAD). Exits 1 when there was nothing to save |
| `score:history -- baseline [--baseline <sha\|tag>]` | Picks the newest `live-*` release tag reachable from HEAD (not HEAD itself), else `git merge-base HEAD origin/main`. Exits 1 when the baseline has no stored scores: a missing baseline is never a pass |
| `score:history -- trend <check> <metric> [--tool x] [--host h] [--last N]` | The key's latest run per tool and host across the newest N commits on HEAD that have one, with the change from the previous one |
| `score:history -- list` | Stored commits and record counts |
| `score:history -- save-merge [<ref>]` | Saves a merged commit's scores (default HEAD). With none measured there, copies the clean records of a stored commit with the identical tree, with the commit set to the merge. Exits 1 when neither exists |
| `score:history -- install-hook` | Adds a `post-merge` hook that runs `save-merge` after a merge or pull into `dev`. Refuses to replace another hook |
| `score:seed -- (--baseline \| <ref>) --port <QA_PORT>` | Runs the release's required checks at a commit in a temporary worktree and saves them. See [release gate](#release-gate) |

Each takes `--json`. It never fetches, so run `git fetch --tags` first when the newest release matters. Scripts read a commit's scores with `loadScores(commit)` from `scripts/loop/history.mjs`, which merges `dist/scores` and the store and accepts short or full shas.

History saves itself at these points:

- `npm run check` saves everything `dist/scores` holds for HEAD when it ends, pass or fail, so the scores of every gate run at that commit go with it.
- `npm run release` saves the candidate's scores before it compares and tags, then the gate's records, and again after the publish succeeds.
- A merge into `dev`: `npm run dev:merge -- <branch>` merges in a checkout of `dev` and saves the merged commit's scores. For a pull request merged on GitHub, run `git fetch origin dev && npm run score:history -- save-merge origin/dev`. A branch rebased on `dev` and merged by fast-forward, squash or merge commit has the same tree as its head, so the head's `npm run check` scores carry over. When the tree differs, run `npm run check` at the merge. `npm run score:history -- install-hook` makes every local merge or pull into `dev` do this on its own; it writes to the repository's shared hooks folder, so every worktree gets it.

Save by hand (`score:history -- save`) after any other gate run you may want to compare against later.

## Release gate

`npm run release` runs `npm run check`, then compares the candidate's stored scores with the last release's before it can publish (`scripts/loop/release-scores.mjs`). The baseline is the newest `live-*` tag reachable from HEAD, as `score:history -- baseline` picks it. Only records from a clean tree count. It refuses when:

- the candidate has no stored scores for a required check: `check`, `discovery` (both folders), `local-package`, and bench quality for every tool in `TOOL_METRICS` with its own metric. The release itself runs `check` and `local-package`; run the bench at the candidate before releasing, or `npm run score:seed -- <sha> --port <QA_PORT>` in a heavy-job slot;
- the baseline has no stored scores. A missing baseline is never a pass;
- a key of those checks regressed or went missing (`score compare` statuses). Candidate adapters (`bench.<task>.<adapter>`) and other gates stay in history but do not hold a release.

The owner can accept named regressions with `--allow-regression "<reason>"` on both the check and the publish run. The release prints every regressed key, records `allow_regression = 1` in its `release` scores (never the reason) and puts the reason and the keys in the release tag message. It does not cover a missing baseline or a missing required check.

Seed a baseline once per release that has none, in a heavy-job slot:

```sh
git fetch --tags origin
npm run score:history -- baseline              # which release, and whether it has scores
npm run score:seed -- --baseline --port 9341   # check, local-package and every required bench task
npm run score:history -- baseline              # now exits 0
```

`score:seed` checks the commit out in a temporary worktree with this checkout's `node_modules`, runs this checkout's `check` runner there, the commit's own `verify-local-package` and `bench:models -- --run <task>` for each required task, converts their reports with the current adapters and saves the records to the store. A task the old commit does not have is listed as failed and left out; the comparison then shows it as new. `--only check,local-package,bench`, `--tasks a,b`, `--keep` and `--dry-run` narrow or show the plan.

## Fast check

`npm run check:fast` runs one loop iteration in seconds to about a minute. It takes the files changed since the merge base with `origin/dev`, plus the working tree, and runs only the unit tests and checks that cover them. `npm run check` stays the gate before handoff.

- A test covers a file when it imports it or names its path in a string, directly or through other files. A string naming a folder covers every file in it. The scan is cached in `dist/check-fast/graph.json`.
- `CHECKS` in `scripts/check-fast.mjs` adds what imports cannot show: catalog and query files run the discovery bench, `src/worker/**` runs the Wrangler dry run and the MCP smoke against a local Worker, shared CLI files and `packages/tooldrawer/**` run the sync check and package tests, and `src/tools/model-files.json` runs the add-model check.
- A change that reaches the UI build rebuilds it first. A change to `package.json`, the lockfile or `scripts/build-html.mjs` runs every unit test. `tests/loop-contracts.test.mjs` always runs.
- It prints each choice and the reason, and lists changed files that nothing covers. Check those another way.
- Options: `--dry-run` lists the plan, `--files a,b` pretends only those files changed, `--all` runs everything, `--base <ref>` compares with another ref, `--json` prints the plan and results as JSON, `--no-scores` skips recording.
- Each run appends `check-fast` scores (`passed`, `failed`, `duration_ms`) to `dist/scores/<commit>.jsonl`. Each unit test file and each check counts as one step.

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

`npm run analytics:report` builds findings from what it already computes (`scripts/analytics/findings.mjs`) and prints them under `findings`. `--findings-out <file>` writes `{v, generated_at, window, baseline_window, findings}`. `--fail-on high|medium|low` exits 1 when any finding at or above that severity has direction `regressed`; the report still prints first.

| Field | Meaning |
| --- | --- |
| `id` | Metric plus a hash of the cohort, so the same problem keeps the same id week to week |
| `source` | The report section it came from: `regressions`, `runs`, `quality`, `demand`, `handoffs`, `journeys`, `performance`, `experiments`, `chatgpt_voice`; or `sentry` and `edge` from the [edge readers](telemetry.md#sentry-and-mcp-edge-findings) |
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

## Pulling production telemetry

`npm run telemetry:pull -- <dataset>` fetches a dataset with no copy step and writes `dist/telemetry/<dataset>.json` plus `<dataset>.meta.json`. Datasets: `agent-current`, `agent-baseline`, `diagnostics-current`, `diagnostics-baseline`, `funnel`, `channels`, `sessions`, `agents` (agent use in the wild, read by `npm run report:agents`, which can write `agents-wild` field scores with `--scores`), `sentry-issues` (Sentry error events per issue), `cf-mcp` (MCP requests and Worker failures from Cloudflare Analytics Engine), `agents-cf` (the Cloudflare cross-check for `agents`) and `cf-worker-timing` (Worker CPU, wall and request-time quantiles from Cloudflare's Workers analytics, plus the Worker's upstream waits; read it with `npm run analytics:worker-timing`). Tokens come from environment variables or macOS Keychain items: `posthog-personal-api-key`, `sentry-auth-token` and `cloudflare-api-token`. A loop should read the meta file first and stop unless `complete` is `true`. Exit codes: 0 pulled, 1 failed or incomplete (HTTP error, cut-off or mismatched pages, zero rows without `--allow-empty`, newest row older than `--max-age`), 2 credential not set or refused. See [the telemetry guide](telemetry.md#pull-telemetry-without-a-copy-step).

```sh
npm run telemetry:pull -- agent-current
npm run telemetry:pull -- agent-baseline
npm run analytics:report -- dist/telemetry/agent-current.json dist/telemetry/agent-baseline.json
```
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

## Reproduce a finding

`node scripts/loop/repro.mjs <findings.json> [--json] [--port 9116]` turns each finding into a ranked plan. It matches the cohort (tool, surface, host_app, backend, device_class, browser, platform) and the `repro` hint against the QA flow listing from `npm run qa -- --list --json`. Name a flow in `repro.qa_flow` by its listing label, such as `embedded` or `stress:roundtrip`, or by a tag.

Each plan gives up to three local commands, each with what it covers and what it does not. A cohort on Linux or with a hardware GPU also gets a fleet command (`npm run qa:fleet -- <suite> <host>`). Some cohorts need hardware or clients the harness lacks: iOS or Safari, a real Android phone, a signed-in chat client, Windows, or a host with no simulated version. For those the plan says `not reproducible locally` and names the check in [device QA](device-qa.md) or [host acceptance](host-acceptance.md). `status` is `local` only when a flow covers the whole cohort with no manual step. Otherwise it is `partial`, `manual` or `none`. The harness is desktop Chrome with emulated viewports and simulated hosts, so a pass there is not a pass on the device.

A `discovery_miss.<category>` finding has no QA flow. Its plan runs the discovery benchmark (`npm run bench:discovery -- --check --verbose`) and is `partial`, because the benchmark's queries are synthetic, not the field phrasing.

## Triage loop

`npm run loop:triage` takes production data to a fix plan in one command. It runs the other loop commands as subprocesses, in order:

1. **Pull**: `npm run telemetry:pull -- agent-current` and `agent-baseline` into `dist/telemetry/`, plus `diagnostics-current` and `diagnostics-baseline` when the pull script offers them.
2. **Find**: `npm run analytics:report -- dist/telemetry/agent-current.json dist/telemetry/agent-baseline.json --findings-out dist/loop/findings.json`. Every finding must pass `validateFinding()`.
3. **Edge sources**: `npm run telemetry:pull -- sentry-issues` and `cf-mcp`, then `npm run analytics:sentry` and `analytics:mcp-edge` with `--findings-out dist/loop/findings-<source>.json`. Their findings join `dist/loop/findings.json`, so the next steps treat them like PostHog's. A Sentry brief names the issue id and says to keep event text out of commits and PRs.
4. **Repro**: `node scripts/loop/repro.mjs dist/loop/findings.json --json` maps findings to QA flows. It lists flows with Playwright, so run `npm run build:ui` once in a fresh checkout.
5. **Brief**: each regressed finding at or above `--min-severity` (default `high`) gets `dist/loop/briefs/<finding-id>.md`. A brief holds the cohort, current and baseline values with bounds, n, window, the repro plan, the guides to read, the verification bar (`npm run score -- compare <base> <head>`: the repro passes, nothing regresses) and the privacy rules. It holds labels and numbers only, never event rows.
6. **Remember**: `~/.local/share/tooldrawer-loop/ledger.jsonl` (or `$TOOLDRAWER_LOOP_HOME/ledger.jsonl`) keeps each finding's first and last sighting and status, so a finding is briefed once.

Each source runs when its credential exists. When `telemetry:pull` exits 2 for a source (token not set or refused), the runner logs that step as `skipped` with the reason and goes on with the other sources. Skipped PostHog means no report step. If no source has a credential, the run exits 2. A source that fails for another reason is named in the step log and `next` and makes the run exit 2, but the other sources still brief. A fixed finding is only verified in a run where its own source ran.

If a step's command is not in the checkout, the runner reports it as `step unavailable`. When pull is missing, it uses exports already in `dist/telemetry/`. When repro is missing, the brief uses the finding's own repro hint. When find is missing, nothing can be judged and the run stops.

| Exit | Meaning |
| --- | --- |
| 0 | No new regressions to brief. Known ones may still be open. |
| 1 | It wrote at least one new, escalated or reopened brief. |
| 2 | A required step was unavailable, failed or wrote invalid findings, a source failed, or no source had a credential. |

The runner writes local files only. It never opens issues, pushes, starts agents or schedules anything. It prints the next commands instead.

### Statuses

| Status | Set by | Meaning |
| --- | --- | --- |
| `open` | runner | Regressed, below the severity bar |
| `brief_written` | runner | Briefed. Not briefed again unless severity rises |
| `fixed_pending_release` | `--mark <id> fixed --commit <sha>` | Fix is on `dev`, waiting for the field |
| `verified_in_field` | runner | A `live-*` release containing the fix went out before the current window began, and the cohort no longer regressed |
| `wont_fix` | `--mark <id> wont_fix` | Tracked, never briefed |

If a fixed or verified finding regresses again in a window that ran the fix, the runner reopens it and writes a new brief that says the fix did not hold. A release inside the current window does not count yet, because that window mixes old and new code.

### Run it by hand

```sh
npm run loop:triage -- --demo                # synthetic data, no network, own ledger under dist/loop/demo
npm run loop:triage                           # real data (needs the pull credentials of telemetry:pull)
npm run loop:triage -- --min-severity medium --json
npm run loop:triage -- --mark <finding-id> fixed --commit <sha>
npm run loop:triage -- --mark <finding-id> wont_fix
npm run loop:triage -- --exports <dir> --out <dir> --release-repo <git dir>
```

- `--exports <dir>` skips the pull and reads `agent-current.json` and `agent-baseline.json` (and both diagnostics files, when present) from that folder: exports pulled earlier, or synthetic ones. A missing PostHog export stops the run with exit 2. `sentry-issues.json` and `cf-mcp.json` are read when present, with their `.meta.json`; a missing one skips that source without a network call.
- `--out <dir>` writes `findings.json` and `briefs/` there instead of `dist/loop`.
- `--release-repo <git dir>` reads `live-*` release tags from that checkout instead of the current one, for a checkout without the tags fetched.
npm run loop:triage -- --record <findings.json>   # findings from another source
```

The weekly report finds only what its windows can test. A problem seen elsewhere, such as a Sentry group or a cohort too small for the regression screen, goes in with `--record`: a file of finding records (`{findings: [...]}` or a list) that each pass `validateFinding()`. A new id starts `open`; a known one only moves its last sighting. Then `--mark` works on it like any other.

For each new brief, run `npm run loop:fix -- <finding-id>` (below), or start a fixer agent by hand in a fresh worktree off `dev`. After the fix lands on `dev`, mark it fixed. Release it the usual way, with the owner's OK. Later runs move it to verified.

### Scheduling it

Today the loop runs only when someone starts it. A schedule would be new infrastructure, so it needs Justin's approval first:

- **Cloud scheduled task**: a daily agent runs `npm run loop:triage` in a fresh checkout. It needs read-only telemetry credentials in that environment and a place to keep the ledger between runs, because a fresh checkout has no home folder state. When the run exits 1, it could start a fixer agent per brief.
- **Worker cron**: a Cloudflare cron trigger runs only steps 1 and 2 and stores labels and counts. It cannot run Git, QA or agents, so a person or agent still runs the rest locally. It adds a hosted job and its storage.

Either way the runner stays the same, and outward actions (issues, pushes, releases) stay with a person.

## Fixer loop

`npm run loop:fix -- <finding-id>` hands one brief to a headless agent and keeps its work only when the gates pass. A kept fix becomes a pull request against `dev` for the owner to review. The loop never merges.

1. **Worktree**: reads the finding's ledger entry and brief, fetches `origin/dev` (or `--base <ref>`), and creates branch `loop/fix-<finding-id>` (with `-2`, `-3` when taken) in a worktree under the loop home. A second, detached worktree at the base runs the base side of each check. Both share the checkout's `node_modules` when the lockfiles list the same packages (the package's own version may differ); otherwise they run `npm ci`. The brief goes to `dist/loop/brief.md` in the worktree, outside Git.
2. **Agent**: `claude -p --model claude-opus-5-5` with the brief, the gates and the rules as its prompt, bounded by `--max-turns 60`, `--max-budget-usd 25` and a 40 minute timeout (`--max-turns`, `--max-budget-usd`, `--timeout-min` change them). `--agent-cmd <executable>` runs another command instead, with the prompt file in `LOOP_FIX_PROMPT`; the tests and the revert demo use it.
3. **Commit**: the runner commits whatever the agent changed. No change is a revert. A change to the gate itself is a revert: `scripts/loop/`, `scripts/check-fast.mjs`, `scripts/check.mjs`, `.github/` and `.claude/`. That includes what the gates run from the fix's own tree: `package.json` and `package-lock.json` (they define `check:fast` and the repro), and the discovery benchmark with its query sets (`tests/discovery-bench.mjs`, `tests/queries/`, `tests/holdout/`).
4. **Gates**, in order:
   - The brief's first repro command (or `--repro "npm run ..."`) must pass on the fix. It also runs on the base, as evidence. `{port}` becomes `--port`, else `QA_PORT`, else 9116. Every step gets that `QA_PORT`.
   - `npm run check:fast -- --base <base>` must pass on the fix. When its only failures are up to three unit test files, those files rerun once with `node --test`. A pass then counts, and the pull request names the files as flaky. Failed checks never rerun.
   - Both sides run the score commands from a clean `dist/scores`: the discovery benchmark (`--scores` and `--scores --holdout`) plus each `--score "<command>"`. Then `score-cli compare` from the runner's own checkout, so a fix cannot change its own budgets, must say keep: nothing regressed or missing.
   - Something must measurably improve: a score moved the better way, or the repro failed on the base.
5. **Keep**: pushes the branch, makes sure the `needs-owner-approval` label exists, and opens a pull request against `dev` with that label. Its body holds the verdict, the gates, the scores table, the agent's summary and the brief. `--no-pr` stops before the push.

| Exit | Meaning | Worktree | Pull request |
| --- | --- | --- | --- |
| 0 | Keep | Removed once the pull request is open; the branch stays | Opened against `dev`, waiting for the owner |
| 1 | Revert: a gate failed, nothing changed, nothing improved or the gate files changed | Kept for inspection | None |
| 2 | Broken: a step could not run (base, worktree, agent error or timeout, scores, compare, push, `gh`) | Kept for inspection | None |

Each run appends a `fix_run` to the finding's ledger entry: verdict, step, base, head, branch, pull request number and the comparison counts. The status does not change, because a pull request is not a fix on `dev`. Logs, the settings file, the pull request body and `summary.json` go to `fix-runs/<run>/` in the loop home. Worktrees go to `worktrees/<run>/`. Base and head scores are also saved to the score store.

### The fixer's permissions

The runner writes a settings file for each run (`fixerSettings()` in `scripts/loop/fix.mjs`) and starts `claude` with `--permission-mode dontAsk`, `--permission-prompts none`, `--setting-sources project`, `--strict-mcp-config` and `--disable-slash-commands`. Anything not allowed is denied without a prompt, and deny rules beat allow rules. A trial run checked this: an edit in the worktree and `npm test` ran; `git push`, `curl`, a `node` network call and writes outside the worktree were denied.

- **Allowed**: reading and editing inside the worktree, reading the shared `node_modules`, and Bash commands that start with the npm scripts for checks, tests, QA, benchmarks and scores, `node --test`, `node tests/`, read-only Git (`status`, `diff`, `log`, `show`, `blame`, `grep`), and read-only shell tools.
- **Denied**: `git push`, `commit`, `checkout`, `reset`, `rebase`, `merge`, `fetch`, `remote`, `config` and other Git writes; `gh`, `curl`, `wget`, `ssh`, `npx`, `wrangler`; `npm install`, `ci` and `publish`; release, deploy, dev server, telemetry pull, fleet and connector checks; web fetch and search; subagents; edits to `.git` and to the gate files.
- **Sandbox**: every Bash command runs in the OS sandbox. It writes only in the worktree and the temp folder, reaches only local servers, and cannot retry outside the sandbox. Worker checks that probe the model mirror (the status check in `mcp-smoke`) fail inside it, so the agent's own `check:fast` may fail there. The runner's `check:fast` runs outside the sandbox and is the gate.

The runner itself commits, pushes and calls `gh`, and only after the gates pass.

Known gap: the gates run the fix's own code (the repro, `check:fast` and the score commands) outside the sandbox, with the runner's network and Git credentials. The agent cannot push or reach the network during its session, but a test it writes runs unsandboxed in the gates. Run `loop:fix` only where that is acceptable, and review every pull request before merging.

```sh
npm run loop:triage -- --min-severity low          # writes briefs and ledger entries
npm run loop:fix -- <finding-id>                   # agent, gates, then a PR on keep
npm run loop:fix -- <finding-id> --score "npm run bench:models -- --run voice" --port 4620
npm run loop:fix -- <finding-id> --agent-cmd ./my-agent.sh --no-pr
```

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- A run that outlives its HEAD writes dirty records. If the checkout moves to another commit while a gate runs, `appendScores` and `writeGateScores` mark every record for the old or new HEAD `dirty` and print a warning, because the run may have measured one tree under the other's commit. The release gate and `:clean` comparisons ignore them. Rerun on a checkout that stays put.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
