# ToolDrawer telemetry

What ToolDrawer reports, the rules for adding reports and how to switch each stream on or off. Read the Rules first. Event fields, dashboards and runbooks are in the [telemetry reference](telemetry-reference.md).

## Rules

* **Never send content.** That means text, audio, images, file contents, filenames, links, search words, names, transcripts, chat arguments or raw error strings. String values are fixed labels (`^[a-z0-9][a-z0-9_-]{0,39}$`) or enums from [vocab.js](../src/telemetry/vocab.js). Content is reported only as counts or bands. Never put user text in a thrown message, because the scrubber only catches known patterns.
* **Errors are codes plus a step.** Call `reportError(stage, err, data)`. It sends a fixed `err_name`, an `err_code` such as `http_403` and a stage from `ERROR_STAGES`. A message is sent only when the error carries a `code` from `ERROR_CODES`, which marks it as a message we wrote. Browser, library, worker and host messages stay in the local log.
* **Basic is on by default; detailed is opt-in.** Basic reporting is on by default on the website and in cards that have a ticket. It turns off for GPC or DNT, the switch at `/privacy#usage` or **Card diagnostics** in the card. Basic fields live only in [basic.js](../src/telemetry/basic.js). Reporting sets no cookies, cards write nothing to web storage and IDs are random. Models run locally, and nothing requires an account.
* **`?td_debug=1` changes nothing that is sent.** It shows the local log and marks events `debug: true`. It never turns reporting on.
* **Adding a tool:** mark it `status: "live"` in [catalog.js](../src/worker/catalog.js), because the collector rejects tool IDs it does not know. Tools built on [studio.js](../src/tools/studio.js) get `begin`, `inputGiven` and `firstValue` automatically. Otherwise, call them from [metrics.js](../src/ui/metrics.js), along with `reportError`, `modelTimer` and `control(id, data)`. Put control IDs in `src/telemetry/controls/<area>.js`. A new field or event needs a schema entry in [observability.js](../src/worker/observability.js), and the collector rejects unknown keys. Add a field to `basic.js` only when it is safe to send by default, and update the privacy page in the same change.
* **Tests:** [telemetry-basic-default.test.mjs](../tests/telemetry-basic-default.test.mjs) already covers every live tool, including content canaries, GPC and DNT, and the off switch. Add `tests/telemetry-<tool>.test.mjs` modeled on [telemetry-transcribe.test.mjs](../tests/telemetry-transcribe.test.mjs): valid control IDs, and a source scan showing that calls never pass content. Run `npm run check`.

## Overview

There are three independent kinds of evidence. A client can read the catalog without opening a tool. It can open a panel without running anything. A run can produce a file that the person never saves.

| Question | Where to look | What the signal establishes |
| --- | --- | --- |
| When and how did an MCP client use ToolDrawer? | Cloudflare Analytics Engine, `tooldrawer_mcp` | Discovery request, initialization, search, routing, protocol result, resource read and server failures. Includes automation and probes. |
| Did a panel or website visit lead to a result? | PostHog, `td_*` | Basic diagnostics, on by default on the website and in signed cards, plus opted-in detailed activity. Follow one random visit and run ID. |
| Which failures recur after a release? | Sentry, ToolDrawer project | Grouped error categories by tool, surface, stage and release. No stack or raw error string. Detailed reports may add a scrubbed, bounded `err_msg` in the Sentry `extra`. Basic reports never do. |

## Enable independently

All three switches in [wrangler.toml](../wrangler.toml) default to `off` locally. The [production release](../scripts/release.mjs) enables them with explicit overrides. To disable a stream, change its release override and publish an approved release. The existing Worker handles all dispatch. There is no new customer account, remote model, recording upload, session replay or analytics SDK on the page.

