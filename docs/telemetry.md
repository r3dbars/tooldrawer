# ToolDrawer telemetry

What ToolDrawer reports, the rules for adding reports and how to switch each stream on or off. Read the Rules first. Event fields, dashboards and runbooks are in the [telemetry reference](telemetry-reference.md).

## Rules

* **Never send content.** That means text, audio, images, file contents, filenames, links, search words, names, transcripts, chat arguments or raw error strings. String values are fixed labels (`^[a-z0-9][a-z0-9_-]{0,39}$`) or enums from [vocab.js](../src/telemetry/vocab.js). Content is reported only as counts or bands. Never put user text in a thrown message, because the scrubber only catches known patterns.
* **Errors are codes plus a step.** Call `reportError(stage, err, data)`. It sends a fixed `err_name`, an `err_code` such as `http_403` and a stage from `ERROR_STAGES`. Messages stay in local Diagnostics even when the error has a fixed code. The collector removes `err_msg` from older clients before forwarding the event.
* **Basic is on by default; detailed is opt-in.** Basic reporting is on by default on the website and in cards that have a ticket. It turns off for GPC or DNT, the switch at `/privacy#usage` or **Card diagnostics** in the card. Basic fields live only in [basic.js](../src/telemetry/basic.js). Reporting sets no cookies, cards write nothing to web storage and IDs are random. Models run locally, and nothing requires an account.
* **`?td_debug=1` changes nothing that is sent.** It shows the local log and marks events `debug: true`. It never turns reporting on.
* **Adding a tool:** mark it `status: "live"` in [catalog.js](../src/worker/catalog.js), because the collector rejects tool IDs it does not know. Tools built on [studio.js](../src/tools/studio.js) get `begin`, `inputGiven` and `firstValue` automatically. Otherwise, call them from [metrics.js](../src/ui/metrics.js), along with `reportError`, `modelTimer` and `control(id, data)`. Put control IDs in `src/telemetry/controls/<area>.js`. A new field or event needs a schema entry in [event-schema.js](../src/worker/event-schema.js), and the collector rejects unknown keys. Add a field to `basic.js` only when it is safe to send by default, and update the privacy page in the same change.
* **Tests:** [telemetry-basic-default.test.mjs](../tests/telemetry-basic-default.test.mjs) already covers every live tool, including content canaries, GPC and DNT, and the off switch. [telemetry-privacy-canary.test.mjs](../tests/telemetry-privacy-canary.test.mjs) is the privacy canary: it sends canary content through every collector field, event type, MCP tool and argument key, header and query, and checks every outbound body (page to Worker, PostHog, Sentry, Analytics Engine, Worker log lines) at basic and detailed. It covers a new field automatically, and fails when a field has no class (see [Validation and limits](telemetry-reference.md#validation-and-limits)). [telemetry-privacy-page.test.mjs](../tests/telemetry-privacy-page.test.mjs) fails when `/privacy` or the lists below miss a basic field or event, or describe one that is not sent. Add `tests/telemetry-<tool>.test.mjs` modeled on [telemetry-transcribe.test.mjs](../tests/telemetry-transcribe.test.mjs): valid control IDs, and a source scan showing that calls never pass content. Run `npm run check`.

A local `batch` command or `run_batch` call counts as one run on the calling surface. Its optional report uses the fixed tool label `batch`. It marks partial failure as failure, with the first failure's fixed `err_code` and `stage`, and omits paths, step lists, transcripts and individual file reports. Offline runs and batch previews (`--dry-run` or `dryRun: true`) send nothing.

## Overview

There are three independent kinds of evidence. A client can read the catalog without opening a tool. It can open a panel without running anything. A run can produce a file that the person never saves.

| Question | Where to look | What the signal establishes |
| --- | --- | --- |
| When and how did an MCP client use ToolDrawer? | Cloudflare Analytics Engine, `tooldrawer_mcp` | Discovery request, initialization, search, routing, protocol result, resource read and server failures. Includes automation and probes. |
| Did a panel or website visit lead to a result? | PostHog, `td_*` | Basic diagnostics, on by default on the website and in signed cards, plus opted-in detailed activity. Follow one random visit and run ID. |
| Which failures recur after a release? | Sentry, ToolDrawer project | Grouped error categories by tool, surface, stage and release. Neither reporting level sends a stack or error message. Worker failures arrive tagged `runtime: worker` ([Server failures](telemetry-reference.md#server-failures)). |

## Enable independently

All three switches in [wrangler.toml](../wrangler.toml) default to `off` locally. The [production release](../scripts/release.mjs) enables them with explicit overrides. To disable a stream, change its release override and publish an approved release. The existing Worker handles all dispatch. There is no new customer account, remote model, recording upload, session replay or analytics SDK on the page.

* `MCP_METRICS=on` writes bounded operational data to the Cloudflare `MCP_USAGE` binding. This is independent of the browser reports.
* `MCP_POSTHOG=on` sends native PostHog protocol events through the same Worker. This requires the PostHog settings below and works independently of Cloudflare counts and client reports. A separate random secret `MCP_SESSION_KEY` of at least 32 characters enables signed, short-lived session grouping and card reporting tickets. A missing key leaves only request-level grouping and no card diagnostics.
* `APP_METRICS=on` enables `POST /api/events` and `POST /api/panel-events`. Set the project ingestion token as `POSTHOG_PROJECT_TOKEN`, and `POSTHOG_REGION` to `us` or `eu`. Set `SENTRY_DSN` to the ToolDrawer browser project DSN. The Worker also sends its own failures there when any of the three switches is on. Each destination can work alone. Use Worker secrets for the keys. OAuth grants administration access and stays out of the Worker.
* Local overrides belong in ignored `.dev.vars`. Use the same variable names. Keep live delivery off during ordinary QA. Production changes follow the repository release process and require approval.
* The unsigned collector rejects cross-origin reports unless `PANEL_ORIGINS` lists the exact HTTPS origin, comma-separated with no spaces. The two pinned Claude domains and ChatGPT's sandbox for a connector added by URL are derived from the exact MCP URLs. The published ChatGPT app sent its panel preflight from `https://tooldrawer-app.web-sandbox.oaiusercontent.com` during a signed-in test on 2026-12-14. Confirm delivery separately in each host. Only allow origins verified in actual panel requests. Only the signed collector accepts opaque origins. Avoid wildcard permissions.
* A visit uses a random ID. There is no reliable count of people or installations. A single random call ID, minted by the Worker for each `tools/call`, can link a server offer to the card run it led to when the host preserves tool metadata: basic card runs carry it on `run_started` and `run_finished`, and an opted-in panel also reports the host result. It carries no content or account identity.

To bootstrap or rotate the Worker secrets with a release, set `TOOLDRAWER_SECRETS_FILE` to a private JSON file outside the repo containing only `POSTHOG_PROJECT_TOKEN`, `SENTRY_DSN` and a production-only `MCP_SESSION_KEY` (32 random bytes in lowercase hex). Remove it after publishing. Omit the variable for normal releases to retain existing secrets.

The release tests use `X-ToolDrawer-Probe: smoke` to suppress MCP and discovery writes. Synthetic end-to-end probes use `X-ToolDrawer-Probe: audit`. These appear as `release=local` with `audit_release` set to the deployed commit in PostHog, as `audit-<commit>` in Cloudflare and in the Sentry `audit` environment. These labels are reporting hints, not authentication. Exclude them when measuring adoption.

**New QA traffic must carry the audit mark.** Use the probe header, `?td_probe=audit` or the QA connector above so every report lands with `audit_release` set. The hard-coded QA windows in [posthog-scope.mjs](../scripts/posthog-scope.mjs) cover only signed-in QA from before audit marks existed; do not add windows for new runs. Give each run [its own id](#qa-traffic-one-run-id-per-test-run) to tie its reports together.

For native hosts that cannot add headers, register a **separate QA connector** at `https://tooldrawer.app/mcp?td_probe=audit` (or `/mcp/claude?td_probe=audit` for the focused catalog). Keep the personal connector unchanged. Claude Code loads every connector on the signed-in account at start, so a session on such a computer also connects the personal one, unmarked. A script that starts Claude uses `NO_MCP` and `claudeEnv()` from [claude-env.mjs](../scripts/claude-env.mjs), which load neither. The Worker signs the audit flag into each tool result’s reporting ticket. A headerless report with that ticket stays in the audit cohort. This does not enable reporting, override privacy settings or identify earlier tests. If the host strips the query or ticket, verify which events arrived before counting the test.

A report sent as a page closes can lose the probe header. So the collector tells an audit page with an `X-ToolDrawer-Probe: audit` reply header, and the page then adds `probe: "audit"` to every later event, including the batch sent on `pagehide`. A website probe can also open any page with `?td_probe=audit` to mark the tab from its first report; `?td_probe=0` clears it. On the production site a browser driven by automation is always marked, from its first report. The mark lives in memory and, on the website, in `sessionStorage` for that tab only. The collector treats a batch with the mark like the header and removes the field before validation, so it never reaches PostHog. It can only move reports out of adoption counts.

### Keep internal testing separate

For a manual QA browser profile, open `https://tooldrawer.app/?td_debug=1` before testing. This persists across tabs when local storage works. Clear it with `?td_debug=0`. For individual tabs use `?td_probe=audit` from the first page. The production website also marks WebDriver visits as audit traffic from the first batch. This fallback can include outside automation. It cannot identify manual visitors. Cards need a marked connector.

Agent trials mark hosted ToolDrawer URLs and request audit mode for local runs unless reporting is explicitly disabled. Set `TOOLDRAWER_DIAGNOSTICS=audit` for QA on supported CLI and stdio builds. Set `TOOLDRAWER_QA_RUN` to the same fresh label as the browser test, or the CLI generates a random label per process. Older versions may ignore audit mode. Use a verified audit shim for those versions. Offline mode and Do Not Track still suppress reporting.

Run the coverage matrix on web, simulated cards and CLI first. To prove actual delivery for a deployed audio flow, use a fresh receipt outside Git and a free port. The following example uses synthetic speech.

```sh
export QA_RUN=$(node scripts/loop/qa-run.mjs)
export E2E_AUDIT_LOG=$(mktemp)
QA_PORT=19373 E2E_PROD=1 npx playwright test --config=tests/qa/e2e-prod.config.mjs tests/qa/e2e-audio.spec.mjs --grep '@voice (website|card):' --workers=1
node scripts/qa/verify-delivery.mjs "$E2E_AUDIT_LOG" "$QA_RUN"
```

Require both commands to pass. Allow ingestion time and repeat only the last command if events are pending. Events of one batch can arrive several minutes apart. It checks the last two days by exact event UUID, label, action, surface, tool, QA run and adoption exclusion. This verifies the production website and simulated card. Signed-in hosts need separate evidence.

To check every live tool, use [e2e-delivery.spec.mjs](../tests/qa/e2e-delivery.spec.mjs). On the website and in a simulated card it blocks the model download so a run fails, presses Retry, and saves the result. It makes no new speech, so a Text to Speech retry fails too, and its card has no successful run or save. `--cells` says which of run, failure, retry and save arrived for each tool in the receipt and fails when one is missing. After a run without `--grep`, add `--all` to fail for a live tool that is not in the receipt. `--release` requires the deployed commit, which `https://tooldrawer.app/health?td_probe=audit` names.

```sh
export QA_RUN=$(node scripts/loop/qa-run.mjs)
export E2E_AUDIT_LOG=$(mktemp)
QA_PORT=19373 E2E_PROD=1 npx playwright test --config=tests/qa/e2e-delivery.config.mjs --grep '@cutout (website|card):'
node scripts/qa/verify-delivery.mjs "$E2E_AUDIT_LOG" "$QA_RUN" --release <deployed commit> --cells
```

A retry is `linked` when the new run names the failed one in `retry_of`, which only detailed reports carry. The website check requires it. On a card, which stays on basic, it is `after_failure`: a later run in the same view. Production commit `2f90ad88` and earlier never link a Text to Speech retry, so that cell fails there.

Check an audit run by querying its random label with and without the shared adoption condition. Require the expected events in QA and zero in adoption. Missing delivery is inconclusive. Unmarked activity can still include internal traffic and must be described as unattributed.

### QA traffic: one run id per test run

Every synthetic run names itself with a **QA run id**, so an agent can say which run produced which events. The id is ten random lowercase letters or digits, optionally followed by `-` and a host label from a fleet job (`a1b2c3d4e5`, `a1b2c3d4e5-m5mini`), checked against `QA_RUN_RE` in [qa-run.js](../src/telemetry/qa-run.js). It is never a name, path or anything typed. A runner sets it once (`QA_RUN`, or a new id from [scripts/loop/qa-run.mjs](../scripts/loop/qa-run.mjs)) and writes it into its receipt.

* **How it travels.** Audit requests send `X-ToolDrawer-QA-Run: <id>` next to `X-ToolDrawer-Probe: audit`. A native QA connector adds `&td_qa_run=<id>` to its `?td_probe=audit` URL; a registered URL keeps one id for every session through it, so bound a lookup by time as well. The Worker signs the id into the panel ticket after `.audit` (`.audit.qa-<id>`), so headerless card reports keep it. A website probe opens a page with `?td_probe=audit&td_qa_run=<id>`, or learns the id from the collector's `X-ToolDrawer-QA-Run` reply header. The page keeps it with the probe mark (`sessionStorage` `td-qa-run`; `?td_probe=0` clears both) and adds `qa_run` to every event.
* **Where it lands.** PostHog: a `qa_run` property on `td_*` events, `$mcp_*` events, `td_server_error` and `tooldrawer_local_run`. Sentry: a `qa_run` tag. Analytics Engine: `blob11` on audit rows that name a run (empty otherwise). The collector removes any page mark before validation and adds the checked id itself; precedence is signed ticket, then request header, then page mark.
* **Never on real traffic.** The collector refuses a request with `X-ToolDrawer-QA-Run` unless it is probe traffic with a well-formed id (400), and refuses a marked event in a batch without an audit mark. The router ignores the header and `td_qa_run` without an audit probe. The id only ever rides with `release=local` and `audit_release`, so adoption queries already exclude it.
* **CLI runs.** `/api/local-events` keeps audit rows instead of dropping them, with `release=local`, `audit_release` and `qa_run`. Smoke rows are still dropped. From 0.9.0, use `TOOLDRAWER_DIAGNOSTICS=audit` and a fresh `TOOLDRAWER_QA_RUN`. Without a valid id, audit mode creates a random one per process. On 0.8.1, use `TOOLDRAWER_DIAGNOSTICS=1` with a verified id and check the outgoing audit headers. An invalid id on old builds can count as ordinary use. Lab mode writes locally only. Offline mode and Do Not Track suppress reports.
* **Audit traffic.** `npm run loop:audit-traffic` sends realistic synthetic sessions under one run id with a fixed budget, against a local Worker whose telemetry goes to a file. `loop:triage --cohort audit` builds findings from those rows only. See [agent loops](agent-loop.md#audit-traffic).
* **Select one run.** `node scripts/loop/qa-run.mjs --query <id>` prints HogQL for every event of that run (`qaRunQuery()`; `qaRunWhere()` gives the condition alone). In Analytics Engine use `WHERE blob11 = '<id>'`. Adoption filters still exclude these rows; the run id only joins them to their run. To turn one run into the host visibility matrix, use `npm run host:visibility -- --qa-run <id> --host <host> --surface <surface>` ([host visibility](host-visibility.md)).

### Reporting levels

There are two levels. **Basic** diagnostics are on by default. **Detailed** reports are opt-in. The contract for basic lives in [src/telemetry/basic.js](../src/telemetry/basic.js). The client sends only those events and fields with `basic: true`. The collector enforces the same list on its own.

| Where | Basic | Detailed |
| --- | --- | --- |
| Website (`/api/events`) | On by default. Off when the browser sends Global Privacy Control or Do Not Track, when the person turns it off at `/privacy#usage`, or when `localStorage` is unavailable. | Opt-in at `/privacy#usage`. Wins over basic when both apply. |
| Chat card with a reporting ticket (`/api/panel-events`) | On by default when the card receives a signed ticket, unless GPC or DNT is set. Turn it off with **Card diagnostics** at the top of the card. Decided once per card. A new card starts fresh. | Opt-in under **Device & privacy** in the card. Lasts for that card only. |
| Card without a ticket | Nothing. | Opt-in only. |

What is stored:

* Website basic keeps a random visit ID in `sessionStorage` (`td-metrics-v1`, scope `basic`) for up to 30 minutes. No cookies. Re-enabling reports after an opt-out increments a local counter (`td-basic-v1-generation`) so a suspended tab discards the old visit before storage events arrive. The counter is never sent. Basic and detailed visits never share an ID.
* While a website run is active, `sessionStorage["td-run-v1"]` holds at most four small notes, one per tool: tool, random run and visit IDs, last stage, model and backend labels, a heap band, hidden and closed flags, and the start time. It is never sent as is. `run_finished` removes the note, turning reporting off removes them all, and the next page load reads and removes them. See [Runs that stop without finishing](telemetry-reference.md#runs-that-stop-without-finishing).
* The website off switch is a plain flag: `localStorage["td-basic-v1"] = "off"`. It holds no ID. Turning basic off also removes the detailed keys, the return-day key and the session visit, and drops the unsent queue.
* Detailed web consent is `td-metrics-v1 = on` with a random `td-metrics-v1-epoch` per consent period. Opting in removes the off flag. Unchecking detailed falls back to basic, unless basic is off.
* A card keeps everything in memory. It never touches web storage. A previous website opt-in never enables a panel. A panel gets fresh IDs when diagnostics begin or the reporting level changes.

Basic events: `page_viewed`, `tool_opened`, `run_started`, `run_finished`, `run_hidden`, `run_closed`, `run_interrupted`, `voice_load`, `model_load`, `playback`, `export`, `error`, `issue`, `lifecycle`, `panel`, `ttfv`, `capability`, and `host` with action `connected`, `failed` or `launch_failed` only.

Basic fields:

| Group | Fields |
| --- | --- |
| Envelope | `event`, `action`, `tool`, `client`, `surface`, `edition`, `visit`, `id`, `view_id`, `seq`, `elapsed_ms`, `missing_events`, `basic`, `debug` |
| Device | `app_build`, `platform`, `device_class`, `browser`, `major`, `os_major`, `host_app`, `ram`, `cores`, `gpu`, `worker`, `isolated`, `touch`, `width` |
| Runs and timings | `run`, `stage`, `elapsed_band`, `problem`, `backend`, `gpu_vendor`, `execution`, `player`, `ms`, `load_ms`, `load_pct`, `first_ms`, `compute_ms`, `download_ms`, `init_ms`, `read_ms`, `import_ms`, `decode_ms`, `encode_ms`, `fetch_ms`, `verify_ms`, `session_ms`, `first_infer_ms`, `ttfb_ms`, `mount_ms` |
| Models and files | `model_id`, `cache`, `transfer`, `asset`, `bytes_mb`, `mb`, `attempt`, `fallback`, `warm`, `format`, `reused`, `compact`, `mirror_fallback`, `fallback_reason`, `model_rev`, `model_variant`, `runtime`, `load` |
| Playback and pressure | `generation_pct`, `audio_s`, `stalls`, `stall_ms`, `rate_pct`, `position_s`, `direction`, `jump_s`, `blocked_ms`, `long_tasks`, `heap_pct`, `hidden` |
| Errors and panels | `err_name`, `err_code`, `err_site`, `status`, `online`, `mode`, `handshake_ms`, `on` |
| First value | `ttfv_ms`, `ttfv_stage`, `input_kind`, `gaps`, `gap_ms`, `gap_max_ms` |
| Device capabilities | `wasm_simd`, `wasm_threads`, `sab`, `persisted`, `rec_audio`, `gpu_adapter`, `gpu_probe`, `gpu_fallback`, `gpu_f16`, `gpu_subgroups`, `cpu_reason` (see [`td_capability`](telemetry-reference.md#td_capability)) |
| Call link | `call_id`, on a card's `run_started` and `run_finished` only, and `call_link`, why a card's run has or lacks that ID, on its `run_started` only (`BASIC_LINK`; see [Basic call link](telemetry-reference.md#basic-call-link)) |
| Entry channel | `ref_cat`, `via`, on the first website `page_viewed` of a visit only (`BASIC_ENTRY`; see [Entry channel](#entry-channel)) |

Never basic: `td_control`, `td_interaction`, `td_audio_control`, search and intent actions, `td_feedback`, `td_quality`, `td_artifact`, other `td_host` actions (so `result`, `linked`, `stale`, `busy` and `unchanged` stay detailed) and experiment assignment. Detailed-only fields include `voice_id`, `chars`, `chars_added`, `chars_removed`, `index`, `count`, `drag`, `drag_ms`, `requested`, `model`, `intent`, `matches`, `words`, `return_band`, `workflow`, `retry_of`, `webview` and `saveData`.

The client also drops any string field that is not a short fixed label (`^[a-z0-9][a-z0-9_-]{0,39}$`), at both levels. Detailed reports keep the same rule for whatever a caller passes: a lowercase field name, and a number, a flag, a fixed label or an error constructor name. An event, action or tool name that is not a label (or a known control ID) is not sent at all. A stray sentence, filename or link never leaves the page. A value that happens to be one lowercase word can still reach the collector, which refuses it because every field is checked against its own list or bound. The collector deletes every non-basic key from a `basic: true` event and counts it as `basic_stripped`. It rejects a basic event of a non-basic type. A ticketless basic event from a panel surface is refused. A basic `call_id` survives only as a UUID v4 on a panel `run_started` or `run_finished`; on any other basic event, on the website or in any other form it is stripped and counted the same way. `call_link` survives only on a panel `run_started`, at either level, and only as one of its fixed labels. `ref_cat` and `via` survive only on a website `page_viewed`: a basic event elsewhere loses them, and a detailed event elsewhere is refused.

### Entry channel

How a website visit arrived, as two fixed labels on the visit's first `page_viewed` (a visit ID minted by that page, not one resumed from tab storage). Computed in [entry.js](../src/telemetry/entry.js); vocabularies in [vocab.js](../src/telemetry/vocab.js). Cards never send them.

| Field | Values | Source |
| --- | --- | --- |
| `ref_cat` | `direct`, `internal`, `search`, `ai_chat`, `github`, `npm`, `mcp_dir`, `social`, `other` (`REF_CATS`) | The browser reads `document.referrer`, takes its host name and maps it to a category by a short list of search engines, chat assistants, MCP directories, package registries, code hosts and large social sites. No referrer is `direct`; this site is `internal`; anything unlisted or unparsable is `other`. The host name, path and query never leave the page. |
| `via` | `VIA_LABELS`: `glama`, `mcp_registry`, `awesome_remote`, `awesome_mcp`, `docker`, `cline`, `mcpservers`, `mcp_so`, `pulsemcp`, `lobehub`, `mcp_market`, `cursor_dir`, `mcp_directory`, `npm`, `github`, `producthunt`, `hn`, `reddit`, `newsletter`, `demo` | `?via=<label>` on our own listing links, trimmed and lowercased, kept only when it is in the list. Any other value is dropped. |

* The page removes every `via` parameter from the address bar with `history.replaceState` before reporting starts, whatever its value and whether or not reporting is on, so a copied or shared link does not carry it. Canonical and `og:url` addresses are built from the origin and path only and never include a query (`tests/telemetry-entry.test.mjs`).
* They follow basic exactly: nothing is sent with GPC, DNT or the off switch. Detailed visits carry the same two labels.
* The collector's own client still sends reports with `referrerPolicy: "no-referrer"`. The referrer is read locally only.
* Referrers are often cut to the origin, and some apps and browsers send none, so `direct` overcounts. `via` is the reliable signal for our own listings. A listing that strips query strings shows up under its `ref_cat` instead.
* To add a listing label, append it to `VIA_LABELS` and release before the listing uses it; the collector refuses unknown values.

## Run an agent review

1. Run `npm run analytics:report -- --demo` for a synthetic example of an agent finding a tool and the host confirming an export.
2. Pull both windows with `npm run telemetry:pull -- agent-current` and `npm run telemetry:pull -- agent-baseline` (see [Pull telemetry without a copy step](#pull-telemetry-without-a-copy-step)). They run the same queries that `node scripts/agent-report.mjs --query` and `--query --baseline` print, read-only, against ToolDrawer project 817129. They select adjacent windows of seven complete days, excluding today and test traffic (local builds, audit probes, debug browsers and the historical QA windows). For release comparisons, also constrain the release and align the periods and traffic mix.
3. Without a key, print the two queries instead, run them through the PostHog connector and save the complete responses in ignored files. The reader accepts event arrays, flat rows, column and result arrays, or the connector's pipe-separated results with the generated header. Check the source row count for silent limits. An explicit next page, incomplete row or more than 200,000 events per window stops the report. Narrow both periods if necessary.
4. Run `npm run --silent analytics:report -- dist/telemetry/agent-current.json dist/telemetry/agent-baseline.json`. The baseline is optional. Add `--sentry dist/telemetry/sentry-issues.json` and `--mcp-edge dist/telemetry/cf-mcp.json` to fold the edge findings in, and `--diagnostics` (last) for the diagnostics aggregate; the report then names causes (see [Fault signatures](#fault-signatures)). Keep the temporary exports private and remove them after review. The local scorer needs no token and outputs counts, bounded categories and suggested investigations.
5. For an agent loop, add `--findings-out dist/findings.json` to write the structured findings and `--fail-on high|medium|low` to exit 1 when any finding at or above that severity regressed. Bad input exits 2 with the reason. The finding shape and severity rule are in [agent loops](agent-loop.md#findings). Findings hold fixed labels and numbers only.
6. Read `coverage`, the excluded counts and `handoffs.by_client_tool` before `next`. If an offer has no observed start, check opt-in, host origins, release and metadata delivery. For a continued search, inspect which suggestion was opened next. Stateless calls stay unlinked. For a rise in failures or missing endings, recreate the issue with synthetic data on the affected surface and add a regression test. Compare like-for-like runs after an approved release.

The regression screen compares tool and surface groups with at least 30 observations and five distinct temporary groups in each window. It uses a multiple-comparison correction, routes concentrated increases to a watch list and includes starts without endings.

`regression.cohorts` repeats the screen for web and panel runs sliced by cohort: one dimension across all tools (such as `host_app` or `backend`), the tool with one dimension (tool × `host_app`, `client`, `platform`, `device_class`, `browser`, `gpu_vendor`, `backend`, `model`, `model_rev`, `model_variant` or `runtime`) and three device pairs (`platform` × `os_major`, `device_class` × `browser`, `backend` × `gpu_vendor`). The same minimums apply, the correction is split across the cohort tests, a cohort that holds every run of its parent is skipped as a repeat, and cohorts with identical counts in both windows (such as `claude_ios`, `ios` and `iphone`) are folded into one entry that lists the others under `aliases`. Each list keeps the 25 entries with the highest lower bound. Keys match `COHORT_KEYS` in [contracts.mjs](../scripts/loop/contracts.mjs). Every dimension except `model` is in basic diagnostics; `model` comes from detailed reports only. MCP calls carry no device labels, so they are compared by tool only. A run that ends before a model loads has no `backend`, `gpu_vendor` or `model`. A run names only its model load (`load`), so the export joins `model_rev`, `model_variant` and `runtime` from that load's `td_model_load` events (`loadJoin()` in `scripts/analytics/export.mjs`); a run with no load has none of them. Check missing delivery and runs crossing the window boundary first. Repeated requests, model routing and opt-in selection can bias these comparisons. The results direct investigation and do not establish causality.

The weekly export no longer selects `td_error`, `td_model_load`, `td_panel` or `td_control`. Control volume would fill the 200,000-row bound, and the run readers skip them if an older export contains them. Errors, model loads and panel handshakes have their own aggregate instead:

1. Pull both windows with `npm run telemetry:pull -- diagnostics-current` and `-- diagnostics-baseline`. `npm run --silent analytics:diagnostics -- --query`, with `--baseline` for the second, prints the same queries. They use the same two windows and exclusions as the row export (`exportScope()` in `scripts/analytics/export.mjs`) and group `td_error`, `td_model_load`, `td_panel` and `td_run_started` (the denominator for errors per run), plus `td_run_hidden`, `td_run_closed`, `td_run_interrupted`, `td_capability`, `tooldrawer_local_run` and `td_delivery_failures` for the [fault signatures](#fault-signatures), by event, action, tool, stage, `err_code`, `err_name`, `model_id`, backend, fallback, compact, `host_app`, browser, platform, `device_class`, `app_build`, release, `fallback_reason`, `cpu_reason`, `gpu_vendor`, surface, client, `model_rev`, `model_variant`, `runtime`, `os_major` and `major` (browser major version). Errors and the early stages of a load take `model_rev`, `model_variant` and `runtime` from their load, joined by `load` ID. A version of 0 means the user agent named none (a chat app's webview on iPhone reports browser `other`, version 0) and reads as unknown. A local run's action is `ok` or `failed`, its client the agent and its platform from `os`. A delivery summary's action is the destination that failed (`sentry`, `posthog` or `both`) and its `err_code` the first failure class it counted (`http_5xx`, `timeout`, `fetch_failed`, `http_4xx`, `redirect_blocked`). Every grouped field is a basic-tier label except release, which the collector adds. The query returns counts and distinct visits only; any label that is not a short fixed label becomes `other`, and the reader maps values outside the vocabulary to `other`. `td_control` and `err_msg` are never selected. At most 50,000 groups per window.
2. Run `npm run --silent analytics:diagnostics -- dist/telemetry/diagnostics-current.json dist/telemetry/diagnostics-baseline.json`, or add `--diagnostics current.json [baseline.json]` as the last arguments of `analytics:report` to put the result under `diagnostics` and its top three rises in `next`. `--demo` prints a synthetic example.
3. The reader computes seven rates for all traffic and for each value of one dimension: errors per run started, model load failures per load started (also by error stage, from `model_*` errors), GPU to CPU fallbacks per WebGPU load started, compact model files that fell back to the original per ready load that tried one (`compact` on `ready`), handshake failures or timeouts per handshake started, and runs hidden or closed before completion per run started. Load rates slice by `model_rev`, `model_variant` and `runtime` too, so a failure confined to one pinned file, weight variant or library names it. `os_major` is sliced with its platform and `major` with its browser (a cohort such as `platform ios, os_major 18`), since a version means nothing alone. Errors marked `fallback` are recoveries in progress and are left out of error and failure rates. A cohort is compared when both windows have at least 30 in the denominator and the moving side at least three events. The bound is the regression screen's Newcombe interval (a normal bound on two rates for errors per run, which can exceed one), Bonferroni-corrected across every comparison in both directions. A rise seen in fewer than three visits goes to `watch`. A cohort with exactly the same counts as a broader one is folded into it (`same_as_broader`). Visits do not add across groups, so `visits_at_most` is an upper bound.
4. The summary's `causes` names the fault behind a rise (see [Fault signatures](#fault-signatures)). `diagnosticFindings(summary, {from, to})` turns flagged rises and named causes into shared finding records ([agent loops](agent-loop.md)); a cause's finding has metric `fault.<label>`, a `fault` key and the stage in its cohort.

### Check the order of a run offline

For a complete, private window of up to 200,000 events, run `node scripts/analytics/ordered-funnel.mjs --input events.json`. Supply a JSON array with each event's `uuid`, UTC `timestamp`, `event`, `distinct_id` and original `properties`, including release and test markers. The visit ID may also be in `properties.distinct_id`. Keep the input outside Git. The reader makes no network requests and prints counts and rates for unattributed traffic. The weekly aggregate lacks the individual events needed for this check.

The reader excludes test traffic before joining a run by release, surface, tool, visit, view and run ID. It uses the page sequence because batches can arrive out of order. `firstValue` includes words and audio. Only `first_preview` counts toward `firstPreview`. Completions break down into `ready` and intermediate `stepComplete`. A save request counts separately. An export needs a later `browser_started` or `host_confirmed` on that completed run. Neither signal proves a file reached disk.

The hosted counts credit an offer only when the panel start names the same call, release and tool. Local success rates use reported invocations. Week shares use banded detailed page reports or banded local invocations, with a gap of one to seven UTC days. They do not measure how many people returned.

### Pull telemetry without a copy step

`npm run telemetry:pull -- <dataset>` runs a dataset's read-only query and writes `dist/telemetry/<dataset>.json` in the shape its reader accepts (`{columns, results}`), plus `<dataset>.meta.json` with `fetched_at`, `query_sha256` (of the query `--query` prints), `window`, `rows`, `pages`, `newest` and `complete`. `npm run telemetry:pull -- --list` names the datasets and their readers.

| Dataset | Query | Reader |
| --- | --- | --- |
| `agent-current`, `agent-baseline` | `exportQuery()` in `scripts/analytics/export.mjs` | `npm run analytics:report` |
| `diagnostics-current`, `diagnostics-baseline` | `diagnosticsQuery()` in `scripts/analytics/diagnostics-summary.mjs` | `npm run analytics:diagnostics`, or `analytics:report` with `--diagnostics` |
| `funnel` | `funnelQuery()`, `--days 7` | `npm run report:funnel` |
| `channels` | `channelsQuery()`, last 7 and prior 7 complete days | `npm run report:channels` |
| `sessions` | `sessionsQuery()`, `--since 24h` | `npm run analytics:sessions` |
| `sentry-issues` | Production error events per Sentry issue for the last `--since` (default `24h`) by level, release and fixed tags, and per issue for the seven days before. Never titles, messages, culprits or stack frames. Events with a `qa_run` tag are left out | `npm run analytics:sentry` |
| `cf-mcp` | `mcpEdgeQuery()` in `scripts/analytics/mcp-edge.mjs` against Analytics Engine: MCP requests and handler time by method, mode, tool, outcome and client family, and Worker failures by route and error code, for the last `--since` and the seven days before. Audit probes, local builds and discovery documents are left out | `npm run analytics:mcp-edge` |
| `cf-worker-timing` | `WORKER_GRAPHQL` and `upstreamTimingQuery()` in `scripts/analytics/worker-timing.mjs`: the Worker script's CPU, wall and request-duration p50, p95 and p99 and request count from Cloudflare's GraphQL Workers analytics (`workersInvocationsAdaptive`), and the Worker's [upstream waits](telemetry-reference.md#upstream-waits) by route and upstream from Analytics Engine, for the last `--since` and the seven days before. Set `CLOUDFLARE_WORKER` for another script (default `tooldrawer`) | `npm run analytics:worker-timing` |
| `agents` | `agentsQuery()` in `scripts/analytics/agents.mjs`, `--days 28` | `npm run report:agents` ([Agent use in the wild](telemetry-reference.md#agent-use-in-the-wild)) |
| `agents-cf` | `agentsCfQuery()` against Analytics Engine, `--days 28` | `npm run report:agents` (cross-check) |
| `audit-run` | `auditRunQuery()` in `scripts/loop/audit-cohort.mjs`: one audit run by `--qa-run <id>`, `--days 2` (at most 30) | `npm run loop:triage -- --cohort audit` ([agent loops](agent-loop.md#a-production-run)) |

- **Credentials.** Each source reads an environment variable first. On macOS, when it is unset, the script reads a Keychain item (account `$USER`) inline:

  | Source | Variable | Keychain item | Token scope |
  | --- | --- | --- | --- |
  | PostHog | `POSTHOG_PERSONAL_API_KEY` | `posthog-personal-api-key` | Query read |
  | Sentry | `SENTRY_AUTH_TOKEN` | `sentry-auth-token` | `org:read`, `project:read`, `event:read` |
  | Cloudflare | `CLOUDFLARE_API_TOKEN` | `cloudflare-api-token` | Account Analytics Read (covers the Analytics Engine SQL API and the GraphQL Workers analytics) |

  Add one with `security add-generic-password -a "$USER" -s <item> -w` (it prompts for the value). Sentry finds the organization and project from the token: the only one, or the project whose slug names ToolDrawer. Set `SENTRY_ORG` or `SENTRY_PROJECT` (slug or numeric id) when the token sees several. `SENTRY_ENVIRONMENT` defaults to `production`. Cloudflare finds the account from the token; set `CLOUDFLARE_ACCOUNT_ID` when it sees several. A key only travels in the Authorization header and is never printed or written. A missing credential, or one the service refuses (401 or 403), exits 2 and changes no file.
- **Paging.** The Query API caps rows per response, so the agent exports page by `(timestamp, uuid)` with a keyset cursor (`--page-size`, default 10,000). A count of the window runs first. The pull refuses a window over 200,000 rows, a duplicate row across pages, a page that says it has more, and any total that differs from the count.
- **Failing loudly.** Any HTTP error, a cut-off response, zero rows (unless `--allow-empty`; `sentry-issues`, `cf-mcp`, `agents-cf` and `cf-worker-timing` may be empty) or, in `agent-current`, `agent-baseline`, `sessions`, `agents` and `audit-run`, a newest row older than `--max-age` (default `36h`, measured from the window end, so the baseline allows its seven-day offset) exits 1. The other datasets are totals without a time, so pull `agent-current` first to see that events still arrive. The failed pull writes the meta file with `complete: false` and a `reason`, and deletes the older data file so no reader picks up a stale window.
- **Audit runs.** `audit-run` selects only rows with `release = 'local'`, a non-empty `audit_release` and the given `qa_run`, inside a fixed window that ends when the pull starts. It writes `dist/telemetry/audit-run-<id>.json` in the audit cohort's export shape (`{cohort: "audit", qa_runs, source: "posthog", stats, results}`), not `{columns, results}`, and its meta file adds `qa_run` and `stats`. It refuses the whole response if any row is not an audit row of that run. `--max-age` defaults to the window, because a run is as old as it is. A made-up id pulls zero rows: exit 1, or an empty, complete file with `--allow-empty`.
- **Privacy.** The files hold exactly what the printed queries return and stay in ignored `dist/`. Delete them after review. Report row counts, pages and timings, never event contents.

### Sentry and MCP edge findings

The two edge datasets have readers that turn them into [shared findings](agent-loop.md#findings). Both read the export and its meta record, refuse a pull that did not complete, and print counts and findings, never rows. Both take `--findings-out <file>`, `--fail-on high|medium|low` and `--json`. `npm run analytics:mcp-edge -- --query [--since 24h] [--baseline]` prints the SQL.

- **Sentry** (`npm run analytics:sentry -- dist/telemetry/sentry-issues.json`). One finding per issue with at least three events in the current window. The id is `sentry-issue-<issue id>`, so the ledger follows the issue. The cohort holds each tag (`SENTRY_TAGS` in `scripts/analytics/sentry-issues.mjs`: `tool`, `surface`, `stage`, `err_code`, `err_name`, `status`, `host_app`, `backend`, `destination`, `model_id` as `model`, `browser`, `major`, `platform`, `os_major`, `device_class`, `client`, `app_build`, and the Worker's `runtime` and `route`) and the release that covers at least 90% of the issue's current events. `err_name` is lower-cased into a label (`typeerror`); a version of 0 names no cohort. `current` and `baseline` are events per day. `regressed` means the lower 99% Poisson bound of the rise is above zero and the rate at least 1.5 times the baseline; metric `sentry.new_issue_events_per_day` when the baseline had none, else `sentry.issue_events_per_day`. Severity is `high` at a bound of 25 a day (5 for a new issue), `medium` at 5 a day or for any new issue, otherwise `low`. Warnings are at most `medium`. A new issue too small to prove a rise is `new` and `low`. When the baseline window has no events at all, every finding is `new`.
- **MCP edge** (`npm run analytics:mcp-edge -- dist/telemetry/cf-mcp.json`). Three rates per method, per method and tool, and per method and client family, with cohort `surface: mcp` plus `tool` or `client`: `mcp.<method>.error_rate` (`exception`, `-32603` and other `-320xx` server codes), `rejected_rate` (`-32700`, `-32600`, `-32601`, `-32602`) and `tool_error_rate` (results flagged `isError`). They use the report's rate rule: 30 requests in each window, three problems and a 99% Newcombe bound above zero. `mcp.<method>.handler_ms_mean` is `regressed` when the weighted mean Worker handler time rose by 50 ms and 25% (`medium` at 50%). Worker failures become `edge.<route>.server_errors_per_day` with cohort `runtime: worker` and `err_code`, judged like Sentry issues. Counts are weighted for sampling, so they are estimates. Many cohorts are compared at once, so treat a lone `low` finding as a lead, not proof.

- **Worker timing** (`npm run analytics:worker-timing -- dist/telemetry/cf-worker-timing.json`). Prints p50, p95 and p99 for CPU, wall and request time and each upstream, with the baseline p95. A p95 that rose past a floor and by 25%, with 30 samples in each window, is `regressed`: `worker.cpu_ms_p95` (floor 5 ms), `worker.wall_ms_p95` and `worker.request_ms_p95` (50 ms), `upstream.<route>.<upstream>.ms_p95` (200 ms) and, for summed waits, `upstream.<route>.<upstream>.ms_mean` (50 ms). `medium` at 50% or more, else `low`; a percentile has no interval, so never `high`. Cohort `runtime: worker`. `-- --query` prints the GraphQL and SQL. `npm run loop:triage` does not pull it yet.

Each finding's `repro` gives the tool's page and, for an MCP client, its host (`claude`, `chatgpt`, `grok`, `cursor`, `codex`, `t3`). `npm run loop:triage` pulls and reads both when their credentials exist.

### Fault signatures

A rise is only useful once it names its cause. [fault-signatures.mjs](../scripts/analytics/fault-signatures.mjs) maps each fault to a fixed label, a stage and the pattern each source shows. `analytics:report` (with `--diagnostics`, `--sentry` and `--mcp-edge`) and `analytics:diagnostics` print `causes`: one record per fault with `fault`, `stage`, `cohort`, `sources`, `evidence` (finding IDs and metrics) and, when known, the top `err_code`. Labels only, never free text.

- **PostHog** (diagnostics aggregate). Each signature is a share: its rows over a denominator (model loads started, WebGPU loads, ready loads that tried a compact file, runs started, handshakes, backend choices, local runs). It is tested like a flag (30 in each window's denominator, three events, three visits, the Newcombe bound) with the Bonferroni correction taken over every flag and two tests per signature, so a cause is held to a stricter level than a flag. The delivery summary has no denominator: it is a count per window judged like a Sentry issue (99% Poisson bound above zero and at least 1.5 times the baseline), and its events all come from the Worker, so visits are not checked. No cause is named without a baseline window.
- **Cohort.** A dimension (tool, model, backend, `gpu_vendor`, `host_app`, client, surface, browser, platform, `device_class`, `app_build`, release, `model_rev`, `model_variant`, `runtime`, `os_major`, `major`) is named when one value holds 90% of the fault's events and less than 90% of its denominator, and the denominator carries that dimension for at least half its events. An empty cohort means all traffic.
- **Sentry and edge.** A Sentry or MCP edge finding (regressed or new) names a fault when exactly one signature matches its metric and cohort tags. When PostHog or the edge names the same fault, Sentry adds evidence only; the cohort comes from the source with denominators. An MCP edge cause also names the `method` from its metric: the spec method clients called (`prompts_list`), or `unsupported` for any other method string.
- **Stages.** An error stage, a run stage for `tab_killed`, `server` for a Worker route and `delivery` for telemetry delivery.

| Fault | Stage | Signal |
| --- | --- | --- |
| `mirror_http_4xx`, `mirror_http_5xx`, `mirror_timeout` | `model_fetch` | `td_model_load` `ready` with `fallback_reason` `mirror_http_4xx`, `mirror_http_5xx` or `mirror_timeout`, per load |
| `mirror_bad_bytes` | `model_verify` | `ready` with `fallback_reason` `hash_mismatch`, `size_mismatch` or `truncated`, per load |
| `model_download_failed` | `model_fetch` | `td_error` `model_fetch` with a network or HTTP code, per load; Sentry stage and code |
| `compact_file_rejected` | `model_verify` | `td_model_load` `ready` with `compact` `decode`, `size` or `hash`, per ready load that tried a compact file |
| `download_integrity_failed` | `model_verify` | `td_error` `model_verify` `hash_mismatch` or `size_mismatch`, per load; Sentry |
| `webgpu_unavailable` | `model_session` | `td_capability` `backend` with `cpu_reason` `no_webgpu` or `no_adapter`, per backend choice |
| `webgpu_device_lost` | `model_session` or `model_infer` | The most frequent stage of `td_error` with `webgpu_device_lost` per WebGPU load, including recovered errors. Sentry uses the recorded stage when available. |
| `gpu_out_of_memory` | `model_session` | `fallback` with `gpu_oom`, per WebGPU load; Sentry `out_of_memory` or `webgpu_oom` on `webgpu` |
| `tab_killed` | the run stage (`load`, `infer`, ...) | `td_run_interrupted` `reload`, per run started |
| `wasm_compile_blocked` | `model_session` | `td_error` `model_session` `wasm_compile`, per load; Sentry |
| `session_out_of_memory` | `model_session` | `td_error` `model_session` `out_of_memory` or `wasm_memory` (not a GPU fallback), per load; Sentry off `webgpu` |
| `storage_quota` | `model_cache` | `td_error` `model_cache` `quota_exceeded`, recovered errors included, per load; Sentry |
| `model_cache_write_failed` | `model_cache` | `td_error` `model_cache` `cache_unavailable`, `idb_failed`, `opfs_unavailable` or `storage_blocked`, recovered included; Sentry |
| `model_worker_crash` | `worker` | `td_error` `worker` `worker_crashed`, per load; Sentry |
| `codec_unsupported` | `input_decode` | `td_error` `input_decode` `decode_failed` or `unsupported_format`, per run; Sentry |
| `panel_handshake_failed` | `panel` | `td_panel` `handshake_failed` or `handshake_timeout`, per handshake |
| `host_no_model_context` | `host` | `td_error` `host` `host_unsupported`, per run; Sentry |
| `worker_exception` | `server` | Sentry `runtime: worker` with a non-HTTP code outside the MCP route; `edge.<route>.server_errors_per_day` likewise |
| `worker_5xx` | `server` | The same with `http_5xx` codes |
| `posthog_down` | `delivery` | Sentry warning tagged `destination: posthog` |
| `sentry_down` | `delivery` | `td_delivery_failures` with `sentry_*` counts, per window |
| `cli_network_down` | `model_fetch` | `tooldrawer_local_run` failed with a network code, per local run |
| `cli_cache_unusable` | `model_cache` | `tooldrawer_local_run` failed with `cache_unavailable`, `permission_denied` or `quota_exceeded` |
| `mcp_invalid_params` | `mcp` | `mcp.<method>.rejected_rate` for a method the server answers, or a malformed request (`other`, `parse_error`) |
| `mcp_method_not_found` | `mcp` | `mcp.<method>.rejected_rate` for a method the server does not answer: a spec method such as `prompts_list`, or `unsupported` |
| `mcp_server_error` | `mcp` | `mcp.<method>.error_rate` or a Sentry Worker exception tagged `route: mcp`. Both sources count toward one cause. |

To add a fault, add a row to `SIGNATURES`, a fault to [the suite catalog](../scripts/faults/catalog.mjs) that injects it, and a line here. A new pattern that a reader cannot see yet (a label the aggregate does not group by, a tag the Sentry pull does not fetch) is a telemetry gap: close it first.

### Fault suite

`npm run faults` proves that every fault above is traced. Offline, about five seconds, no credentials. For each fault it:

1. Injects the fault through the code that emits its telemetry: browser visits run the real `metrics.js`, model engine, panel watcher, host error reporter, verified delivery and model cache in a worker thread with a faked browser, network and model Worker ([page.mjs](../scripts/faults/page.mjs)); Worker faults run the real Worker with failing bindings or a failing PostHog or Sentry; local runs run the real package with a dead network or a cache folder that is a file ([cli.mjs](../scripts/faults/cli.mjs)). Every request then goes through the real collector, which forwards to a recording network. For `mcp_server_error`, the local audit binding throws inside the measured tool call. The suite checks that the requested handler was reached.
2. Mixes the captured visits into a synthetic baseline (about 5,000 visits a week across six browsers, two chat hosts, the local package and MCP clients, plus steady background failures) and adds the fault's visits to the current window only. Each visit copy gets its own random IDs.
3. Runs the real `telemetry:pull` against fake PostHog, Sentry and Cloudflare APIs that answer its own queries from those rows, so `diagnostics-current`, `diagnostics-baseline`, `sentry-issues` and `cf-mcp` are written exactly as a live pull writes them ([shapes.mjs](../scripts/faults/shapes.mjs)).
4. Runs `analytics:diagnostics`, the Sentry and edge readers and `analytics:report`, and checks that the fault is named with its stage and cohort, that every other named cohort value holds for every injected visit, and that no other fault is named. A control run with the baseline in both windows must name nothing.

It writes `dist/faults/matrix.json` (per fault: injection method and code path, the signals emitted, expected and named stage and cohort, sources and evidence, false causes) and score records (`check: "fault-diagnosis"`, `traced_rate` with threshold 1, `false_causes` with threshold 0), and exits 1 when a fault is missed. `npm run faults -- --only storage_quota,tab_killed` runs a subset. [fault-diagnosis.test.mjs](../tests/fault-diagnosis.test.mjs) runs the whole suite in `npm test`.

What it does not prove: the browsers are faked (globals, Workers, networks), so a browser that words an error differently or never fires an event is outside it; the PostHog aggregate is evaluated by the suite with the query's label rules rather than by HogQL; and a PostHog outage here only produces the Sentry summary, not the missing events it would cause.

## Reference

Events, properties, dashboards and runbooks are in the [telemetry reference](telemetry-reference.md):

- [Native MCP Analytics](telemetry-reference.md#native-mcp-analytics)
- [Funnel by host](telemetry-reference.md#funnel-by-host)
- [Reading quality and performance](telemetry-reference.md#reading-quality-and-performance)
- [MCP activity by hour](telemetry-reference.md#mcp-activity-by-hour)
- [Event catalog](telemetry-reference.md#event-catalog)
- [Error vocabulary](telemetry-reference.md#error-vocabulary)
- [Model loading](telemetry-reference.md#model-loading)
- [Panel lifecycle](telemetry-reference.md#panel-lifecycle)
- [Time to first value and speech continuity](telemetry-reference.md#time-to-first-value-and-speech-continuity)
- [See your own sessions](telemetry-reference.md#see-your-own-sessions)
- [Product and reliability views](telemetry-reference.md#product-and-reliability-views)
- [Dashboards](telemetry-reference.md#dashboards)
- [What did someone do with an audio tool?](telemetry-reference.md#what-did-someone-do-with-an-audio-tool)
- [Is Read Aloud telemetry arriving?](telemetry-reference.md#is-read-aloud-telemetry-arriving)
- [Reading the 30-day health tables](telemetry-reference.md#reading-the-30-day-health-tables)
- [Validation and limits](telemetry-reference.md#validation-and-limits)
