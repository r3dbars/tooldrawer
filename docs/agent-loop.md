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

Records go to `dist/scores/<commit>.jsonl` in the checkout (`$TOOLDRAWER_SCORES_DIR` overrides it). A step or flow that did not run is `skip`, never `pass`. A run that broke before it could measure is `fail` with no value. A bench task that finished but left a gated metric without a value (a case it did not produce, or not a number) records that gate as `fail`; its other gates are not excused by it. `npm run check` also saves the commit's scores to the durable store when it finishes (see [score history](#score-history-and-baselines)).

| Gate and what writes the records | `check` | `tool` | Metrics (`unit`, `better`) | Threshold |
| --- | --- | --- | --- | --- |
| `npm run check` · `scripts/check.mjs` | `check` | null | `step.<step>.passed` (bool) and `step.<step>.duration_ms` (ms, none) for each step in `STEPS`; `passed`, `failed`, `skipped` (count); `duration_ms` (ms, none) | each step `== 1`, `passed >= steps`, `failed <= 0` |
| `npm run check:fast` · `scripts/check-fast.mjs` | `check-fast` | null | `passed`, `failed` (count); `duration_ms` (ms, lower) | `failed <= 0` |
| `tests/discovery-bench.mjs --set <set>` (writes by default; `--no-scores` skips) | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, prefixed by set (`holdout_`, `holdout_v2_`, `adversarial_`, `adversarial_dev_`, `dev2_`, …; none for `queries`); `<prefix>unsupported_rate` for requests no tool can do (ratio, higher) | per set: `DISCOVERY_SETS` in the bench ([search measurement](search-measurement.md)) |
| Every Playwright run with the QA config (`npm run qa`, the e2e families, `qa:voice`, fleet hosts) · `tests/qa/score-reporter.mjs` | `qa.<flow>`, such as `qa.e2e-audio` or `qa.perf:voice-loop` | null for the spec file; a registry tool id for each tool the spec covers (from its tags and file name) | `passed`, `failed`, `flaky` (count); `skipped` (count, none); `duration_ms` (ms, none) | `passed >= ran`, `failed <= 0`; a flow with no test run is `skip` |
| `npm run qa:required` · `scripts/qa/required.mjs` | `qa-required.<tool>`, and `qa-required` for the run | tool id; null for the run | `web.passed`, `panel.passed` (bool); run: `passed`, `failed` (count, one per tool and surface) and `duration_ms` (ms, none) | `web.passed == 1`, `panel.passed == 1`, `passed >= n`, `failed <= 0`; a run that starts no test, such as on a busy port, writes nothing |
| `npm run bench:models` · `scripts/bench/run.mjs` | `bench.<task>` for the shipped adapter, `bench.<task>.<adapter>` for a candidate | tool id from `scripts/bench/tool-metrics.mjs`; null for OCR | `completed` (bool); `first_ms`, `repeat_ms` (ms), `cold_bytes`; quality from `scripts/bench/scores.mjs`, such as `roundtrip_wer`, `wer.<clip>`, `cer`, `iou`, `alpha_mae`, `aligned_gain_db.<clip>`, `cell_f1.<case>`, `face_recall`, `chrf.<case>` | `completed >= 1`; the shipped adapter's thresholds in `tool-metrics.mjs`; budgets in `scripts/loop/budgets.mjs` |
| `scripts/bench/mcp-perf.mjs` (also `dist/mcp-perf/<sha>.json`) | `mcp-perf` | tool name for per-call rows | `module_init.median_ms`; `server.<endpoint>.<method>.{median_ms,p95_ms,cold_ms,gzip_bytes}`; `server.<endpoint>.call_<variant>.*` per tool; `server.<endpoint>.call_query.{median_ms,median_cold_ms}` per tool, the median over its search queries (the query text stays in the report); `tools_call.max_*`; `app.<app\|directory>.<rate>x.{ready_ms,median_fcp_ms,median_ready_ms,median_long_task_ms,not_ready}`; `voice\|transcribe.<run>.*_ms`, `.error` (all lower) | `not_ready <= 0`, `error == 0` |
| `node scripts/loop/page-bytes.mjs` (after `npm run build:ui`) | `page-bytes` | the page's tool id, null for home | `first_load_gzip_bytes`, `html_gzip_bytes`, `js_gzip_bytes`, `css_gzip_bytes` (bytes, lower), `requests` (count, lower): the page plus its stylesheets, scripts, module preloads and their static imports, each gzipped at level 9, as the Worker serves them in-process with an `ASSETS` binding that reads `public/` (the homepage's `/in-chat/` files come from it). Dynamic imports are not counted | none |
| `npm run qa:fleet` · `scripts/fleet/run.mjs` (also `dist/fleet/<id>/summary.json`) | `fleet.<suite>` | null; `env.host` is the target, `env.os/arch/node` the host's own, `seed` per run, `run_id` the fleet id | `host_passed` (bool); `passed`, `failed`, `missing` (count); `duration_ms` | `host_passed == 1`, `passed >= total`, `failed`/`missing <= 0` |
| `npm run verify:local-package` · `scripts/verify-local-package.mjs` (also `dist/local-package/report-<os>-<arch>.json`) | `local-package` | package tool name (`speak`, `transcribe`, …), null for `cli`, `mcp`, `npm` | each perf key as reported, such as `speak.cli` (ms) or `speak.rtf` (x, lower); `checks_passed`, `checks_failed`, `checks_skipped` | each step's budget (`<=`), `checks_failed <= 0` |
| `npm run qa:voice` · `scripts/voice/qa.mjs` (also `dist/qa*/voice-<mode>.json`) | `voice-qa` | `voice` | `<mode>.passed` (count, higher); bench: `bench.<phase>.{p50_ms,p95_ms}` for navigation, `warm.*` and `not_warm.*` (`play` is the whole play) | `passed >= required`; a run that left no receipt is `fail` |
| `npm run qa:voice:gate` · `scripts/voice/gate.mjs` | `voice-gate` | `voice` | `ok` (bool), `problems` (count) at HEAD | `ok == 1` |
| `npm run qa:voice:loop` · `scripts/voice/loop.mjs` | `voice-loop` | null | the step records of `check`, for steps `check`, `quick`, `sweep`, `bench`, `gate` | as `check` |
| `npm run release` · `scripts/release.mjs` | `release` | null | `score_gate`, `allow_regression`, `published` (bool); `baseline_records`, `required_missing`, `compared`, `regressed`, `missing` (count) | `score_gate == 1`, `required_missing <= 0` |
| `npm run parity` · `scripts/parity/run.mjs` ([surface parity](parity.md)) | `parity.<tool>`, and `parity` for the run | tool id; null for the run | `<a>:<b>.match` (bool) per surface pair, `<a>:<b>.<field>` such as `pcm_mae`, `pixel_mae`, `alpha_iou`, `wer`, `heard_wer`, `hash_equal`; `surfaces_ran` (count); run: `pairs_matched`, `pairs_mismatched`, `pairs_failed` (count) | `match == 1`; same-runtime pairs exact; cross-runtime fields within `TOLERANCES` in `scripts/parity/compare.mjs` |
| `tests/discovery-bench.mjs --set <set>` | `discovery` | tool id, or null for all | `top1_rate`, `top3_rate`, prefixed by set (`holdout_`, `holdout_v2_`, `adversarial_`, `adversarial_dev_`, `dev2_`, …; none for `queries`); `<prefix>unsupported_rate` for requests no tool can do (ratio, higher) | per set: `DISCOVERY_SETS` in the bench ([search measurement](search-measurement.md)) |
| `bench` · `dist/bench-<port>/results.json` (a fresh `npm run bench:models` appends the same scores itself) | `bench.<task>` for the shipped adapter, `bench.<task>.<adapter>` for a candidate | tool id from `scripts/bench/tool-metrics.mjs`; null for OCR | `completed` (bool); `first_ms`, `repeat_ms` (ms), `cold_bytes`; quality from `scripts/bench/scores.mjs`, such as `roundtrip_wer`, `wer.<clip>`, `cer`, `iou`, `alpha_mae`, `aligned_gain_db.<clip>`, `cell_f1.<case>`, `face_recall`, `chrf.<case>`, `psnr_gain_db.<case>`, `line_f.<case>`, `speaker_accuracy.<case>`, `pair_f1.<case>`, `top1_words.<case>`, `mrr_related.<case>`, and for the text tools `change_f1.<case>`, `name_recall.<case>`, `span_recall.<case>`, `leaked.<case>`, `excerpt_recall.<case>`, `ari.<case>`, `quotes_verbatim.<case>`, for the image, document and audio tools such as `psnr_db.<case>`, `field_accuracy.<case>`, `left_out_f1.<case>`, `mask_recall.<case>`, `cue_match.<case>`, `quote_found.<case>`, `clip_edge_ms.<case>` and `join_error_ms.<case>`; a gated metric a finished run left without a value records `fail` | `completed >= 1`; the shipped adapter's thresholds in `tool-metrics.mjs`; budgets in `scripts/loop/budgets.mjs` |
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

