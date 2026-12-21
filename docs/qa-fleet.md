# Running ToolDrawer QA on several computers

One command sends the same set of application files, synthetic tests and starting seed to each selected computer. Each runs its own loopback-only Worker and isolated browser. The command exits unsuccessfully if any computer is blocked or any run fails. A passing local run cannot stand in for a remote one.

## Preview a run

Run `npm run qa:fleet -- audio local lab-mac --repeat 2 --dry-run` to print the targets, seeds and Playwright arguments without packaging files, opening a network connection or starting a test. The preview validates the plan only. Replace the example host with an approved alias before running a real job.

## Start with one computer

Use Node 24, npm, Bun, Wrangler and Google Chrome. Run `npm ci` in the controller checkout once. Run these from the project root.

```sh
npm run qa:fleet
npm run qa:fleet -- quick local --fresh
npm run qa:fleet -- audio local
npm run qa:fleet -- gpu local
```

The first command uses the checkout's installed packages and local QA weights if present. The second runs the same archive verification and installation steps as a new remote worker. It needs package registry access. Model tests may download large public weights, including about 326 MB for accelerated speech. Models run on the machine being tested.

## Connect a worker

Use a trusted macOS or Linux host with the same tools, a POSIX shell and tar. The controller uses existing SSH aliases with batch authentication and strict host verification. Check each connection through its approved channel first. A T3 link can help with setup and inspection. It does not grant SSH access. Network visibility alone does not grant command execution.

1. On the worker, make Node 24, npm, Bun and Wrangler available to a noninteractive shell. The runner also looks in the user's local Node and Bun bins, ~/.local/bin, /opt/homebrew/bin and /usr/local/bin. Install Chrome or a compatible Chromium build. Linux checks common paths under /usr/bin. Use `QA_CHROME_PATH` in the worker's own environment for a custom browser path.
2. Check the trusted host alias with a read-only command such as `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes qa-linux 'uname -sm'`. A refused connection, policy refusal or unknown key requires authorized setup on that machine. The runner changes no SSH settings and starts no persistent service.
3. Use the aliases for the machines you want to run. For example, the following command includes the controller and two workers.

```sh
npm run qa:fleet -- quick local qa-linux qa-mac
npm run qa:fleet -- sweep local qa-linux qa-mac --workers 3
npm run qa:fleet -- quick qa-linux --seed 825 --repeat 3
```

The final command runs seeds 825, 826 and 827 until a failure. Replay a failure using its recorded seed, the same inputs and the same suite. Seeds affect generated searches, tool order and history navigation. Use 1–8 workers per machine (default 2) and 1–50 rounds (default 1). Pass `--workers 1` on memory-constrained devices. Each round picks a free loopback port, so fleet runs do not clash with a local `npm run qa` on 8937 ([worker.mjs](../scripts/fleet/worker.mjs)). Use `--headed` only in an available graphical session. The SSH transport disables display forwarding.