* `MCP_METRICS=on` writes bounded operational data to the Cloudflare `MCP_USAGE` binding. This is independent of the browser reports.
* `MCP_POSTHOG=on` sends native PostHog protocol events through the same Worker. This requires the PostHog settings below and works independently of Cloudflare counts and client reports. A separate random secret `MCP_SESSION_KEY` of at least 32 characters enables signed, short-lived session grouping and card reporting tickets. A missing key leaves only request-level grouping and no card diagnostics.
* `APP_METRICS=on` enables `POST /api/events` and `POST /api/panel-events`. Set the project ingestion token as `POSTHOG_PROJECT_TOKEN`, and `POSTHOG_REGION` to `us` or `eu`. Set `SENTRY_DSN` to the ToolDrawer browser project DSN. Each destination can work alone. Use Worker secrets for the keys. OAuth grants administration access and stays out of the Worker.
* Local overrides belong in ignored `.dev.vars`. Use the same variable names. Keep live delivery off during ordinary QA. Production changes follow the repository release process and require approval.
* The unsigned collector rejects cross-origin reports unless `PANEL_ORIGINS` lists the exact HTTPS origin, comma-separated with no spaces. The two pinned Claude domains are derived from the exact MCP URLs. ChatGPT sent its panel preflight from `https://tooldrawer-app.web-sandbox.oaiusercontent.com` during a signed-in test on 2026-12-14. Confirm delivery separately in each host. Only allow origins verified in actual panel requests. Only the signed collector accepts opaque origins. Avoid wildcard permissions.
* A visit uses a random ID. There is no reliable count of people or installations. A single random call ID can link a server offer to an opted-in panel result when the host preserves tool metadata. It carries no content or account identity.

To bootstrap or rotate the Worker secrets with a release, set `TOOLDRAWER_SECRETS_FILE` to a private JSON file outside the repo containing only `POSTHOG_PROJECT_TOKEN`, `SENTRY_DSN` and a production-only `MCP_SESSION_KEY` (32 random bytes in lowercase hex). Remove it after publishing. Omit the variable for normal releases to retain existing secrets.

The release tests use `X-ToolDrawer-Probe: smoke` to suppress MCP and discovery writes. Synthetic end-to-end probes use `X-ToolDrawer-Probe: audit`. These appear as `release=local` with `audit_release` set to the deployed commit in PostHog, as `audit-<commit>` in Cloudflare and in the Sentry `audit` environment. These labels are reporting hints, not authentication. Exclude them when measuring adoption.

A report sent as a page closes can lose the probe header. So the collector tells an audit page with an `X-ToolDrawer-Probe: audit` reply header, and the page then adds `probe: "audit"` to every later event, including the batch sent on `pagehide`. A website probe can also open any page with `?td_probe=audit` to mark the tab from its first report; `?td_probe=0` clears it. The mark lives in memory and, on the website, in `sessionStorage` for that tab only. The collector treats a batch with the mark like the header and removes the field before validation, so it never reaches PostHog. It can only move reports out of adoption counts.

### Reporting levels

There are two levels. **Basic** diagnostics are on by default. **Detailed** reports are opt-in. The contract for basic lives in [src/telemetry/basic.js](../src/telemetry/basic.js). The client sends only those events and fields with `basic: true`. The collector enforces the same list on its own.

| Where | Basic | Detailed |
| --- | --- | --- |
| Website (`/api/events`) | On by default. Off when the browser sends Global Privacy Control or Do Not Track, when the person turns it off at `/privacy#usage`, or when `localStorage` is unavailable. | Opt-in at `/privacy#usage`. Wins over basic when both apply. |
| Chat card with a reporting ticket (`/api/panel-events`) | On by default when the card receives a signed ticket, unless GPC or DNT is set. Turn it off with **Card diagnostics** at the top of the card. Decided once per card. A new card starts fresh. | Opt-in under **Device & privacy** in the card. Lasts for that card only. |
| Card without a ticket | Nothing. | Opt-in only. |

What is stored:

* Website basic keeps a random visit ID in `sessionStorage` (`td-metrics-v1`, scope `basic`) for up to 30 minutes. No cookies. Nothing in `localStorage`. Basic and detailed visits never share an ID.
* The website off switch is a plain flag: `localStorage["td-basic-v1"] = "off"`. It holds no ID. Turning basic off also removes the detailed keys, the return-day key and the session visit, and drops the unsent queue.
* Detailed web consent is `td-metrics-v1 = on` with a random `td-metrics-v1-epoch` per consent period. Opting in removes the off flag. Unchecking detailed falls back to basic, unless basic is off.
* A card keeps everything in memory. It never touches web storage. A previous website opt-in never enables a panel. A panel gets fresh IDs when diagnostics begin or the reporting level changes.

Basic events: `page_viewed`, `tool_opened`, `run_started`, `run_finished`, `voice_load`, `model_load`, `playback`, `export`, `error`, `issue`, `lifecycle`, `panel`, `ttfv`, and `host` with action `connected`, `failed` or `launch_failed` only.

Basic fields:

| Group | Fields |
| --- | --- |
| Envelope | `event`, `action`, `tool`, `client`, `surface`, `edition`, `visit`, `id`, `view_id`, `seq`, `elapsed_ms`, `missing_events`, `basic`, `debug` |
| Device | `app_build`, `platform`, `device_class`, `browser`, `major`, `os_major`, `host_app`, `ram`, `cores`, `gpu`, `worker`, `isolated`, `touch`, `width` |
| Runs and timings | `run`, `stage`, `problem`, `backend`, `gpu_vendor`, `execution`, `player`, `ms`, `load_ms`, `load_pct`, `first_ms`, `compute_ms`, `download_ms`, `init_ms`, `read_ms`, `import_ms`, `decode_ms`, `encode_ms`, `fetch_ms`, `verify_ms`, `session_ms`, `first_infer_ms`, `ttfb_ms`, `mount_ms` |
| Models and files | `model_id`, `cache`, `transfer`, `asset`, `bytes_mb`, `mb`, `attempt`, `fallback`, `warm`, `format`, `reused`, `compact` |
| Playback and pressure | `generation_pct`, `audio_s`, `stalls`, `stall_ms`, `rate_pct`, `position_s`, `direction`, `jump_s`, `blocked_ms`, `long_tasks`, `heap_pct`, `hidden` |
| Errors and panels | `err_name`, `err_code`, `status`, `online`, `mode`, `handshake_ms`, `on` |
| First value | `ttfv_ms`, `ttfv_stage`, `input_kind`, `setup_ms`, `gaps`, `gap_ms`, `gap_max_ms` |

Never basic: `td_control`, `td_interaction`, `td_audio_control`, search and intent actions, `td_feedback`, `td_quality`, `td_artifact`, `td_demo`, other `td_host` actions and experiment assignment. Detailed-only fields include `err_msg`, `call_id`, `voice_id`, `chars`, `chars_added`, `chars_removed`, `index`, `count`, `drag`, `drag_ms`, `requested`, `model`, `intent`, `matches`, `words`, `return_band`, `workflow`, `retry_of`, `webview` and `saveData`.

The client also drops any string field that is not a short fixed label (`^[a-z0-9][a-z0-9_-]{0,39}$`). A stray sentence, filename or link never leaves the page. The collector deletes every non-basic key from a `basic: true` event and counts it as `basic_stripped`. It rejects a basic event of a non-basic type. A ticketless basic event from a panel surface is refused.

## Run an agent review

1. Run `npm run analytics:report -- --demo` for a synthetic example of an agent finding a tool and the host confirming an export.
2. Generate the two HogQL queries with `node scripts/agent-report.mjs --query` and `node scripts/agent-report.mjs --query --baseline`. Run them through the PostHog connector for ToolDrawer project 817129. They select adjacent windows of seven complete days, excluding today, local builds and audit probes. For release comparisons, also constrain the release and align the periods and traffic mix.
3. Save the two complete JSON responses in ignored `dist/current.json` and `dist/baseline.json`. The reader accepts event arrays, flat rows, column and result arrays, or the connector's pipe-separated results with the generated header. Check the source row count for silent limits. An explicit next page, incomplete row or more than 200,000 events per window stops the report. Narrow both periods if necessary.
4. Run `npm run --silent analytics:report -- dist/current.json dist/baseline.json`. The baseline is optional. Keep the temporary exports private and remove them after review. The local scorer needs no token and outputs counts, bounded categories and suggested investigations.
5. Read `coverage`, the excluded counts and `handoffs.by_client_tool` before `next`. If an offer has no observed start, check opt-in, host origins, release and metadata delivery. For a continued search, inspect which suggestion was opened next. Stateless calls stay unlinked. For a rise in failures or missing endings, recreate the issue with synthetic data on the affected surface and add a regression test. Compare like-for-like runs after an approved release.

The regression screen compares tool and surface groups with at least 30 observations and five distinct temporary groups in each window. It uses a multiple-comparison correction, routes concentrated increases to a watch list and includes starts without endings. Check missing delivery and runs crossing the window boundary first. Repeated requests, model routing and opt-in selection can bias these comparisons. The results direct investigation and do not establish causality.

The weekly export no longer selects `td_error`, `td_model_load`, `td_panel` or `td_control`. No report module uses them, and control volume would fill the 200,000-row bound. The handoff and voice readers skip them if an older export contains them.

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