Repeated records for one key at one commit are repeats. The comparison uses their median, except for the pass counts of the [release gate](#release-gate). The tolerance is

```
tolerance = max(budget, 3 × √(σ_base² + σ_head²))
```

where each side's σ is:

1. its own robust standard deviation (1.4826 × the median absolute deviation) when it has two or more records at the commit;
2. else the stored σ for its key from the [noise table](#noise), so one record a side is still judged against measured noise. For a timing that also has a session spread, it is the larger of the repeats' σ and `session_rel_sigma` × the side's own value, because a single record is one draw at some other time;
3. else the other side's σ. With none on either side the noise term is 0 and the budget alone applies.

With one record a side and a stored σ, that is 3 × √2 × σ ≈ 4.24 σ. For example, a timing with a stored σ of 10 ms may rise by 42 ms; a key stored as exact (σ 0 in five or more repeats) fails on any worse move. A timing that fell is judged by the same ratio: with an allowance of 200%, a third of the time counts as faster just as three times the time counts as slower. A key measured on another host uses that entry's relative σ times its own value. `--json` rows add `sigma_base`, `sigma_head` and `noise` (`repeats`, `stored`, `mixed` or null), and the text output has a `sigma` column. `--noise <file>` reads another table and `--no-noise` ignores it.

Budgets live in [`scripts/loop/budgets.mjs`](../scripts/loop/budgets.mjs). The first entry whose check, tool, metric and unit patterns match wins. Each entry gives an absolute or relative tolerance and optional hard limits. The proposed swap gates from [model benchmarks](model-benchmarks.md#proposed-swap-gates) are entries there. A `gate: "noise"` entry is a tolerance derived from the noise table for a family of keys, such as bench timings: 3 × √2 × the 90th percentile relative σ over the keys it judges, the larger of repeats and sessions. It covers keys with no entry of their own and repeats taken in one sitting, which understate drift between sittings. Every entry is applied as `max(budget, noise)`. Entries with `scope: "swap"`, such as the 10% cost rule for a candidate model, apply only to `scorecard.mjs --budgets`, not to `score compare`. Anything without a budget must not move the worse way beyond its noise. Pass `--budgets <file.mjs>` to try other budgets.

**This gate cannot see a 20% change in a timing.** One run may land far from another taken at a different time, so a bench tool's first run must take about three times as long before it fails, and its repeat run more than twice as long. More runs do not narrow that allowance. To judge a smaller change, run the two versions in turn on the same machine within the hour and compare the medians yourself. With the spreads in the noise table, about 7 runs a side show a 20% change for most bench timings. Remove Fillers & Pauses and Image Upscaler's repeat run need 50 to 100.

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
| `score -- noise build [--min 5] [--fresh] [--dry-run]` | Reads `dist/scores` and the durable store, keeps keys with at least five non-null clean repeats at one commit (the newest such commit; never pooled across commits), and merges them into the table. Runs of removed tools and checks are left out. Keys with no new evidence stay unless `--fresh` |
| `score -- noise show [pattern]` | Lists entries, with `tolerance 1v1` = 3 × √2 × σ |
| `score -- noise missing` | Required keys with fewer than five repeats, and the command that fills each. Exits 1 when any |
| `score -- noise missing --all [--json]` | Audits the latest observed keys for every registered gate. Exits 1 for missing repeats or inventory problems. Lists derived exemptions, skipped flows and gates without receipts separately. |
| `score -- noise missing --all --write` | Refreshes `scripts/loop/gate-keys.json` from local evidence. Review removals against the previous inventory, especially after a filtered QA run. |
| `score -- noise budgets` | Each budget next to the noise of the keys it judges (90th percentile σ and relative σ) and whether it cites a measurement. Exits 1 when one does not |
| `score -- noise prune` | Drops removed tools and checks from `noise.json` and `gate-keys.json`. Run it after removing a tool. Their timings that vary stay in `noise.json`: the timing limits in `budgets.mjs` were measured over them, and four limits would have to be looser without them |

`tests/noise.test.mjs` keeps it honest. It fails when a metric with a threshold in `TOOL_METRICS`, the `completed`, timing and byte keys and at least one quality key of each shipped bench task, or a required check of the release gate (`requiredChecks()` in `scripts/loop/release-scores.mjs`, when the checkout has it) has no entry with five or more repeats. It also fails when a non-zero `drift` or `noise` budget has no `measured` field (σ or relative σ, n, number of keys), when no table entry backs it, or when the budget is tighter than 3 × √2 × the σ it cites (the larger of its repeat and session σ). `UNMEASURED` in `budgets.mjs` lists the budgets still waiting for a measurement, each with the reason and the command. A new bench task or gated metric therefore lands with its repeats: run it five times, `npm run score -- noise build`, and commit `noise.json`.

The inventory test checks observed keys against the committed noise table, and fails while either file holds a tool or check that is gone. A fully skipped QA group has a null pass count. Its numeric duration and skip count do not count as measurements, even when another tool ran in that report. A failed run still measures a failure. Check verdicts separately.

For comparable QA timings, repeat the same selection on one clean commit. Keep filtered suites separate from full suites. The voice loop writes several browser reports per iteration. For the overlapping embedded and feedback flows, the current table uses the five reports containing the voice suite at `8c1c38d7`. For the remaining browser gaps at `0ffa3962`, five repeats covered blocked video lookup, oversized audio, blocked transcription, three mobile studio exports, offline subtitle reuse and full web telemetry. Five separate repeats covered phone setup and search pages. Fleet coverage requires stored results from reachable test hosts.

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
| `score:candidate [-- --port <QA_PORT>]` | Runs every required check the release gate finds missing at HEAD, in one heavy-job slot, and saves the records. See [release gate](#release-gate) |
| `score:seed -- (--baseline \| <ref>) --port <QA_PORT>` | Runs a commit's own `check`, `verify-local-package`, bench and parity in a temporary worktree and saves the records. See [release gate](#release-gate) |

Each takes `--json`. It never fetches, so run `git fetch --tags` first when the newest release matters. Scripts read a commit's scores with `loadScores(commit)` from `scripts/loop/history.mjs`, which merges `dist/scores` and the store and accepts short or full shas.

History saves itself at these points:

- `npm run check` saves everything `dist/scores` holds for HEAD when it ends, pass or fail, so the scores of every gate run at that commit go with it.
- `npm run release` saves the candidate's scores before it compares and tags, then the gate's records, and again after the publish succeeds.
- A merge into `dev`: `npm run dev:merge -- <branch>` merges in a checkout of `dev` and saves the merged commit's scores. For a pull request merged on GitHub, run `git fetch origin dev && npm run score:history -- save-merge origin/dev`. A branch rebased on `dev` and merged by fast-forward, squash or merge commit has the same tree as its head, so the head's `npm run check` scores carry over. When the tree differs, run `npm run check` at the merge. `npm run score:history -- install-hook` makes every local merge or pull into `dev` do this on its own; it writes to the repository's shared hooks folder, so every worktree gets it.

Save by hand (`score:history -- save`) after any other gate run you may want to compare against later.

### Score page

`npm run score:page` writes one private page to `dist/score-page/index.html` that the owner can read in a minute: what is red, what moved and since when. It reads the store and `dist/scores` along the first-parent line of `--ref` (default `origin/dev`) and never fetches, so run `git fetch origin --tags` first. A commit with no scores of its own borrows the clean records of a stored commit with the identical tree, as `save-merge` does. Records from a dirty tree and lines that fail `validateScore()` are left out and counted in the footer.

- **Summary strip:** red tool metrics and red gates now, regressions since the last `live-*` release, gated metrics never measured, and when the newest record was written.
- **Tools:** one group per `TOOL_METRICS` tool, worst first, with a row per gated metric in `thresholds` (easy and hard tiers). Each row has a sparkline over the newest commits with scores (`--window`, default 40), the threshold as a dashed line, release tags as dotted lines, the median of repeats with its spread (1.4826 × MAD) and run count, its status, the commit it went red at, and a link to the tool's `reference` file on GitHub at the commit it was last measured. A metric with no value is **Not measured**, never a pass. `same:` tools say which tool covers them; `PENDING` tools are listed as having no metric yet.
- **Regressions since the last release:** the keys the [release gate](#release-gate) checks, newest value on the line against the newest stored value at or before the release, with `score compare`'s budgets and noise rule. Quality and pass/fail keys come first; timings and sizes sit in a closed list below them. When the release has no stored scores the page says so; with nothing stored before it, it shows "No baseline", not zero.
- **Gate health:** the latest stored run of `check`, `check:fast`, discovery, each `qa.e2e-*` family, other browser flows, the voice gate and QA, `local-package`, `mcp-perf`, fleet, parity and the release gate, plus any other check found, with a run strip on the same commits as the trends.

The page is one HTML file with inline CSS, no scripts and a content security policy that blocks every request. It shows labels, numbers, commit ids and times only; the GitHub fixture links are its only URLs. Light and dark follow `prefers-color-scheme`, and below 720 px each tool becomes a card. Share it only as a private artifact. `--json` prints the summary; `--out`, `--window` and `--scan` (first-parent commits to read, default 1000) change the rest. `tests/score-page.test.mjs` checks red and missing keys, a row for every tool and that no other record field reaches the page.

## Release gate

`npm run release` runs `npm run check`, then compares the candidate's stored scores with the last release's before it can publish (`scripts/loop/release-scores.mjs`). The baseline is the newest `live-*` tag reachable from HEAD, as `score:history -- baseline` picks it. Only records from a clean tree count. It refuses when:

- the candidate has no stored scores for a required check: `check`, `discovery` (both folders), `local-package`, `qa-required` (one real run of every tool on the website and in a simulated chat panel, [browser QA](browser-qa.md#the-required-set)), `parity` (the run totals of `npm run parity`, [surface parity](parity.md)) and bench quality for every tool in `TOOL_METRICS` with its own metric.
- the baseline has no stored scores. A missing baseline is never a pass;
- a key of those checks regressed or went missing (`score compare` statuses). Candidate adapters (`bench.<task>.<adapter>`) and other gates stay in history but do not hold a release.

Pass counts of `check`, `qa-required`, `parity` and `local-package` come from the newest run at a commit, so run a failed check again and its new result counts. Timings and bench scores keep the median of every run. Only quick `local-package` runs count (`--skip-models`, what the release runs itself): a full run writes more keys under the same names.

The owner can accept named regressions with `--allow-regression "<reason>"` on both the check and the publish run. The release prints every regressed key, records `allow_regression = 1` in its `release` scores (never the reason) and puts the reason and the keys in the release tag message. It does not cover a missing baseline or a missing required check.

### Release a previously approved commit after dev moves

Keep the normal release command for the tip of dev. If the owner explicitly approved an earlier commit, keep its clean, prepared clone on local `dev` at that exact SHA. Run the command below from another clean clone on current, pushed `dev`. Both clones must use the same origin. The earlier commit must contain the current main and still be in the history of origin/dev.

```sh
npm run release -- --from-dev <full-commit> <path-to-approved-clone>
```

Put any approved exception flags after the path. The command runs the approved clone’s own score gate, package verification, checks and deployment code. Run `npm run score:candidate` in that clone if required scores are missing. Review the checks, then use the exact publish command printed by the script from the same current-dev clone. Newer dev commits stay on dev. This procedure never moves either local branch.

### Candidate scores: one command

The release runs `check` (including discovery) and `local-package` itself. The required browser set, parity and the bench need a heavy-job slot. Fill in missing scores on a clean checkout of the exact commit before releasing.

```sh
npm run score:candidate                 # QA_PORT from the environment, else a free port
npm run score:candidate -- --dry-run    # what is missing and the commands it would run
```

The command runs missing checks in order. It starts with `check`, skips any discovery sets that check already recorded, then runs any remaining discovery sets, `verify:local-package`, the required browser set (`npm run qa:required`), full parity and a single bench invocation for all missing tasks. The last three use the same port in sequence. It takes one heavy-job slot itself and looks again every 25 seconds while all three are taken (`--in-slot` when you already hold one, `--owner <name>` for the slot's owner line, `--wait <minutes>`, default 45). When it ends it saves the commit's records to the durable store and prints the steps, their durations, the records saved and anything still missing. It exits 0 only when nothing required is missing.

It refuses a tree with uncommitted changes, whose every record would be marked dirty. It checks HEAD and the tree before each step and after the last one; when HEAD moved it stops, saves nothing and exits 2. Records a step wrote across the move are already marked dirty by the head guard in `contracts.mjs`, so they never count. Before taking a slot it checks that the checkout has the pinned `wrangler`, `packages/tooldrawer/node_modules` and the model cache (`dist/qa-models`), and fails in seconds with the fix (`scripts/loop/preflight.mjs`).

`npm run release` (check mode) refuses in seconds, before its own long checks, when the candidate lacks a score only `score:candidate` makes, and prints `npm run score:candidate`. When the gate later finds any required check missing it prints the same command.

### Seeding a baseline

Seed a baseline once per release that has none, in a heavy-job slot:

```sh
git fetch --tags origin
npm run score:history -- baseline              # which release, and whether it has scores
npm run score:seed -- --baseline --port 9341   # check, local-package, every required bench task and parity
npm run score:history -- baseline              # now exits 0
```

`score:seed` checks the commit out in a temporary worktree and measures what that release shipped, with its own scripts: its own `npm run check`, its own `verify-local-package` (with `--report` only when its script takes it) and its own `bench:models -- --run <task>` for each required task its bench has. The commit's writers put records in the worktree's `dist/scores` (`TOOLDRAWER_SCORES_DIR`), never straight in the store; the seed then saves every record through this checkout's gate writer and contract:

- `check`: the commit's own step records and the discovery records its check wrote. A release older than step scores (before PR #37) writes none, so the seed records the whole run as `check` records: `passed` (1 or 0, `n` 1), `failed` and `duration_ms`. These are keys the current check also writes, so a candidate never shows them missing.
- `local-package` and the bench: the commit's own records when its scripts write them, else its report converted with the current adapters. A task its bench does not have is listed as left out and never run; the comparison then shows it as new.
- The seed runs the commit’s own `npm run parity` when available. For releases that predate parity, it skips this step and the gate treats parity totals as new.
- The seed does not run the required browser set. When a release has no `qa-required` records the gate treats them as new; a failure still refuses the candidate.
- A record the current contract rejects is counted and left out. Older scripts call a tree dirty for any untracked file, such as the links the seed makes; when no tracked file changed, the seed records the tree as clean.

The worktree links `node_modules`, `packages/tooldrawer/node_modules` and `dist/qa-models` from this checkout (or the repository's main worktree when this one has none). Before anything runs it checks the pinned `wrangler` (an exact pin must match), the package's modules and the model cache, and fails in seconds with the fix. `--install` runs `npm ci` for the commit's own dependencies in the worktree instead of linking, for a release that pins a different `wrangler`. `--only check,local-package,bench,parity`, `--tasks a,b`, `--keep` and `--dry-run` narrow or show the plan.

## Fast check

While you edit, run `npm run check:fast -- --direct`: the tests that load a changed file themselves, usually in seconds. Before handoff, run `npm run check:fast` for every test and check that can reach the change. `npm run check` stays the gate.

It takes the files changed since the merge base with `origin/dev`, plus the working tree.

- A test covers a file when it imports it or names its path in a string, directly or through other files. A string naming a folder covers the files in it, except in the few lists in `FOLDER_LISTS`. The scan is cached in `dist/check-fast/graph.json`.
- `CHECKS` in `scripts/check-fast.mjs` adds what imports cannot show: catalog and query files run the discovery bench, `src/worker/**` runs the Wrangler dry run and the MCP smoke against a local Worker, shared CLI files and `packages/tooldrawer/**` run the sync check and package tests, and `src/tools/model-files.json` runs the add-model check.
- A change that reaches the UI build rebuilds it first. A change to `package.json`, the lockfile, `.bun-version` or `scripts/build-html.mjs` runs every unit test. `tests/loop-contracts.test.mjs` always runs.
- It prints each choice with the reason, nearest tests first. It ends with what it did not prove: changed files nothing covers, skipped tests, and the browser tests to run for a tool, panel or page.
- Exit code 0 means every step passed, 1 means a step failed and 2 means it could not run, such as a `--base` that does not exist.
- `npm run check:fast -- --help` lists the options.
- Each run appends `check-fast` scores (`passed`, `failed`, `duration_ms`) to `dist/scores/<commit>.jsonl`. Each unit test file and each check counts as one step.
- With `LOOP_FIX_SEALED` set (loop:fix sets it for an agent whose target has [guards](#guards)), it skips the unit tests that are or reach a sealed file, or name a sealed path's last part (`guards.mjs`, `holdout-v3`) in their own source, and the check commands that name one, and prints how many. The agent's sandbox cannot read those paths, so they would only fail there or print what they scored. The runner's own `check:fast`, the gate, runs without it.

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

`npm run analytics:report` builds findings from what it already computes (`scripts/analytics/findings.mjs`) and prints them under `findings`. `--findings-out <file>` writes `{v, generated_at, window, baseline_window, findings}`. `--fail-on high|medium|low` exits 1 when any finding at or above that severity has direction `regressed`; the report still prints first.

| Field | Meaning |
| --- | --- |
| `id` | Metric plus a hash of the cohort, so the same problem keeps the same id week to week |
| `source` | The report section it came from: `regressions`, `runs`, `quality`, `demand`, `handoffs`, `journeys`, `performance`, `experiments`, `chatgpt_voice`; or `sentry` and `edge` from the [edge readers](telemetry.md#sentry-and-mcp-edge-findings) |
| `metric` | A rate where higher is worse (`failed_rate`, `unfinished_rate`, `vanished_hidden_rate`, `unhelpful_rate`, `issue_rate.<check>`, `handoff_no_start_rate`, `search_no_follow_up_rate`, `voice_startup.<outcome>_rate`), a p95 in ms (`ms_p95.cold.uncached`), or a count (`discovery_miss.<category>`) |
| `current`, `baseline` | The value in each window. For the experiment, current is treatment and baseline is control. Null when unknown |
| `lower`, `upper` | Confidence bounds on the change (current minus baseline). Null when the report has no bound |
| `n` | Runs, votes, offers or searches behind `current` |
| `window` | First and last accepted event in the current export |
| `repro` | `url_path` from the tool's page and `host_app` when the cohort names one. Mapping to a QA flow is left to the repro step |

Directions:

- `regressed`: the bound shows the metric got worse, a p95 rose past the latency threshold, or discovery misses in a category at least doubled and number at least five now (`DISCOVERY_MIN_REGRESSED`). A smaller doubling, such as 1 to 3, is `persistent`: a clean audit control moves that much from the seed alone.
- `improved`: the bound shows it got better. Never a next step and never fails the gate.
- `new`: a problem crossed the evidence threshold and the baseline did not have it (no baseline export, or none of that problem before). Never fails the gate.
- `persistent`: a problem crossed the evidence threshold, the baseline had it too, and there is no measurable move (or fewer than 30 runs in a window to test one). Never fails the gate.
- `gone`: a discovery miss category with at least three misses before and none now.

Severity rule for rates, with `bound` the conservative end of the interval (the lower bound of a rise):

- `high`: bound of at least 5 percentage points.
- `medium`: bound of at least 1 point, or the rate at least doubled with the bound above zero.
- `low`: any other bound above zero, and every rise that the regression screen found concentrated in one temporary group.

The regression screen keeps its own Bonferroni-corrected one-sided bound. Other rate comparisons need 30 runs in each window and three problems, and use a two-sided 99% Newcombe interval. Latency needs 30 timings in each window, a p95 rise of 200 ms and 25%, and is `medium` at 50% or more, otherwise `low`, since it has no bound. A `new` or `persistent` finding is `medium` with ten or more problems at a rate of 10% or more, otherwise `low`. Only unfinished runs, runs that went hidden and never finished, negative votes, ChatGPT blocked playback and discovery misses are reported without a move, matching the report's earlier advice. Discovery misses are always `low`, because they have no denominator.
The regression screen keeps its own Bonferroni-corrected one-sided bound. Other rate comparisons need 30 runs in each window and three problems, and use a two-sided 99% Newcombe interval. Latency needs 30 timings in each window, a p95 rise of 200 ms and 25%, and is `medium` at 50% or more, otherwise `low`, since it has no bound. A `new` or `persistent` finding is `medium` with ten or more problems at a rate of 10% or more, otherwise `low`. Only unfinished runs, negative votes, ChatGPT blocked playback and discovery misses are reported without a move, matching the report's earlier advice. Discovery misses are always `low`, because they have no denominator, so a discovery regression never fails a `medium` or `high` gate.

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
| `metric` | A rate where higher is worse (`failed_rate`, `unfinished_rate`, `vanished_hidden_rate`, `unhelpful_rate`, `issue_rate.<check>`, `handoff_no_start_rate`, `search_no_follow_up_rate`, `voice_startup.<outcome>_rate`), a p95 in ms (`ms_p95.cold.uncached`), or a count (`discovery_miss.<category>`) |
| `current`, `baseline` | The value in each window. For the experiment, current is treatment and baseline is control. Null when unknown |
| `lower`, `upper` | Confidence bounds on the change (current minus baseline). Null when the report has no bound |
| `n` | Runs, votes, offers or searches behind `current` |
| `window` | First and last accepted event in the current export |
| `repro` | `url_path` from the tool's page and `host_app` when the cohort names one. Mapping to a QA flow is left to the repro step |

Directions:

- `regressed`: the bound shows the metric got worse, a p95 rose past the latency threshold, or discovery misses in a category at least doubled and number at least five now (`DISCOVERY_MIN_REGRESSED`). A smaller doubling, such as 1 to 3, is `persistent`: a clean audit control moves that much from the seed alone.
- `improved`: the bound shows it got better. Never a next step and never fails the gate.
- `new`: a problem crossed the evidence threshold and the baseline did not have it (no baseline export, or none of that problem before). Never fails the gate.
- `persistent`: a problem crossed the evidence threshold, the baseline had it too, and there is no measurable move (or fewer than 30 runs in a window to test one). Never fails the gate.
- `gone`: a discovery miss category with at least three misses before and none now.

Severity rule for rates, with `bound` the conservative end of the interval (the lower bound of a rise):

- `high`: bound of at least 5 percentage points.
- `medium`: bound of at least 1 point, or the rate at least doubled with the bound above zero.
- `low`: any other bound above zero, and every rise that the regression screen found concentrated in one temporary group.

The regression screen keeps its own Bonferroni-corrected one-sided bound. Other rate comparisons need 30 runs in each window and three problems, and use a two-sided 99% Newcombe interval. Latency needs 30 timings in each window, a p95 rise of 200 ms and 25%, and is `medium` at 50% or more, otherwise `low`, since it has no bound. A `new` or `persistent` finding is `medium` with ten or more problems at a rate of 10% or more, otherwise `low`. Only unfinished runs, runs that went hidden and never finished, negative votes, ChatGPT blocked playback and discovery misses are reported without a move, matching the report's earlier advice. Discovery misses are always `low`, because they have no denominator.
The regression screen keeps its own Bonferroni-corrected one-sided bound. Other rate comparisons need 30 runs in each window and three problems, and use a two-sided 99% Newcombe interval. Latency needs 30 timings in each window, a p95 rise of 200 ms and 25%, and is `medium` at 50% or more, otherwise `low`, since it has no bound. A `new` or `persistent` finding is `medium` with ten or more problems at a rate of 10% or more, otherwise `low`. Only unfinished runs, negative votes, ChatGPT blocked playback and discovery misses are reported without a move, matching the report's earlier advice. Discovery misses are always `low`, because they have no denominator, so a discovery regression never fails a `medium` or `high` gate.

The report's `next` lists data-health notes first (unconfirmed delivery, stale panels, no events, no linked starts), then one line per `regressed`, `new` or `persistent` finding in priority order.

## Named causes and the fault suite

`npm run analytics:report` with `--diagnostics`, `--sentry` and `--mcp-edge` prints `causes`: the fault behind each rise, as a fixed label with its stage and cohort, from the signature table in [fault-signatures.mjs](../scripts/analytics/fault-signatures.mjs). Brief a fixer with the cause, not the raw finding. `npm run faults` injects every fault in the table through the real code, pulls the telemetry in the shapes `telemetry:pull` writes and checks that each one is named with no false cause; it writes `dist/faults/matrix.json` and `fault-diagnosis` scores (`traced_rate` must be 1). Add a fault to the table and the suite together. See [Fault signatures](telemetry.md#fault-signatures) and [Fault suite](telemetry.md#fault-suite).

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
5. **Brief**: each regressed finding at or above `--min-severity` (default `high`) gets `dist/loop/briefs/<finding-id>.md`. A brief holds the cohort, current and baseline values with bounds, n, window, the repro plan, the guides to read, the verification bar (`npm run score -- compare <base> <head>`: the repro passes, nothing regresses) and the privacy rules. It holds labels and numbers only, never event rows. When a [fault signature](telemetry.md#fault-signatures) explains the finding, the brief opens with a **Likely cause** section: the fault, its stage and cohort (such as `model_variant`, `os_major` or the MCP `method`), the sources that saw it and the `npm run faults -- --only <fault>` command that injects it. The causes come from the `causes` that `analytics:report` writes into its findings file, plus those the Sentry and edge findings name. The ledger keeps the finding's `fault`.
6. **Remember**: `~/.local/share/tooldrawer-loop/ledger.jsonl` (or `$TOOLDRAWER_LOOP_HOME/ledger.jsonl`) keeps each finding's first and last sighting and status, so a finding is briefed once.
4. **Repro**: `node scripts/loop/repro.mjs dist/loop/findings.json --json` maps findings to QA flows. It lists flows with Playwright, which imports the UI build, so in a checkout without `src/worker/html.generated.js` (a scheduled runner's fresh worktree) triage first runs `npm run build:ui` and logs it as the `build:ui` step. A failed build stops the run with exit 2 before anything is written to the ledger.
5. **Brief**: each regressed finding at or above `--min-severity` (default `high`) gets `dist/loop/briefs/<finding-id>.md`. A brief holds the cohort, current and baseline values with bounds, n, window, the repro plan, the guides to read, the verification bar (`npm run score -- compare <base> <head>`: the repro passes, nothing regresses) and the privacy rules. It holds labels and numbers only, never event rows.
6. **Remember**: `~/.local/share/tooldrawer-loop/ledger.jsonl` (or `$TOOLDRAWER_LOOP_HOME/ledger.jsonl`) keeps each finding's first and last sighting, status and history, so a finding is briefed once (see [Ledger](#ledger)). The judged window goes to `field-window.json` beside it.

Each source runs when its credential exists. When `telemetry:pull` exits 2 for a source (token not set or refused), the runner logs that step as `skipped` with the reason and goes on with the other sources. Skipped PostHog means no report step. If no source has a credential, the run exits 2. A source that fails for another reason is named in the step log and `next` and makes the run exit 2, but the other sources still brief. A fixed finding is only verified in a run where its own source ran.

If a step's command is not in the checkout, the runner reports it as `step unavailable`. When pull is missing, it uses exports already in `dist/telemetry/`. When repro is missing, the brief uses the finding's own repro hint. Repro lists the QA flows, which needs the UI build; triage makes it first when it is missing, and says so if `npm run build:ui` fails. When find is missing, nothing can be judged and the run stops.

| Exit | Meaning |
| --- | --- |
| 0 | No new regressions to brief. Known ones may still be open. |
| 1 | It wrote at least one new, escalated or reopened brief. |
| 2 | A required step was unavailable, failed or wrote invalid findings, a source failed, or no source had a credential. |

The runner writes local files only. It never opens issues, pushes, starts agents or schedules anything. It prints the next commands instead.

### Statuses

Every field finding and every hill-climb score target has one ledger entry. It moves through these statuses in order, with `reverted` and `wont_fix` on the side. Each move appends `{status, at, ref, by, note?}` to the entry's `history`, where `ref` is the evidence.

| Status | Set by | Evidence (`ref`) | Waits on |
| --- | --- | --- | --- |
| `open` | triage (regressed, below the severity bar); `loop:ledger -- track` or `loop:auto` for a target | `window:<from>/<to>`, `target:<id>` | `brief` (finding), `fixer` (target) |
| `brief_written` | triage; `loop:auto` when it briefs a score target (from `open`, `reverted` after its cooldown, or `verified` to climb further); sync when a fix pull request closes unmerged | `brief:<id>`, `pr#<n>` | `fixer` |
| `fix_pr_open` | `loop:fix` on keep; `loop:ledger -- set <id> fix_pr_open --pr <n>` | `pr#<n>` | `owner review` |
| `merged` | sync, when `gh pr view` says merged into `dev`; `loop:triage -- --mark <id> fixed --commit <sha>` | `merge:<sha>`, `commit:<sha>` | `release` |
| `released` | sync or triage, when a `live-*` tag contains the merge commit | the tag | `field window` (finding), `scores` (target) |
| `verified_in_field` | sync or triage: a release went out before the last judged window began, and that window did not show the cohort regressed | `window:<from>/<to>` | nothing |
| `verified` | sync, for a target: stored scores at the release commit, or a later commit that contains it, pass the target's threshold and budget limits, and `score compare` against the pre-fix base finds nothing regressed or missing | `scores:<sha>` | nothing |
| `reverted` | `loop:fix` on revert (the gate that failed is in `ref`, its counts in `note`) | `revert:<step>` | `fixer` |
| `wont_fix` | `--mark <id> wont_fix` or `loop:ledger -- set` | `marked:wont_fix`, `manual` | nothing |

Allowed moves are `TRANSITIONS` in `scripts/loop/ledger.mjs`; any other move is refused, and so is a move without a `ref`. A field finding ends `verified_in_field`, a target ends `verified`. If a fixed or verified finding regresses again in a window that ran the fix, triage reopens it (`brief_written` or `open`, with note `regressed again after <tag>`) and writes a new brief that says the fix did not hold. A release inside the current window does not count yet, because that window mixes old and new code.

Triage and sync keep a finding open when its direction is `new` or `persistent`. Sentry and diagnostics can omit recurring errors below their reporting thresholds. For these sources, a missing alert leaves the finding at `released` with insufficient evidence. Diagnostics need a significant improvement for the same metric and cohort, both complete aggregate exports and their matching metadata. Sentry needs a statistically significant decline to zero occurrences over at least seven days against the preceding week, with other events confirming that the stream ran. A shorter pull remains useful for detection. For verification use `npm run telemetry:pull -- sentry-issues --since 7d --out <dir>/sentry-issues.json --allow-empty` alongside the agent and diagnostics pairs, then `npm run loop:triage -- --exports <dir>`. Check affected traffic separately before attributing a change to the fix.

Ledgers written before these statuses still read; see [Older shapes](#older-shapes-and-unreadable-lines).

### Run it by hand

```sh
npm run loop:triage -- --demo                # synthetic data, no network, own ledger under dist/loop/demo
npm run loop:triage                           # real data (needs the pull credentials of telemetry:pull)
npm run loop:triage -- --min-severity medium --json
npm run loop:triage -- --mark <finding-id> fixed --commit <sha>
npm run loop:triage -- --mark <finding-id> wont_fix
npm run loop:triage -- --exports <dir> --out <dir> --release-repo <git dir>
npm run loop:triage -- --cohort audit --qa-run <id> --baseline-run <id>   # synthetic audit traffic, see "Audit traffic"
```

- `--exports <dir>` skips the pull and reads `agent-current.json` and `agent-baseline.json` (and both diagnostics files, when present) from that folder: exports pulled earlier, or synthetic ones. A missing PostHog export stops the run with exit 2. `sentry-issues.json` and `cf-mcp.json` are read when present, with their `.meta.json`; a missing one skips that source without a network call.
- `--out <dir>` writes `findings.json` and `briefs/` there instead of `dist/loop`.
- `--release-repo <git dir>` reads `live-*` release tags from that checkout instead of the current one, for a checkout without the tags fetched.
npm run loop:triage -- --record <findings.json>   # findings from another source
```

The weekly report finds only what its windows can test. A problem seen elsewhere, such as a Sentry group or a cohort too small for the regression screen, goes in with `--record`: a file of finding records (`{findings: [...]}` or a list) that each pass `validateFinding()`. A new id starts `open`; a known one only moves its last sighting. Then `--mark` works on it like any other.

For each new brief, run `npm run loop:fix -- <finding-id>` (below), or start a fixer agent by hand in a fresh worktree off `dev`. After the fix lands on `dev`, mark it fixed. Release it the usual way, with the owner's OK. Later runs move it to verified.

Each real run (not `--demo`) appends one line to `runs.jsonl` in the loop home: `{kind: "triage", at, code, findings, regressed, briefs}`, so `loop:status` can say when triage last ran even when it found nothing. The schedule for this runner and for the fixer is in [Scheduling it](#scheduling-it).

## Fixer loop

`npm run loop:fix -- <finding-id>` hands one brief to a headless agent and keeps its work only when the gates pass. A kept fix becomes a pull request against `dev` for the owner to review. The loop never merges.

1. **Worktree**: reads the finding's ledger entry and brief, fetches `origin/dev` (or `--base <ref>`), and creates branch `loop/fix-<finding-id>` (with `-2`, `-3` when taken) in a worktree under the loop home. A second, detached worktree at the base runs the base side of each check. Both share the checkout's `node_modules` when the lockfiles list the same packages (the package's own version may differ); otherwise they run `npm ci`. Both also link `dist/qa-models`, the content-addressed model cache that `npm run models -- --cache` fills, from `TOOLDRAWER_MODEL_CACHE`, the runner's checkout or the main checkout. Without it the Kokoro compact and Moonshine tests skip in a fresh worktree, so a decoder fix would pass check:fast untested. The brief goes to `dist/loop/brief.md` in the worktree, outside Git.
2. **Agent**: in a heavy-job slot (see [Heavy-job slots](#heavy-job-slots); `--no-slot` skips it), `claude -p --model claude-opus-5-5` with the brief, the gates and the rules as its prompt, bounded by `--max-turns 60`, `--max-budget-usd 25` and a 40 minute timeout (`--max-turns`, `--max-budget-usd`, `--timeout-min` change them). `--agent-cmd <executable>` runs another command instead, with the prompt file in `LOOP_FIX_PROMPT`; the tests and the revert demo use it. With `--target`, the base is measured first, in the same slot (see [Score targets](#score-targets)).
3. **Commit**: the runner commits whatever the agent changed. No change is a revert. A change to the gate itself is a revert (`GATE_PATHS` in `scripts/loop/fix.mjs`): `scripts/loop/`, `scripts/check-fast.mjs`, `scripts/check.mjs`, `.github/` and `.claude/`, plus what the gates run from the fix's own tree, `package.json` and `package-lock.json` (they define `check:fast` and the repro). So is a change to the measurement (`MEASURE_PATHS`): the discovery benchmark and every query set in its `DISCOVERY_SETS`, the bench references, fixtures, scoring and runners, and the mcp-perf runners. Score commands run each side's own copy of the bench, so a fix could otherwise move its own score. The model adapters (`scripts/bench/models.mjs`) stay editable. The guard generator `scripts/bench/guards.mjs` is in the list too. A run with a guarded target (`--guard`, below) also refuses that target's `protectedPaths()`. loop:auto's briefs name the entries a target's score reads.
4. **Gates**, in order:
   - With a hill-climb target whose tuning cases hold text or values, first: no line the fix added to app code holds one of them ([Memorization check](#memorization-check)). It runs from the runner's checkout, before anything is scored.
   - The brief's first repro command (or `--repro "npm run ..."`) must pass on the fix. It also runs on the base, as evidence. A score target (`--score` given) needs none. A repro that is also a score command is not run again: the first score run's exit on each side stands in for it. `{port}` becomes `--port`, else `QA_PORT`, else 9116. Every step gets that `QA_PORT`.
   - `npm run check:fast -- --base <base>` must pass on the fix. When its only failures are up to three unit test files, those files rerun once with `node --test`. A pass then counts, and the pull request names the files as flaky. Failed checks never rerun.
   - Both sides run the score commands from a clean `dist/scores`: the discovery benchmark (`--scores` and `--scores --holdout`) plus each `--score "<command>"`. Then `score-cli compare` from the runner's own checkout, so a fix cannot change its own budgets, must say keep: nothing regressed or missing.
   - Something must measurably improve: the repro failed on the base, or a score moved the better way. A timing measured once a side does not count. With `--target`, only the target counts (see below).
   - With a guarded target, last: every held-out guard holds ([Held-out guards in a run](#held-out-guards-in-a-run)).
5. **Keep**: pushes the branch, makes sure the `needs-owner-approval` label exists, and opens a pull request against `dev` with that label. Its body holds the verdict, the gates, the scores table, the guard table when the target has guards, the agent's summary and the brief. `--no-pr` stops before the push.

| Exit | Meaning | Worktree | Pull request |
| --- | --- | --- | --- |
| 0 | Keep | Removed once the pull request is open; the branch stays | Opened against `dev`, waiting for the owner |
| 1 | Revert: a gate failed, nothing changed, nothing improved, a guard regressed or was unmeasured, the fix memorized tuning fixtures, or the gate files changed | Kept for inspection | None |
| 2 | Broken: a step could not run (base, worktree, slot, agent error or timeout, memorization check, scores, compare, push, `gh`) | Kept for inspection | None |
| 3 | Interrupted: a signal, a crash, or the parent that started it died | Base removed at once; head marked `interrupted` and removed by the next start | None |

**Stopping a run.** `loop:fix` runs the fix in a worker process with its own process group and watches it. SIGINT, SIGTERM or SIGHUP (a second one skips the 10 second grace), a crash, or the death of the parent that set `LOOP_FIX_PARENT` (loop:auto does) stops the whole group, agent and gate commands included. Then it frees the slot, removes the base worktree, records a `fix_run` with verdict `interrupted` and the step it reached, and marks the run's `state.json` `interrupted`. SIGKILL runs no handler, so every loop start reaps instead (below). Each run writes `fix-runs/<run>/state.json` (pid, host, worktrees, branch, slot, step) before it creates anything, so nothing it makes is ever unregistered. The commands a run starts (agent, repro, `check:fast`, scores) get its environment without `LOOP_FIX_WORKER`, `LOOP_FIX_SUPERVISOR`, `LOOP_FIX_PARENT` and `LOOP_AUTO_RUN` (`commandEnv()`): a gate's own `tests/loop-auto.test.mjs` starts loop:fix and loop:auto, and with them they took themselves for this run's worker and failed their signal tests, reverting every fix whose `check:fast` picked that file.

Each run records a `fix_run` on the finding's ledger entry (the last in `fix_run`, up to 20 in `fix_runs`): verdict, step, base, head, branch, pull request number and the comparison counts, for a guarded target `guards_held` and one `{check, tool, metric, base, head, delta, tolerance, verdict}` row per guard, and, when the memorization check ran, `memorize: {literals, hits, files}`. Keep with a pull request moves the entry to `fix_pr_open`; revert moves it to `reverted` with the failed gate and, for a revert, its reason. Broken and interrupted leave the status alone; an interrupted run keeps its fixed reason (the signal, `parent process gone`, `loop:auto crashed`), a broken one none. All writes go through `scripts/loop/ledger.mjs`. `npm run loop:ledger -- sync` moves it on once the owner merges. Logs, the settings file, the pull request body and `summary.json` go to `fix-runs/<run>/` in the loop home. Worktrees go to `worktrees/<run>/`. Base and head scores are also saved to the score store.

### Score targets

A hill-climb target (`scripts/loop/targets.mjs`) is a score to push, not a failure to fix. Run it with the score command, the target and repeats:

```sh
npm run loop:fix -- <id> --score "npm run bench:models -- --run missing-receipts" \
  --target bench.missing-receipts/cell_f1.small --repeat 2 --step-timeout-min 20 --max-budget-usd 4 --port 9176
```

- `--repeat N` runs every score command N times a side, alternating base and head so the shared machine's load lands on both. `score compare` reads the repeats as one median with a spread, and the spread widens the tolerance. Use 3 for in-process timings (mcp-perf), 2 for a browser bench.
- `--target <check>/<metric>` names the score the fix is for. Only its move counts as an improvement: on a shared machine a run of 400 timings always has a few that drift the better way. The target counts when compare calls it improved, or, with at least two repeats a side, when it moved the better way past the spread (3 robust deviations of the difference) and by at least 0.2% of its base (`--min-gain` sets the share). Budgets say how far a score may slip, such as a full point of word error rate, so they are too high a bar for a small real gain.
- With `--target`, the runner runs the score commands once on the base before the agent starts and copies what they wrote (score records, `dist/bench-*/results.json`, mcp-perf reports) to `dist/loop/base/` in the worktree. A bench that needs Chrome or a model download cannot run in the agent's sandbox, so without this the agent fixes blind. The bench keeps each case's text in `results.json` (one per receipt for Missing Receipts). The gate then measures both sides again from scratch.
- Compare always uses the repo's budgets in `scripts/loop/budgets.mjs`, which hold the noise budgets for co-measured timings ([Hill-climb targets](#hill-climb-targets)). There is no budgets flag: a fixer run cannot loosen its own gate.
- `--step-timeout-min` (default 30) limits each repro, check and score command. A score command that runs past it stops the run as broken.

What the first real targets showed (2026-12-18, shared Mac at load 20 to 30, `--no-pr` in a temp loop home):

| Run | What changed | Result |
| --- | --- | --- |
| No-op comment, chat panel bytes, mcp-perf once a side | Nothing | 8 timings regressed, 96 improved, all noise. Before this change a quieter draw could have kept it. |
| Same, `--repeat 3` | Nothing | 1 regressed (a 1 µs warm call), 3 improved; the panel moved by 1 byte |
| No-op comment in `src/tools/formats.js` | Nothing | check:fast failed: the CLI package keeps a copy, and the fixer could not run `node scripts/sync-cli-shared.mjs`. Now it may. |
| No-op, chat panel bytes, `--repeat 3 --target`, budgets from the targets branch | Nothing | 459 keys unchanged; target 245323 to 245324 bytes, spread 0: REVERT at improvement, 2 min |
| No-op in `formats.js` plus sync, Missing Receipts bench, `--repeat 2 --target` | Nothing | 204 keys unchanged (first load 1017 to 2480 ms between draws, inside the spread); target 0.5217 both sides: REVERT at improvement, 1 min |
| Real fixer, Missing Receipts `cell_f1.small`, before the base was measured for it | The parser, for guessed OCR slips | Target 0.5217 both sides: REVERT at improvement. The agent said it could not see the OCR text. $1.24, 24 turns, 4 min |
| Real fixer, same target, base measured first | The total checked against subtotal plus tax | Target 0.5217 to 0.6957 (precision 0.55 to 0.73, recall 0.50 to 0.67, exact rows 0 to 0.25), 200 keys unchanged: KEEP. $0.70, 21 turns, 4 min |
| Real fixer, chat panel `resources_read.gzip_bytes` | Less string interning in the panel build, plus a gzip budget test | 245584 to 244666 bytes (-0.37%, spread 0), 459 keys unchanged. REVERT under the first 1% floor; the same patch replayed with the 0.2% floor: KEEP. $2.07, 66 turns, 9 min |

| No-op in `src/tools/kokoro-compact.js` plus sync, model cache shared | Nothing | check:fast ran `tests/kokoro-compact.test.mjs` with the cache linked: 28 pass, 0 skipped (5 skip in a checkout without it). 180 keys unchanged: REVERT at improvement, 31 s |

Across three repeats a side of mcp-perf, the median in-process timing moved 21 to 24% between draws and the 90th percentile 73 to 90%, which is why one draw a side cannot judge a 10% budget. Quality scores and bytes did not move at all between repeats.

The fixer now sees the scored cases' own output, so every quality target has held-out guards it never sees ([Guards](#guards)), and a fix is kept only when they hold.

### Held-out guards in a run

`--guard <target-id>` names the hill-climb target whose [guards](#guards) gate the fix. A score target's ledger entry names its own (`target_id`, which loop:auto writes), so it needs no flag; loop:auto passes it anyway. The guards come from the runner's own `scripts/loop/targets.mjs`, never the fix's.

- **Sealed from the agent.** Its settings deny `Read` as well as `Edit` on `guardPaths(target)` in its worktree and in the runner's checkouts, and `Read` on the loop home's `fix-runs/` and `scores/`, which hold earlier runs' guard logs and values. Claude Code applies Read deny rules to the Bash sandbox too, so `cat` or a test that opens a guard file fails. Commands that name a guard path's last part (`git show <rev>:scripts/bench/guards.mjs` reads Git's objects, not the file), `--guard`, `npm run check` and `npm run bench:discovery` are denied. Its environment carries `LOOP_FIX_SEALED`, so its own `check:fast` skips what reads them ([Fast check](#fast-check)). The prompt says the guards exist, how many, and which paths it may not read; never a command, a value or a case.
- **Not in its view.** The base measurement copied to `dist/loop/base/` drops every `isGuardRecord()` record and never copies `dist/guard-<port>/`. The comparison drops guard records too, even ones a `--score` command wrote.
- **Not editable.** `protectedPaths(target)` joins the gate paths: the guard paths, the measuring stick of the target's and its guards' checks, and `scripts/loop/targets.mjs`.
- **Run last.** `guardCommands([target])` runs on the base and then the head only after the agent stopped and every other gate passed, still in the slot, once a side (every guard value repeats exactly). Then `dist/guard-*` is deleted from both worktrees, so a kept worktree never holds guard cases, and the values go to the score store.
- **Verdict.** `guardVerdicts(target, base, head)`: a fix is kept only when every guard is no worse than the base by more than its tolerance (0). A worse guard is a revert at step `guards` with reason `guard regressed: <check> <metric> <base> to <head>`; a guard with no value on either side is `guard unmeasured`. The rows go to `summary.json`, the ledger's `fix_run` and the pull request's "Held-out guards" table, numbers only.

Proof, December 18, 2026, in a heavy-job slot, a temp loop home and `--no-pr`: `npm run loop:auto -- --max 1 --only contacts-messy-f1 --agent-cmd <script> --no-pr --no-slot --port 9172 --base <this branch>`. The scripted agent read only the tuning cases (seeds 41 and 43 from `scripts/bench/references.mjs`) and rewrote `duplicate()` so that, in the benchmark's three-column layout, it trusts a hard-coded table of the 19 tuning duplicate pairs plus the email rule and drops the general name rule. Two-column lists keep the old rule, so the unit tests passed. The agent saw `LOOP_FIX_SEALED`, no guard record or folder in `dist/loop/base/` (10 tuning records), and four Read deny rules.

| Step | Result |
| --- | --- |
| check:fast | pass |
| Score compare, 2 runs a side | keep: 3 improved, 187 unchanged, 0 regressed |
| Target `pair_f1.messy` | 0.5556 to 1 (noise 0): improved |
| Guard `guard.bench.clean-contacts` `pair_f1.messy`, after the agent | 0.5714 to 0.4615 (recall 0.5 to 0.3): regressed |
| Verdict | REVERT at `guards`: `guard regressed`, ledger entry `reverted`, 38 s |

Without the guard, this fix would have been kept: a perfect tuning score from a rule that finds fewer duplicates in any other contact list.

A guard catches a fix that fits the visible cases at the expense of others. A fix that only adds answers for the tuning cases and changes nothing else leaves every guard flat, and flat holds. The [memorization check](#memorization-check) refuses that fix instead, before anything is scored.

### The fixer's permissions

The runner writes a settings file for each run (`fixerSettings()` in `scripts/loop/fix.mjs`) and starts `claude` with `--permission-mode dontAsk`, `--permission-prompts none`, `--setting-sources project`, `--strict-mcp-config` and `--disable-slash-commands`. Anything not allowed is denied without a prompt, and deny rules beat allow rules. A trial run checked this: an edit in the worktree and `npm test` ran; `git push`, `curl`, a `node` network call and writes outside the worktree were denied.

- **Allowed**: reading and editing inside the worktree (except a guarded target's guard paths, [above](#held-out-guards-in-a-run)), reading the shared `node_modules`, and Bash commands that start with the npm scripts for checks, tests, QA, benchmarks and scores, `node --test`, `node tests/`, `node scripts/sync-cli-shared.mjs`, read-only Git (`status`, `diff`, `log`, `show`, `blame`, `grep`), and read-only shell tools.
- **Denied**: `git push`, `commit`, `checkout`, `reset`, `rebase`, `merge`, `fetch`, `remote`, `config` and other Git writes; `gh`, `curl`, `wget`, `ssh`, `npx`, `wrangler`; `npm install`, `ci` and `publish`; release, deploy, dev server, telemetry pull, fleet and connector checks; web fetch and search; subagents; edits to `.git` and to the gate files.
- **Sandbox**: every Bash command runs in the OS sandbox. It writes only in the worktree and the temp folder, reaches only local servers, and cannot retry outside the sandbox. Worker checks that probe the model mirror (the status check in `mcp-smoke`) fail inside it, so the agent's own `check:fast` may fail there. The runner's `check:fast` runs outside the sandbox and is the gate.

The runner itself commits, pushes and calls `gh`, and only after the gates pass.

Known gap: the gates run the fix's own code (the repro, `check:fast` and the score commands) outside the sandbox, with the runner's network and Git credentials. The agent cannot push or reach the network during its session, but a test it writes runs unsandboxed in the gates. Run `loop:fix` only where that is acceptable, and review every pull request before merging.

```sh
npm run loop:triage -- --min-severity low          # writes briefs and ledger entries
npm run loop:fix -- <finding-id>                   # agent, gates, then a PR on keep
npm run loop:fix -- <finding-id> --score "npm run bench:models -- --run voice" --port 4620
npm run loop:fix -- <finding-id> --agent-cmd ./my-agent.sh --no-pr
npm run loop:fix -- target.receipts-small-f1 --score "npm run bench:models -- --run --shipped missing-receipts" \
  --target bench.missing-receipts/cell_f1.small --repeat 2 --guard receipts-small-f1   # held-out guards gate it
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

A target's `guard` is `{ check, metric, tool?, better?, score, tolerance?, paths }` or a list (`tool` and `better` default to the target's). It holds when its median on the head is no worse than the base's by more than `tolerance` (zero by default, 0.01 for face box overlap). A guard with no record on either side fails: a guard that did not run proves nothing. `guardVerdicts(target, base, head)` gives the verdicts; `loop:targets -- --guards --base <sha>` prints them. A fix is kept only when `score compare` keeps it, its target `improved` and every guard held.

How `loop:fix` and `loop:auto` use it ([Held-out guards in a run](#held-out-guards-in-a-run)):

- **Never shown.** A target's guard commands (`guardCommands([target])`) run only after the agent stops, on both sides. Every record `isGuardRecord()` matches stays out of `dist/loop/base/`, the comparison and the prompt. The fixer is denied `Read` as well as `Edit` on `guardPaths(target)`: `scripts/bench/guards.mjs`, or the sealed set folders.
- **Never editable.** `protectedPaths(target)` lists the guard paths, the measuring stick of the target's checks (the bench's runner, fixtures, references and scorers, or the discovery bench and every query set) and `scripts/loop/targets.mjs`. loop:fix adds them to the run's gate paths. `scripts/bench/models.mjs` stays editable: making the bench call the app's shared code is a real fix.
- **Gate.** After every other gate, loop:fix requires `guardVerdicts(target, base, head).held` and records the rows in the fix run.

Tuning and guard values, measured December 18, 2026 at `74ff6030`, whose app code (`src/`) is `origin/dev` at `1c3d59f7`, and before that at `7cbd21d6` on `origin/dev` `3811ec19`. Two runs at each, each in one heavy-job slot; every value was identical in all four (spread 0). All runs are in the score store. Rows 8 and 9 of the baseline table above come from this measurement too: on that `dev`, the old discovery targets were already at 100% on their tuning queries, and Cutout's only misses were in sealed sets.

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

Blur Faces also checks recall and box overlap (IoU) separately for each scene. The same drift budgets apply as on the tuning set. Higher overall recall cannot hide a missed face or an IoU drop over 0.01 in one scene. Caption has a second guard because its mean error counts only the words it matched: a fix that matched fewer words could lower it.

`tests/loop-guards.test.mjs` checks that every quality target has a guard, that guard commands and paths exist and every guard path is protected, that each guard set is deterministic for its seed, and that it shares no seed, name, sentence, recording, screen, cue or query with the tuning set.

#### Memorization check

A guard cannot see a fix that only adds answers for the tuning cases, such as a lookup of the tuning contacts' duplicate pairs or the tuning receipts' totals: the guard's own cases are untouched, so it stays flat, and flat holds. So `loop:fix` also refuses a fix whose added lines in app code hold its target's tuning data (`scripts/loop/memorize.mjs`). It is a literal check and nothing more, so its verdict is easy to check by hand:

- **Literals.** Built at run time from the runner's own copy of the tuning fixtures: `toolFixtures(task)` in `scripts/bench/tool-fixtures.mjs` (receipts, spreadsheet and contacts, drawn with a stand-in canvas), the screenshots' titles, lines and questions, the subtitle cues and references, the caption sentences and the hard-speech texts in `scripts/bench/references.mjs`, or every query of a discovery target's set. A literal is a whole value or sentence of three or more words, or two words and 12 or more characters (a merchant, a full name, an email, a date, a query, a cue), and the same with its spaces squashed out (`averyabbott`, as a lookup keyed by the duplicate rule's own normalizing would write it); a number with three or more significant digits that is not a year (`52.31`, `4821`; never `0.5`, `100`, `250.00` or `2026`); and, for contact names and towns only, a single word of five or more letters. Seeds are short numbers and never count. Blur Faces and Who Said What give none: their cases are pixel geometry and turn timing. Size, speed and reliability targets have no tuning cases, so the check does not run for them.
- **Where.** Runs of consecutive lines the fix added, in every changed file except tests (`tests/`, `*.test.*`, `*.spec.*`), docs, Markdown and generated files (the word model is rebuilt from the training sets by a checked script). Tests may use tuning values: a test that reproduces a tuning case is good practice.
- **Matching.** Case, accents, punctuation and spacing are ignored; a literal matches whole words. A literal the same file already held at the base is not new. A single word or number counts only when the base's app code (`src/`, `packages/tooldrawer/src/`) never uses it, so a common word cannot trip it.
- **Verdict.** Any hit is a revert at step `memorize` with reason `memorized tuning fixture: <hits> literals in <files> app files`. The run's `summary.json` adds the scanned file count and the hits per file path; the ledger's `fix_run.memorize` keeps `{literals, hits, files}`. No literal is ever printed or recorded. A kept fix's pull request has a "Memorization check" gate row. The fixer's prompt says the check exists.
- **By hand.** `node scripts/loop/memorize.mjs --target <id> --base <rev> --head <rev>` (or `--task <bench task>`, `--set <discovery set>`, `--all` for every target's literals together) prints the counts and exits 1 on a hit.
- **What it does not catch.** Answers spelled as character codes, split into pieces or computed from the seed. Those still meet the guards, and a reviewer reading the diff.

`tests/loop-memorize.test.mjs` runs `loop:fix` with a scripted agent, `tests/fixtures/loop/memorizing-agent.mjs`, that hard-codes the Clean Contacts tuning duplicate pairs as a lookup in `duplicate()` and changes nothing else: a revert at `memorize` before any score of the fix ran, and with the check replaced by a clean result the same fix is kept (tuning score up, guard flat). It also checks that common words, short numbers and short phrases never trip the check against every target's literals at once, that a test file holding tuning values is not read, and that the app code of the kept receipts fix is clean.

Proof, December 18, 2026, in one heavy-job slot, temp loop homes, `--no-pr`, base `origin/loop/guard-wiring` (`14ea375e`), the same scripted agent (`tests/fixtures/loop/memorizing-agent.mjs`, 14 tuning pairs as a lookup, one file, 4 added lines) and the real Clean Contacts bench:

| Runner | Command | Result |
| --- | --- | --- |
| Before this check (`14ea375e`) | `npm run loop:auto -- --max 1 --only contacts-messy-f1 --agent-cmd <agent> --no-pr --no-slot --port 9175 --base origin/loop/guard-wiring` | **KEEP** in 34 s: check:fast pass; compare 3 improved, 187 unchanged, 0 regressed; target `pair_f1.messy` 0.556 to 0.897 (noise 0), improved; guard `pair_f1.messy` 0.571 to 0.571, held |
| With this check | `npm run loop:fix -- target.contacts-messy-f1 --score "npm run bench:models -- --run --shipped clean-contacts" --target bench.clean-contacts/pair_f1.messy --repeat 2 --guard contacts-messy-f1 --agent-cmd <agent> --no-pr --no-slot --port 9175 --base origin/loop/guard-wiring` (loop:auto's own arguments) | **REVERT at `memorize`** in 3 s: `memorized tuning fixture: 14 literals in 1 app file`; ledger `reverted`, `fix_run.memorize` `{literals: 208, hits: 14, files: 1}`; no fix score or guard ran |

`node scripts/loop/memorize.mjs --target contacts-messy-f1 --base 14ea375e --head <the kept head>` on the first run's kept commit: 14 hits in `src/tools/contact-match.js`, exit 1.

The kept `loop:auto` fixes so far, checked on their own commits (`--base <fix>^ --head <fix>`), with their target's literals and with every target's (2,373) together:

| Pull request | Target | App files, added lines | Hits (own target, all targets) |
| --- | --- | --- | --- |
| #86 | `receipts-small-f1` | 2, 60 | 0, 0 |
| #92 | `chat-panel-bytes` (no tuning cases) | 2, 18 | 0, 0 |

#86's new test in `tests/drawers.test.mjs` holds 6 tuning receipt values (a tuning receipt's merchant, date and totals); tests are not read, and its rule in `formats.js` holds none.

### Preserving transcript and subtitle text

For Transcribe and Translate Subtitles, the fixer cannot read the output tests while working. After the fixer stops, the runner checks deliberate repetition in both the transcript preview and the final chunk. It also reads back SRT and VTT exports and checks that distinct spellings, ambiguous translations and cue timings survive. These checks supply synthetic model responses. They complement the separate held-out model scores.

The same tests run when a fix changes the transcription panel, chunk helpers, subtitle codec or audio workflow. A failed assertion stops the proposal at `text-output` before it can open a PR. The runner records only a fixed reason in the ledger.

### Timing noise in fixer runs

Measure the base and the proposed fix in the same session. The first `find_tool` search was only 0.05 ms apart on a quiet machine but took 11.5 and 19.4 ms under load. Even when repeats agree, a change in machine load can look like an improvement.

For a timing target, `loop:fix` requires at least two observations on each side and an improvement under `score compare`. The comparison uses the measured timing budgets in [budgets.mjs](../scripts/loop/budgets.mjs) and the noise estimates described in [Noise](#noise). Other targets can also qualify by beating the measured spread of repeated observations and the minimum gain. A regression elsewhere still rejects the fix.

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

## Hill-climb loop

`npm run loop:auto` prints what the next pass would do and starts nothing. With `--run` it is one unattended pass of the whole loop: pick the weakest scores, brief them, run a fixer on each, and leave a pull request against `dev` only where the gates say keep. Each fixer is a real agent that may spend up to `--max-budget-usd` ($5 by default). The owner reviews and merges. It never merges, releases, deploys, publishes or pushes to `main`.

1. **Start**: takes `locks/auto.lock` in the loop home, so two runs never overlap (exit 2 while a live run holds it; a dead holder's lock is replaced). Then it reaps: stale [heavy-job slots](#heavy-job-slots), `git worktree prune`, fix runs whose process is gone (recorded `interrupted`, slot freed, both worktrees removed), worktrees of `interrupted` runs and the empty `loop/fix-*` branches they leave, and folders under `worktrees/` that no run registered and nothing touched for 6 hours. A live run and a verdict's kept worktree are never touched.
2. **Candidates**, merged and ranked:
   - the [hill-climb targets](#hill-climb-targets) and every threshold in `scripts/bench/tool-metrics.mjs`, each against its newest stored score (the score store and `dist/scores`, clean records first). A fix run's head counts only once the base contains it (`offBaseHeads()`): loop:fix saves both sides' scores to the store, and a reverted head's better score would otherwise hide its target as already at goal. A target and a bench gate on the same score are one candidate; the target keeps its command and takes the gate's threshold.
   - field findings in the ledger with status `brief_written` or `reverted`.

   Failing first (field findings by severity, scores by how far they miss), then targets by their headroom to the goal (the most room first, as `loop:targets` ranks them), then bench gates by the least margin over the threshold, then scores with no stored value.
3. **Skips**: `wont_fix`; a fix run still going for the same id (a live pid in its `state.json`); a fix pull request still open (status `fix_pr_open`, or an open `needs-owner-approval` pull request from `loop/fix-<id>`; without GitHub, a kept run with a pull request number); a revert within `--cooldown-days` (7) with no new commits on the base in the candidate's scope since; a target already at its goal, or a bench score at its best value (a ratio at 1 when higher is better; a ratio or count at 0 when lower is); no runnable repro command (an npm script without shell operators: the target's `repro`, else its `score`), or one whose npm script is not in the base's `package.json`.
4. **Briefs**: each score pick gets `dist/loop/briefs/target.<id>.md` in the triage brief's shape (target, current against threshold, goal and headroom, repro, score command, scope hints, the paths it may not edit, guides, verification bar with how many held-out guards must hold, privacy rules; never a guard's value, command or path) and a ledger entry through `scripts/loop/ledger.mjs`: id `target.<id>`, `kind: "target"`, `source: "score"`, the catalog id in `target_id` and the score it reads in `target` (`{check, metric, tool, better}`, what `loop:ledger -- sync` verifies). A score target whose fix is `merged` or `released` but not yet `verified` is skipped until it is.
5. **Fixers**: `npm run loop:fix` for the top `--max` (3) picks, `--parallel` (1, at most 3) at a time, each with its own `QA_PORT` from `--port` (else `QA_PORT`, else 9170) upward and its own slot. For a score it passes the score command (`--score`, unless it is one of the default discovery scores), the score itself as `--target <check>/<metric>` and `--repeat` (3 runs a side for a speed target, 2 otherwise): a target's evidence is its own move, so it needs no repro. A target with guards also gets `--guard <target>`. A field finding gets its brief's repro (`--repro`); a bench gate's command doubles as its repro. The measuring stick needs no flag: loop:fix refuses every `MEASURE_PATHS` entry on every run, and a guarded target's `protectedPaths()`. `--max-budget-usd`, `--max-turns`, `--timeout-min`, `--model`, `--agent-cmd`, `--base`, `--no-pr` and `--no-slot` pass through. `--max-minutes` (180) caps the whole run: at the cap it stops like SIGTERM.
6. **Summary**: `fix-runs/auto-<run>/summary.json` in the loop home, written as it goes: options, what the start reaped, every candidate with its rank data, guard count and skip reason, the picks, and each result (KEEP with the pull request number, REVERT with its reason, BROKEN or INTERRUPTED with the step, and `guards_held` when guards ran). If a provider usage limit stops a fixer, the batch saves the unstarted IDs in `deferred` and stops dispatching. Already running jobs can finish. The briefs stay eligible for a later run.

| Exit | Meaning |
| --- | --- |
| 0 | Done: every pick reached keep or revert, or there was nothing to do |
| 1 | A pick was broken or interrupted |
| 2 | Could not run: bad arguments, or another run holds the lock |
| 3 | Interrupted: SIGINT, SIGTERM or SIGHUP, a crash, or `--max-minutes` |

On SIGINT, SIGTERM, SIGHUP or a crash it sends SIGTERM to every fixer, which cleans up as in [Stopping a run](#fixer-loop), waits for them, cleans any whose supervisor died too, writes the summary and releases the lock. If loop:auto itself is killed with SIGKILL, each fixer sees its parent is gone within a second and stops itself; if everything is killed at once, the next start's reaper records the run as interrupted and removes what it left. Every path was proven with a fake agent that sleeps (`tests/loop-auto.test.mjs`).

```sh
npm run loop:auto                                   # the ranked plan and the briefs it would write; starts nothing
npm run loop:auto -- --json                         # the same with every candidate
npm run loop:auto -- --run                          # up to 3 fixers, one at a time, PRs on keep
npm run loop:auto -- --run --max 1 --only transcribe-hard-wer --no-pr
npm run loop:auto -- --reap                         # only the start's cleanup
```

### Heavy-job slots

At most three heavy jobs (Playwright, `bench:models`, `wrangler dev`, `npm run check`, headless Chrome, `claude -p`) run at once on a shared machine. A slot is the folder `locks/slot-1` to `slot-3` in the loop home; whoever creates it holds it. `scripts/loop/slots.mjs` writes an `owner` file in it as JSON (owner label, pid, host, start time). A slot taken by hand with `mkdir` counts as taken, whatever is inside it.

- `acquireSlot({ owner, wait, pollMs, timeoutMs })` resolves `{ slot, release() }`, waiting and reaping each round; `acquireSlotSync` blocks instead (loop:fix uses it); `withSlot(owner, fn)` releases however `fn` ends. `release()` only removes a slot that is still its own.
- `reapStale({ maxGoneMin = 30 })` removes a slot whose owner pid (same host; JSON owner, or "pid N" or a trailing number in a hand-written one) has been gone for more than 30 minutes, counted from the first reap that saw it gone (kept in `locks/.gone/`, never inside the slot), or that has had no owner file for 30 minutes. A live owner's slot, another host's slot and a hand-written owner with no pid are never removed. A fixer's own slot is freed at once when its run is cleaned up.

```sh
npm run loop:slot -- status
npm run loop:slot -- run --owner "goal-7 check" -- npm run check   # waits for a slot, holds it while the command runs
npm run loop:slot -- reap
```
## Ledger

`scripts/loop/ledger.mjs` owns the ledger; triage, `loop:fix` and sync all write through it. The file is `ledger.jsonl` in `$TOOLDRAWER_LOOP_HOME` (default `~/.local/share/tooldrawer-loop`), one JSON line per entry in lifecycle order. Every write takes the lock directory `ledger.jsonl.lock` (milliseconds; a lock whose process is gone, or older than 30 seconds, is taken over), rereads the file, applies its change, writes a temp file and renames it over the ledger. Concurrent `loop:triage`, `loop:fix`, `loop:auto` and sync runs never lose an update. Triage and sync judge from a read without the lock, then apply each move only if the entry is still in the status they judged, so a newer change wins.

```sh
npm run loop:ledger -- list                     # one line per entry: status, id, kind, age, waiting on, pr, ref
npm run loop:ledger -- list --status merged --json
npm run loop:ledger -- show <id>                # history with evidence, fix runs
npm run loop:ledger -- sync                     # advance entries from GitHub and Git facts (reads only)
npm run loop:ledger -- set <id> <status> --ref <ref> [--pr <n>] [--note "<text>"]
npm run loop:ledger -- track <target-id> [--check discovery --metric top1_rate [--tool t]] [--base <sha>]
```

`sync` reads `gh pr view <n> --json state,mergedAt,mergeCommit,baseRefName`, `git fetch --tags` and `git tag --contains <sha> 'live-*'`. It writes nothing outside the ledger. Per entry:

- `fix_pr_open`: merged into `dev` moves to `merged` with the merge commit; closed without merging moves back to `brief_written`; merged into another branch stays, with a note.
- `merged`: the earliest `live-*` tag that contains the merge commit moves it to `released`, with the tag, its time and its commit.
- For a `released` finding, sync reads `field-window.json` beside the ledger. Triage saves the time range, sources, regressed IDs and IDs still reported. Version 3 adds `improved`, the IDs with direct evidence of improvement. Sync requires a post-release window with source coverage and no continuing finding. Sentry and diagnostics also require the ID in `improved`. Earlier windows lack this evidence, so these findings wait for fresh triage.
- `released` target: scores at the release commit come first, then any later commit on `origin/dev` that contains it. The check and metric come from `scripts/loop/targets.mjs` (`TARGETS`) when it has the id, otherwise from the entry's `target`. Scores come from `dist/scores` (`--scores-dir`) and the score store. The pre-fix base is the entry's `base_commit` (`loop:fix` records it) or the merge commit's first parent.

It exits 0, or 2 when a fact could not be read (it still applies what it could). Run it after merges and releases, or on the loop's schedule.

`list --json` prints `{v, ledger, at, entries: [...], unreadable: [...]}`. The status page reads these entry fields:

| Field | Meaning |
| --- | --- |
| `id`, `kind` | Finding or target id; `finding` or `target` |
| `status` | One of the statuses above |
| `waiting_on` | `brief`, `fixer`, `owner review`, `release`, `field window`, `scores`, or `null` when finished |
| `since`, `age_hours` | When it entered this status, and hours since |
| `ref`, `by` | Evidence of the last move and who made it (`triage`, `fix`, `sync`, `manual`, `auto`, `migrate`) |
| `pr`, `merge_commit`, `release` | Pull request number, merge sha and `live-*` tag, when known |
| `metric`, `tool`, `severity` | From the finding's metric and cohort, or the target's check |
| `fix_runs`, `last_fix` | Number of `loop:fix` runs and the last one's `{verdict, step, at}` |

`show <id> --json` prints the whole entry plus `waiting_on`. Entries hold labels, shas, tags, counts and times only; a note is a short fixed text the loop wrote, never an error message or user text.

### Older shapes and unreadable lines

A ledger never loses an entry because of its shape. Every read migrates the shapes earlier versions wrote:

- no `v` (the first triage ledger) or no `kind`: `kind` is `target` when `source` is `score`, the id starts with `target.`, or it names a target, otherwise `finding`;
- `fixed_pending_release` becomes `merged` (its `fix_commit` becomes `merge_commit`), in `status` and in `history`; `open`, `brief_written`, `verified_in_field` and `wont_fix` keep their meaning;
- no `history`: one item with `ref` `legacy` or `legacy:<old status>` and `by` `migrate`, timed from the entry's own times;
- `target` as a bare catalog id (what `loop:auto` wrote before targets were objects): it becomes `target_id`, and sync reads the check and metric from `TARGETS`. The next `loop:auto` pick writes the object back;
- a single `fix_run` with no `fix_runs` list; `pr` written as `"12"` or `"#12"`.

When an id repeats (older ledgers appended a line per change), the last readable line wins. A line no migration can read (not JSON, an id that is not a label, an unknown status, a newer `v`, or a field that fails validation) is kept byte for byte: every write puts it back after the entries, unchanged. `list` shows it as `unreadable` with its line number and reason (never the line itself), `list --json` adds `unreadable: [{line, id?, reason}]`, `show` and `set` on its id say it is kept but cannot be read, and `loop:status` lists each one under health. Fix such a line by hand, or leave it for the version that can read it. `list` and `show` only read the file: no lock, no temp file, no write.

## Status page

`npm run loop:status` answers "what needs me, and is the loop healthy?" in under a minute. It reads the loop home and, read-only, GitHub, and writes nothing but the page.

```sh
npm run loop:status                                   # short text summary
npm run loop:status -- --html                         # ~/.local/share/tooldrawer-loop/status.html
npm run loop:status -- --html dist/loop/status.html --json
npm run loop:status -- --home <dir> --no-gh           # another loop home; skip GitHub
```

The page is one HTML file: inline CSS, no scripts, no outside requests, light and dark, readable at 320 px. Its sections, in order:

| Section | Holds | From |
| --- | --- | --- |
| Waiting on you | Open pull requests labelled `needs-owner-approval` whose checks finished (passing: review and merge; failing: rerun or close), fixes `merged` (or `fixed_pending_release`) that need a release OK, and the schedule packet until it is recorded | `gh pr list --label needs-owner-approval`, the ledger, `schedule.json` |
| In flight | Fixer runs whose `state.json` says `running` and whose process lives (a run folder with neither file and activity in the last 2 hours also counts), a `loop:auto` pass whose `summary.json` says `running` and whose process lives, fix PRs still running checks or in draft, `released` fixes waiting for a field window | `fix-runs/`, `gh`, the ledger |
| Open findings | Every ledger entry not `verified_in_field`, `verified` or `wont_fix`: kind (`finding` or `target`), severity, id, status and what it waits on, metric, cohort labels or the target's check and `target_id`, age, PR, the last fix run's verdict | the ledger, read through `scripts/loop/ledger.mjs`'s migration |
| History | Every fixer run, newest first: verdict (`keep`, `revert`, `broken`, `interrupted` with its fixed reason), whether `loop:auto` started it, tool, metric, base → head commits, reason, up to three score moves (the entry's own metric first), comparison counts, agent cost, PR | `fix-runs/<run>/summary.json` (`started`, `finished`, verdict, gates, compare) and `state.json` for a run stopped before its verdict, `fix-runs/auto-*/summary.json` `results`, `fix_run`/`fix_runs` on ledger entries |
| Loop health | Last triage run (`runs.jsonl`, else the newest ledger sighting), last `loop:auto` pass (its `status`, picks and verdicts), schedule, each heavy-job slot and its owner, other locks, worktrees kept for inspection, score store size, ledger size, whether GitHub was read | the loop home, `git worktree list --porcelain` |

Health issues are listed first in red: a lock whose owner process on this host has been gone over 30 minutes, a worktree under the loop home with no finished run or left behind after a KEEP or as a base, a worktree git still registers whose folder is gone, a fixer run or `loop:auto` pass still marked `running` whose process is gone (`npm run loop:auto -- --reap` cleans it), a run folder with no state and no activity for 2 hours, each ledger line the ledger keeps but cannot read (line number, id and reason), and unknown statuses.

- **Statuses** are read as strings. The page knows the shared lifecycle (`open`, `brief_written`, `reverted`, `fix_pr_open`, `merged`, `released`, `verified_in_field`, `verified`, `wont_fix`, and the older `fixed_pending_release`), shows anything else as-is and lists it under health.
- **Without `gh`** (not installed, signed out or offline) the page says so and takes review items from KEEP runs in the ledger.
- **Labels and numbers only.** Every string on the page is a label, a sha, a count, a time or a `github.com/.../pull/N` link. Agent summaries, briefs, logs and free-text fields are never read into it; reasons and PR titles keep only plain characters, and everything is HTML-escaped.

## Scheduling it

Nothing is scheduled. Two tasks are prepared for the owner's approval; `scripts/loop/schedule-packet.mjs` holds their exact definitions (`--json` prints them with the `schedule_task` arguments, no argument prints the owner packet). The script never creates a schedule, cron entry, launchd job or cloud task.

**Where: a local T3 Code `schedule_task` on this Mac**, not a cloud task. The ledger, score store, fixer worktrees and run logs live in `~/.local/share/tooldrawer-loop`; the PostHog key is in the macOS Keychain; the shared `node_modules` and the `gh` and `claude` logins are here. A cloud task would start without any of them and would need the key copied into another environment. A Worker cron could only pull and score, not run Git, QA or agents.

Both run in `~/.local/share/tooldrawer-loop/runner`, a detached worktree at `origin/dev` that the task refreshes each run (`git fetch origin dev`, `git checkout --detach origin/dev`), so the shared main checkout's branch never matters. Triage writes briefs there and the fixer reads them there.

| | Daily triage | Weekly auto-fix |
| --- | --- | --- |
| When | Every day 06:15 America/Chicago (`15 6 * * *`), before the working day | Sundays 02:30 (`30 2 * * 0`), when the slots are quiet |
| Runs | `npm run loop:triage`, `npm run loop:ledger -- sync` (when present), `npm run loop:status -- --html …/status.html` | `npm run loop:auto -- --max 3`, then `npm run loop:auto -- --run --max 3 --max-budget-usd 5 --max-minutes 240`, then `loop:status -- --html` |
| Reads | PostHog key (Keychain `posthog-personal-api-key`, query read scope), `gh` read-only, `git fetch` | `claude` login, `gh` login, git push access for `loop/fix-*` |
| Writes | `dist/telemetry`, `dist/loop` in the runner; `ledger.jsonl`, `runs.jsonl`, `status.html` | `fix-runs/`, `worktrees/` (REVERT and BROKEN only), `scores/`, the ledger; `loop/fix-*` branches and pull requests against `dev` labelled `needs-owner-approval` |
| Slots | none | one per fixer, one at a time; waits when all three are taken |
| Cost | no fixer agents; the scheduled session itself | at most 3 × $5 = $15 a week in fixer runs (about $65 a month). Two real `claude -p` fixer runs cost $1.04 (11 turns) and $0.58 (23 turns), so a typical week is $2 to $3 |
| Never | starts fixers, pushes, opens PRs or issues | merges, approves, pushes to `dev` or `main`, releases, raises its own limits |

The prompts end with the same rules: run only the listed commands, report labels, ids, counts, exit codes and links only, and never merge, approve, push to `dev` or `main`, tag, release, deploy, publish, post, open issues, change secrets or send traffic to production. `loop:auto` comes from the hill-climb work; until it is on `dev`, the weekly task reports "step unavailable".

After approval, create each task with `scheduleTaskArgs(task)`, then record it with `node scripts/loop/schedule-packet.mjs --mark-scheduled daily-triage,weekly-auto-fix` (writes `schedule.json` in the loop home, so the status page stops listing the packet). To stop, pause or delete the task in T3 Code, or call `schedule_task` with `enabled: false`.

## Audit traffic

Real use is thin (about a dozen runs a week), so the field side of the loop also learns from synthetic audit traffic. `npm run loop:audit-traffic` drives a Worker with realistic sessions under a fixed budget. Every request carries the audit mark and one QA run id, so the rows land in the audit cohort and adoption never counts them. `loop:triage --cohort audit` then builds findings from those rows with the same `findings.mjs` logic as field data.

```sh
npm run loop:audit-traffic -- --seed 7                                   # clean build: the baseline run
npm run loop:audit-traffic -- --seed 8 --fault mcp-error:cutout:0.5      # planted fault: the current run
npm run loop:triage -- --cohort audit --qa-run <current> --baseline-run <baseline> --min-severity medium
node scripts/loop/audit-cohort.mjs scope --qa-run <baseline> --qa-run <current>   # exclusion proof
```

For a planted-fault proof, set `TOOLDRAWER_LOOP_HOME` to a scratch folder for the triage step, so the planted finding does not stay in the audit ledger and suppress a later real brief with the same id.

### What a run sends

| Session | Requests | What it does |
| --- | --- | --- |
| `mcp` | 4, and one for each live tool | `initialize` (a fixed client label), `notifications/initialized`, `tools/list`, `find_tool` with a synthetic query, then every live tool once in a seeded order. Only `read_aloud` takes an argument: a fictional sentence |
| `site` | 3 | A homepage, tools or privacy page and two tool pages, as HTML |
| `browser` | 1 navigation | A tool page in headless Chrome, desktop or phone viewport. The page's own basic reports reach the collector. Requests to any other origin (model mirror, fonts) are aborted, so no model is downloaded and no tool runs |

The default mix is 34 `mcp`, 4 `site` and 2 `browser` sessions (`--mix mcp=..,site=..,browser=..`). `--seed` fixes the plan. `--dry-run` prints the number of requests and the time they take without sending anything. A run exits 1 when a session failed or the server does not list one of the tools.

### Budget

Caps are checked before every request. A value above a hard cap is refused, not clamped. A spent cap stops the run where it is, and the receipt says which cap stopped it (`stopped_by`).

| Cap | Default | Hard cap |
| --- | --- | --- |
| Sessions per run (`--sessions`) | 40 | 40 |
| Requests per second (`--rps`), also as a per-minute cap | 2 | 2 |
| Bytes up and down (`--max-mb`) | 25 MB | 50 MB |
| Wall time (`--max-minutes`) | 10 | 20 |

Browser subrequests are counted in the bytes and the receipt (`subrequests`) but are not spaced one by one; the page decides them.

### The audit mark

`send()` adds `X-ToolDrawer-Probe: audit` and `X-ToolDrawer-QA-Run: <id>` to every request and `?td_probe=audit&td_qa_run=<id>` to every URL, and refuses (exit 2) to send anything without both. A caller cannot override the headers. Browser sessions set the same headers on every request and open the page with the same query. The run id is `QA_RUN`, `--qa-run`, or a new one.

### Targets

- **Default, `--target local`.** The command takes a heavy-job slot, starts `wrangler dev` on port 9183 with `scripts/loop/audit-worker.js` as the entry, and a sink on port 9173. That entry wraps the real Worker and sends every PostHog batch to the sink instead of PostHog (Sentry deliveries are dropped). It refuses every request without a loopback `AUDIT_SINK`, so it can never reach a real project. The sink writes each accepted, validated event to `dist/audit-traffic/<qa_run>/events.jsonl`; the run's `receipt.json` sits beside it. The Worker, Chrome and the slot are released when the run ends.
- **A loopback URL**, such as `http://127.0.0.1:8787`, drives a Worker you started yourself. Nothing is captured unless that Worker has a sink.
- **Production** is refused unless the target is exactly `https://tooldrawer.app` and `--i-have-owner-ok` is given. Only the owner gives that OK. Any other host is refused.

### A planted fault

`--fault mcp-error:<mcp tool>[:share]` plants a fault in the local audit build only: that share of the tool's audit-marked `tools/call` requests returns a JSON-RPC internal error (-32603), and the Worker's own telemetry records it like a real failure. The fault reaches the Worker through `DEV_FAULT` (`src/worker/dev-fault.js`), a module-private symbol: no Wrangler var, secret or request can name it, and the only code that sets it is the audit entry, which is never `main` in `wrangler.toml`. `tests/audit-traffic.test.mjs` checks both. `--fault` is refused with any other target, and for a tool that no session calls.

### Triage on the audit cohort

`npm run loop:triage -- --cohort audit --qa-run <current> [--baseline-run <baseline>] [--source local|posthog]` replaces the field pull with one export per named run. A run captured on this machine (`dist/audit-traffic/<id>/events.jsonl`) is read with `node scripts/loop/audit-cohort.mjs export`; a production run or one with no capture here is pulled from PostHog (see [A production run](#a-production-run)). `--source` forces one. Either way the export keeps only audit rows of the named runs (`isAuditTraffic` in `scripts/posthog-scope.mjs`: `release=local` with `audit_release`, plus a matching `qa_run`). The report drops test traffic by design, so each kept row's `release` becomes its `audit_release`, the commit the audit build ran, and the audit mark is removed. The export is marked `{cohort: "audit", qa_runs}` and stays in `dist/loop/audit/telemetry/`. Find and repro are the field steps unchanged. Without a baseline run, nothing can regress; findings can only be new.

Every finding from it gets `traffic: "audit"` and `qa_runs`, and an id prefixed `audit-`, so it never shares a ledger entry, brief or fix branch with a field finding. The findings file is `dist/loop/audit/findings.json`. Each brief opens with a **Cohort: audit** banner and has a `cohort` row, and its verification bar reruns the audit traffic instead of waiting for a field window. The audit ledger is `audit-ledger.jsonl` next to the field ledger. Mark an audit finding with `--cohort audit --mark <id> ...`. The field ledger and field exports are never read or written.

### A production run

A run sent to `https://tooldrawer.app` (owner's OK only) has no local capture: its rows go to PostHog like any other audit probe. `loop:triage --cohort audit` reads them there with no copy step:

```sh
npm run loop:triage -- --cohort audit --qa-run <current> --baseline-run <baseline> --source posthog [--days 2]
npm run telemetry:pull -- audit-run --qa-run <id> [--days 2]            # one run alone, to dist/telemetry/audit-run-<id>.json
```

Without `--source`, a run comes from PostHog when its `receipt.json` says `target: "production"` or its capture is not on this machine, so a local baseline and a production current run can mix. Each pull is the read-only `audit-run` dataset of `npm run telemetry:pull` ([Pull telemetry without a copy step](telemetry.md#pull-telemetry-without-a-copy-step)). It runs one count and keyset pages of one HogQL `SELECT` that names all three audit marks (`release = 'local'`, a non-empty `audit_release`, the run's `qa_run`) in a fixed window of `--days` (default 2, at most 30) ending now. It converts the rows with the same `toExport()` as a local capture, so findings, ids and briefs match. Every pulled row must be an audit row of that run, or the pull refuses the whole response. A short page, a count that the pages do not match, zero rows or a row older than `--max-age` (default: the window) fails the pull, writes `complete: false` in its meta file and stops triage with exit 2. PostHog ingests within a minute or two; if the pull right after a run fails its count, wait and rerun. Credentials are the ones `telemetry:pull` already reads (`POSTHOG_PERSONAL_API_KEY`, or the Keychain item `posthog-personal-api-key`). Nothing is written to PostHog.

`tests/audit-pull.test.mjs` covers the query text, refusal of any non-audit row, paging and incomplete pulls, empty runs, the window, and the whole path from a stubbed PostHog server through `loop:triage` to one audit finding.

### Exclusion

Audit rows carry `release=local`, `audit_release` and `qa_run`. `node scripts/loop/audit-cohort.mjs scope --qa-run <id>` runs the one adoption rule (`isTestTraffic`) over a run's captured rows and exits 1 unless it drops all of them. In PostHog the same rows fail `ADOPTION_SQL` (`release != 'local' AND audit_release IS NULL`), and `qaRunQuery(<id>)` selects them.

### Production volume

Production runs need the owner's OK and are not scheduled. The PR that added this command carries an owner packet with the exact command, volume, what it touches and how to stop it. After a production run, triage it from PostHog as [A production run](#a-production-run) shows; its baseline can be an earlier production run or, with a local capture, a local one.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- A run that outlives its HEAD writes dirty records. If the checkout moves to another commit while a gate runs, `appendScores` and `writeGateScores` mark every record for the old or new HEAD `dirty` and print a warning, because the run may have measured one tree under the other's commit. The release gate and `:clean` comparisons ignore them. Rerun on a checkout that stays put.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
