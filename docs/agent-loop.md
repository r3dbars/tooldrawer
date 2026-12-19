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
| `scripts/bench/mcp-perf.mjs` (also `dist/mcp-perf/<sha>.json`) | `mcp-perf` | tool name for per-call rows | `module_init.median_ms`; `server.<endpoint>.<method>.{median_ms,p95_ms,cold_ms,gzip_bytes}`; `server.<endpoint>.call_<variant>.*` per tool; `server.<endpoint>.call_query.{median_ms,median_cold_ms}` per tool, the median over its search queries (the query text stays in the report); `tools_call.max_*`; `app.<app\|directory>.<rate>x.{ready_ms,median_fcp_ms,median_ready_ms,median_long_task_ms,not_ready}`; `voice\|transcribe.<run>.*_ms`, `.error` (all lower) | `not_ready <= 0`, `error == 0` |
| `node scripts/loop/page-bytes.mjs` (after `npm run build:ui`) | `page-bytes` | the page's tool id, null for home | `first_load_gzip_bytes`, `html_gzip_bytes`, `js_gzip_bytes`, `css_gzip_bytes` (bytes, lower), `requests` (count, lower): the page plus its stylesheets, scripts, module preloads and their static imports, each gzipped at level 9, as the Worker serves them in-process. Dynamic imports are not counted | none |
| `npm run qa:fleet` · `scripts/fleet/run.mjs` (also `dist/fleet/<id>/summary.json`) | `fleet.<suite>` | null; `env.host` is the target, `env.os/arch/node` the host's own, `seed` per run, `run_id` the fleet id | `host_passed` (bool); `passed`, `failed`, `missing` (count); `duration_ms` | `host_passed == 1`, `passed >= total`, `failed`/`missing <= 0` |
| `npm run verify:local-package` · `scripts/verify-local-package.mjs` (also `dist/local-package/report-<os>-<arch>.json`) | `local-package` | package tool name (`speak`, `transcribe`, …), null for `cli`, `mcp`, `npm` | each perf key as reported, such as `speak.cli` (ms) or `speak.rtf` (x, lower); `checks_passed`, `checks_failed`, `checks_skipped` | each step's budget (`<=`), `checks_failed <= 0` |
| `npm run qa:voice` · `scripts/voice/qa.mjs` (also `dist/qa*/voice-<mode>.json`) | `voice-qa` | `voice` | `<mode>.passed` (count, higher); bench: `bench.<phase>.{p50_ms,p95_ms}` for navigation, `warm.*` and `not_warm.*` (`play` is the whole play) | `passed >= required`; a run that left no receipt is `fail` |
| `npm run qa:voice:gate` · `scripts/voice/gate.mjs` | `voice-gate` | `voice` | `ok` (bool), `problems` (count) at HEAD | `ok == 1` |
| `npm run qa:voice:loop` · `scripts/voice/loop.mjs` | `voice-loop` | null | the step records of `check`, for steps `check`, `quick`, `sweep`, `bench`, `gate` | as `check` |
| `npm run release` · `scripts/release.mjs` | `release` | null | `score_gate`, `allow_regression`, `published` (bool); `baseline_records`, `required_missing`, `compared`, `regressed`, `missing` (count) | `score_gate == 1`, `required_missing <= 0` |
| `tests/discovery-bench.mjs --set <set>` | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, prefixed by set (`holdout_`, `holdout_v2_`, `adversarial_`, `adversarial_dev_`, `dev2_`, …; none for `queries`); `<prefix>unsupported_rate` for requests no tool can do (ratio, higher) | per set: `DISCOVERY_SETS` in the bench ([search measurement](search-measurement.md)) |
| `bench` · `dist/bench-<port>/results.json` (a fresh `npm run bench:models` appends the same scores itself) | `bench.<task>` for the shipped adapter, `bench.<task>.<adapter>` for a candidate | tool id from `scripts/bench/tool-metrics.mjs`; null for OCR | `completed` (bool); `first_ms`, `repeat_ms` (ms), `cold_bytes`; quality from `scripts/bench/scores.mjs`, such as `roundtrip_wer`, `wer.<clip>`, `cer`, `iou`, `alpha_mae`, `aligned_gain_db.<clip>`, `cell_f1.<case>`, `face_recall`, `chrf.<case>`, `psnr_gain_db.<case>`, `line_f.<case>`, `speaker_accuracy.<case>`, `pair_f1.<case>`, `top1_words.<case>`, `mrr_related.<case>` | `completed >= 1`; the shipped adapter's thresholds in `tool-metrics.mjs`; budgets in `scripts/loop/budgets.mjs` |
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