End-to-end proofs run on the same hosts with `npm run proof -- --host <alias>`. See [proofs](proofs.md#run-on-another-computer).

## What is covered

| Suite | Evidence |
| --- | --- |
| quick | Search parity, typing mistakes, tool switching at four widths, history, preserved drafts and recovery after failed loads |
| audio | CPU speech to WAV to transcription, interruptions, blocked caches and failed workers |
| gpu | Hardware adapter required, WebGPU generation confirmed by the app, validated WAV and transcript keywords |
| hosts | Simulated Claude and ChatGPT panels, sample transcription, playback and recovery |
| stress | Quick cases and the full stress directory, including CPU inference |
| sweep | Stress, all standalone tool pages and the simulated host cases |

The GPU check reports what this browser can use. A headless Linux session can lack acceleration even if the computer has a GPU. Text to Speech keeps Linux on the CPU ([local runtime](local-runtime-plan.md#how-the-voice-picks-gpu-or-cpu-exists)), so the gpu suite cannot pass there. Screens at phone widths are emulated. For signed-in client evidence use [host acceptance](host-acceptance.md). For real phones use [device QA](device-qa.md).

## Read a run

The command prints its unique folder under `dist/fleet`. Open `summary.json` for the Git commit, dirty flag, source hash, test selection, seed, hardware, browser, test counts and failures. Check `hosts/<alias>/runner.log` for connection problems. Each remote machine keeps its own files in `~/.cache/tooldrawer-qa/<run-id>`. Local runs live in `hosts/local` under the run folder. Each worker keeps `dist/worker.log`, `dist/receipt.json` and the Playwright report in the round's `out` directory. Receipts summarize audio checks without forwarding samples.

The test package uses Git-listed files from src, public, the QA tests and fixtures, plus selected build scripts, runner files, configuration and package manifests. This includes edits to tracked files. Add new app or test files to Git before relying on them in distributed checks. The archive excludes Git history, local environment files, browser profiles, QA weights and prior results. Keep private data out of source and fixtures. Use trusted machines only. Run folders stay on disk for diagnosis and can be removed when no longer needed.

## Continuous QA and PostHog

Use the [QA dashboard](https://us.posthog.com/project/817129/dashboard/2526361) for test receipts. The [usage dashboard](https://us.posthog.com/project/817129/dashboard/2524164) has a separate local usage view. Unmarked usage is an estimate. Unknown historical runs are never assigned to people by matching their platform, time or duration.

| Target | Tests | What the result proves |
| --- | --- | --- |
| M5 macOS arm64 | Hourly installed CLI, local MCP, offline speech and transcript, PNG, diagnostic suppression, live hosted Cutout probe | Local outputs and a real server response. The probe requests a card without operating it. |
| M1 Linux arm64 | Hourly checks of the two installed versions and a hosted Redact probe. Daily local MCP and offline Chromium tests | Linux behavior with local assets, including PDF redaction and transcription. |
| M5 Chrome | Nightly full sweep on a loopback Worker, plus quick browser and package regressions daily or on revision changes | Real browser interactions and generated files. Panel tests simulate host messages, permissions, saves and downloads. |
| Local HTTP MCP | One named call and one open_tool call per catalog tool, plus find_tool | Discovery and routing on the tested revision. Browser tests check the resulting workflows separately. |
| Local stdio MCP | Speech, transcription, cleanup, cutout, OCR, redaction, pasted captions, image conversion and image information | SDK requests and output assertions. No live YouTube lookup. |
| Production audit | Selected website and simulated card journeys with the audit header | Compare every recorded UUID with the deployed collector's PostHog rows. A browser download attempt alone cannot attest to a file on disk. |
| Signed-in clients and physical phones | Separate [device QA](device-qa.md) and [host acceptance](host-acceptance.md) | Never infer client policy, actual sound, background playback or persistent storage from a desktop viewport. |

The 3090 machine is excluded. Current schedules use local machine services outside Git. A sleeping or logged-out Mac can miss a slot. The daily check compares expected slots to actual results. Do not count a manual retry as a second machine.

### Hourly audit attribution

The installed hourly jobs and receipt publishers live outside Git. Updating the checkout alone does not migrate them. Use [hourly-audit.mjs](../scripts/qa/hourly-audit.mjs) and its QA run dependencies from the same revision as the receipt publisher.

1. In the hourly smoke process call `const audit = hourlyAudit()` once, before launching any children. A null result disables the hosted probe and diagnostics. Never put the ID in a shared service environment.
2. For the enabled run, merge `audit.childEnv` into the CLI and stdio child environments only. Use `audit.headers` on the existing hosted MCP request with redirects disabled. The legacy diagnostics shim must pass its existing local-events POST through `hourlyProbe(url, init)` before sending it. Keep its opt-in gate and receipt checks. No extra request is needed.
3. Write `qa_run: audit?.qa_run` next to `checks` in the hourly JSON. The parent preserves this as `report.hourly.qa_run`. Use the matching [receipt publisher](../scripts/qa-matrix.mjs) for the seven-check manifest. For a different manifest retain its existing cases and pass the validated hourly ID to `eventsFor`. Only the run ID is shared. Each event keeps its own UUID.
4. Compare the next scheduled receipt and audit rows by run ID. Count the hosted call and one CLI and one stdio event per tested package version when diagnostics are enabled. Never match historical events by timestamp alone. Preserve the older receipt fallback for reports with no ID.

Run `node --test tests/hourly-audit.test.mjs` after building the UI to check the Worker path with a recording network.

### Interpret control coverage and historical usage

Count distinct registered labels from passing cases only. Keep the run ID, target and build alongside each count. A follow-up can demonstrate a missing control without making the original run green. Do not present a union across revisions as a complete run on one build. Skips, reporting suppression and error cases cannot substitute for a successful tool journey.

The shell cases cover the current homepage, `?atelier=1`, the classic tour and detached MCP resources. They include conditional paths such as a blocked clipboard, chat fallback and an oversized export. The take picker uses fixed detector scores and the memory warning uses a simulated Blob size. Verify model quality and actual large-file delivery separately.

For historical `tooldrawer_local_run` counts, use a half-open UTC interval and count marked rows separately. Treat a local release, a populated `audit_release`, or a true `debug` or `synthetic` flag as marked. The remainder is **unknown** without independent evidence. A scheduled QA window can overlap other activity. Never relabel individual events from timing, platform, version or duration. Keep diagnostics off in local test processes and publish only the opt-in synthetic receipts.

### Run the browser matrix locally

Use Chrome, the normal QA dependencies and the verified model cache described in [browser QA](browser-qa.md). In Bash or Zsh, use a new output directory so a receipt cannot be overwritten.

```sh
mkdir -p dist
out=$(mktemp -d "$PWD/dist/matrix.XXXXXX")
export QA_MODEL_CACHE=1 TD_QA_MATRIX=1 TD_QA_PLAN="$out/plan.json"
export E2E_PROD=0 E2E_TARGET=local TOOLDRAWER_DIAGNOSTICS=0 QA_PORT=49279
args=('e2e-.*\.spec\.mjs$' 'audio-controls\.spec\.mjs$' 'embedded\.spec\.mjs$' 'telemetry-basic\.spec\.mjs$'
  --grep '@e2e\b|@audio-controls\b|@host-output @transcribe|@first-result simulated .* opens Transcribe|@telemetry @transcribe\b')
node_modules/.bin/playwright test --config=tests/qa/playwright.config.mjs "${args[@]}" --list --reporter=json > "$TD_QA_PLAN"
npm run qa -- "${args[@]}" --workers=2
node scripts/qa-matrix.mjs browser "dist/qa-$QA_PORT/results.json" "$(git rev-parse HEAD)" "$out/events.json"
```

Retain the original test exit status and process the report even if some cases failed. Confirm the plan includes all tool and surface pairs. An absent plan or duplicate test ID is an error. Missing cases, absent capture on either surface and incomplete journeys block a full pass. Check the skipped and flaky rows separately. Test IDs come from Playwright. Use the matching plan to find the test title locally.

For the protocol suite use the complete stdout of `npm run check`. For stdio use the TAP output of the package tests. The reporter accepts `protocol` and `stdio` in place of `browser` with the corresponding log as input. The `followup` suite records targeted retries and additional cases. It includes only observed control labels. A follow-up may contain local fixes on top of the base revision. Always preserve the first result.

### Verify delivery

- Local test subprocesses run with diagnostics off. The private QA runner opts in separately for sending receipts. Only an explicit `--publish` with `TOOLDRAWER_DIAGNOSTICS=1` and the QA ingest configuration permits upload. `DO_NOT_TRACK=1` disables it. Keep ingest settings, logs, traces, inputs and receipts out of Git.
- QA events use `synthetic=true`, `release=local`, the run's QA run id (or a fresh random ID when none is known) and no person profiles. Check one `tooldrawer_qa_run` against the actual `tooldrawer_qa_check` statuses and `tooldrawer_qa_control` count per run. Allow for partial ingestion. HTTP success is insufficient. Look for missing whole runs using the schedule.
- The control inventory measures fixed labels emitted in passing cases. A registered label may refer to a conditional action, a different page, a shortcut or a retired control. It does not enumerate every visible button. The website and simulated panel columns can overlap. Review the remaining labels by area.
- Each fleet job gets one QA run id (`qa_run` in `qa-run.json` and every receipt). Each host runs as `<qa_run>-<host>` (`host_qa_run` in its receipt, `qa_run` per Playwright run), from the SSH alias with everything but letters and digits removed. `qa-matrix.mjs` reuses the id from the Playwright report (or `QA_RUN`) for its `tooldrawer_qa_*` receipts, so receipts and audit events share one `qa_run`. Other runners print or save theirs: `voice-probe.mjs` in its manifest, `qa-iphone.mjs` in its receipt, `mcp-smoke.mjs` in its last line.
- Live probes must send `X-ToolDrawer-Probe: audit` and `X-ToolDrawer-QA-Run` ([qaRunHeaders()](../scripts/loop/qa-run.mjs)). The local diagnostics collector suppresses these product rows. For a hosted MCP probe, verify the QA call ID matches one server audit event. For website and panel audits compare the event IDs from `E2E_IDS_FILE` or `E2E_AUDIT_LOG` against PostHog UUIDs with the expected `audit_release`, surface and `release=local`. Never run a bulk sweep against production.
