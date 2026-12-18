# End-to-end proofs

`npm run proof` runs every end-to-end proof again from scratch and writes a dated report. A proof exercises a whole flow and asserts on its real output: a ledger status, a transcript, decoded audio, pixels in an exported PNG. A screenshot or a "done" message never counts.

```sh
npm run proof                        # every proof once
npm run proof -- --list              # proofs, what each needs, and its mutations
npm run proof -- --only field-regression,panel-outcome
npm run proof -- --mutate            # also break each feature and expect its proof to fail
npm run proof -- --mutate-only --only hill-climb
```

| Exit | Meaning |
| --- | --- |
| 0 | Every proof passed, and with `--mutate` every mutation made its proof fail |
| 1 | A proof failed, or a mutation went unnoticed |
| 2 | Bad arguments or a broken proof file |

A proof that cannot run, such as the phone proof with no phone attached, fails. It is never skipped as a pass.

## Proofs

| Proof | Needs | What it proves |
| --- | --- | --- |
| `iphone-six` | `iphone`, `production`, `network` | The six homepage tools run on the paired physical iPhone in Safari against production. It checks each saved WAV, PNG or TXT, and has one in-page mutation per tool. Setup: [device QA](device-qa.md#six-homepage-tools-on-a-physical-iphone) |
| `iphone-files` | `iphone`, `production`, `network` | Speech to Text, Background Remover, Audio Enhancer and Image Upscaler on the same phone, each given a synthetic chosen file instead of its sample. Each saved result is scored against the known answer: WER, alpha IoU with the subject mask, noise floor and correlation with the clean speech, exact 3× size and PSNR. Six in-page mutations, at least one per check family. Setup: [device QA](device-qa.md#chosen-files-on-a-physical-iphone) |

## Reports

Each run writes `dist/proof/<UTC stamp>/report.json` and `report.md`, plus each proof's own files under `dist/proof/<stamp>/<proof id>/`. A copy of the JSON goes to `~/.local/share/tooldrawer-loop/proofs/<stamp>.json` (or `$TOOLDRAWER_LOOP_HOME/proofs`), outside Git, so the history survives `dist/` being wiped. Reports hold labels, numbers and local paths only.

## Writing a proof

A proof is `scripts/proof/proofs/<id>.mjs` exporting `proof`, with the shape in [`scripts/proof/contract.mjs`](../scripts/proof/contract.mjs): an id, a title, what it needs (`slot`, `network`, `production`, `iphone`, `keychain`), its mutations and `run(ctx)`.

- `run(ctx)` returns `{ checks, evidence }`. Each check is `{ name, pass, expected, observed }`, with values taken from the real output. The proof passes only with at least one check and every check passing.
- `ctx.root` is the checkout to exercise. Run the feature's own scripts from `ctx.root` as subprocesses, never by importing them from the proof, so a mutation in a scratch worktree is what actually runs.
- A mutation breaks the feature, never the assertion. A `patch` mutation (`file`, `find`, `replace`, with `find` occurring exactly once) is applied in a scratch worktree at HEAD plus the working tree's changes. For a target outside the repo, such as production or a phone, the proof reads `ctx.mutation` and applies its own break to the page under test, for example a script that corrupts the tool's output before the check reads it.
- A mutation counts as caught only when the proof ran and a check failed. An error while applying the mutation does not count.
- Proofs that need `slot` take one of the three shared heavy-job slots before running.

## The proof page

`npm run proof:page` builds one self-contained page, `dist/proof/page.html`, from every stored report. It shows each proof's newest run, the expected and observed value behind each check, its recent history and whether each mutation was caught. `--manual <file.json>` adds checks a person did by hand, as `[{ "title", "date", "result": "pass" | "fail" | "waiting", "detail" }]`. The page holds what the reports hold: labels, numbers and local paths.

## Proofs

### `field-regression`: a planted field regression goes through triage

`scripts/proof/proofs/field-regression.mjs` plants a regression in synthetic telemetry and runs the real triage loop on it, from scratch, every run. It needs nothing outside the checkout and takes about 10 seconds.

- **Plant.** Two windows of web runs in the `{columns, results}` shape `telemetry:pull` writes, with a meta file. Two tools on three browsers, 60 runs each from 12 temporary groups. Transcribe on Firefox fails 30 of 60 times; every other cohort fails once. Labels, counts and timings only, at fixed dates.
- **Find, repro, brief, remember.** `node scripts/loop/triage.mjs --exports <dir> --out <dir> --release-repo <repo>` runs from `ctx.root` with `TOOLDRAWER_LOOP_HOME` set to a folder under the proof's output, so the real ledger is never touched. The real `analytics:report`, `scripts/loop/repro.mjs`, brief writer and ledger run. It builds the UI first when the checkout has none, because the repro mapper lists QA flows through Playwright. Checks: exit 1, the transcribe × Firefox finding is `regressed`, `high`, on `failed_rate` with a bound of at least 5 points, its brief names the cohort, carries the mapper's coverage line and the `npm run score -- compare` bar, the ledger says `brief_written`, and no healthy cohort regressed or was briefed (only the planted cohort and its parents, transcribe on the web and Firefox overall).
- **Remembered.** The same exports again: exit 0, no brief.
- **Fixed and verified.** `--mark <id> fixed --commit <sha>` with a commit from a scratch Git repo whose annotated `live-proof-1` tag is dated after the fix and before the next window. A healthy window then moves the finding to `verified_in_field` with that release.
- **Reopened.** A later window where the cohort fails again: exit 1, the ledger shows `brief_written` with `reopened`, and the new brief says the fix shipped in `live-proof-1` but the cohort still regressed.

| Mutation | Breaks | Caught by |
| --- | --- | --- |
| `no-reopen` | the runner never reopens a fixed finding | stage 4 |
| `severity-bound` | `HIGH_BOUND` in `scripts/analytics/findings.mjs` is 0.5, so the rise is not high | stage 1 |
| `screen-sign` | the regression screen skips rises instead of falls | stage 1 |
| `ledger-forgets-briefs` | the ledger drops `brief_written` entries, so a finding is briefed twice | stages 2 to 4 |
| `release-ignored` | the runner never finds the release tag that contains the fix | stages 3 and 4 |