Repeated records for one key at one commit are repeats. The comparison uses their median. The tolerance is the larger of the key's budget and three robust standard deviations of the difference (1.4826 × the median absolute deviation, pooled over both sides). A single record per side uses the budget alone. Budgets live in [`scripts/loop/budgets.mjs`](../scripts/loop/budgets.mjs). The first entry whose check, tool, metric and unit patterns match wins. Each entry gives an absolute or relative tolerance and optional hard limits. The proposed swap gates from [model benchmarks](model-benchmarks.md#proposed-swap-gates) are entries there. Times, bytes and memory may move 10%. Anything without a budget must not move the worse way. Pass `--budgets <file.mjs>` to try other budgets.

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

## Hill-climb targets

`scripts/loop/targets.mjs` lists what an autonomous loop should improve next: one number per target, the command that measures it the same way every time, a goal, and where a fixer should look. `npm run loop:targets` ranks them by the scores stored for HEAD.

```sh
npm run loop:targets                                   # rank by the scores already stored at HEAD
npm run loop:targets -- --measure --cheap --repeat 2   # cheap targets twice: value and run-to-run spread
QA_PORT=9175 npm run loop:targets -- --measure         # every target; heavy ones wait for a heavy-job slot
npm run loop:targets -- --only blur-faces-recall --json
npm run loop:targets -- --commit <sha>                 # rank another commit's stored scores
npm run loop:targets -- --base <sha>                   # did each target move since <sha>?
npm run loop:targets -- --measure --guards --repeat 2  # also score every guard set (never in a fixer's view)
npm run loop:targets -- --guards --base <sha>          # did each guard hold since <sha>?
```

`--measure` runs each distinct score command once per repeat, cheap ones first, then the heavy ones one after another inside a single heavy-job slot held for the batch (`scripts/loop/slots.mjs` when present, else the same `mkdir locks/slot-<n>` protocol). It then saves `dist/scores` to the store (`score:history -- save`, skipped with `--no-save`), deletes its own `dist/bench-<QA_PORT>`, and exits 1 if any score command failed.

Each target has `id`, `tool` (null for app-wide), `kind` (`speed`, `size`, `quality`, `reliability`), the `check`, `metric` and `better` of the score record it reads, a `goal`, the `score` command, an optional `repro` command, a `guard` (required for quality targets, below), `heavy`, `minutes`, `scope` (the files to read first) and `notes` (where the headroom likely is, not the fix). `tests/loop-targets.test.mjs` checks that every command, file and scope path exists, that bench targets name a real task, and that each metric name is one its scorer writes.

Ranking uses the median of the clean records for each target at the commit:

- **Status.** `fail` when a record misses its own threshold, `below_goal`, `at_goal`, `error` when the score command failed, `unmeasured` when there is no record.
- **Headroom.** The distance to the goal as a share of the goal when higher is better, or of the current value when lower is better (the share a fix could remove). Zero at or past the goal.
- **Order.** Failing thresholds first, then by headroom, then the rest.
- **Spread.** `max - min` over repeats at the commit. It is marked `noisy` when it is larger than the change `npm run score -- compare` tolerates for that key, because a fix could not be told from noise.

