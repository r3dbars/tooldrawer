# End-to-end proofs

Run `npm run release:status` to see which checks passed, failed, or still need evidence for the current commit. Use `npm run release:status -- --json` for automation. The human summary includes a per-tool bench table and names catalog blockers (a live tool missing from `TOOL_METRICS`, a retired metrics id, a missing benchmark reference file, or an unreadable proof receipt). The command only reads saved results. It never publishes a release. For a second check on the actual files, [audit saved outputs](output-audit.md) from a parity run made with `--keep`.

| Exit | Meaning |
| --- | --- |
| 0 | Ready: every required score and proof passed within the freshness window, and the live catalog matches `TOOL_METRICS` |
| 1 | Not ready: a check failed, is missing, stale or skipped, or the catalog is incomplete |
| 2 | Bad arguments, an unknown commit, or a store it cannot read |

Corrupt proof JSON is a catalog failure, never a silent skip. [tests/release-readiness.test.mjs](../tests/release-readiness.test.mjs) covers the report, the per-tool table and those exit codes.

### What a release status covers

**Website releases are [on hold](distribution.md#publishing-hold).** In the public repository, `npm run release` stops even in check mode. Use `npm run release:status` to inspect saved results. A passing report grants no permission to publish.

- **Before release**, the candidate can supply check, discovery, package, required browser QA, parity and benchmark scores. `npm run release` requires stored candidate scores for the checks it does not run, reruns check (including discovery) and the quick package verifier, then calls the [score gate](../scripts/loop/release-scores.mjs). The broader `release:status` report also checks freshness, skips, proof receipts and that every live tool has metrics and a benchmark reference file. Its exit code does not control the release script.
- **Package coverage** requires a fresh full run and quick run on the same clean commit, tarball and environment. Every deliberate omission must match passing checks, including all downloads and cache checks. Older totals alone cannot prove this. Run `npm run verify:local-package -- --release --perf warn` and the quick variant with `--skip-models` on the candidate. Keep both sets of scores. Quick timings still face the performance gate.
- **Production** proof `production` compares the released site with its live tag. `live-detection` checks production data and requires Keychain access. `iphone-six` and `iphone-files` exercise the live site on a physical phone. Before deployment these runs describe the previous release. Recording signed-in host evidence with `npm run verify:connectors` separately requires the live SHA to match the checkout.
- **Hybrid** proof `ios-retry-device` loads candidate code into the production page on a physical phone. It can run before release but depends on production assets and services. The local `ios-download-retry` proof cannot replace it.

The local proofs `field-regression`, `panel-outcome`, `muted-script-errors` and `ios-download-retry` can all run before deployment. Missing proof or host evidence stays outstanding.

`npm run proof` runs every end-to-end proof again from scratch and writes a dated report. A proof exercises a whole flow and asserts on its real output: a ledger status, a transcript, decoded audio, pixels in an exported PNG. A screenshot or a "done" message never counts.

```sh
npm run proof                        # every proof once: needs a paired iPhone and Keychain secrets
npm run proof -- --list              # proofs, what each needs, and its mutations
npm run proof -- --only field-regression,panel-outcome
npm run proof -- --mutate            # also break each feature and expect its proof to fail
npm run proof -- --mutate-only --only field-regression
npm run proof -- --host m1mac --only field-regression   # on a fleet computer, report kept here
```

| Exit | Meaning |
| --- | --- |
| 0 | Every proof passed, and with `--mutate` every mutation made its proof fail |
| 1 | A proof failed, or a mutation went unnoticed |
| 2 | Bad arguments, a broken proof file or a report folder it cannot write to |

A proof that cannot run, such as the phone proof with no phone attached, fails. It is never skipped as a pass. A run with `--only` or `--skip` lists the proofs it left out at the top of its report.

Each run happens in its own process group, so `--timeout-min` (default 60) stops a proof even when it blocks, along with anything it started, and frees its heavy-job slot. Stopping the runner with Ctrl-C does the same. A proof's own console output goes to stderr, never into the report on stdout.

For an unreleased build, use the [private iPhone proof](device-qa.md#private-iphone-proof-before-publication). It runs the Safari sample, chosen-file and download retry judges against one private preview. Its reports stay separate from the production proofs and signed-in checks.

## Proofs

| Proof | Needs | What it proves |
| --- | --- | --- |
| `field-regression` | nothing | A planted field regression goes through triage: briefed once, escalated, fixed, verified and reopened. See [below](#field-regression-a-planted-field-regression-goes-through-triage) |
| `iphone-six` | `iphone`, `production`, `network` | The website's tools run on the paired physical iPhone in Safari against production. It checks each saved WAV, PNG, TXT or MP4, and has one in-page mutation per tool. Remove Fillers & Pauses and Reframe Video have not been run on the phone yet. Setup: [device QA](device-qa.md#the-websites-tools-on-a-physical-iphone) |
| `iphone-files` | `iphone`, `production`, `network` | Speech to Text, Background Remover, Clean Up Audio and Image Upscaler on the same phone, each given a synthetic chosen file instead of its sample. Each saved result is scored against the known answer: WER, alpha IoU with the subject mask, noise floor and correlation with the clean speech, exact 4× size and PSNR. Six in-page mutations, at least one per check family. Setup: [device QA](device-qa.md#chosen-files-on-a-physical-iphone) |
| `live-detection` | `keychain`, `network` | Today's production telemetry, read-only: PostHog, Sentry and Cloudflare pulls are whole and match counts taken straight from each source, test traffic stays out, and the real triage loop runs on them against a copy of the real ledger. Nothing is planted. [Details](#live-detection-detection-on-real-production-data) |
| `ios-download-retry` | nothing | An iPhone voice download that the network dropped is named `fetch_failed` and retried once on the same backend, never after the model loaded, offline or for a code bug |
| `ios-retry-device` | `iphone`, `production`, `network` | The same retry on the paired physical iPhone in Safari: this checkout's site code runs in the released `/voice` page, the load the person's tap waits on is dropped with WebKit's own network error, and one tap still saves a WAV the local transcriber reads back. Setup: [device QA](device-qa.md#a-dropped-voice-download-on-a-physical-iphone) |
| `production` | `production`, `network` | tooldrawer.app serves the newest `live-*` tag: `/health` and `/api/status` name it, its own MCP smoke test passes, about 260 served bodies match its build byte for byte, and a marker from each commit in the latest release is live. Read-only. See [below](#production-production-serves-the-newest-live-tag) |
| `muted-script-errors` | `slot` | An error from a script on another site, which the browser reports as a bare “Script error.”, is not counted as a Text to Speech failure, and its finding goes through the ledger |
| `panel-outcome` | `slot` | In a simulated chat host, a panel run's outcome arrives with fixed labels only, and nothing arrives without model context, with Global Privacy Control or with Card diagnostics off. See [below](#panel-outcome-the-run-outcome-reaches-the-host-content-free) |

## Reports

Each run writes `dist/proof/<UTC stamp>/report.json` and `report.md`, plus each proof's own files under `dist/proof/<stamp>/<proof id>/`. A copy of the JSON goes to `~/.local/share/tooldrawer-loop/proofs/<stamp>.json` (or `$TOOLDRAWER_LOOP_HOME/proofs`), outside Git, so the history survives `dist/` being wiped. Reports hold labels, numbers and local paths only.

## Writing a proof

A proof is `scripts/proof/proofs/<id>.mjs` exporting `proof`, with the shape in [`scripts/proof/contract.mjs`](../scripts/proof/contract.mjs): an id, a title, what it needs (`slot`, `network`, `production`, `iphone`, `keychain`), its mutations and `run(ctx)`.

- `run(ctx)` returns `{ checks, evidence }`. Each check is `{ name, pass, expected, observed }`, with values taken from the real output. The proof passes only with at least one check and every check passing. `pass` must be the boolean `true`: `check("exit 0", r.status, ...)` fails, and the check's name says why.
- Throw when the proof's own setup fails (a build, a spawn, no phone) instead of returning a failing check, so a broken setup is never mistaken for a broken feature. Mark a check about the environment rather than the feature (a physical phone, the release did not change mid-run) with `infra: true`: it still fails the proof, but never counts as catching a mutation.
- `ctx.root` is the checkout to exercise. Run the feature's own scripts from `ctx.root` as subprocesses, never by importing them from the proof, so a mutation in a scratch worktree is what actually runs.
- A mutation breaks the feature, never the assertion. A `patch` mutation (`file`, `find`, `replace`, with `find` occurring exactly once) is applied in a scratch worktree at HEAD plus the working tree's changes. It may not patch `scripts/proof/`, the proof tests or a path outside the repo, and a patch that leaves a `.js`, `.mjs`, `.cjs` or `.json` file unparsable is rejected. For a target outside the repo, such as production or a phone, the proof reads `ctx.mutation` and applies its own break to the page under test, for example a script that corrupts the tool's output before the check reads it.
- A mutation counts as caught only when it makes a check fail that passes without it. Patch mutations are compared with a control run of the same proof in a scratch worktree without the patch, which also shows when the scratch worktree lacks something the proof needs (an ignored or generated file). Other mutations are compared with the clean run; with `--mutate-only`, that is a stored clean run of the same proof at the same commit from the last day, or a fresh one. Each mutation's report row lists the checks it failed and the ones that only it failed.

| Mutation outcome | Meaning |
| --- | --- |
| caught | A check failed that passes without the mutation |
| NOT CAUGHT | Every check still passed |
| NOT CAUGHT (infrastructure) | The proof threw or timed out, the run without the mutation could not finish, or the only failing checks are `infra` checks or also fail without the mutation |
| NOT CAUGHT (invalid mutation) | The patch did not apply, or left a file that does not parse |
- Proofs that need `slot` take one of the three shared heavy-job slots before running.

## Run on another computer

`--host <alias>[,<alias>]` runs the chosen proofs on [QA fleet](qa-fleet.md) computers over SSH and keeps their reports on this Mac. It takes `--only`, `--skip`, `--mutate`, `--mutate-only` and `--timeout-min`. The code is [`scripts/proof/remote.mjs`](../scripts/proof/remote.mjs).

```sh
npm run proof -- --host m1mac --only field-regression
npm run proof -- --host m1mac,omarchy --mutate-only --only field-regression
npm run proof -- --host local --only field-regression   # the same steps in a fresh folder here
```

- **What goes.** Every Git-listed file as it is in the working tree, one archive for all hosts, checked by SHA-256 on arrival. Environment files are refused. Add a new proof file to Git before running it remotely.
- **What the host does.** It unpacks into `~/.cache/tooldrawer-qa/proof-<id>/repo` and commits the files to a throwaway Git repo there, so patch mutations get scratch worktrees as they do here. It links `node_modules` from `~/.cache/tooldrawer-qa/proof-modules/<lock digest>`, running `npm ci --ignore-scripts` once per `package-lock.json`. Then it runs `npm run proof` with its loop home, temp folder and heavy-job slots beside the checkout. A passing run folder is removed; a failed one stays for diagnosis. It needs Node, npm, Bun, Git and tar, and changes nothing outside `~/.cache/tooldrawer-qa` except npm's download cache.
- **What comes back.** The host's `report.json`, saved as `dist/proof/<stamp>-<label>/` and `$TOOLDRAWER_LOOP_HOME/proofs/<stamp>-<label>.json`. `host` is the alias up to its first dot, lowercased, such as `m1mac`; aliases with a user part are refused. `commit` and `dirty` are this checkout's, `source_sha256` digests the file names and contents sent, and `machine` is the host's OS, CPU architecture, Node version and core count. A run on this Mac has `host: "local"`.
- **What stays here.** Proofs that need `iphone` or `keychain` refuse to run with `--host`, and a run on a fleet host refuses them too (exit 2).
- **When a host is unreachable.** The command exits 1 and names the reason, such as `SSH denied by tailnet policy` or `SSH connection refused (port 22)`. No report is stored, because no proof ran. The host's full output is in `dist/proof/hosts-<id>/<label>.log`.

## The proof page

`npm run proof:page` builds one self-contained page, `dist/proof/page.html`, from every stored report. It shows each proof's newest run, the expected and observed value behind each check, its recent history, whether each mutation was caught, and the computer each run happened on, with the newest result per host. Reports without a `host` field ran on this Mac. `--manual <file.json>` adds checks a person did by hand, as `[{ "title", "date", "result": "pass" | "fail" | "waiting", "detail" }]`. A run older than `--max-age-days` (default 7) shows as stale and does not count toward the headline. The page holds what the reports hold: labels, numbers and local paths.

## Proofs

### `field-regression`: a planted field regression goes through triage

`scripts/proof/proofs/field-regression.mjs` plants a regression in synthetic telemetry and runs the real triage loop on it, from scratch, every run. It needs nothing outside the checkout and takes about 10 seconds.

- **Plant.** Two windows of web runs in the `{columns, results}` shape `telemetry:pull` writes, with a meta file. Two tools on three browsers, 60 runs each from 12 temporary groups. Transcribe on Firefox fails 30 of 60 times, voice on Safari 13 of 60 (a medium rise); every other cohort fails once. Labels, counts and timings only, at fixed dates.
- **Find, repro, brief, remember.** `node scripts/loop/triage.mjs --exports <dir> --out <dir> --release-repo <repo>` runs from `ctx.root` with `TOOLDRAWER_LOOP_HOME` set to a folder under the proof's output, so the real ledger is never touched. The real `analytics:report`, `scripts/loop/repro.mjs`, brief writer and ledger run. It builds the UI first when the checkout has none, because the repro mapper lists QA flows through Playwright. Checks: exit 1, the transcribe × Firefox finding is `regressed`, `high`, on `failed_rate` with a bound of at least 5 points, its brief names the cohort, carries the mapper's coverage line and the `npm run score -- compare` bar, the ledger says `brief_written`, and no healthy cohort regressed or was briefed. The briefs are exactly the planted cohort and its parents (transcribe on the web, Firefox overall), all high; the medium voice-on-Safari rise is found but not briefed.
- **Remembered and escalated.** The same exports again: exit 0, no brief. With `--min-severity medium` the two medium rises (voice on Safari, voice on the web) are briefed as new. When voice then fails as often as transcribe, voice on the web turns high and is briefed again as `escalated`.
- **Fixed and verified.** `--mark <id> fixed --commit <sha>` with a commit from a scratch Git repo whose annotated `live-proof-1` tag is dated day 16. A healthy window from day 10 to 16 started before the release: the finding moves to `released` but not further. A healthy window from day 20 then moves it to `verified_in_field` with that release.
- **Reopened.** A later window where the cohort fails again: exit 1, the ledger shows `brief_written` with `reopened`, and the new brief says the fix shipped in `live-proof-1` but the cohort still regressed.

| Mutation | Breaks | Caught by |
| --- | --- | --- |
| `no-reopen` | the runner never reopens a fixed finding | stage 4 |
| `severity-bound` | `HIGH_BOUND` in `scripts/analytics/findings.mjs` is 0.5, so the rise is not high | stage 1 |
| `screen-sign` | the regression screen skips rises instead of falls | stage 1 |
| `ledger-forgets-briefs` | the ledger drops `brief_written` entries, so a finding is briefed twice | stages 2 to 4 |
| `release-ignored` | the runner never finds the release tag that contains the fix | stages 3 and 4 |
| `verify-before-release` | a window that started before the release verifies the fix | stage 3 |
| `high-bound-loose` | `HIGH_BOUND` is 0.2, so a 9-point rise is only medium | stage 1 |
| `brief-every-severity` | findings below `--min-severity` are briefed | stage 1 |
| `no-escalation` | a briefed finding that turns high is never briefed again | stage 2 |

### `live-detection`: detection on real production data

`scripts/proof/proofs/live-detection.mjs` runs the find step on what production holds today. It plants nothing and writes nothing outside its output folder. It needs the three Keychain items `telemetry:pull` reads (`posthog-personal-api-key`, `sentry-auth-token`, `cloudflare-api-token`) or their environment variables, and fails, naming what is missing, without them. It takes about 15 seconds.

- **Pull.** `scripts/telemetry-pull.mjs` from `ctx.root` for `agent-current` and `agent-baseline` in pages of 100 rows, so paging really runs, then `sentry-issues` and `cf-mcp`. Each meta file says complete and matches its file's row count. Each export holds rows unless production has no events of that kind in its window at all. The PostHog windows are back to back and do not overlap, and the newest current row is within 36 hours of the window end. The edge windows end at the pull.
- **Cross-check.** The proof counts the same things itself, with its own test-traffic rule: MCP tool calls, runs started and runs finished per window through HogQL; Sentry error events per window through the events API; MCP requests per window through Analytics Engine. PostHog and Sentry must match exactly, allowing only up to 1% (at least 2) more on the direct side for late-arriving events. Cloudflare's windows roll with the clock, so it allows 2% (at least 10) either way.
- **Test traffic.** Production holds local-build, audit-marked and QA-window rows in the same windows. The exports hold none of them, `analytics:report` accepts every exported row and skips none, and no finding's cohort names a local or audit release.
- **Find and triage.** `node scripts/loop/triage.mjs --json --exports <dir> --out <dir>` with `TOOLDRAWER_LOOP_HOME` seeded with a copy of the real ledger. It exits 0 or 1, never 2, and runs find on all three sources plus repro. Every finding passes the proof's own field check, written without `validateFinding`. Each edge reader, run on its own, reports no invalid findings and the same count that triage kept. A separate check passes the actual request totals through the edge finding builder and checks its source, time window and counts even on days with no alerts. This record never enters triage or the ledger. `validateFinding` accepts a live finding (or that isolated record on a quiet day) and rejects nine corrupted copies. Every entry of the real ledger keeps its status unless this run's data moved it, and the real ledger gains no line from the run. An entry may also leave `merged` when its fix has shipped. The proof reads the `live-*` tags from Git itself before triage runs, and requires the first release tag that contains the entry's unchanged fix commit, with the tag's own time.
- **Evidence.** Rows, pages and windows per source, each cross-check's two numbers, test-traffic counts in production and in the exports, and findings by source, direction and severity. Labels and numbers only.

While the PostHog baseline week predates telemetry, the proof records that production has no events there. Until then, PostHog findings can only be `new`, never `regressed`.

| Mutation | Breaks | Caught by |
| --- | --- | --- |
| `pull-first-page` | the PostHog pull stops after its first page | the pull's own count, so its meta says incomplete |
| `pull-silent-cap` | the same, and the pull no longer compares its rows with the window count | the direct HogQL cross-check alone: the first 100 rows are still fresh |
| `export-drops-tool-calls` | the export query leaves out MCP tool calls in its count and its rows alike, so the pull looks whole | the direct HogQL cross-check |
| `pull-keeps-test-traffic` | the shared filter no longer drops local builds and audit marks | test rows in the export, the cross-check and the report's skipped count |
| `edge-keeps-audit` | the MCP edge query keeps audit probes | the Analytics Engine cross-check |
| `validator-loose` | `validateFinding` accepts an unknown cohort dimension | the corrupted-copy check |
| `finder-drops-window` | the edge finders build findings without a window | isolated builder check and each reader's invalid count |
| `finder-drops-source` | the edge finders build findings without a source | isolated builder check, independent field check and per-source count |

The Sentry `qa_run` filter is not exercised while Sentry holds no `qa_run` events in the window. The proof says so in its notes.
### `ios-download-retry`: an iPhone voice download the network dropped is retried, and named

`scripts/proof/proofs/ios-download-retry.mjs` covers a real-user failure. On iPhone the first Kokoro weights download sometimes failed with a `TypeError` that no message rule named. It was reported as `unknown`, a CPU load showed "The local model stopped", and a WebGPU load moved to the CPU. A second load in the same visit worked. It needs nothing outside the checkout and takes about a second.

- **Replay.** `node scripts/repro/voice-download-typeerror.mjs --json` runs from `ctx.root`. It feeds the field shape (a `TypeError` at `model_fetch` for the weights, in three WebKit network wordings) through the real engine with a fake worker, one process per case. Checks: every transient failure ends in a loaded voice on the backend it chose, no report says `unknown`, a failure that persists tells the person to check the connection, one job makes at most two downloads, and a code bug or an offline phone gets no retry.
- **Guards.** `node --test tests/engine.test.mjs tests/telemetry-engine.test.mjs` from `ctx.root`, which includes the voice file outage case: a failure after the model loaded must not download again.

| Mutation | Breaks | Caught by |
| --- | --- | --- |
| `no-retry` | the engine never retries a dropped cold download | replay, unit tests |
| `typeerror-unknown` | a `TypeError` at `model_fetch` is no longer a network failure | replay, unit tests |
| `retry-after-ready` | the retry also runs after the model loaded | unit tests |
| `code-bug-retried` | a `TypeError` worded like a code bug is retried | replay, unit tests |

### `ios-retry-device`: the retry on a physical iPhone

`scripts/proof/proofs/ios-retry-device.mjs` runs the `ios-download-retry` fix on the paired iPhone in Safari, about 30 seconds plus the build. The phone cannot reach a local server, so the proof runs `npm run build:ui` in `ctx.root` and `scripts/qa-iphone-retry.mjs` loads that build into the released `https://tooldrawer.app/voice` page. Model files, workers and reports still resolve against tooldrawer.app. A mutation is therefore rebuilt and is what runs on the phone.

- **The drop.** A few lines go in front of the inference worker's source. The first inference worker holds its model requests until the tap on Save WAV, then sends them to a port on the phone that refuses connections. WebKit rejects each one with its own `TypeError` ("Load failed" on iOS 27). Nothing in the engine is patched, and the error is not made up.
- **Checks.** One tap saves the WAV and no failure is shown. Reports carry `error model_fetch` with `err_code fetch_failed`. Exactly two inference workers start, and the second fetches every dropped weight part again with HTTP 200. `model_load` reports `fallback` and `ready` at attempt 2. The backend is `wasm` on every attempt. The WAV is 16-bit mono 24 kHz, fits the script's length, is audible, and the local CLI transcribes it at WER ≤ 0.2. Infrastructure checks: a physical iPhone, an unchanged production release, audit-marked reports, the built `tools.js` running in the page, and the dropped requests rejected by WebKit.

| Mutation | Breaks | Caught by |
| --- | --- | --- |
| `no-retry` | the engine never retries a dropped cold download, as released | one tap, no failure shown, one retry, attempt 2, every WAV check |
| `fetch-failed-not-retried` | `fetch_failed`, WebKit's "Load failed", is not worth a retry | the same |

### `production`: production serves the newest live tag

Read-only checks of https://tooldrawer.app after a release. It never deploys or writes, and its requests carry `X-ToolDrawer-Probe: smoke`.

1. `git fetch --tags origin`, then the newest `live-*` tag by tag date. `npm run release` adds that tag only after the deploy passed its checks, so the tag names the commit that should be live.
2. It checks out that commit in a scratch worktree, runs `npm run build:ui`, and runs the commit's own Worker in-process with [`scripts/proof/served-expected.mjs`](../scripts/proof/served-expected.mjs). The Worker gets the production `[vars]` and the switches the release turns on, and requests are routed the way Cloudflare does: `run_worker_first` paths go to the Worker, other files in `public/` are served as they are.
3. It checks the live site against that build:
   - `/health` and `/api/status` name the tag's commit, build (`app_build`) and version. `/api/status` lists the tag's pinned models, a `manifest_sha` equal to the SHA-256 of its `src/tools/model-files.json`, the tool counts, the reporting switches on, and the model mirror answering `?check=mirror`.
   - The tag's own `tests/mcp-smoke.mjs` passes against the site, and the tool list it prints is the tag's. It runs from the tag, not from `dev`. `dev` is usually ahead, and its smoke test checks the next release.
   - Every route `/health` lists, the versioned bundles, every chunk, every text file in `public/`, MCP `tools/list` and `resources/read` on `/mcp` and `/mcp/claude`, and every same-origin text path those link to is byte-identical. `tools/list` names and descriptions are also compared one by one.
   - For each commit since the previous live tag that changed `src/` or `public/`, a string literal it added, not in the previous tag's tree, is in the served bodies. Commits that change no served file, or add no served string (code-only changes), are listed in the evidence. The byte comparison still covers them.
   - `/health` names the same release at the end of the run, so a deploy in the middle fails the proof instead of mixing two builds.

The same commit gives the same bytes in any folder, as long as `node_modules` is a real folder in the checkout. With a link to a `node_modules` outside it, Bun orders modules differently and most chunk names change, so the proof copies `node_modules` into its scratch worktree.

`PROOF_SITE` points the proof at another URL. `PROOF_SITE=local` serves the live tag with `wrangler dev` on a free port from 9381 (or `PROOF_PORT`) in a heavy-job slot, which is a control: it should pass. Production cannot be broken on purpose, so each mutation serves a broken copy of the live tag locally:

| Mutation | Break | Caught by |
| --- | --- | --- |
| `status-field-dropped` | `/api/status` omits `manifest_sha` | the status checks and the body comparison |
| `tool-description-changed` | `find_tool`'s description reworded | `tools/list` comparison |
| `bundle-changed` | one extra statement in the panel bundle | `app_build` and the body comparison |
| `stale-release` | the tag's code reporting the previous tag as its release | `/health` and `/api/status` release |

A mutation whose break no longer matches the live tag fails with an error and is not counted as caught: update the mutation.

### `panel-outcome`: the run outcome reaches the host, content-free

Runs the real Playwright spec [`tests/qa/run-outcome.spec.mjs`](../tests/qa/run-outcome.spec.mjs) from `ctx.root` on its own `QA_PORT` (9351 to 9359, or `PROOF_QA_PORT`). A simulated host loads the MCP resource in an iframe and records every message the panel posts. After each case the spec attaches what the host received, reduced to outcome labels, fixed sentences, method names and counts, to the JSON report. The proof reads those attachments and checks them against its own copy of the contract in [run outcomes](mcp-tools.md#run-outcomes):

- A host that takes text and structured context gets `voice ok audio saved no` with a valid time band once the run ends. The text is exactly the fixed sentence for those labels, and a save through the host turns it to `saved yes`. The person's Send stays a separate share.
- Every outcome in every case has only the documented keys, label values from the fixed lists, and none of the script's words. Its structured content holds nothing beyond the outcome and an earlier share's keys.
- A structured-only host gets Background Remover's failed run with a fixed `err_code` and no text.
- A host without model context gets no `ui/update-model-context` or `ui/message` after a finished run. Global Privacy Control sends no outcome. A card turned to Card diagnostics off sends no outcome, while a card with it on (the control) does.

The "nothing sent" cases wait until the run has finished (the WAV can be saved) plus the 250 ms coalescing, so they prove nothing would have arrived.

| Mutation | Break |
| --- | --- |
| `outcome-not-sent` | the panel builds the outcome but never posts it |
| `wrong-status` | a finished run is reported as `failed` |
| `diagnostics-off-ignored` | Card diagnostics off, GPC and DNT no longer stop the outcome |
| `run-details-leak` | the outcome carries the run's own details beside its labels |