`score compare` decides keep or revert: nothing regressed and nothing went missing. It cannot say whether the target itself got better. Some budgets are wide on purpose: Blur Faces may take up to 100 ms more per photo, so a 44 ms to 30 ms speedup compares as `unchanged`. `targetProgress(target, base, head)` (and `--base <sha>`) calls a target `improved` when its median moved toward the goal by more than the larger run-to-run spread of the two sides. With one run on each side it uses the compare budget instead. A timing must beat both, because it drifts between sessions more than it spreads within one: the first `find_tool` search was 12.7 and 10.7 ms on the same code in two sessions, with spreads of 0.2 and 1.5 ms. A fix counts when compare keeps it and its target is `improved`.

Choosing targets:

- A target must be fixable in app code, without new models, weight changes, the owner's approval or a real device.
- It must be measurable in minutes, and give the same value twice on one commit within its budget.
- A bench target only moves when the bench runs the app's own code. Blur Faces runs `face-tiles.js`; Spreadsheet and Missing Receipts run `formats.js`; Caption runs `alignTokenTimes` and `trimPauses`; Transcribe runs `speechCuts`. When a fix lives elsewhere, the bench must call the same shared function, never a copy. Never edit a fixture or a reference to move a score.
- Discovery targets tune on a training set (`docs/search-measurement.md`) where their tool has headroom. The sealed sets are their guards, never their target.
- `bench:models -- --run --shipped <task>` measures only the adapter the tool ships. Use it for targets. Candidate adapters are for swap decisions.

### Guards

A fixer sees its target's cases and, through `dist/loop/base/`, how the base scored on each of them. A fix can then win by fitting those cases: earlier real runs raised a discovery holdout rate by adding rules aimed at the held-out phrasings, and a receipt score after the fixer read the scored receipts' OCR text, with nothing held back to check either. So every quality target has a **tuning set**, its own `score` command, which the fixer may see, and a **guard** it never sees:

- **Bench targets.** `npm run bench:models -- --run --guard <task>` builds the task's guard set from `scripts/bench/guards.mjs` with the same drawing or synthesis code and scores it with the same code as the tuning cases. Each guard case has the tuning case's name, so its record has the same metric under check `guard.bench.<task>`. What differs is the data: other seeds for faces, tables, receipts, contacts, turns and screenshots; other shops and items, other fictional people and towns, other screens and related-wording questions; other caption sentences and voices; the Pitch and Radio sample recordings instead of Draft and Story for Transcribe and Who Said What, other voice pairs and another noise seed; subtitle cues from sentence templates with seeded names, times and numbers. Results go to `dist/guard-<QA_PORT>/`, never `dist/bench-<QA_PORT>/`, and the guard run skips the timing repeats.
- **Discovery targets.** The sealed sets `holdout-v3` and `adversarial-v2`: the tool's own rate and the combined rate of each. They have not been tuned on and are not in the word model.

A target's `guard` is `{ check, metric, tool?, better?, score, tolerance?, paths }` or a list (`tool` and `better` default to the target's). It holds when its median on the head is no worse than the base's by more than `tolerance` (0 here: every guard value repeated exactly, below). A guard with no record on either side fails: a guard that did not run proves nothing. `guardVerdicts(target, base, head)` gives the verdicts; `loop:targets -- --guards --base <sha>` prints them. A fix is kept only when `score compare` keeps it, its target `improved` and every guard held.

How `loop:fix` and `loop:auto` use it (wired where those scripts live):

- **Never shown.** Run a target's guard commands (`guardCommands([target])`) only after the agent stops, on both sides. Leave every record `isGuardRecord()` matches out of `dist/loop/base/` and the prompt. Deny the fixer `Read` as well as `Edit` on `guardPaths(target)`: `scripts/bench/guards.mjs`, or the sealed set folders.
- **Never editable.** `protectedPaths(target)` lists the guard paths, the measuring stick of the target's checks (the bench's runner, fixtures, references and scorers, or the discovery bench and every query set) and `scripts/loop/targets.mjs`. Pass each as `--protect` (or add it to the gate paths). `scripts/bench/models.mjs` stays editable: making the bench call the app's shared code is a real fix.
- **Gate.** After `score compare`, require `guardVerdicts(target, base, head).held`. Record the rows in the fix run.

Tuning and guard values, measured December 18, 2026 at `74ff6030`, whose app code (`src/`) is `origin/dev` at `8d95037c`, and before that at `7cbd21d6` on `origin/dev` `3811ec19`. Two runs at each, each in one heavy-job slot; every value was identical in all four (spread 0). All runs are in the score store. Rows 8 and 9 of the baseline table above come from this measurement too: on that `dev`, the old discovery targets were already at 100% on their tuning queries, and Cutout's only misses were in sealed sets.

| Target | Tuning value | Guard | Guard value |
| --- | ---: | --- | ---: |
| `screenshot-related-top1` | 0.4 | `top1_related.crowded-dark` | 0.3 |
| `transcribe-hard-wer` | 0.75 | `wer_hard` | 0.696 |
| `receipts-small-f1` | 0.522 | `cell_f1.small` (six receipts) | 0.833 |
| `caption-word-timing` | 171.2 ms | `word_mean_ms.clean`, `word_match.clean` | 114.9 ms, 0.767 |
| `contacts-messy-f1` | 0.556 | `pair_f1.messy` | 0.571 |
| `grab-discovery` | 0.667 | Grab `holdout_v3`, `adversarial_v2` top-1; combined of each | 0.8, 0.875; 0.966, 0.972 |
| `speaker-similar-voices` | 0.695 | `speaker_accuracy.similar-voices-10db` | 0.634 |
| `blur-faces-recall` | 0.818 | `face_recall` | 0.727 |
| `spreadsheet-dense-f1` | 0.835 | `cell_f1.dense` | 0.724 |
| `translate-hard-chrf` | 75.5 | `chrf.hard` | 72.4 |
| `youtube-discovery` | 0.9 | YouTube `holdout_v3`, `adversarial_v2` top-1; combined of each | 1, 0.889; 0.966, 0.972 |

Every guard has room to move both ways, so a fix that only fits the tuning cases shows as a guard that stays flat or drops. Caption has a second guard because its mean error counts only the words it matched: a fix that matched fewer words could lower it.

`tests/loop-guards.test.mjs` checks that every quality target has a guard, that guard commands and paths exist and every guard path is protected, that each guard set is deterministic for its seed, and that it shares no seed, name, sentence, recording, screen, cue or query with the tuning set.

Noise found by measuring twice on one commit:

- **Dropped.** Worker `module_init.median_ms` moved 15 ms on a 45 ms median between two runs on one commit under the shared machine's load. A 10% budget cannot tell a fix from that. The MCP server command still records it, with a 50% budget, so a compare against a stored baseline never finds it missing.
- **Budgeted, other keys.** One score command writes many keys besides its target's. Comparing two runs of the same app code (`origin/dev` and this branch) failed on 27 in-process `mcp-perf` timings that moved 5 µs to 0.13 ms warm and up to 0.73 ms cold. Warm `server.*` times now get a 0.2 ms floor and first calls 1.5 ms, the floor `mcp-perf --compare` already used. After that, the same two runs compare clean.
- **Budgeted.** The first `find_tool` search (`server.*.call_query.median_cold_ms`) was 0.05 ms apart on a quiet machine but 11.5 and 19.4 ms with a bench running beside it. It has a 50% budget in `budgets.mjs`, and its goal asks for less than half the time.
- **Dropped.** Blur Faces `repeat_ms` was 44 ms in one session and 62 ms in another on the same app code, far past its 8.5 ms spread within a session.
- **Budgeted, panel boot.** Each tool's chat panel `ready_ms` (about 80 ms in headless Chrome) ranged by 19.5 ms at the median and 28 ms at p90 over four runs of one app. `app.*` timings get a 30 ms floor.
- **Exact.** Page bytes, chat panel bytes, discovery rates and bench quality metrics gave identical values on every repeat, across sessions and commits.

`npm run score -- compare` fails on any key that regressed, and a run of `mcp-perf` or `bench:models` writes many timing keys besides the target's. On a loaded machine, compare with at least two runs on each side, so the tolerance reflects their spread. With one run per side, two runs of the same app code failed on 30 timing keys. With two per side and the budgets above, the same comparison keeps. Machine load drifts between sessions, so measure the base and the head in the same session.

Baseline, measured December 18, 2026 on `origin/dev` at `a79b8052` and on this change's `1b28371f` (same app code), two runs each, on the shared Apple M5 Max. Every value below was identical in all four runs, except the first `find_tool` search (12.7 and 10.7 ms medians in two sessions). Both commits' scores are in the score store.

| # | Target | Tool | Kind | Metric | Value | Goal | Headroom |
| ---: | --- | --- | --- | --- | ---: | ---: | ---: |
| 1 | `screenshot-related-top1` | find-screenshot | quality | `bench.find-screenshot` `top1_related.crowded-dark` | 0.4 | 0.9 | 56% |
| 2 | `transcribe-hard-wer` | transcribe | quality | `bench.transcribe-hard` `wer_hard` | 0.75 | 0.35 | 53% |
| 3 | `find-tool-first-query` | find_tool | speed | `mcp-perf` `server.mcp.call_query.median_cold_ms` | 12.7 ms | 6 ms | 53% |
| 4 | `receipts-small-f1` | missing-receipts | quality | `bench.missing-receipts` `cell_f1.small` | 0.522 | 0.9 | 42% |
| 5 | `caption-word-timing` | caption | quality | `bench.caption` `word_mean_ms.clean` | 171 ms | 100 ms | 42% |
| 6 | `contacts-messy-f1` | clean-contacts | quality | `bench.clean-contacts` `pair_f1.messy` | 0.556 | 0.9 | 38% |
| 7 | `speaker-similar-voices` | speaker-turns | quality | `bench.speaker-turns` `speaker_accuracy.similar-voices-10db` | 0.695 | 0.9 | 23% |
| 8 | `grab-discovery` | grab | quality | `discovery` `dev3_top1_rate` | 0.667 | 1 | 33% |
| 9 | `youtube-discovery` | youtube | quality | `discovery` `adversarial_top1_rate` | 0.9 | 1 | 10% |
| 10 | `voice-page-bytes` | voice | size | `page-bytes` `first_load_gzip_bytes` | 111,224 | 90,000 | 19% |
| 11 | `chat-panel-bytes` | app | size | `mcp-perf` `server.mcp.resources_read.gzip_bytes` | 246,886 | 200,000 | 19% |
| 12 | `blur-faces-recall` | blur-faces | quality | `bench.blur-faces` `face_recall` | 0.818 | 1 | 18% |
| 13 | `transcribe-page-bytes` | transcribe | size | `page-bytes` `first_load_gzip_bytes` | 102,995 | 85,000 | 17% |
| 14 | `spreadsheet-dense-f1` | spreadsheet | quality | `bench.spreadsheet` `cell_f1.dense` | 0.835 | 0.95 | 12% |
| 15 | `translate-hard-chrf` | translate-subtitles | quality | `bench.translate-subtitles` `chrf.hard` | 75.5 | 85 | 11% |
| 16 | `chat-panels-ready` | app | reliability | `mcp-perf` `app.app.1x.not_ready` | 0 | 0 | guard |
| 17 | `translate-empty-cues` | translate-subtitles | reliability | `bench.translate-subtitles` `empty_cues` | 0 | 0 | guard |

A full `--measure` takes about 3 minutes of heavy-job slot time per repeat on this machine, plus about 20 seconds for the cheap targets. Waiting for a free slot is often longer.

The score store holds every record saved for a commit, including other gates' runs. A compare of two stored commits can fail on a gate only one side ran, such as `check-fast`. Compare the records the target commands wrote on both sides.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
