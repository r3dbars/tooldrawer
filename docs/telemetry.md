# ToolDrawer telemetry

## Rules

* **Never send content.** That means text, audio, images, file contents, filenames, links, search words, names, transcripts, chat arguments or raw error strings. String values are fixed labels (`^[a-z0-9][a-z0-9_-]{0,39}$`) or enums from [vocab.js](../src/telemetry/vocab.js). Content is reported only as counts or bands. Never put user text in a thrown message, because the scrubber only catches known patterns.
* **Errors are codes plus a step.** Call `reportError(stage, err, data)`. It sends a fixed `err_name`, an `err_code` such as `http_403` and a stage from `ERROR_STAGES`.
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
| Which failures recur after a release? | Sentry, ToolDrawer project | Grouped error categories by tool, surface, stage and release. No stack or raw error string. Detailed reports may add a scrubbed, bounded `err_msg` in the Sentry `extra`. Basic reports never do. Worker failures arrive tagged `runtime: worker` ([Server failures](#server-failures)). |

## Enable independently

All three switches in [wrangler.toml](../wrangler.toml) default to `off` locally. The [production release](../scripts/release.mjs) enables them with explicit overrides. To disable a stream, change its release override and publish an approved release. The existing Worker handles all dispatch. There is no new customer account, remote model, recording upload, session replay or analytics SDK on the page.

* `MCP_METRICS=on` writes bounded operational data to the Cloudflare `MCP_USAGE` binding. This is independent of the browser reports.
* `MCP_POSTHOG=on` sends native PostHog protocol events through the same Worker. This requires the PostHog settings below and works independently of Cloudflare counts and client reports. A separate random secret `MCP_SESSION_KEY` of at least 32 characters enables signed, short-lived session grouping and card reporting tickets. A missing key leaves only request-level grouping and no card diagnostics.
* `APP_METRICS=on` enables `POST /api/events` and `POST /api/panel-events`. Set the project ingestion token as `POSTHOG_PROJECT_TOKEN`, and `POSTHOG_REGION` to `us` or `eu`. Set `SENTRY_DSN` to the ToolDrawer browser project DSN. The Worker also sends its own failures there when any of the three switches is on. Each destination can work alone. Use Worker secrets for the keys. OAuth grants administration access and stays out of the Worker.
* Local overrides belong in ignored `.dev.vars`. Use the same variable names. Keep live delivery off during ordinary QA. Production changes follow the repository release process and require approval.
* The unsigned collector rejects cross-origin reports unless `PANEL_ORIGINS` lists the exact HTTPS origin, comma-separated with no spaces. The two pinned Claude domains are derived from the exact MCP URLs. ChatGPT sent its panel preflight from `https://tooldrawer-app.web-sandbox.oaiusercontent.com` during a signed-in test on 2026-12-14. Confirm delivery separately in each host. Only allow origins verified in actual panel requests. Only the signed collector accepts opaque origins. Avoid wildcard permissions.
* A visit uses a random ID. There is no reliable count of people or installations. A single random call ID, minted by the Worker for each `tools/call`, can link a server offer to the card run it led to when the host preserves tool metadata: basic card runs carry it on `run_started` and `run_finished`, and an opted-in panel also reports the host result. It carries no content or account identity.

To bootstrap or rotate the Worker secrets with a release, set `TOOLDRAWER_SECRETS_FILE` to a private JSON file outside the repo containing only `POSTHOG_PROJECT_TOKEN`, `SENTRY_DSN` and a production-only `MCP_SESSION_KEY` (32 random bytes in lowercase hex). Remove it after publishing. Omit the variable for normal releases to retain existing secrets.

The release tests use `X-ToolDrawer-Probe: smoke` to suppress MCP and discovery writes. Synthetic end-to-end probes use `X-ToolDrawer-Probe: audit`. These appear as `release=local` with `audit_release` set to the deployed commit in PostHog, as `audit-<commit>` in Cloudflare and in the Sentry `audit` environment. These labels are reporting hints, not authentication. Exclude them when measuring adoption.

**New QA traffic must carry the audit mark.** Use the probe header, `?td_probe=audit` or the QA connector above so every report lands with `audit_release` set. The hard-coded QA windows in [posthog-scope.mjs](../scripts/posthog-scope.mjs) cover only signed-in QA from before audit marks existed; do not add windows for new runs. A QA run id is planned to tie each run's reports together.

For native hosts that cannot add headers, register a **separate QA connector** at `https://tooldrawer.app/mcp?td_probe=audit` (or `/mcp/claude?td_probe=audit` for the focused catalog). Keep the personal connector unchanged. The Worker signs the audit flag into each tool result’s reporting ticket. A headerless report with that ticket stays in the audit cohort. This does not enable reporting, override privacy settings or identify earlier tests. If the host strips the query or ticket, verify which events arrived before counting the test.

A report sent as a page closes can lose the probe header. So the collector tells an audit page with an `X-ToolDrawer-Probe: audit` reply header, and the page then adds `probe: "audit"` to every later event, including the batch sent on `pagehide`. A website probe can also open any page with `?td_probe=audit` to mark the tab from its first report; `?td_probe=0` clears it. The mark lives in memory and, on the website, in `sessionStorage` for that tab only. The collector treats a batch with the mark like the header and removes the field before validation, so it never reaches PostHog. It can only move reports out of adoption counts.

### QA traffic: one run id per test run

Every synthetic run names itself with a **QA run id**, so an agent can say which run produced which events. The id is ten random lowercase letters or digits, optionally followed by `-` and a host label from a fleet job (`a1b2c3d4e5`, `a1b2c3d4e5-m5mini`), checked against `QA_RUN_RE` in [qa-run.js](../src/telemetry/qa-run.js). It is never a name, path or anything typed. A runner sets it once (`QA_RUN`, or a new id from [scripts/loop/qa-run.mjs](../scripts/loop/qa-run.mjs)) and writes it into its receipt.

* **How it travels.** Audit requests send `X-ToolDrawer-QA-Run: <id>` next to `X-ToolDrawer-Probe: audit`. A native QA connector adds `&td_qa_run=<id>` to its `?td_probe=audit` URL; a registered URL keeps one id for every session through it, so bound a lookup by time as well. The Worker signs the id into the panel ticket after `.audit` (`.audit.qa-<id>`), so headerless card reports keep it. A website probe opens a page with `?td_probe=audit&td_qa_run=<id>`, or learns the id from the collector's `X-ToolDrawer-QA-Run` reply header. The page keeps it with the probe mark (`sessionStorage` `td-qa-run`; `?td_probe=0` clears both) and adds `qa_run` to every event.
* **Where it lands.** PostHog: a `qa_run` property on `td_*` events, `$mcp_*` events, `td_server_error` and `tooldrawer_local_run`. Sentry: a `qa_run` tag. Analytics Engine: `blob11` on audit rows that name a run (empty otherwise). The collector removes any page mark before validation and adds the checked id itself; precedence is signed ticket, then request header, then page mark.
* **Never on real traffic.** The collector refuses a request with `X-ToolDrawer-QA-Run` unless it is probe traffic with a well-formed id (400), and refuses a marked event in a batch without an audit mark. The router ignores the header and `td_qa_run` without an audit probe. The id only ever rides with `release=local` and `audit_release`, so adoption queries already exclude it.
* **CLI runs.** `/api/local-events` keeps audit rows instead of dropping them, with `release=local`, `audit_release` and `qa_run`. Smoke rows are still dropped. The CLI package sends the audit headers when `TOOLDRAWER_DIAGNOSTICS=1` (or `lab`) and `TOOLDRAWER_QA_RUN` holds a well-formed id.
* **Select one run.** `node scripts/loop/qa-run.mjs --query <id>` prints HogQL for every event of that run (`qaRunQuery()`; `qaRunWhere()` gives the condition alone). In Analytics Engine use `WHERE blob11 = '<id>'`. Adoption filters still exclude these rows; the run id only joins them to their run.

### Reporting levels

There are two levels. **Basic** diagnostics are on by default. **Detailed** reports are opt-in. The contract for basic lives in [src/telemetry/basic.js](../src/telemetry/basic.js). The client sends only those events and fields with `basic: true`. The collector enforces the same list on its own.

| Where | Basic | Detailed |
| --- | --- | --- |
| Website (`/api/events`) | On by default. Off when the browser sends Global Privacy Control or Do Not Track, when the person turns it off at `/privacy#usage`, or when `localStorage` is unavailable. | Opt-in at `/privacy#usage`. Wins over basic when both apply. |
| Chat card with a reporting ticket (`/api/panel-events`) | On by default when the card receives a signed ticket, unless GPC or DNT is set. Turn it off with **Card diagnostics** at the top of the card. Decided once per card. A new card starts fresh. | Opt-in under **Device & privacy** in the card. Lasts for that card only. |
| Card without a ticket | Nothing. | Opt-in only. |

What is stored:

* Website basic keeps a random visit ID in `sessionStorage` (`td-metrics-v1`, scope `basic`) for up to 30 minutes. No cookies. Nothing in `localStorage`. Basic and detailed visits never share an ID.
* While a website run is active, `sessionStorage["td-run-v1"]` holds at most four small notes, one per tool: tool, random run and visit IDs, last stage, model and backend labels, a heap band, hidden and closed flags, and the start time. It is never sent as is. `run_finished` removes the note, turning reporting off removes them all, and the next page load reads and removes them. See [Runs that stop without finishing](#runs-that-stop-without-finishing).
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
| Errors and panels | `err_name`, `err_code`, `status`, `online`, `mode`, `handshake_ms`, `on` |
| First value | `ttfv_ms`, `ttfv_stage`, `input_kind`, `setup_ms`, `gaps`, `gap_ms`, `gap_max_ms` |
| Device capabilities | `wasm_simd`, `wasm_threads`, `sab`, `persisted`, `rec_audio`, `rec_mp4`, `rec_webm`, `canvas_stream`, `gpu_adapter`, `gpu_probe`, `gpu_fallback`, `gpu_f16`, `gpu_subgroups`, `cpu_reason` (see [`td_capability`](#td_capability)) |
| Call link | `call_id`, on a card's `run_started` and `run_finished` only (`BASIC_LINK`) |
| Entry channel | `ref_cat`, `via`, on the first website `page_viewed` of a visit only (`BASIC_ENTRY`; see [Entry channel](#entry-channel)) |

Never basic: `td_control`, `td_interaction`, `td_audio_control`, search and intent actions, `td_feedback`, `td_quality`, `td_artifact`, `td_demo`, other `td_host` actions (so `result`, `linked`, `stale`, `busy` and `unchanged` stay detailed) and experiment assignment. Detailed-only fields include `err_msg`, `voice_id`, `chars`, `chars_added`, `chars_removed`, `index`, `count`, `drag`, `drag_ms`, `requested`, `model`, `intent`, `matches`, `words`, `return_band`, `workflow`, `retry_of`, `webview` and `saveData`.

The client also drops any string field that is not a short fixed label (`^[a-z0-9][a-z0-9_-]{0,39}$`). A stray sentence, filename or link never leaves the page. The collector deletes every non-basic key from a `basic: true` event and counts it as `basic_stripped`. It rejects a basic event of a non-basic type. A ticketless basic event from a panel surface is refused. A basic `call_id` survives only as a UUID v4 on a panel `run_started` or `run_finished`; on any other basic event, on the website or in any other form it is stripped and counted the same way. `ref_cat` and `via` survive only on a website `page_viewed`: a basic event elsewhere loses them, and a detailed event elsewhere is refused.

### Entry channel

How a website visit arrived, as two fixed labels on the visit's first `page_viewed` (a visit ID minted by that page, not one resumed from tab storage). Computed in [entry.js](../src/telemetry/entry.js); vocabularies in [vocab.js](../src/telemetry/vocab.js). Cards never send them.

| Field | Values | Source |
| --- | --- | --- |
| `ref_cat` | `direct`, `internal`, `search`, `ai_chat`, `github`, `npm`, `mcp_dir`, `social`, `other` (`REF_CATS`) | The browser reads `document.referrer`, takes its host name and maps it to a category by a short list of search engines, chat assistants, MCP directories, package registries, code hosts and large social sites. No referrer is `direct`; this site is `internal`; anything unlisted or unparsable is `other`. The host name, path and query never leave the page. |
| `via` | `VIA_LABELS`: `glama`, `mcp_registry`, `awesome_remote`, `awesome_mcp`, `docker`, `cline`, `mcpservers`, `mcp_so`, `pulsemcp`, `lobehub`, `mcp_market`, `cursor_dir`, `npm`, `github`, `producthunt`, `hn`, `reddit`, `newsletter`, `demo` | `?via=<label>` on our own listing links, trimmed and lowercased, kept only when it is in the list. Any other value is dropped. |

* The page removes every `via` parameter from the address bar with `history.replaceState` before reporting starts, whatever its value and whether or not reporting is on, so a copied or shared link does not carry it. Canonical and `og:url` addresses are built from the origin and path only and never include a query (`tests/telemetry-entry.test.mjs`).
* They follow basic exactly: nothing is sent with GPC, DNT or the off switch. Detailed visits carry the same two labels.
* The collector's own client still sends reports with `referrerPolicy: "no-referrer"`. The referrer is read locally only.
* Referrers are often cut to the origin, and some apps and browsers send none, so `direct` overcounts. `via` is the reliable signal for our own listings. A listing that strips query strings shows up under its `ref_cat` instead.
* To add a listing label, append it to `VIA_LABELS` and release before the listing uses it; the collector refuses unknown values.

## Native MCP Analytics

Start with [ToolDrawer — what people do](https://us.posthog.com/project/817129/dashboard/2524164): time to first value by tool, client and device, Text to Speech first words and gaps, runs by tool, MCP calls by client and tool, and errors by stage. Open [MCP Analytics](https://us.posthog.com/project/817129/mcp-analytics), [MCP activity](https://us.posthog.com/project/817129/dashboard/2505016) or [usage and reliability](https://us.posthog.com/project/817129/dashboard/2504998). The dashboards exclude local releases, audit probes and debug browsers. Native views can include development probes. Filter out `release = local` before reporting adoption.

[The Worker adapter](../src/worker/mcp-analytics.js) emits the [PostHog MCP event format](https://posthog.com/docs/mcp-analytics/events) directly for the custom JSON-RPC handler. It sends eligible calls in groups of up to 50 events per PostHog request, including subsequent groups in a large MCP batch. Attach only one producer to avoid duplicates.

| Event | Evidence |
| --- | --- |
| `$mcp_initialize` | Negotiated protocol, normalized client, major and minor version when available, UI and elicitation capabilities |
| `$mcp_tools_list` | Public names advertised by this edition, tool count |
| `$mcp_tool_call` | Registered method, resolved tool ID, static description, known argument keys, route, input kind, top match, match count, result, duration, error category and random call ID |
| `$mcp_resources_list`, `$mcp_resource_read` | Catalog and UI resource traffic with bounded resource category and outcome |
| `td_host` | Opted-in panel receipt, unchanged or stale payload, busy state and context acknowledgment |

### Shape and failure properties

The result of a call is in `outcome`, not `status`. No MCP event has a `status` property, so `properties.status` reads null. `outcome` holds the raw result (`panel_offered`, `matches`, `no_matches`, `not_found`, `ok` or a JSON-RPC code such as `-32602`). `outcome_category` groups it, `$mcp_is_error` is PostHog's failure flag and `http_status` is the HTTP reply. Browser `td_*` events use `status` for an HTTP status number, so the MCP events keep a separate name.

PostHog typed `requested_protocol` as DateTime because its values look like dates. HogQL then returns `2025-06-18 00:00:00` for a version and null for `other` and `none`. The property type was set to String on 2026-12-17, so every value now reads as text. If a new date-like property appears, set it in Data management → Properties, or with `PATCH /api/projects/817129/property_definitions/<id>/` and `{"property_type":"String"}`.

Every `$mcp_*` event also carries:

| Property | Values |
| --- | --- |
| `$mcp_http_client` | HTTP user-agent family: `claude`, `openai`, `node`, `python`, `curl`, `other`. A missing user agent is `other`. |
| `outcome_category` | `panel`, `search`, `ok`, `unavailable`, `tool_error`, `invalid_params`, `rpc_error`, `exception`, `notification`, `other` |
| `err_name` | Failures only. `ProtocolError` for a JSON-RPC error, the [error name](#error-vocabulary) for a thrown exception, `other` for an `isError` result. |
| `err_code` | Failures only. JSON-RPC -32700 `parse_failed`, -32600 and -32602 `bad_format`, -32601 `not_supported`, -32603 `unknown`. Thrown exceptions use the fixed error codes. |
| `jsonrpc_code` | Integer JSON-RPC code (-32768 to -32000). Thrown exceptions report -32603. |

`$mcp_tool_call` adds the argument and result shape. It never sends values, unknown key names or messages.

| Property | Values |
| --- | --- |
| `args_type` | Type of `params.arguments`: `object`, `array`, `string`, `number`, `boolean`, `null`, `none` |
| `arg_count`, `known_arg_count`, `unknown_arg_count` | Keys sent, keys declared in the tool schema, and the difference |
| `arg_<key>_type` | For each declared key present: `string`, `number`, `boolean`, `null`, `array`, `object` |
| `arg_<key>_band` | Length of a string or array, or key count of an object: `0`, `1-100`, `101-1000`, `1001-10000`, `>10000` |
| `result_block_count`, `result_text_blocks`, `result_resource_blocks`, `result_image_blocks` | Content blocks in the result |
| `result_structured`, `result_ui_meta` | Structured content present; a panel was offered |

`<key>` comes from the tool schema, such as `text`, `voice`, `query`, `tool_id`, `youtube_url` or `hint`. Result fields are absent on JSON-RPC errors and exceptions.

`$mcp_initialize` adds `requested_protocol` (`2025-03-26`, `2025-06-18`, `2025-11-25`, `other` or `none`, before fallback), `cap_roots`, `cap_sampling`, `cap_experimental`, `cap_extensions` (presence only) and `client_info` (a client name string was sent). `$mcp_protocol_version` stays the negotiated value.

`$mcp_duration_ms` wraps the whole handler, including ticket issuance. Every reply is fully buffered, so there is no separate time-to-first-byte. Workers freeze the clock during pure CPU work, so most calls read 0 ms in production. See [Worker clock](#worker-clock). Body parsing and session checks happen before the timer starts. The server never sends an error message, since messages can echo arguments. `$mcp_error_message` keeps its existing bounded values.

### Sessions and call links

A valid initialize response can issue a signed MCP session header. Clients that echo it within 30 minutes in the same edition produce `session_evidence = continued`. A transport session can span multiple user requests. Unrecognized, expired or missing handles fall back to `request`, which groups only messages from that one HTTP request. Session handling never gates tool access. The signed header is excluded from analytics. The random identifier inside it groups events. Distinct IDs count temporary groups. They cannot measure unique people. A client can omit or misstate its name.

Use the [outcomes and quality dashboard](https://us.posthog.com/project/817129/dashboard/2505563) to check demand, missing capabilities, failures and model latency. Its four charts use the [saved definitions](../scripts/outcomes-dashboard.mjs). Six more (search misses, votes, quality checks, return frequency, retries) are parked: they count detailed reports, which a person has to turn on, and a chart is published only while it has data ([Dashboards](#dashboards)).

For an opted-in panel, join the server offer to the host result by random `call_id`. The first observed start for the same accepted tool can consume that binding once. A fresh panel starts with detailed call linking off; basic cards link their runs as in [Basic call link](#basic-call-link). Read Aloud can hold the current prefilled request’s random ID in memory for up to 30 minutes while you open the library to opt in and return to the unchanged draft. Only the first run after opt-in emits `td_host` with action `linked` and the same `call_id` and `run` as its start. This is evidence of a post-consent start. The panel never replays a pre-consent result or earlier actions. Editing the draft, changing voice, starting before opting in or revoking consent discards the pending link. An intervening switch, stale payload, cancellation, missing metadata or opt-out can also leave the call unlinked. In the report, `host_results` counts observed host results only. The handoff funnel’s `result` also includes validated late links, shown separately as `linked`. The link must match the first run in the visit, including its tool and run ID. The start and link must arrive within ten seconds of one another to allow for split batches. Conflicting evidence is excluded. Do not interpret missing links as abandonment. Within a visit, use `run` for one attempt, `workflow` for later steps and `retry_of` for an explicit retry after failure. A restored Voice take links subsequent exports to the original generation where possible. The report drops ambiguous joins. Separate a host acknowledgment from a file persisted to disk or a result read by an agent.

#### Basic call link

Basic card diagnostics, on by default, join a server call to the run it led to with no opt-in step. The Worker mints a random UUID for each `tools/call` (`crypto.randomUUID()` in [index.js](../src/worker/index.js)), records it as `call_id` on `$mcp_tool_call` and returns it to the card as `_meta["tooldrawer/call"]`. The card holds it in memory for the result it accepted, and the first run of that tool sends it as `call_id` on `td_run_started` and `td_run_finished`. To join, match `$mcp_tool_call.call_id` to `td_run_started.call_id` and follow `run` from there. `mcp_family` and timing are no longer the only link.

Rules for the basic link:

* Only the server's value. The card reads it only as a UUID v4 from tool-result metadata, sends it only on the run that consumed that binding (a run ID to call ID map in memory) and drops any other `call_id` a caller passes. The collector strips a basic `call_id` that is not a UUID v4 on a panel run start or finish.
* It follows basic exactly. No ID is held or sent when GPC or DNT is set, when **Card diagnostics** is off or on the website. A result accepted while reports were off stays unlinked when basic is turned back on, and opting in to detailed drops a basic binding (detailed keeps its own Read Aloud hold).
* Nothing new about the person. It names one server response, which is already random and already in `$mcp_tool_call`. It is never written to web storage and ends with the card.
* `host.result` and `host.linked` stay detailed. In basic traffic a call with no run is indistinguishable from a card that never reported, so do not read a missing link as abandonment. The handoff funnel in [handoffs.mjs](../scripts/analytics/handoffs.mjs) still requires a `host.result` or `host.linked`, so basic links appear in joins on `call_id`, not yet in its `result` stage.

Why the call ID and not the reporting ticket's random UUID: the call ID is already on both sides of the join, already validated by the collector on panel run events, and bound by the card to one accepted result and the next run of that tool. The ticket is a bearer credential reused for every event of the card for 30 minutes, may come from the resource page rather than a call, and its UUID is not on `$mcp_tool_call`; using it would mean exposing part of a credential in analytics and adding a field to server events.

For MCP search, the Worker derives a fixed task category from the query. Web and panel searches do this locally. A direct tool call uses the resolved tool ID. Inspect `intent_source` and `missing_capability` together. The classifier can mistake a substring for a task, especially outside its limited vocabulary. These labels cannot establish motivation or whether an agent or a person initiated the request. No conversation, query text, raw argument values, user files, scripts or tool response bodies are sent to analytics.

## Run an agent review

1. Run `npm run analytics:report -- --demo` for a synthetic example of an agent finding a tool and the host confirming an export.
2. Pull both windows with `npm run telemetry:pull -- agent-current` and `npm run telemetry:pull -- agent-baseline` (see [Pull telemetry without a copy step](#pull-telemetry-without-a-copy-step)). They run the same queries that `node scripts/agent-report.mjs --query` and `--query --baseline` print, read-only, against ToolDrawer project 817129. They select adjacent windows of seven complete days, excluding today and test traffic (local builds, audit probes, debug browsers and the historical QA windows). For release comparisons, also constrain the release and align the periods and traffic mix.
3. Without a key, print the two queries instead, run them through the PostHog connector and save the complete responses in ignored files. The reader accepts event arrays, flat rows, column and result arrays, or the connector's pipe-separated results with the generated header. Check the source row count for silent limits. An explicit next page, incomplete row or more than 200,000 events per window stops the report. Narrow both periods if necessary.
4. Run `npm run --silent analytics:report -- dist/telemetry/agent-current.json dist/telemetry/agent-baseline.json`. The baseline is optional. Keep the temporary exports private and remove them after review. The local scorer needs no token and outputs counts, bounded categories and suggested investigations.
5. For an agent loop, add `--findings-out dist/findings.json` to write the structured findings and `--fail-on high|medium|low` to exit 1 when any finding at or above that severity regressed. The finding shape and severity rule are in [agent loops](agent-loop.md#findings). Findings hold fixed labels and numbers only.
6. Read `coverage`, the excluded counts and `handoffs.by_client_tool` before `next`. If an offer has no observed start, check opt-in, host origins, release and metadata delivery. For a continued search, inspect which suggestion was opened next. Stateless calls stay unlinked. For a rise in failures or missing endings, recreate the issue with synthetic data on the affected surface and add a regression test. Compare like-for-like runs after an approved release.

The regression screen compares tool and surface groups with at least 30 observations and five distinct temporary groups in each window. It uses a multiple-comparison correction, routes concentrated increases to a watch list and includes starts without endings.

`regression.cohorts` repeats the screen for web and panel runs sliced by cohort: one dimension across all tools (such as `host_app` or `backend`), the tool with one dimension (tool × `host_app`, `client`, `platform`, `device_class`, `browser`, `gpu_vendor`, `backend` or `model`) and three device pairs (`platform` × `os_major`, `device_class` × `browser`, `backend` × `gpu_vendor`). The same minimums apply, the correction is split across the cohort tests, a cohort that holds every run of its parent is skipped as a repeat, and cohorts with identical counts in both windows (such as `claude_ios`, `ios` and `iphone`) are folded into one entry that lists the others under `aliases`. Each list keeps the 25 entries with the highest lower bound. Keys match `COHORT_KEYS` in [contracts.mjs](../scripts/loop/contracts.mjs). Every dimension except `model` is in basic diagnostics; `model` comes from detailed reports only. MCP calls carry no device labels, so they are compared by tool only. A run that ends before a model loads has no `backend`, `gpu_vendor` or `model`. Check missing delivery and runs crossing the window boundary first. Repeated requests, model routing and opt-in selection can bias these comparisons. The results direct investigation and do not establish causality.

The weekly export no longer selects `td_error`, `td_model_load`, `td_panel` or `td_control`. Control volume would fill the 200,000-row bound, and the run readers skip them if an older export contains them. Errors, model loads and panel handshakes have their own aggregate instead:

1. Print the queries with `npm run --silent analytics:diagnostics -- --query` and `-- --query --baseline`. They use the same two windows and exclusions as the row export (`exportScope()` in `scripts/analytics/export.mjs`) and group `td_error`, `td_model_load`, `td_panel` and `td_run_started` (the denominator for errors per run) by event, action, tool, stage, `err_code`, `err_name`, `model_id`, backend, fallback, compact, `host_app`, browser, platform, `device_class`, `app_build` and release. Every grouped field is a basic-tier label except release, which the collector adds. The query returns counts and distinct visits only; any label that is not a short fixed label becomes `other`, and the reader maps values outside the vocabulary to `other`. `td_control` and `err_msg` are never selected. At most 50,000 groups per window.
2. Save both responses in ignored `dist/` files and run `npm run --silent analytics:diagnostics -- current.json [baseline.json]`, or add `--diagnostics current.json [baseline.json]` as the last arguments of `analytics:report` to put the result under `diagnostics` and its top three rises in `next`. `--demo` prints a synthetic example.
3. The reader computes four rates for all traffic and for each value of one dimension: errors per run started, model load failures per load started (also by error stage, from `model_*` errors), GPU to CPU fallbacks per WebGPU load started, and handshake failures or timeouts per handshake started. Errors marked `fallback` are recoveries in progress and are left out of error and failure rates. A cohort is compared when both windows have at least 30 in the denominator and the moving side at least three events. The bound is the regression screen's Newcombe interval (a normal bound on two rates for errors per run, which can exceed one), Bonferroni-corrected across every comparison in both directions. A rise seen in fewer than three visits goes to `watch`. A cohort with exactly the same counts as a broader one is folded into it (`same_as_broader`). Visits do not add across groups, so `visits_at_most` is an upper bound.
4. `diagnosticFindings(summary, {from, to})` turns flagged rises into shared finding records ([agent loops](agent-loop.md)).

### Pull telemetry without a copy step

`npm run telemetry:pull -- <dataset>` runs a dataset's read-only query and writes `dist/telemetry/<dataset>.json` in the shape its reader accepts (`{columns, results}`), plus `<dataset>.meta.json` with `fetched_at`, `query_sha256` (of the query `--query` prints), `window`, `rows`, `pages`, `newest` and `complete`. `npm run telemetry:pull -- --list` names the datasets and their readers.

| Dataset | Query | Reader |
| --- | --- | --- |
| `agent-current`, `agent-baseline` | `exportQuery()` in `scripts/analytics/export.mjs` | `npm run analytics:report` |
| `funnel` | `funnelQuery()`, `--days 7` | `npm run report:funnel` |
| `channels` | `channelsQuery()`, last 7 and prior 7 complete days | `npm run report:channels` |
| `sessions` | `sessionsQuery()`, `--since 24h` | `npm run analytics:sessions` |
| `sentry-issues` | Production error events per Sentry issue for the last `--since` (default `24h`) by level, release and fixed tags, and per issue for the seven days before. Never titles, messages, culprits or stack frames. Events with a `qa_run` tag are left out | `npm run analytics:sentry` |
| `cf-mcp` | `mcpEdgeQuery()` in `scripts/analytics/mcp-edge.mjs` against Analytics Engine: MCP requests and handler time by method, mode, tool, outcome and client family, and Worker failures by route and error code, for the last `--since` and the seven days before. Audit probes, local builds and discovery documents are left out | `npm run analytics:mcp-edge` |
| `agents` | `agentsQuery()` in `scripts/analytics/agents.mjs`, `--days 28` | `npm run report:agents` ([Agent use in the wild](#agent-use-in-the-wild)) |
| `agents-cf` | `agentsCfQuery()` against Analytics Engine, `--days 28` | `npm run report:agents` (cross-check) |

- **Credentials.** Each source reads an environment variable first. On macOS, when it is unset, the script reads a Keychain item (account `$USER`) inline:

  | Source | Variable | Keychain item | Token scope |
  | --- | --- | --- | --- |
  | PostHog | `POSTHOG_PERSONAL_API_KEY` | `posthog-personal-api-key` | Query read |
  | Sentry | `SENTRY_AUTH_TOKEN` | `sentry-auth-token` | `org:read`, `project:read`, `event:read` |
  | Cloudflare | `CLOUDFLARE_API_TOKEN` | `cloudflare-api-token` | Account Analytics Read |

  Add one with `security add-generic-password -a "$USER" -s <item> -w` (it prompts for the value). Sentry finds the organization and project from the token: the only one, or the project whose slug names ToolDrawer. Set `SENTRY_ORG` or `SENTRY_PROJECT` (slug or numeric id) when the token sees several. `SENTRY_ENVIRONMENT` defaults to `production`. Cloudflare finds the account from the token; set `CLOUDFLARE_ACCOUNT_ID` when it sees several. A key only travels in the Authorization header and is never printed or written. A missing credential, or one the service refuses (401 or 403), exits 2 and changes no file.
- **Paging.** The Query API caps rows per response, so the agent exports page by `(timestamp, uuid)` with a keyset cursor (`--page-size`, default 10,000). A count of the window runs first. The pull refuses a window over 200,000 rows, a duplicate row across pages, a page that says it has more, and any total that differs from the count.
- **Failing loudly.** Any HTTP error, a cut-off response, zero rows (unless `--allow-empty`) or a newest row older than `--max-age` (default `36h`, measured from the window end, so the baseline allows its seven-day offset) exits 1. The failed pull writes the meta file with `complete: false` and a `reason`, and deletes the older data file so no reader picks up a stale window.
- **Privacy.** The files hold exactly what the printed queries return and stay in ignored `dist/`. Delete them after review. Report row counts, pages and timings, never event contents.

### Sentry and MCP edge findings

The two edge datasets have readers that turn them into [shared findings](agent-loop.md#findings). Both read the export and its meta record, refuse a pull that did not complete, and print counts and findings, never rows. Both take `--findings-out <file>`, `--fail-on high|medium|low` and `--json`. `npm run analytics:mcp-edge -- --query [--since 24h] [--baseline]` prints the SQL.

- **Sentry** (`npm run analytics:sentry -- dist/telemetry/sentry-issues.json`). One finding per issue with at least three events in the current window. The id is `sentry-issue-<issue id>`, so the ledger follows the issue. The cohort holds each tag (`tool`, `surface`, `stage`, `err_code`, `host_app`, `backend`, `runtime`) and the release that covers at least 90% of the issue's current events. `current` and `baseline` are events per day. `regressed` means the lower 99% Poisson bound of the rise is above zero and the rate at least 1.5 times the baseline; metric `sentry.new_issue_events_per_day` when the baseline had none, else `sentry.issue_events_per_day`. Severity is `high` at a bound of 25 a day (5 for a new issue), `medium` at 5 a day or for any new issue, otherwise `low`. Warnings are at most `medium`. A new issue too small to prove a rise is `new` and `low`. When the baseline window has no events at all, every finding is `new`.
- **MCP edge** (`npm run analytics:mcp-edge -- dist/telemetry/cf-mcp.json`). Three rates per method, per method and tool, and per method and client family, with cohort `surface: mcp` plus `tool` or `client`: `mcp.<method>.error_rate` (`exception`, `-32603` and other `-320xx` server codes), `rejected_rate` (`-32700`, `-32600`, `-32601`, `-32602`) and `tool_error_rate` (results flagged `isError`). They use the report's rate rule: 30 requests in each window, three problems and a 99% Newcombe bound above zero. `mcp.<method>.handler_ms_mean` is `regressed` when the weighted mean Worker handler time rose by 50 ms and 25% (`medium` at 50%). Worker failures become `edge.<route>.server_errors_per_day` with cohort `runtime: worker` and `err_code`, judged like Sentry issues. Counts are weighted for sampling, so they are estimates. Many cohorts are compared at once, so treat a lone `low` finding as a lead, not proof.

Each finding's `repro` gives the tool's page and, for an MCP client, its host (`claude`, `chatgpt`, `grok`, `cursor`, `codex`, `t3`). `npm run loop:triage` pulls and reads both when their credentials exist.

## Funnel by host

`npm run report:funnel` shows discovery, activation, result, export and return within seven days, by host and by tool. It is offline like the other readers: it prints one aggregate HogQL query and reads the saved response. The query returns only fixed labels and distinct counts. No visit, session or run ID leaves PostHog, and any label that is not a short fixed label becomes `other` in the query. The reader drops a row with an unknown stage, source or host, or a label that is not a fixed label, and reports how many it dropped.

1. `npm run --silent report:funnel -- --demo` prints a synthetic example.
2. `npm run --silent report:funnel -- --query [--days 7]` prints the query. The window is whole UTC days, excluding today, local builds, audit probes and debug browsers. Run it read-only through the PostHog connector on project 817129.
3. Save the full response in ignored `dist/funnel.json`. Run `npm run --silent report:funnel -- dist/funnel.json [--by host|tool|client] [--source mcp|card|web|cli] [--json]`. A paged response or more than 50,000 rows stops the reader. Delete the export after review.

Each source counts its own unit. Never add sources together, and never add distinct counts across tools or clients. The query returns an `all` row for each level.

| Source | Unit | Discovery | Activation | Result | Export | Repeat |
| --- | --- | --- | --- | --- | --- | --- |
| `mcp` | MCP session (`$mcp_session_id`) | `$mcp_initialize` or `$mcp_tools_list` with `outcome = ok`, or a `find_tool` search | `$mcp_tool_call` that offered a panel, or returned a direct result | Direct result (`outcome_category = ok`) | None | Not measured |
| `card` | Card visit | None. A card exists only after an offer. | `td_tool_opened` | `td_run_finished` `ready` or `step_complete`, `td_ttfv`, or a successful `td_export` | `td_export` `browser_started` or `host_confirmed` | Not measured |
| `web` | Website visit | `td_page_viewed` | `td_tool_opened` | As cards | As cards | Detailed visits only: `return_band` `same_day` or `week` over all banded visits |
| `cli` | One local run | None | Every `tooldrawer_local_run` | `ok = true` | None | `return_band` on opted-in local runs |

Hosts are fixed buckets. Every input is self-reported, so treat them as hints:

| Host | MCP server events | Card events | Local package |
| --- | --- | --- | --- |
| `claude` | `$mcp_client_name` `claude`, `claude-desktop` or `claude-code`; else an unknown client with a Claude HTTP agent or the `/mcp/claude` edition (`focused`) | `host_app` `claude_*`, else signed `mcp_family = claude` | stdio from `claude-code` or `claude` |
| `chatgpt` | `openai` or `chatgpt`, else an OpenAI HTTP agent | `host_app` `chatgpt_*`, else `mcp_family = openai` | — |
| `codex` | `codex` | `host_app = codex`, else `mcp_family = codex` | stdio from `codex` |
| `other_mcp` | Cursor, VS Code, Windsurf, GitHub Copilot, Grok, T3 and unknown clients | Any other card | Any other stdio agent |
| `web` | — | Website events (`surface = web`) | — |
| `cli` | — | — | `surface = cli` (a terminal) |

`--by client` shows the label inside each bucket, such as `claude-code` against `claude-desktop`, or `claude_ios` against `claude_web`. Local runs name the tool by its command (`speak`, `ocr`), not the web tool ID.

Read the gaps before the rates:

* MCP discovery and activation join only within a session. A client that does not echo the signed session header gets a new session per request, so its activation rate reads low. Check `session_evidence` on `$mcp_*` events first.
* Server activation and card activation are separate evidence. A host can offer a panel and never render it. Cards report only with a ticket, an accepted origin and basic diagnostics left on.
* Result means a finished run, a first value or a started save. It does not prove that someone kept or read the result.
* Local runs report only with `TOOLDRAWER_DIAGNOSTICS=1`, so the `cli` row is an opt-in sample. A failed run carries a fixed `err_code` (an `ERROR_CODES` value), and a run whose model download fell back carries the first `fallback_reason`. Both are optional, so older packages keep working.

### Return within seven days

Repeat use needs something that survives between visits. The rules allow only a coarse band computed on the device from the last active UTC day. No ID is stored or sent.

* **Website, detailed reports.** `return_band` on `td_page_viewed` (above). Basic visits never set it, so the web repeat rate covers only opted-in visitors.
* **Local package, opted in.** With `TOOLDRAWER_DIAGNOSTICS=1`, each run reads and rewrites a `report-day` file in the cache directory (`TOOLDRAWER_CACHE_DIR`, else `$XDG_CACHE_HOME/tooldrawer`, else `~/.cache/tooldrawer`). The file holds only a UTC day number. The run sends `return_band` (`first`, `same_day`, `week`, `month`, `later` or `unknown`) on `tooldrawer_local_run`. Nothing is written when reporting is off. `cache clear` keeps the file, so delete it by hand. The collector accepts rows with or without the band, so packages up to 0.5.2 keep working. It ships with the next package release.
* **Chat cards and remote MCP.** Not measured. Cards write nothing to web storage, and hosts give no stable, non-personal signal across conversations. A signed MCP session lasts 30 minutes.

Proposals, not implemented. Each needs Justin's approval and a privacy page change:

1. **Basic web return band.** Send `return_band` in basic reports and keep the last active day (a number, no ID) in `localStorage` by default. This changes the promise that basic reports store nothing in `localStorage`. Turning basic off would remove the key.
2. **Card return band through the host.** Where a host offers per-app storage that the person controls, keep only the last day there and send the band. No supported host offers this today. Do not use web storage in cards.
3. **Aggregate proxy for remote MCP.** Compare weekly distinct MCP sessions with activation per host over time. This shows trend, not return. Do not key on a host-provided user or account ID, even hashed, because that is a stable personal ID. Do not add server-side storage of last-seen days without approval, because that is new hosted state.

## Channels

`npm run report:channels` shows which channel brings people and agents who run a tool. Per website entry channel and per client for chat cards, MCP sessions and the local package, it counts visits or sessions, tool opens, runs started, runs finished and exports for the last seven complete UTC days and the seven before (`12 / 9`), and breaks website runs out for every tool in `websiteApps` ([website.js](../src/website.js)). Test traffic is excluded with the shared filter in [posthog-scope.mjs](../scripts/posthog-scope.mjs).

1. `npm run --silent report:channels -- --demo` prints a synthetic example.
2. `npm run --silent report:channels` runs the query read-only when a PostHog key is available (`POSTHOG_PERSONAL_API_KEY`, or the Keychain item `telemetry:pull` uses). Without one it prints the HogQL it would run. `-- --query` always prints it.
3. Or pull it with `npm run telemetry:pull -- channels`, or save a connector response in ignored `dist/telemetry/channels.json`, and run `npm run --silent report:channels -- dist/telemetry/channels.json [--by channel|via|ref_cat] [--source web|card|mcp|cli] [--tools] [--json]`.

| Source | Unit | Channel | Visits | Tool opens | Runs started | Runs finished | Export |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `web` | Website visit | `via` when present, else `ref_cat`, from the visit's first page view (`ref unknown` when none in the window) | Any `td_*` event | `td_tool_opened` | `td_run_started` | `td_run_finished` `ready` or `step_complete` | `td_export` `browser_started` or `host_confirmed` |
| `card` | Card visit | `host_app` | As web | As web | As web | As web | As web |
| `mcp` | MCP session | `$mcp_client_name` (`claude-code`, `chatgpt`, …) | Any `$mcp_*` event | `$mcp_tool_call` that offered a panel or returned a result | Direct result | Direct result | None |
| `cli` | One local run | `agent` (`terminal`, `codex`, …) | Every `tooldrawer_local_run` | Every run | Every run | `ok = true` | None |

The query returns fixed labels and distinct counts only, and the reader drops any row with an unknown window, source, stage, `via` or `ref_cat`. Each website visit has exactly one `via` and `ref_cat`, so website visits add up across channels; never add across sources or across tools. A visit spanning midnight between the two windows can count in both.

Gaps: MCP and CLI traffic carry no directory label. Directory listings install the same `https://tooldrawer.app/mcp` URL or `npx -y tooldrawer`, so a session from a listing looks like any other session from that client. Website visits and later MCP sessions cannot be joined, by design.

## Agent use in the wild

`npm run report:agents` counts real agent use of ToolDrawer by agent client: who calls, which tool they pick, and whether the panel the call opened finished and saved. It compares the last 28 days with the 28 days before.

```sh
npm run telemetry:pull -- agents [--days 28]       # PostHog, read-only, into dist/telemetry/agents.json
npm run telemetry:pull -- agents-cf [--days 28]    # optional Cloudflare cross-check (needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID)
npm run --silent report:agents                     # Markdown tables
npm run --silent report:agents -- --json           # the same numbers as JSON
npm run --silent report:agents -- --scores         # also append score records to dist/scores/<commit>.jsonl
npm run --silent report:agents -- --demo           # synthetic example
```

The pull holds every `$mcp_tool_call`, every panel `td_run_started`, `td_run_finished` and `td_export`, and every `tooldrawer_local_run` in two rolling windows that end at the pull time. Each row has fixed labels and three random IDs (MCP session, call and run). Test traffic is kept and marked with the shared rule in [posthog-scope.mjs](../scripts/posthog-scope.mjs), so the report can show both counts. The report prints labels and counts only, never an ID. Delete the pull after review.

### Definitions

| Column | Meaning |
| --- | --- |
| client | `$mcp_client_name` mapped onto `claude-ai` (`claude`), `claude-code`, `claude-desktop`, `chatgpt` (`openai`, `chatgpt`), `codex`, `cursor`, `vscode` (`vscode`, `github-copilot`), `t3`, `other` (a known family with no label here, such as `grok`) and `unknown` (no name, or a name the Worker does not recognize). |
| sessions | Signed MCP sessions whose first `tools/call` falls in the window. This is the unit for "first calls". |
| repeat sessions | Sessions that made two or more calls. This is the unit for "came back". |
| one-off calls | Calls from a client that did not echo the session header (`session_evidence = request`). They cannot be followed, so they are not sessions. |
| find_tool, open_tool, direct | Calls by route (`search`, `open`, `direct`). Per-tool counts are in the second table. |
| panel offers | Calls that returned a panel (`outcome_category = panel`). |
| linked runs | Panel offers whose call ID came back on a card run ([Basic call link](#basic-call-link)). |
| ok, failed, cancelled, no end | The linked run's ending: `ready` or `step_complete`; `failed`, `timeout`, `blocked` or `empty`; `cancelled`; or no `td_run_finished` yet. |
| saved | The linked run started a save (`td_export` `browser_started` or `host_confirmed`, same `run`). |
| host app | The card's `host_app` on the linked run. MCP calls carry no host app, so it is known only through the join. |
| local package | `tooldrawer_local_run` by `agent` and `surface`. One install is one cache folder: `return_band = first` is a new install and `same_day`, `week`, `month` or `later` is a returning one. |

**What counts as an install.** Remote MCP has no install ID, by design: a signed session lasts 30 minutes and nothing survives between conversations ([Return within seven days](#return-within-seven-days)). So for hosted MCP the report counts sessions, and "repeat" means more calls in the same session, not a return visit days later. A client that opens a new session per conversation (ChatGPT does) shows one session per call. Only the local package measures return, through its opt-in `return_band`.

### How to read it

1. Read **Coverage** first. It says how much of the traffic the other tables can see:
   * *client reported its name* and *client known*: the share of calls with a client label. The rest is `unknown`.
   * *session followed*: the share of calls on a session that can be followed.
   * *join*: linkable panel offers that came back on a card run. Offers before `CALL_LINK_SINCE` (the first release whose basic cards send the call ID) do not count. A low join rate is a broken or blocked link (no card diagnostics, a host that drops tool metadata, a card that never rendered), not low completion. Completion rates are only as good as this number.
   * *panel runs carrying a call ID*: the card side of the join. A card sends the call ID only on the first run after a call, so later runs in the same panel stay unlinked.
   * *runs linked to a call outside the pull*: a card named a call ID the pull never saw. It should stay near 0.
   * *PostHog real calls / Cloudflare real calls*: PostHog delivery against the Worker's own count. Cloudflare can only drop audit traffic, so PostHog reads somewhat lower once debug browsers and the historical QA windows are left out.
2. Then read **By agent client**: each cell is `current (previous)`.
3. The last table shows real and test events side by side, so a QA burst cannot pass as adoption.

Every input is self-reported and none is authenticated. The team's own use without an audit mark counts as real. Use the [QA connector](#enable-independently) for test traffic.

### Score records

`--scores` writes one [score record](agent-loop.md#score-records) per client and measure for the current window: `check: "agents-wild"`, `source: "field"`, metrics `<client>.sessions`, `.repeat_sessions`, `.calls`, `.panel_offers`, `.linked_runs`, `.ok_runs`, `.saved`, `.join_rate` and `.ok_rate` (client `all` included), `coverage.client_known`, `coverage.session_followed`, `coverage.call_id`, `coverage.join`, `coverage.card_runs_with_call_id`, and `local.<agent>.<surface>.runs` and `.returning`. `at` is the pull time. Rates with no denominator are `null` with verdict `skip`. Save them past `dist/` with `npm run score:history -- save`.

### Scheduling

Nothing runs it on a schedule yet. A scheduled job would run, read-only:

```sh
npm run telemetry:pull -- agents && npm run --silent report:agents -- --scores && npm run score:history -- save
```

It needs the PostHog key (and the Cloudflare token and account ID for `agents-cf`) in that environment. A schedule is new infrastructure; see [Scheduling it](agent-loop.md#scheduling-it).

## Reading quality and performance

* `td_quality` supports 51 fixed checks. Examples include blank OCR pages, malformed caption times, empty masks, changed spreadsheet rows and unmatched receipts. Check definitions live in [the event schema](../src/worker/observability.js) and the tool implementations. Compare the same check over time. A single row may have several blank cells, so `issues_per_item` can exceed one. A suggested merge or an unmatched receipt can be correct. Verify accuracy with known examples.
* `td_feedback` allows one helpful or unhelpful vote per displayed result. Votes are self-selected and can refer to an intermediate step. Keep `step_complete`, `ready`, playback, `td_artifact` restoration and successful export distinct. Report corrections, regeneration and explicit retries separately from first attempts.
* `return_band` uses the last opted-in web visit day in UTC, stored locally and cleared on opt-out. It counts gaps between page views. A new browser or cleared storage can look like a first visit. Basic visits never set it. The navigation report uses the first observed view per visit.
* Run timings are optional. `load_ms` measures readiness, `import_ms` library import and `init_ms` setup that may include transfers. `download_ms` and `verify_ms` accumulate waits across requests, so parallel work can exceed wall time. Do not add the phases together. Check transfer size, backup source, threads, cached versus fresh audio, fallback and warm state when available. Direct execution omits shared transfer stats. For stage-by-stage loading, use [`td_model_load`](#model-loading).
* `heap_pct` is a coarse fraction of the JavaScript heap limit at the end of a run. Hidden-page state, long tasks and blocking time are best-effort diagnostics. Missing support leaves gaps. These fields cannot measure total memory, GPU utilization or prove a crash. For runs that stopped with no outcome, see [Runs that stop without finishing](#runs-that-stop-without-finishing).
* `voice_startup` is an A/A calibration. Eligible opted-in cold starts can receive either label with identical behavior. Saved preferences and routing decisions remain in effect. The analysis excludes visits observed in both groups and retains failures, missing outcomes and fallback costs. No experimental model change is enabled.

## MCP activity by hour

Run in Cloudflare Analytics Engine after the first enabled write. Use the [weighted count and time interval syntax](https://developers.cloudflare.com/analytics/analytics-engine/sql-reference/date-time-functions/) to allow for sampling. This query is a template for the live dataset.

```sql
SELECT toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS hour,
       index1 AS edition, blob1 AS method, blob2 AS route,
       blob3 AS tool, blob4 AS outcome, blob5 AS client,
       blob6 AS evidence, blob7 AS input_kind, blob8 AS top_match,
       sum(_sample_interval) AS requests
FROM tooldrawer_mcp
WHERE timestamp >= now() - INTERVAL '7' DAY AND blob9 NOT LIKE 'audit-%'
  AND index1 != 'server'
GROUP BY hour, edition, method, route, tool, outcome, client, evidence, input_kind, top_match
ORDER BY hour DESC, requests DESC
```

* Split public discovery documents from `tools/list`, `tools/call` and `resources/read`. A host can cache a resource, fetch it speculatively or never render it. Batch items count separately. The protocol does not establish who initiated a call, the agent's reasoning, or whether a human was present.
* For `tools/call`, compare `browse`, `search`, `open` and `direct`. Compare `no_matches`, negative JSON-RPC codes including `-32602`, and `panel_offered`. An HTTP 200 can contain an RPC error. Compare launch, text prefill and video link categories. No search string, link, prompt, tool arguments, conversation ID or result body is stored.
* Client family comes from the reported client name on initialize or an OpenAI/Claude request header hint. Neither is authenticated. Subsequent calls can be unknown. Do not join them by proximity, network or presumed identity.
* `blob9` is the release and `blob10` is batch/single or the discovery HTTP method. `blob11` is the QA run id on audit rows that name one, else empty. `double1` is Worker handler elapsed milliseconds, `double2` ready matches, `double3` HTTP status. Discovery-only numeric fields are placeholders. The Worker clock can have zero elapsed time within a compute step. Use browser timings for perceived delay.
* This dataset has no error name, error code, JSON-RPC code or argument shape for MCP calls. Use PostHog `$mcp_tool_call` for those.

### Server failures

A Worker failure on any route is recorded. An exception is rethrown unchanged. A 5xx that a route returns is recorded with `err_name = none` and `err_code` from the status (`http_502`, `http_503` and so on), and the reply is unchanged. YouTube caption lookups record unexpected failures themselves and still answer 503. A blocked or busy lookup is a known outcome and is not a server failure. Three sinks:

* **Cloudflare Analytics Engine**: every occurrence on a non-MCP route, one row with `index1 = 'server'` (below).
* **PostHog** [`td_server_error`](#td_server_error): non-MCP routes, rate limited.
* **Sentry**: every route, including `/mcp`, rate limited the same way. MCP calls already have their own Analytics Engine row and PostHog `$mcp_*` event, so an MCP failure adds only the Sentry issue.

| Column | Value |
| --- | --- |
| `blob1` | `server_error` |
| `blob2` | Route category: `home`, `page`, `tool_page`, `directory`, `asset`, `sample`, `health` (`/health` and `/api/status`), `discovery`, `events`, `panel_events`, `youtube`, `live_panel`, `compare`, `mcp`, `other`. The path itself is never kept. |
| `blob4`, `blob5` | `err_code`, `err_name` (`none` for a returned 5xx) |
| `blob3`, `blob6`–`blob8` | `none` |
| `blob9`, `blob10` | Release (`audit-<sha>` for audit probes), `error` |
| `blob11` | QA run id on audit rows that name one, else empty |
| `double3` | HTTP status: 500 for a thrown error, the returned status otherwise, 503 for YouTube |

```sql
SELECT blob2 AS route, blob5 AS err_name, blob4 AS err_code, double3 AS status, sum(_sample_interval) AS n
FROM tooldrawer_mcp
WHERE index1 = 'server' AND blob1 = 'server_error' AND blob9 NOT LIKE 'audit-%'
  AND timestamp >= now() - INTERVAL '7' DAY
GROUP BY route, err_name, err_code, status ORDER BY n DESC
```

Smoke probes write nothing.

#### Worker failures in Sentry

The Worker builds the same envelope as client events, with no Sentry SDK. It sends one when `SENTRY_DSN` is set and `APP_METRICS`, `MCP_POSTHOG` or `MCP_METRICS` is on, so a local `wrangler dev` with secrets stays quiet. The DSN is the browser project's, so filter on `runtime:worker`.

| Field | Value |
| --- | --- |
| `fingerprint` | `[route, err_name, status]`, such as `["discovery", "TypeError", "500"]` |
| `message` | `td_server_error <route> <err_name> <status>` |
| `tags` | `runtime: worker`, `route`, `err_name`, `err_code`, `status`, `kind` (`thrown` or `returned`) |
| `extra` | `repeats`: occurrences folded in since the last send for that key |
| `release`, `environment` | `RELEASE_SHA` (or `local`); `production`, `audit` for audit probes, `development` without a release |

Each isolate sends one event per route, name, code and status per minute and at most 20 per minute, like `td_server_error`. No URL, path, query, header, body, stack or error message is sent, scrubbed or not: a Worker error can echo request content, and the route, name, code and status are enough to group it.

#### Delivery failures

A failed send to PostHog or Sentry is counted per destination and class: `3xx` (refused redirect), `4xx`, `5xx`, `timeout` (3.5 s), `transport` (connection failed) and `build` (the payload or DSN could not be prepared). Keys are `posthog_<class>` and `sentry_<class>`. At least a minute after the first count, the next request on any route sends the counts as [`td_delivery_failures`](#td_delivery_failures) to PostHog. When any `posthog_*` count is in it, Sentry also gets a `warning` with fingerprint `["td_delivery_failures", "posthog"]`, tag `destination: posthog` and the counts in `extra`, so a PostHog outage shows up in Sentry and a Sentry outage shows up in PostHog. A summary that also fails is counted for the next minute. Counts are per isolate: an evicted isolate loses up to a minute. Probe requests never flush. The same request also flushes [`td_collector_rejects`](#td_collector_rejects), so a quiet collector still reports.

#### Workers Logs

[wrangler.toml](../wrangler.toml) enables Workers Logs with invocation logs off and query strings redacted. The only lines left are the Worker's own: `Telemetry delivery failed <posthog|sentry> <status or class>`. Every line marks a failure, so the head sampling rate is 1: sampling would drop exactly the lines worth reading, and normal requests log nothing. An uncaught exception still appears in Cloudflare's own exception record. `tests/observability-worker-failures.test.mjs` fails if a new `console.*` call appears in `src/worker/`. Keep log arguments to fixed labels and numbers.

#### Worker clock

Inside a Worker, `Date.now()` and `performance.now()` advance only when the isolate waits on I/O, as a timing side-channel defense. Pure CPU work reads as 0 ms. `$mcp_duration_ms` and `double1` are therefore honest wall time across awaited I/O, but most MCP handlers do no I/O, so they read about 0. The routes with real I/O (YouTube lookups, sample clips, assets) are not timed yet. They need no new clock: `Date.now()` read on each side of the `await` gives the upstream wait. Nothing reports that number today. Use browser timings for perceived delay.

## Event catalog

PostHog receives each client event as `td_` plus its name. The [collector](../src/worker/observability.js) validates every field. Labels come from [src/telemetry/vocab.js](../src/telemetry/vocab.js). An enum value outside its list rejects the whole event. The common envelope is `event`, `action`, `tool`, `surface`, `edition`, `visit`, `id`, `view_id`, `seq` and `elapsed_ms` (ms since the view started, up to 24 hours). `run` is optional.

The client API is in [src/ui/metrics.js](../src/ui/metrics.js). Every call is best effort, never throws and never changes product timing. Budgets reset with each new view. A consent change starts a new view.

| Event | Basic | Sentry | Client call | Budget per view |
| --- | --- | --- | --- | --- |
| `td_error` | Yes, without `err_msg` | Always | `reportError(stage, err, data)` | 25 |
| `td_model_load` | Yes | Never | `modelTimer(model_id, {backend, attempt, ...modelLabels(file, variant, library)})` | 80 |
| `td_panel` | Yes | Never | `panelEvent(action, data)` | 60 |
| `td_control` | No, rejected | Never | `control(id, data)` or `data-td-control` | 400 total, 80 per ID |
| `td_ttfv` | Yes | Never | `inputGiven()` and `firstValue()` | 100 |
| `td_run_hidden`, `td_run_closed`, `td_run_interrupted` | Yes | `td_run_interrupted` only, grouped by surface, tool, page load type and last stage | Automatic from `begin()`; `runStage(id, stage)` | Once per run each, 40 in all |
| `td_capability` | Yes | Never | [capabilities.js](../src/telemetry/capabilities.js) | One `snapshot` and one `adapter` per page; one `backend` per tool, model and backend |
| `td_server_error` | Worker only | Never | Worker | 20 per minute per isolate |
| `td_collector_rejects` | Worker only | Never | Worker | One summary per minute per isolate |
| `td_delivery_failures` | Worker only | When PostHog failed | Worker | One summary per minute per isolate |

The older events (`td_page_viewed`, `td_run_started`, `td_playback`, `td_export`, `td_host` and others) are described under [Product and reliability views](#product-and-reliability-views).

### `td_error`

One event per failure, with the original error object, reported before the page turns it into a friendly message. Action is the stage.

| Field | Values |
| --- | --- |
| action | An [error stage](#error-vocabulary) |
| `err_name`, `err_code` | Fixed [names and codes](#error-vocabulary) |
| `status` | HTTP status, 0–599, when known |
| `online` | `navigator.onLine` at the time |
| `model_id`, `backend`, `attempt` (≤ 10), `fallback`, `ms` | When the caller knows them |
| `load` | Model stages only: the load the error belongs to, when known. Its `td_model_load` events carry the [model and runtime labels](#which-model-and-runtime-ran). |
| `asset`, `transfer` | Which model file and how it arrived: `weights`, `tokenizer`, `lexicon`, `voice`, `runtime`, `other`; `stream`, `native`, `gzip`, `parts`, `cache`, `other` |
| `format`, `bytes_mb` | MIME major type (`audio`, `video`, `image`, `text`, `application`, `other`) and size in MB (≤ 1024) |
| `err_msg` | Detailed only. A scrubbed developer message, 1–160 characters. |

An identical stage, code and name within 2 seconds is dropped. Code that reports an error marks it with `Symbol.for("td.reported")`, so the drawer, Voice and Speech to Text runners skip it. The first three `script` and `promise` window errors per view also send `td_error`, alongside the existing `td_issue`. A `script` error with no thrown value from a file outside the page's origin sends neither and does not count toward the three. Browsers mute errors from other origins that way, and Firefox on iPhone injects scripts into every page; such an error has nothing to act on. Our own scripts are inline or load with CORS, so their errors keep the thrown value.

Sentry gets every accepted `td_error`:

* message `td_error <stage> <err_code>`, with `unknown` when there is no code
* fingerprint `[tool, stage, err_code]`
* tags: `stage`, and when present `tool`, `surface`, `err_name`, `err_code`, `backend`, `model_id`, `host_app`, `platform`, `browser`, `app_build`, `status`
* `extra.err_msg` for detailed reports only. No visit, run, view or call ID.

Sentry also still gets every `td_issue` and any other event whose action is `failed`, `timeout` or `blocked`, except `td_model_load`, `td_panel` and `td_control`. A model load failure reaches Sentry once, through its paired `td_error`.

### `td_model_load`

One timeline per cold model load. See [Model loading](#model-loading) for each engine.

| Field | Values |
| --- | --- |
| action | `start`, `fetch_start`, `fetch_done`, `cache_hit`, `cache_miss`, `verify_done`, `decode_done`, `session_created`, `first_infer`, `ready`, `failed`, `fallback`, `cancelled` |
| `model_id` | `kokoro`, `kokoro_compact`, `kitten`, `moonshine`, `whisper`, `parakeet`, `silero_vad`, `denoise`, `vision`, `segment`, `detect`, `ocr`, `embed`, `upscale`, `device_speech`, `yamnet`, `ner`, `translate`, `diarize`, `handwriting`, `face`, `other` |
| `backend` | `javascript`, `webgpu`, `wasm`, `webgl`, `other` |
| `load` | A random UUID for this one load. Every stage of the load carries it, including a `fallback` that retries on another backend. |
| `model_rev`, `model_variant`, `runtime` | Which pinned file, weight variant and library version the load used. See [Which model and runtime ran](#which-model-and-runtime-ran). |
| `ms` | Time since the previous mark. Worker-measured when the worker sent it. |
| `fetch_ms`, `verify_ms`, `decode_ms`, `session_ms`, `first_infer_ms` | Stage totals, carried on every later event of the load |
| `load_ms` | Start to `ready`, `failed` or `cancelled`, on the page clock |
| `cache` | `true` after `cache_hit`, `false` after `cache_miss` |
| `attempt`, `fallback`, `bytes_mb`, `asset`, `transfer`, `tool`, `run` | When known. `bytes_mb` is the size of the model files the session loads, not the bytes downloaded: a compact Kokoro download and a cache read report the decoded size. Downloaded bytes are `transfer_kb` on Text to Speech runs, detailed only. |
| `compact` | Kokoro on `ready`: which file served the model. `used` (the compact file downloaded and decoded), `cached` (browser storage, so nothing downloaded) or why the original downloaded: `off`, `download`, `hash`, `decode`, `size`, `memory`. `guard` comes only from older builds. Empty when the page has no verified delivery, such as a card without Web Crypto, and for the JavaScript Kokoro worker. |
| `mirror_fallback`, `fallback_reason` | On `ready`: a download host failed and a backup host served the file, with why (see [Fallback reasons](#fallback-reasons)). On `fallback`: why the load moved to the CPU, a lighter model or a backup source. |
| `err_name`, `err_code`, `status` | On `failed` |

After `ready` only one `first_infer` is accepted. After `failed` or `cancelled` nothing more is sent. `failed` is sent once and is paired with a `td_error` at the load's stage.

### `td_panel`

Chat panel lifecycle. See [Panel lifecycle](#panel-lifecycle).

| Field | Values |
| --- | --- |
| action | `mount`, `handshake_start`, `handshake_ok`, `handshake_failed`, `handshake_timeout`, `mode`, `backend_chosen`, `teardown`, `resize`, `theme`, `ticket`, `context_limit` |
| `mode` | `restricted`, `full`, `standalone` |
| `host_app` | A [host app](#host-app-detection) label |
| `handshake_ms`, `ms` | Handshake duration; time since navigation start, or time alive on `teardown` |
| `on` | On `ticket`: whether a reporting ticket arrived |
| `backend`, `gpu_vendor` | `gpu_vendor` is `apple`, `nvidia`, `amd`, `intel`, `qualcomm`, `arm`, `imagination`, `google`, `microsoft`, `other` or `none` |

`backend_chosen` and `context_limit` are in the vocabulary but nothing emits them yet.

### `td_control`

One event per press, committed edit or finished gesture. Detailed reports only. Basic reports reject it. The action is a control ID `<area>.<name>`. The full list is in [src/telemetry/controls/](../src/telemetry/controls/index.js), about 365 IDs.

A control is sent one of two ways, never both for one gesture: a `data-td-control="<id>"` attribute, which [interaction.js](../src/ui/interaction.js) sends on a trusted click, or an explicit `control(id, data)` call. An empty `data-td-control=""` blocks a parent tag from counting the same press.

Allowed data: `tool`, `on`, `rate_pct` (≤ 200), `position_s`, `jump_s`, `direction` (`forward`, `backward`), `drag`, `drag_ms`, `voice_id`, `requested`, `model`, `chars`, `chars_added`, `chars_removed`, `index` (≤ 100,000), `count`, `run`. Anything else is dropped. Numbers are rounded and clamped. Edits are sent as lengths from one editing session (focus to change), never the text. Sliders and scrubbers send one event per gesture. Held keys and arrow steps are coalesced. `voice_id` is a Kokoro voice, a `quick_*` voice, `device` or `other`. A system voice name never becomes a label.

| Area | File | What it covers |
| --- | --- | --- |
| `voice` | [voice.js](../src/telemetry/controls/voice.js) | Text to Speech: play, pause, replay, generate, speed, scrub and seek, sentence jump, voice picker, audition, samples, edits, model, save, copy, send, device-voice fallback buttons |
| `transcribe` | [transcribe.js](../src/telemetry/controls/transcribe.js) | Speech to Text: edit save and cancel, handoffs to Voice, Redact and Sort notes |
| `clean_audio` | [clean_audio.js](../src/telemetry/controls/clean_audio.js) | Empty on purpose. Clean Audio presses stay in `td_audio_control`. |
| `player` | [player.js](../src/telemetry/controls/player.js) | Shared audio transport: play, pause, scrub drag, seek, key seek, speed |
| `studio` | [studio.js](../src/telemetry/controls/studio.js) | File drawer shell (pick, sample, paste, cancel, retry, start over, replace), audio workflows (word marks, clips, speaker turns, subtitle cues) and the Audiobook and Listening Queue narrator and text edits |
| `workflow` | [workflow.js](../src/telemetry/controls/workflow.js) | Shared workflow cards: move up, result edits, review gate |
| `text_tools` | [text_tools.js](../src/telemetry/controls/text_tools.js) | Private Copy, Compare Estimates, Support Ticket, Listening Queue, Feedback, source search |
| `table_tools` | [table_tools.js](../src/telemetry/controls/table_tools.js) | Clean Contacts and Missing Receipts |
| `documents` | [documents.js](../src/telemetry/controls/documents.js) | Extract, Redact, Spreadsheet, review tools, quote check, review player |
| `image_tools` | [image_tools.js](../src/telemetry/controls/image_tools.js) | Fill Forms, Searchable PDF, Handwriting, Blur Faces, Product Photos |
| `vision` | [vision.js](../src/telemetry/controls/vision.js) | Cutout, Attention, Grab, Charts, Takes |
| `photos` | [photos.js](../src/telemetry/controls/photos.js) | Trace, Erase, Upscale, sticker |
| `board` | [board.js](../src/telemetry/controls/board.js) | Whiteboard corners and finish, note grouping |
| `video` | [video.js](../src/telemetry/controls/video.js) | YouTube caption search, jump and show more; Caption cue seek, TXT save, video render and video save; Clip play and set start or end from the playhead. Caption and Clip also use the `studio` IDs for SRT, VTT and WAV saves, cue edits, clip search, picks and typed points |
| `delivery` | [delivery.js](../src/telemetry/controls/delivery.js) | Open in browser from a failed chat save, large-file browser link |
| `host` | [host.js](../src/telemetry/controls/host.js) | Handoffs, open link, open site, send to chat |
| `panel` | [panel.js](../src/telemetry/controls/panel.js) | Tab audio link in a card |
| `app` | [app.js](../src/telemetry/controls/app.js) | App shell: drawer, switcher, voice mode, clear models, page drop and paste |
| `library` | [library.js](../src/telemetry/controls/library.js) | Tool library, favorites, recent tools, settings, card previews |
| `home` | [home.js](../src/telemetry/controls/home.js) | Homepage, setup sheet, demos, story moments, edit-by-words demo |
| `atelier` | [atelier.js](../src/telemetry/controls/atelier.js) | Site header, footer, search dialog, Actions menu, `/tools`, story page, samples |
| `extras` | [extras.js](../src/telemetry/controls/extras.js) | Tab audio, Add to chat dialog, tour, header switcher and sound toggle |
| `diagnostics` | [diagnostics.js](../src/telemetry/controls/diagnostics.js) | Diagnostics log Copy report and Clear |

Some controls deliberately overlap older events, such as `td_action_taken` for library picks and `td_export` for saves. Count tool picks with `td_action_taken` and `td_tool_opened`, and saves with `td_export`. Use `td_control` for the press-by-press timeline.

### `td_ttfv`

One per input. See [Time to first value](#time-to-first-value-and-speech-continuity).

| Field | Values |
| --- | --- |
| action, `ttfv_stage` | `first_words`, `first_audio`, `first_preview`, `first_result`, `export_ready`, `captions_ready`, `other` |
| `ttfv_ms` | Input to value, page clock, 0 to 86,400,000 |
| `setup_ms` | Audiobook and Listening Queue: input to the first shown step, page clock, 0 to 86,400,000 |
| `input_kind` | `file`, `drop`, `text`, `sample`, `prefill`, `mic`, `tab`, `link`, `paste`, `other` |
| `warm` | `true` when a model was already loaded and none loaded since the input; `false` when a load ran after the input; omitted when unknown |
| `cache`, `transfer` | From a model load after the input. Omitted on warm values. |
| `model_id`, `backend`, `run` | When known |

### Runs that stop without finishing

A run with `run_started` and no `run_finished` used to be only "unknown". A tab the browser kills for memory, common on iPhone with large models, looked the same as a person closing it. Three basic events now tell them apart. They carry fixed labels only, follow the same basic and detailed rules, GPC and DNT as every other event, and need `run`.

| Event | When | Action | Fields |
| --- | --- | --- | --- |
| `td_run_hidden` | The page turned hidden while the run was active. Sent at once with `keepalive`, because a hidden page may be frozen or killed. | Last stage: `work`, `load`, `read`, `decode`, `infer`, `output` | `run`, `ms` since the run started, `model_id`, `backend`, `heap_pct` where the browser has `performance.memory` |
| `td_run_closed` | `pagehide` while the run was active: the person closed the tab, reloaded or left. | Last stage | As above, plus `hidden` (was it hidden first) |
| `td_run_interrupted` | The next website load in the same tab and visit found a run with neither `run_finished` nor `pagehide`: the page died. | How this page loaded: `reload`, `navigate`, `back_forward`, `other` | `run` (the lost run's ID), `stage`, `elapsed_band` (`under_10s`, `under_1m`, `under_5m`, `under_30m`, `over_30m` since it started), `hidden`, `model_id`, `backend`, `heap_pct` last seen |

How to read them:

* A run with `run_closed` and no `run_finished` was left by the person, or by a reload they started.
* A run with `run_interrupted` was cut off without `pagehide`. `action = 'reload'` is the closest observable sign of a memory kill: Safari and Chrome reload a tab that crashed when the person returns to it. `hidden = true` means it died in the background.
* A run with neither stays unknown: the tab was closed after it crashed, the visit ID expired (30 minutes) or the run was in a chat card.
* The stage starts at `work`. Model loads move it to `load`, `ready` or `first_infer` to `infer`, and the first value to `output`, only forward. A tool can name its own stage with `runStage(id, stage)`.
* Chat cards send `run_hidden` and `run_closed` but never `run_interrupted`, because cards write nothing to web storage. A website page whose storage is blocked or partitioned sends the marks and silently skips the note.
* A note from another visit or consent period is dropped unsent. Basic and detailed runs never link.

```sql
SELECT properties.tool AS tool, properties.stage AS stage, properties.action AS loaded_by,
       properties.hidden AS hidden, properties.platform AS platform, count() AS runs
FROM events
WHERE event = 'td_run_interrupted' AND timestamp > now() - INTERVAL 7 DAY
GROUP BY tool, stage, loaded_by, hidden, platform ORDER BY runs DESC
```
### `td_capability`

What the device can do, and where each tool ran its model. [capabilities.js](../src/telemetry/capabilities.js) sends it. Every probe is best effort and never changes a decision.

| Action | When | Fields |
| --- | --- | --- |
| `snapshot` | Once per page, on idle after the first tool open that was reported. Nothing is probed while reporting is off. | `wasm_simd`, `wasm_threads` (`WebAssembly.validate` of a tiny module each, never compiled or run), `sab` (SharedArrayBuffer exists; `isolated` is already on every event), `storage_band`, `persisted`, `rec_audio`, `rec_mp4`, `rec_webm`, `canvas_stream` |
| `adapter` | Once per page, only when a tool asks for a WebGPU adapter. The request is shared through `requestAdapterOnce`, so the page asks once. | `gpu_adapter`; with an adapter `gpu_vendor`, `gpu_fallback` (software adapter), `gpu_f16` (`shader-f16`), `gpu_subgroups` (`subgroups`), `gpu_buf` (`maxBufferSize`), `gpu_bind` (`maxStorageBufferBindingSize`); without one `gpu_probe`: `null`, `timeout` (1.5 s) or `error`. `tool` and `model_id` name the first caller. |
| `backend` | Where a tool chose to run a model: once per tool, model and backend per page. A GPU run that falls back to the CPU sends a second record. | `model_id`, `backend`, `gpu_vendor`, and `cpu_reason` whenever the backend is not `webgpu` or `webgl` |

Values:

* `storage_band` (detailed only; quota tracks free disk space, so it stays out of basic traffic): `navigator.storage.estimate()` quota in decimal order-of-magnitude bands: `lt1g`, `1g` (1–10 GB), `10g`, `100g` (100 GB and up). `persisted` is `navigator.storage.persisted()`. Either is left out when the browser refuses, as an opaque card may.
* `gpu_buf`, `gpu_bind` (detailed only, to keep basic traffic coarse): power-of-two bands `lt128m`, `128m`, `256m`, `512m`, `1g`, `2g`, `4g` (4 GiB and up), each band from its value up to the next.
* `rec_mp4`, `rec_webm`: `MediaRecorder.isTypeSupported` for the two types video export tries ([video.js](../src/tools/video.js)). `rec_audio`: MediaRecorder exists, which Speech to Text and tab capture need. `canvas_stream`: `canvas.captureStream` exists.
* `cpu_reason`, first match wins: `save_data`, `slow_net` (2G or 3G), `low_ram` (under 8 GB), `ipad`, `mobile` (Android, iPhone, iPod; the voice player may use an iPhone GPU), `linux` (Linux and ChromeOS, where Mesa GPUs garble Kokoro) from the page; `no_webgpu` (no `navigator.gpu`), `no_adapter` (null, timed out, rejected or software adapter); `gpu_failed` (the GPU run failed and retried on the CPU); `small_model` (the small voice was chosen); `cpu_only` (the model runs only on the CPU here: Moonshine, the quick voices); `policy_other` (anything else).

Today the shared engine ([engine.js](../src/tools/engine.js)) records `backend` for Text to Speech, Audiobook, Speech to Text and the voice frame, which relays its choice and adapter summary to the outer page as `capability` notes. The `model_load` `fallback` for missing WebGPU now carries the calling tool and model instead of always `voice` and `kokoro`. Engines that always run on the CPU and never choose (the image, vision, Whisper and workflow workers) send no `backend` record yet; their `model_load` events already say `wasm`.

Why these are basic. Every value is a yes/no flag or one of at most seven bands, and the visit ID that groups them lasts 30 minutes at most, so they cannot follow a person between visits. Most flags follow from the browser and major version that basic already sends. The bands are coarse on purpose: browsers already round adapter limits into a few tiers, and the quota bands are a factor of ten wide because quota tracks free disk space. Nothing here sends an adapter's description, architecture or exact limits, an exact quota or usage, a codec list or a feature list beyond the two named features.

### `td_server_error`

Sent by the Worker when `APP_METRICS` or `MCP_POSTHOG` is on with a token, for non-MCP routes. Properties: `route` (the categories above), `err_name` (`none` for a returned 5xx), `err_code`, `status`, `repeats` (occurrences folded in since the last send), `release` and `audit_release`. `distinct_id` is `tooldrawer-worker`. Person profiles and GeoIP are off. Each isolate sends one event per route, name, code and status per minute, and at most 20 per minute. No URL, query, body, header or message.

### `td_collector_rejects`

Counts of refused reports, so silent loss shows up. Keys are `web_<reason>` for `/api/events` and `panel_<reason>` for `/api/panel-events`:

| Reason | Meaning |
| --- | --- |
| `schema` | Bad JSON, empty, not an array, more than 8 events, or no valid event |
| `rate` | 429 from the rate limit |
| `origin` | 403 from the origin check |
| `size` | 413, body over 8 KiB |
| `ticket` | Bad or expired card ticket |
| `method` | 405 or a non-POST card request |
| `type` | 415 content type |
| `config` | 503, rate limiter missing in a release |

Also `dropped_events` (single events dropped from an accepted batch), `msg_stripped` (`err_msg` removed) and `basic_stripped` (basic events that lost non-basic fields). `window_s` is the seconds since the first count. A summary goes out on the first collector request at least 60 seconds after the first count, then the counts reset. An idle or evicted isolate can lose its last minute. Probe requests and feature-off 404s are never counted.

### `td_delivery_failures`

Counts of failed sends from the Worker to PostHog and Sentry, keyed `posthog_<class>` and `sentry_<class>` with classes `3xx`, `4xx`, `5xx`, `timeout`, `transport` and `build`, plus `window_s`. `distinct_id` is `tooldrawer-worker`. See [Delivery failures](#delivery-failures).

## Error vocabulary

All lists live in [src/telemetry/vocab.js](../src/telemetry/vocab.js). Scrubbing lives in [src/telemetry/scrub.js](../src/telemetry/scrub.js), which has no imports so a worker can load it alone.

### Stages

| Group | Stages |
| --- | --- |
| Model | `model_fetch`, `model_cache`, `model_verify`, `model_decode`, `model_session`, `model_infer` |
| Input and work | `input_read`, `input_decode`, `run`, `output`, `export`, `playback`, `record` |
| Environment | `host`, `panel`, `mcp`, `worker`, `storage`, `network`, `ui` |
| Uncaught | `script`, `promise` |

An unknown stage becomes `ui`. For model failures the engine picks the stage from the fixed code first (storage codes are `model_cache`, hash and size are `model_verify`, format and parse are `model_decode`, `worker_*` is `worker`, session, GPU, Wasm and memory are `model_session`, network and module loading are `model_fetch`), then a stage hint from the worker, then how far the load got.

### Codes

| Group | Codes |
| --- | --- |
| Network | `fetch_failed`, `offline`, `http_400`, `http_401`, `http_403`, `http_404`, `http_408`, `http_410`, `http_413`, `http_429`, `http_4xx`, `http_500`, `http_502`, `http_503`, `http_504`, `http_5xx`, `cors_blocked`, `csp_blocked`, `redirect_blocked`, `connection_reset`, `dns_failed`, `tls_failed`, `stalled`, `timeout`, `aborted`, `blocked_by_client`, `module_load_failed` |
| Integrity and parsing | `hash_mismatch`, `size_mismatch`, `truncated`, `bad_format`, `decompress_failed`, `parse_failed` |
| Storage | `quota_exceeded`, `cache_unavailable`, `opfs_unavailable`, `idb_failed`, `storage_blocked` |
| Compute | `wasm_compile`, `wasm_memory`, `wasm_unsupported`, `simd_unsupported`, `threads_unsupported`, `webgpu_unavailable`, `webgpu_no_adapter`, `webgpu_device_lost`, `webgpu_oom`, `webgpu_validation`, `webgl_unavailable`, `webgl_context_lost`, `shader_compile`, `out_of_memory`, `worker_failed`, `worker_crashed`, `session_failed`, `inference_failed` |
| Media | `decode_failed`, `unsupported_format`, `audio_context_failed`, `autoplay_blocked`, `mic_denied`, `mic_unavailable`, `encode_failed`, `seek_failed` |
| Host | `host_timeout`, `host_refused`, `host_unsupported`, `sandbox_blocked`, `download_blocked` |
| Captions | `lookup_blocked`, `video_unavailable` |
| Generic | `cancelled`, `busy`, `empty_input`, `too_large`, `permission_denied`, `security_error`, `not_supported`, `invalid_state`, `unknown` |
| Local package | `invalid_input` |

New codes are appended to the list. Keep the existing order.

`classifyError` takes the first match: an HTTP status (`http_<code>`, `http_4xx`, `http_5xx`), an `err.code` that is already a fixed code, an AbortError that says "cancel", offline plus network wording, message rules, then name rules. Message rules cover the usual Chrome, Safari and Firefox wording for failed fetches, lost connections, DNS, certificates, blocked requests, failed module imports and JSON errors, plus WebGPU, Wasm memory, WebGL and session creation failures. Product code attaches fixed codes to its own validation errors (`bad_format`, `too_large`, `empty_input` and others) so they group without a message.

### Fallback reasons

A fallback is a load that switched to a backup and still worked: another download host, the original file instead of a compact one, the CPU instead of the GPU, or a lighter model. Each one says why with a fixed `fallback_reason` from `FALLBACK_REASONS` in [src/telemetry/fallback.js](../src/telemetry/fallback.js). That file has no imports. It is shared byte for byte with the local package (`scripts/sync-cli-shared.mjs`), so the website and the CLI use one list. Reasons are chosen from an error's fixed code and HTTP status, never its message.

| Group | Reasons | Chosen by |
| --- | --- | --- |
| Download host | `mirror_http_4xx`, `mirror_http_5xx`, `mirror_timeout`, `mirror_network`, `mirror_blocked` | `mirrorReason(code, status)` |
| Bytes | `hash_mismatch`, `size_mismatch`, `truncated`, `decompress_failed`, `decode_failed` | `mirrorReason` |
| Session | `out_of_memory`, `session_failed` | `sessionReason(code)` |
| GPU | `gpu_init_failed`, `gpu_oom`, `gpu_lost`, `gpu_runtime_error` | `gpuReason(code, running)`. `running` is true when the failure came during inference. |
| Anything else | `other` | |

Where each one is sent:

| Fallback | Event | Fields |
| --- | --- | --- |
| Download host switch in verified delivery ([delivery.js](../src/tools/delivery.js)): Voice, Speech to Text, the Whisper speech worker, Cutout, Erase, Handwriting | `td_model_load` `ready` | `mirror_fallback: true`, `fallback_reason` (the first switch in the load). Voice and Speech to Text detailed run events also carry both. |
| GPU to CPU retry in the shared engine | `td_model_load` `fallback` | `backend: wasm`, `attempt: 2`, `fallback: true`, `fallback_reason` (`gpu_*`). The paired `td_error` keeps `err_code`. |
| Grab's lighter segmenter after a failed session | `td_model_load` `fallback` | `fallback: true`, `fallback_reason` (`out_of_memory` or `session_failed`) |
| OCR's pinned language file to the library's source | `td_model_load` `fallback` | `attempt: 2`, `fallback: true`, `fallback_reason` (`mirror_*` or a bytes reason). The paired `td_error` keeps `err_code`. |
| Kokoro compact file to the original | `td_model_load` `ready` | `compact` (unchanged, see above) |
| Missing WebGPU, WebGL 2 accelerator, opaque-card worker | `td_model_load` `fallback` | `err_name`, `err_code` (unchanged) |

Both fields are basic. They are fixed labels from a short list, chosen from codes the basic `err_code` already reports, and they never carry a host name, URL, file name or message. Without them a field rise in mirror failures or GPU crashes would be invisible in default traffic, where most loads are reported.

Delivery serializes into workers, so it cannot import `mirrorReason`. Its own `hostFailure` gives the same answers from status, code and error name, and [tests/delivery.test.mjs](../tests/delivery.test.mjs) checks the two agree.

### Names

| Group | Names |
| --- | --- |
| JavaScript | `Error`, `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError`, `AggregateError`, `InternalError` |
| DOMException | `AbortError`, `TimeoutError`, `NetworkError`, `NotAllowedError`, `NotFoundError`, `NotReadableError`, `NotSupportedError`, `InvalidStateError`, `QuotaExceededError`, `SecurityError`, `DataError`, `EncodingError`, `OperationError`, `UnknownError`, `OverconstrainedError`, `DataCloneError`, `InvalidAccessError`, `TransactionInactiveError`, `ConstraintError`, `VersionError`, `ReadOnlyError`, `InvalidCharacterError`, `SyntaxErr` |
| WebAssembly | `CompileError`, `LinkError`, `RuntimeError` |
| WebGPU | `GPUValidationError`, `GPUOutOfMemoryError`, `GPUInternalError`, `GPUPipelineError` |
| ToolDrawer and SDK | `VoiceFrameTimeout`, `VoiceLoadError`, `SdkError`, `ProtocolError`, `FrameDenied`, `VoiceHandshakeError`, `VoiceSynthesisError` |
| Fallbacks | `DOMException`, `ErrorEvent`, `MediaError`, `CaptionError`, `other` |

### Scrubbing and limits

`err_msg` exists to tell two failures with the same code apart. `scrubMessage()` runs on the page, and the collector runs it again. Errors at the `host` stage never send a message, because a chat host can echo a filename or draft text in its own error. Scrubbing removes known patterns only: an unquoted name or sentence inside a message would survive, so keep user text out of thrown messages.

* Links become `<url>`, including `blob:`, `data:`, `file:`, `www.` and bare common domains.
* Emails become `<email>`.
* Quoted text in straight, curly or angle quotes becomes `<q>`.
* POSIX, Windows and `~/` paths become `<path>`.
* Runs of 8 or more hex digits and 24 or more base64-like characters become `<id>`.
* Numbers of 4 or more digits become `#`.
* Non-ASCII characters, quotes, backslashes and `@` become spaces. Whitespace collapses. The scrubber repeats until stable and caps at 160 characters with `~`.

The collector accepts `err_msg` only on `error`, only when `basic` is not true, and only for 1–160 printable ASCII characters with no `"`, `\`, `@` or `://`, no run of 8+ hex digits or 8+ digits, and no change when scrubbed again. Otherwise it drops just `err_msg` and keeps the event. Worker records keep up to 300 raw characters only until the page scrubs them. The local Diagnostics log keeps the scrubbed message even when reporting is off.

### What people see

When a local model fails to load, the shared engine picks the message from the fixed code, then appends ` (Code: <code>)`. A person can read the code to support, and it matches `err_code` in reports.

| Codes | Message |
| --- | --- |
| `fetch_failed`, `offline`, `timeout`, `stalled`, `connection_reset`, `dns_failed`, `tls_failed`, `http_408`, `http_429`, `http_5xx` and the listed 5xx codes | "Could not download the local model. Check your connection and try again." |
| `truncated` | "The model download was interrupted. Check your connection and try again." |
| Other `http_4*` | "The model server refused the download. Try again later." |
| `cors_blocked`, `csp_blocked`, `blocked_by_client`, `redirect_blocked`, `sandbox_blocked`, `security_error` | "This view blocked the model download. Open the tool in your browser." |
| `module_load_failed` | "Could not load the model code. Retry or open the tool in your browser." |
| `hash_mismatch`, `size_mismatch` | "The model download was damaged. Try again." |
| Storage quota | "There isn’t enough browser storage for the model. Free up space and try again." No code. |
| Anything else | "The local model stopped. Retry or open the tool in your browser." Code shown unless `unknown`. |

Frame errors and stall messages keep their own wording with no code. Retry and GPU-to-CPU decisions still use the older broad network check, so behavior did not change.

## Model loading

Each cold load sends one `td_model_load` timeline. Warm loads send nothing. `ms` on each mark is the time since the previous mark. Stage totals carry forward:

| Field | Meaning |
| --- | --- |
| `fetch_ms` | `fetch_start` (or start) to `fetch_done`. Can include library import and cache reads. |
| `verify_ms` | Integrity check time, where the engine marks it |
| `decode_ms` | Parsing weights into memory |
| `session_ms` | Runtime setup: ONNX session, Wasm compile or, for JavaScript Kokoro, waiting for the tokenizer and dictionary |
| `first_infer_ms` | First real result after `ready` |
| `load_ms` | Start to `ready`, `failed` or `cancelled`, page clock |

Do not add stages together. Work in parallel can overlap.

| Engine | `model_id`, backend | Stage sequence | Notes |
| --- | --- | --- | --- |
| Shared engine ([engine.js](../src/tools/engine.js)) for Voice, Speech to Text and the voice frame | `kokoro`, `kitten` or `moonshine`; `webgpu` or `wasm` | `start` → `fetch_start` → `fetch_done` → `cache_hit`/`cache_miss` → `session_created` → `ready` → `first_infer` | `fetch_start` ms is worker spawn and boot. `fetch_done` includes the library import from the CDN. A GPU failure that retries on CPU sends `fallback` with `backend: wasm`, `attempt: 2` and a `gpu_*` `fallback_reason` on the same timer. A download host switch puts `mirror_fallback` and its `fallback_reason` on `ready`, also through the voice frame. A background warm-up from fully cached weights is timed but has no `first_infer`. Helper engines that split a long transcript are not timed. |
| JavaScript Kokoro worker ([kokoro-js](../src/tools/kokoro-js/)) | `kokoro`, `javascript` | `start` → `fetch_start` → `cache_hit`/`cache_miss` → `fetch_done` → `verify_done` → `decode_done` → `session_created` → `ready` → `first_infer` | Timed in the worker and forwarded unchanged. `fetch_done` carries `bytes_mb`, `status`, `cache`, `asset` and `transfer`. `verify_done` is the streaming SHA-256 time. `decode_done` is weight parsing. `session_created` is the wait for the tokenizer and dictionary. `fallback` means the WebGL 2 accelerator broke and the engine moved to CPU. Weights from the in-card retry map arrive as `cache_hit` with `transfer: cache`. A Q8 model rebuilt from cached weights is `cache_miss` with `transfer: cache`. The forwarder has its own budget of 120 per page. |
| Kitten quick voices | `kitten`, `wasm` | `start`, `fetch_start`, `cache_hit`/`cache_miss`, `fetch_done`, `verify_done`, `session_created`, `ready`, `first_infer` | No abort signal, so no `cancelled`. |
| Moonshine (Speech to Text) | `moonshine`, `wasm` | Shared engine sequence | One timeline per cold load. Speech to Text no longer runs its own timer. The load starts when a file is chosen or a recording starts, alongside reading, decoding or capture, so it has no `first_infer`. For a recording, `start` comes before `td_run_started`. |
| Visual worker (Grab, Takes, Attention, Charts, Whiteboard) | `segment`, `vision`, `detect`; `wasm` | `start` → `cache_hit` or (`cache_miss` → `fetch_start`) → `fetch_done` → `verify_done` → `session_created` → `ready` → `first_infer` | Marks also cover warm prepares. `attempt` counts loads in one worker. A worker crash or 90 s silence fails the load at the stage after the last mark. |
| OCR (Tesseract) | `ocr`, `wasm` | `start`, `fetch_start`/`cache_hit`, `fetch_done`, `session_created`, `ready`, `first_infer` | Middle stages come from the library's status strings. If the pinned language file fails, a `td_error` with `fallback: true` and a `fallback` mark at `attempt: 2` come before the backup source. |
| Whisper speech worker (Caption, Clip, Clip Proof, Speaker Turns, Bleep, Edit Audio) | `whisper`, `wasm` | `start` → `fetch_start` → `fetch_done`, `session_created`, `ready` together → `first_infer` | Cold workers only. Stages come from the worker's loading statuses and its first window, so `fetch_done` includes the runtime import and `session_created` has no time of its own. A cancel before `ready` sends `cancelled`. |
| Workflow worker models | `ocr` (Handwriting), `segment` (Product Photos cutout), `translate`, `diarize`; `wasm` | `start` → `fetch_start` → `fetch_done`, `session_created`, `ready` together → `first_infer` | Stages come from the worker's status messages, so `fetch_done` through `ready` land at once. No cache or byte information. |
| Image and embedding workers ([inference.js](../src/tools/inference.js)) | `segment` (Cutout), `upscale`, `vision` (Trace, Erase), `embed` (Note Sorter and related-wording search); `wasm` | `start` → `fetch_start` → `cache_hit`/`cache_miss` → `fetch_done`, `session_created`, `ready` together → `first_infer` | Cold loads only. A job that spawns its worker starts the clock; a reused idle worker that still has to load starts it at its first "Loading" status and makes the run cold. `cache_hit` means every model file came from browser storage. A failure before `ready` is reported once at the worker's stage (`model_fetch` for a blocked download). |
| Blur Faces (BlazeFace) | `detect`, `wasm` | `start`, `fetch_start`, `fetch_done`, `session_created`, `ready`, `first_infer` | Main thread. |
| Denoiser (Clean Audio) | `denoise`, `wasm` | `start` → `fetch_start` → `fetch_done` → `session_created` → `ready` | `fetch_done` is the module import. `session_created` is Wasm compile and instantiate. `first_infer` comes from a separate timer around the first frame, so it has no `load_ms`. |
| YAMNet (Find Sound) | `yamnet`, `wasm` | `start` → `fetch_start` → `fetch_done` → `session_created` → `ready` → `first_infer` | `fetch_done` covers the runtime, Wasm files and weights (`bytes_mb: 4`). `first_infer` is the first 1 s frame. |
| Face Landmarker (sticker) | `vision`, `wasm` | `start` → `fetch_start` → `fetch_done` → `session_created` → `ready` → `first_infer` | `fetch_done` covers the bundle, Wasm and the 3.6 MB task file. |

### Which model and runtime ran

Every `td_model_load` carries a random `load` UUID. `modelTimer` makes one per timer, and `timer.load` returns it. A worker record forwarded with no ID gets a new one at `start`, and that tool's later stages for the same `model_id` share it. The tool's `td_run_finished`, `td_ttfv` and model-stage `td_error` events carry the tool's latest `load`, so a run joins the load that served it, warm or cold. A warm run names the earlier load. `td_run_started` carries no load, because a cold run's load starts after it.

Three fixed labels say exactly what ran. The collector accepts only the listed values, and the client sends any other string as `other`.

| Field | Values | Source |
| --- | --- | --- |
| `model_rev` | `<repo slug>-<first 7 hex of the pinned revision>`, such as `kokoro-82m-v1-0-onnx-1939ad2`. Tesseract, pinned by URL, uses its file's SHA-256. | Generated from [model-files.json](../src/tools/model-files.json) into [model-labels.js](../src/telemetry/model-labels.js) |
| `model_variant` | `fp32`, `fp16`, `q8`, `q4`, `q4f16`, `compact`, `other` | The weight file the session loaded. `compact` means a decoded compact download (`compact: used`). |
| `runtime` | `<library>-<version>`, such as `ort-1-23-2`, `transformers-4-3-2`, `kokoro-js-1-2-1`, `tesseract-6-0-1`, `mediapipe-vision-0-10-21`, `rnnoise-2025-1-5`; `tooldrawer-js` for the in-repo JavaScript Kokoro and Moonshine engines, whose version is `app_build` | Generated from the `package@version` pins in `src` |

`node scripts/model-labels.mjs` regenerates the labels. `npm run add-model` runs it after changing the manifest. [telemetry-model-identity.test.mjs](../tests/telemetry-model-identity.test.mjs) fails when the file is stale, or when a `modelLabels(file, variant, library)` call names a file or library that is not pinned. A version bump without regenerating fails the test instead of sending unknown labels.

| Engine | `model_rev` | `model_variant` | `runtime` |
| --- | --- | --- | --- |
| Shared engine, Kokoro | Kokoro | `fp32` on WebGPU, `q8` on Wasm, `compact` when the compact file served it | `kokoro-js-1-2-1` |
| Shared engine, Moonshine | Moonshine | `q8` | `transformers-4-3-2` |
| Shared engine and forwarded records, Kitten | none | none | `ort-1-22-0` |
| JavaScript Kokoro and Moonshine workers | Kokoro, Moonshine | `q8` | `tooldrawer-js` |
| Whisper speech worker, Cutout | Whisper, ormbg | `q8` | `transformers-4-3-2` |
| Workflow models (Handwriting, Product Photos cutout, translate, diarize) | TrOCR, ormbg, none, none | `q8` | `transformers-4-3-2` |
| Erase, Upscale, Trace, Note Sorter | migan for Erase, otherwise none | `q8` for the embedding model, otherwise none | `ort-1-23-2` |
| OCR (Tesseract) | tesseract | `q8` (the integer `best_int` file) | `tesseract-6-0-1` |
| Blur Faces, Face Landmarker | none | none | `mediapipe-vision-0-10-21` |
| YAMNet | none | none | `mediapipe-audio-0-10-21` |
| Denoiser | none | none | `rnnoise-2025-1-5` |

These four fields are basic. They describe the app's files and libraries, not the person or the input, and `load` is a random ID like `run`.

Related errors outside the timeline:

* WebGPU: once per page, on devices that would otherwise use the GPU, a `model_load` `fallback` with `webgpu_unavailable` or `webgpu_no_adapter` (null adapter, a 1.5 s timeout or a software adapter), labelled with the tool and model that asked. `gpu_vendor` comes from the adapter info. The adapter summary and the reason for the CPU are in [`td_capability`](#td_capability).
* Wasm compile blocked: once per page, `model_session` with `wasm_compile`, and the backend becomes `javascript`.
* Worker errors: `worker_failed` before boot (the page falls back to in-page work), `worker_crashed` after boot. In an opaque card, where Chrome never starts a module worker, the in-page fallback is expected: it is a `model_load` `fallback` with `execution: main`, `err_name` and `err_code`, not an error.
* Storage estimate refused in an opaque card: a `lifecycle` `storage_blocked` with `err_name` and `err_code`, not an error. Elsewhere it stays a `storage` error.
* Cached files: a bad cached entry is deleted and reported as `model_verify` with `hash_mismatch` or `size_mismatch`. Cache open and write failures are `model_cache`.
* Cancels and skipped uncached downloads are never errors.

Known gaps:

* The shared engine never marks `verify_done` or `decode_done`. Delivery verifies while streaming.
* Forwarded worker notes in the shared engine carry main-thread arrival time.
* There is no worker spawn stage. It shows as the `ms` of `fetch_start`.
* Loads started by a prepare or warm-up have no `first_infer`.
* What Changed?, Wrong Client Check, Fit This Thread and Private Copy jobs in `infer()` still have no load timer. Their warm state is only visible through the drawer's own flag.
* `face`, `handwriting` and `ner` are in the vocabulary but unused. Face Landmarker reports `vision`, and Handwriting reports `ocr`, shared with Tesseract.
* Native fetch integrity in cards without Web Crypto cannot tell an integrity failure from a network failure. Both read as `fetch_failed`.
* A load that falls back reports under both backends, with one `load` ID. Count distinct `load` values for distinct loads. Earlier builds send no `load`.
* `model_rev` covers only files in `model-files.json`. Models pinned by revision in source (the visual worker, Kitten, YAMNet, BlazeFace, the embedding, upscale, trace, translate and diarize models) send no `model_rev`; their version is `app_build`. The visual worker sends no labels.
* `model_variant` is left out where the file name does not say it (Erase can be served a compact or the original file; delivery does not report which to the page). A Kokoro model read from browser storage (`compact: cached`) keeps its dtype variant, since storage can hold either file.

## Panel lifecycle

`watchPanel` in [src/ui/panel-app.js](../src/ui/panel-app.js) observes every chat panel build. It never changes the connection result.

| Action | When | Fields |
| --- | --- | --- |
| `mount` | Panel module starts | `ms` since navigation start |
| `mode` | Right after mount | `standalone` (top level), `restricted` (framed and Wasm compile blocked), `full` (framed, compiles) |
| `handshake_start` | Connection to the host begins | |
| `handshake_ok` | Connection resolved | `handshake_ms`, `host_app` |
| `handshake_timeout` | Still pending after 10 s, or rejected with a timeout. Once. | `handshake_ms` |
| `handshake_failed` | Rejected otherwise | `handshake_ms`, plus a `td_error` at stage `host` |
| `ticket` | `on: false` at `handshake_ok` when no ticket has arrived; `on: true` when one arrives. Once each. Never carries the ticket. | `on` |
| `theme` | Host theme changed | At most 6 per page, coalesced per 5 s |
| `resize` | Frame width or host display mode changed | At most 12 per page, coalesced per 5 s |
| `teardown` | Host teardown or `pagehide`, whichever comes first | `ms` alive |

`mount`, `mode`, `handshake_*` and `ticket` usually happen before reporting starts. The panel keeps up to 16 of them in memory and replays them to each new reporting view with their original timings. `resize`, `theme` and `teardown` are not replayed. SDK and protocol errors go to `td_error` at stage `host`. Host request failures use `host_timeout`, `host_unsupported` or `host_refused`.

### Host app detection

`host_app` comes from [src/telemetry/host-app.js](../src/telemetry/host-app.js). Every input is self-reported. Treat it as a hint. Rules apply in order:

| Signal | `host_app` |
| --- | --- |
| Frame protocol `sand-mcp-app:`, or client name contains "grok" | `grok` |
| Origin `*.oaiusercontent.com`, client name "chatgpt" or "openai", or a ChatGPT user agent | `chatgpt_ios` or `chatgpt_android` on a phone with a ChatGPT agent or webview; `chatgpt_desktop` for a desktop ChatGPT agent or Mac webview; else `chatgpt_web` |
| Origin `*.claudemcpcontent.com`, client name "claude", or a `Claude/` user agent | `claude_ios` or `claude_android` on a phone with a webview or `Claude/` agent; `claude_desktop` for Electron or `Claude/` on desktop; else `claude_web` |
| Client name "t3", "t3 code" or "t3-code" | `t3` |
| Client name contains "cursor", "codex", "vscode" or "visual studio code" | `cursor`, `codex`, `vscode` |
| Anything else in a frame | `other` |
| Top-level page | `browser` |

A webview is an iOS WebKit agent without `Safari/`, an Android agent with `; wv)` or an old `Version/x Chrome/` pair, or a Mac WebKit agent without a Safari, Chrome or Firefox token. `os_major` comes from the user agent. macOS is always 0, because browsers freeze it at 10.15.

## Time to first value and speech continuity

`td_ttfv` measures the time from a person's input to the first useful result they can see or hear. It is basic, so it arrives by default. A new input re-arms the clock. Later milestones for the same input are ignored. Arming is local and survives a consent change, so a card whose diagnostics start after the prefill still reports.

A chat prefill alone does not start the clock. Tools wait for the person. The clock starts at Generate, Continue, Set up chapters or Get transcript, and the input is labeled `prefill`. The drawer's `td_run_started` for that input also says `prefill`. Later workflow steps from buttons inside a result do not re-arm. Retry keeps an unfinished clock.

Audiobook and Listening Queue wait for narration, so their clock stays open through those later steps. Their chapter or section list, the Make audiobook run and any save before listening do not end it. The first earlier milestone is kept as `setup_ms`. The clock ends when a chapter starts playing, so `ttfv_ms` includes time spent editing chapters and choosing a narrator. Chapters can play while Make audiobook is still rendering, so the value often arrives before that run finishes. The narrator starts loading when the chapter list appears, and the start of chapter 1 renders ahead, so the tool's `model_load` events can come before the narration run. Its `run` is the narration run. An input that is never played sends no first value. Earlier releases reported `first_result` for these tools when the list appeared, after about 50 ms, and until December 2026 a chapter could only play after the whole book was rendered.

| Tool | Inputs | First value |
| --- | --- | --- |
| Every file drawer (all 41 live tools, including workflows) except the two below | `file`, `drop`, `paste`, `prefill`, `sample`, `other` (handoff) | `first_result`: first shown result, else work completion |
| Audiobook, Listening Queue | As drawers | `first_audio`: a narrated chapter's clock moved past its start while playing. `setup_ms`: input to the first shown step (Audiobook chapter list, Listening Queue section list). |
| Clean Audio | As drawers | `first_preview`: cleaned comparison ready to play |
| Caption | As drawers | `captions_ready` |
| Text to Speech | Each Generate: `text`, `sample`, `prefill` (unedited chat text) | `first_audio`: playback started, streamed or full take. `warm` means the engine was ready at Generate. |
| Speech to Text | `file`, `drop`, `sample`, `mic`, `tab`, `other` | `first_words`: first draft text in a multi-chunk run, else the final transcript. A clip longer than one chunk first drafts its opening 4 to 8 seconds. Empty and failed runs send nothing. `warm` means Moonshine was ready at the input, including after a background warm-up. A recording's clock starts at Stop. Its model loads during capture, so a load that finished before Stop counts as `warm`. A Retry after a failed recording keeps the clock from when Stop was pressed. |
| YouTube Transcript | `link`, `prefill`, `paste`, `tab` | `captions_ready` for lookup or paste, `first_words` for tab audio |
| Any tool except Audiobook and Listening Queue | — | `export_ready` when a saved file is the first result |

Text to Speech continuity is on `td_run_finished` for `ready` and `cancelled` runs that streamed:

* `gaps`: audible gaps. Buffering stalls plus late phrase joins, where a phrase was scheduled after the previous one ended. The first phrase after a start or resume is not a gap.
* `gap_ms`: total gap time. `gap_max_ms`: the longest gap.

Runs that did not stream omit them. Scheduling is unchanged. `first_ms` (first sentence ready) and the playback `started` `ms` keep their meaning.

Audiobook and Listening Queue report the same three fields on the Make audiobook run's `td_run_finished` (`step_complete` or `cancelled`) when any chapter streamed before its WAV was ready. A stall counts when a playing chapter runs out of rendered sentences, or when the next chapter cannot start as the previous one ends. Waiting after Play or after a seek is not a gap. Playback after the run finishes uses each chapter's WAV and is not counted.

Baseline for Text to Speech first sound, from the last 7 days before this change: ChatGPT desktop p50 0.37 s; Claude iPhone p50 3.6 s, p90 8.9 s; Grok iPhone on the CPU path 8.7 to 16 s.

Known gaps:

* Device-voice fallback and the restricted in-card audition do not report a first value.
* A drawer's first shown result can be a question step, such as choosing a column. It still counts.
* `warm` for drawers depends on model timers or the drawer's own flag. Models loaded through untimed `infer()` calls are visible only through the flag. A job that has to load a model is never warm, even on a reused worker.
* On the iPhone native queue in Grok, only stalls count as gaps. There is no phrase-join timing.

## See your own sessions

### Diagnostics log

Every page keeps the last 300 telemetry entries in memory. That includes events never sent because reporting is off. The log is never stored and never sent.

* In a chat card: **Device & privacy → Diagnostics log**.
* On the website: add `?td_debug=1` to any page address. A collapsed **Diagnostics log** appears at the end of the page. `?td_debug=0` removes it.

The view shows the build, host app, platform, browser, backend and GPU vendor, the reporting level, and 8-character visit and view prefixes. Below that come errors (newest first, with scrubbed messages), model loads grouped per load with each stage's ms, and the last 100 events. **Copy report** puts a plain-text report on the clipboard. If the host blocks the clipboard, the report appears selected in a text box. The report passes every value through the scrubber again and shortens run IDs. It includes the page-open time in UTC, to line up with server events. **Clear** hides entries up to now in that view only. Both buttons send a `td_control` when detailed reporting is on.

The debug flag is website only. It sets `localStorage["td-debug"] = "1"` and adds `debug: true` to every event from that browser. It never turns reporting on. Panels never read it. Turning basic diagnostics off at `/privacy#usage` also clears it.

### `npm run analytics:sessions`

[scripts/analytics/sessions.mjs](../scripts/analytics/sessions.mjs) prints one visit as a timeline. It is offline: no token and no network.

1. Note the visit prefix from the Diagnostics log, or open the site with `?td_debug=1`.
2. Print the query: `npm run --silent analytics:sessions -- --query [filters]`. Run it through the PostHog connector on project 817129. It returns every `td_*` event of the matching visits plus the `$mcp_*` events whose `call_id` appears in them, ordered by visit, view and sequence.
3. Save the response in ignored `dist/sessions.json`. Run `npm run --silent analytics:sessions -- dist/sessions.json [filters]`. Add `--json` for machine-readable output.
4. For the server side, `--cf` prints Cloudflare Analytics Engine SQL per minute. That dataset has no visit or call ID. Line it up by time, tool and client.

| Filter | Meaning |
| --- | --- |
| `--debug` | Visits with `debug: true` |
| `--visit <uuid or 8-char prefix>` | One visit |
| `--host <host_app>` | One host app |
| `--tool <id>` | Visits that used a tool |
| `--errors` | Visits with `td_error`, a failed model load or a failed, timed out or blocked run |
| `--since 2h`, `24h`, `7d` | Time window (default 24h; m, h or d) |
| `--release <sha or local>`, `--no-local` | Release filter. Nothing is excluded by default. |
| `--limit <n>` | Visits, 1–200 (default 20) |

The reader rejects more than 20,000 rows or a next page. Keep exports private and delete them after use.

Example with made-up data:

```text
$ npm run --silent analytics:sessions -- dist/sessions.json --visit 3f9a2c1e
== visit 3f9a2c1e  2026-12-17T14:02:11.000Z  views=1
   host_app=claude_ios  platform=ios/18  browser=safari/18  app_build=1a2b3c4  backend=wasm  surface=panel  release=1a2b3c4
   -- view 7d41b0aa
    +0.0s  td_panel mount  mode=restricted ms=412
    +0.4s  td_panel handshake_ok  mode=restricted handshake_ms=380
    +0.4s  td_panel ticket  mode=restricted on=true
    +2.1s  td_run_started script  tool=voice run=a1b2c3d4
    +2.2s  td_model_load start  tool=voice model_id=kokoro attempt=1
    +9.8s  !! td_error model_fetch  err_name=TypeError err_code=fetch_failed tool=voice model_id=kokoro online=true
    +9.8s  !! td_model_load failed  err_name=TypeError err_code=fetch_failed model_id=kokoro load_ms=7600
    +9.9s  !! td_run_finished failed  tool=voice run=a1b2c3d4
   summary: first error +9.8s td_error model_fetch err_name=TypeError err_code=fetch_failed (3 total)
   models: kokoro→failed   runs: 1 started, 1 failed
```

Read it top down. The card connected in under half a second and got a ticket. The model download failed after 7.6 s while the device was online, so look at the network path and transfer kind before the engine. Failures are marked `!!` (red in a terminal), with the error fields first.

Gaps: offsets come from the PostHog timestamp, so events in one batch share a time. `seq` still orders them. `elapsed_ms` is in the export but the reader does not use it yet. Server calls join only by `call_id`, so calls without a panel run are counted as unmatched. A visit that spans the window edge shows only its in-window events.

## Product and reliability views

The [collector](../src/worker/observability.js) defines the allowed fields. PostHog receives `td_` events with schema version 1, a release and a visit as distinct ID. Person profile processing and GeoIP are disabled in the payload. Filter to ToolDrawer events and exclude release `local` for production views. Keep tests in their own view.

| Event | What to compare |
| --- | --- |
| `td_page_viewed`, `td_action_taken`, `td_tool_opened` | Home, web app and panel. Tour skips, live cards, setup, copy-on-open, drawer search hit or miss, switches and library visits. Only instrumented controls count. |
| `td_host` | Connected host capabilities, input and result notifications, cancel, teardown and context acknowledgment. `input` and `result` carry `chars`, the length of the supplied text. Inputs and results can describe the same call. Acknowledgment cannot establish model consumption. |
| `td_run_started`, `td_run_finished` | Group by run. Split sample from script, file, mic, tab, pasted text or captions, unedited chat text (`prefill`) or caption lookup. Keep cancellation, failure, timeout, blocked, empty and missing endings visible. The workflow field links related steps and exports in the current visit. Generic drawer steps record `step_complete` even when review is still needed. |
| `td_playback`, `td_export` | Browser playback accepted, playback blocked, export requested, browser download initiated, chat confirmation, refusal, timeout or unconfirmed. None proves listening or durable disk persistence. A failed chat save also sends `td_error` at stage `export`. |
| `td_issue` | Script and promise failures and interrupted recordings. Sentry also receives failed, blocked and timeout outcomes. Separate recoverable conditions from crashes. |
| `td_error`, `td_model_load`, `td_panel`, `td_ttfv` | See the [event catalog](#event-catalog). |

For a daily review, count distinct observed starts by release, tool, surface, source and browser. Join endings by run and keep missing ends unknown. Split fallback recoveries from first-try results. Report the median and 95th percentile of successful latency alongside failures. Avoid ranking groups with few samples. Since basic diagnostics are now on by default on the website, compare basic and detailed volumes separately across this release.

* Text to Speech reports requested and final model when available, warm state, GPU fallback, execution path, first segment time, compute time, sentence count, reuse and output seconds. A Kokoro `run_finished` with `ready` carries `compact`, also on a warm run whose model loaded before Play, and `td_voice_load` `ready` carries it for a load inside the run. Split recordings and cached audio from fresh synthesis. A mixed take's full duration includes reused segments.
* For Read Aloud, use [the Voice verification runbook](voice-verification.md) and the weekly report's `chatgpt_voice` counts. Group by release, visit and run. A stream can start before a take is ready. A ready run without playback may be save-only. `web_audio` and `stream` observe clock advance in the new code. On release 372c42f streaming measured scheduling and reported on completion. `media` means the browser accepted Play. None proves audibility. Keep timed starts separate from blocks, recoveries and the ChatGPT `paused`, `resumed`, `replayed`, `seek`, `speed` and `ended` actions. A control action may include `rate_pct` (125 means 1.25×). Old panels can report controls as extra starts even when the Worker has been upgraded.
* The media players in Caption, Clip, Clip Proof, Speaker Turns, Bleep, Edit Audio, Find Sound, Audiobook chapters and Clean Audio send basic `td_playback` with `player: media` from the element's own events ([playback.js](../src/tools/playback.js)). `started` is the first `playing` of a source, then `resumed`, or `replayed` after `ended`. `started`, `resumed` and `replayed` carry `ms` from the play request. `paused` skips the pause at the end and a player being cleared. `seek` is one report per burst (a drag, arrow keys, native controls or a tapped time), 800 ms after the last move, with `direction` and `jump_s`. Moving the playhead before the first play sends nothing. `stalled` and `recovered` (with `stall_ms`) come from `waiting` and the next `playing`. `speed` follows a rate change. Every report has rounded `position_s` and `rate_pct`, and the tool's latest `run`. At most 150 per tool per view. Clip pauses itself at the end of a range, which reports `paused`. An Audiobook or Listening Queue chapter played before its WAV is ready reports `player: stream` until it pauses or ends, with `started` timed from Play to sound and `stalled` and `recovered` when rendering falls behind. It stays one source when the WAV arrives, so the next play is `resumed`. These players never report `blocked`. A rejected play is a `td_error` at stage `playback`.
* Transcribe reports decoding and model stages, source seconds, processed seconds, completed and empty chunks and compute time. Its runs and input errors always carry `backend: wasm`. Basic reports keep `audio_s`, `compute_ms` and the stage timings, but not `processed_s`, `processed_ms`, `chunks`, `empty` or `words`. The draft preview of a long clip's opening seconds is left out of chunks, processed time and compute time. Sum processed_ms once per run and divide by 60,000 for observed minutes. The dashboard uses processed_s rounded per run. Pasted and fetched captions have no local inference minutes. Processed audio can be silent.
* GPU availability indicates the WebGPU API exists. Backend is the selected runtime. Neither establishes exact GPU hardware, VRAM, utilization or operator placement. Browser major version, OS family and major version, host app, rounded RAM and core counts, viewport band, touch, isolation, data saver and Worker support help narrow regressions. Missing or zero capability data can mean unavailable.

## Dashboards

The scripts below define every chart offline. Running one prints its definitions. [posthog-publish.mjs](../scripts/posthog-publish.mjs) saves them all:

* `node scripts/posthog-publish.mjs` lists each dashboard and its charts with no network.
* `POSTHOG_PERSONAL_API_KEY="$(security find-generic-password -s posthog-personal-api-key -w)" node scripts/posthog-publish.mjs --check` runs every query against project 817129 over the chart's own window and reports which charts would be created or updated, and why (`[query]`, `[description]`, `[dashboards]`). It writes nothing. For each chart it prints the non-zero points or rows and, for a trend, the events behind it (the same series counted with `math: total`): `with data`, `N events, all 0` (a p90 or sum over events that all read 0, which is data) or `empty` (no events at all). The last line counts them.
* The same with `--apply` creates or updates each chart and dashboard by name, attaches it to its dashboards without removing others, and orders the top dashboard. A second run reports every chart unchanged. Nothing is deleted. A chart whose query fails is skipped.
* `--apply --prune` also takes parked charts off the five managed dashboards. The insight stays saved, and dashboards the publisher does not manage keep it.

The key needs insight, dashboard and query access. Read it inline as above and never write it to a file. PostHog limits insight descriptions to 400 characters; the publisher refuses longer ones.

**No dead charts.** Every published chart must show production data. A chart whose query cannot return any today is **parked**: its definition stays in the script with `park(def, reason)` from [posthog-scope.mjs](../scripts/posthog-scope.mjs), the publisher skips it, and `--check` prints it with its reason and whether a saved copy still sits on a dashboard. Restore it by removing `park(...)` once `--check` shows its events. Parked charts:

| Parked chart | Reason |
| --- | --- |
| Text to Speech, Speech to Text and Audio Enhancer controls; Website actions; Controls used; Controls · Most used per tool; Outcomes · Unmet search intent, Result feedback, Unhelpful feedback by tool, Quality check issues, Return frequency, Retries by tool | Detailed (opt-in) events only (`td_audio_control`, `td_action_taken`, `td_control`, `td_feedback`, `td_quality`, `return_band`, `retry`). |
| MCP · Audio Enhancer calls | Server events need no opt-in. Restore when `--check` shows calls. |
| MCP · Processing time | `$mcp_duration_ms` reads 0 ([Worker clock](#worker-clock)). |
| Voice · Recovery clues | Regenerated and restored takes are detailed only. Restore when `--check` shows data. |

Two charts were fixed instead: **Transcription seconds** sums `audio_s` (basic) instead of `processed_s` (detailed only), and **Text to Speech longest gap p90 by client** says that 0 means no gap.

Every chart, table, export and offline report excludes test traffic through one definition, [posthog-scope.mjs](../scripts/posthog-scope.mjs): `release = local`, any `audit_release`, `debug = true` and the historical QA windows, for every tool. `tests/test-traffic-scope.test.mjs` fails if a script writes its own copy.

| Script | What it defines |
| --- | --- |
| `node scripts/people-dashboard.mjs` | The top dashboard, [ToolDrawer — what people do](https://us.posthog.com/project/817129/dashboard/2524164): two new tables (runs started, finished and failed by tool; MCP calls by client and tool) plus nine charts shared with the dashboards below. |
| `node scripts/telemetry-dashboard.mjs` | 35 product trend tiles, 30 published and 5 parked. New since this change: errors by stage, reason and host app; model load failures; model fallbacks by GPU vendor; panel handshakes; panel mode; controls used; time to first value p50 and p90 by tool, client and device class; Text to Speech first sound and first words ready p50 and p90 by client; gaps per streamed run; longest gap p90 by client. |
| `node scripts/mcp-dashboard.mjs` | 21 MCP tiles, adding errors by reason and outcome categories; 19 published and 2 parked. |
| `node scripts/app-health.mjs` | 19 HogQL tables: 6 health, 7 diagnostics (one parked) and 6 time-to-first-value. |

The diagnostics tables (last 7 or 30 days):

| Table | Dashboard | Shape |
| --- | --- | --- |
| Errors · Stage, reason and host app | Outcomes | Stage × code × host app: errors, visits, tools, offline, latest build |
| Models · Loading stages by engine and host app | Outcomes | Model × backend × host app: reports and p50/p95 ms per stage, load p50/p95, cache hits, failures, fallbacks, cancels |
| Models · GPU to CPU fallback by GPU vendor and platform | Outcomes | GPU loads, fallbacks, fallback percent, GPU and CPU ready |
| Panels · Host handshake and mode by host app | MCP | Mounts, handshakes, ok, failed, timed out, ok percent, handshake p50/p95, mode counts |
| Controls · Most used per tool (parked) | Usage | Tool × control × surface: uses, views, runs |
| MCP · Call errors by reason and argument size | MCP | Tool × code × outcome category × largest argument band |
| MCP · Latency and error rate by tool | MCP | Calls, errors, error percent, p50 and p95 handler ms. Handler ms reads 0 for calls that wait on no I/O ([Worker clock](#worker-clock)) |

The time-to-first-value tables are: by tool and stage; by client (host app × input kind); by device class (device class × platform × backend); Text to Speech time to first words by client; gaps while streaming; and the longest gap distribution. Each shows inputs, p50 and p90, warm p50, cold p50 and p90, and cold-from-cache counts where they apply. The baseline figures above are in their descriptions.

All tables exclude test traffic: `release = 'local'`, audit releases, debug browsers and known QA windows. Booleans are compared as text so typed and string values both match. Every query ran without error against the live project on 2026-12-17.

## What did someone do with an audio tool?

Start with the question you want to answer. A server request, a control press and a completed export each have their own signal.

| Question | PostHog evidence |
| --- | --- |
| What did the chat request? | On `$mcp_tool_call`, `audio_tool` resolves direct calls and `open_tool` aliases to `voice`, `transcribe` or `clean-audio`. `audio_start` distinguishes `chat_text`, `sample`, `local_input`, `youtube_link` and `none` for a rejected call. A link can take the user to YouTube Transcript. |
| Did they use a sample or their own input? | Read the action on `td_run_started`. The request gives the initial state. Someone can change it before starting. |
| Did they customize speech? | Text to Speech reports voice previews and changes, sample selection, edits and model choices in `td_audio_control`, and per press in `td_control` (`voice.*`). Voice changes count once per picker opening and typing once per editing session. Use `td_playback` for speech playback, seeks and speed changes during playback. |
| Did they check the transcript? | Speech to Text reports recording controls and original audio play, pause, seek and end. `documents.review_player_*` controls add positions and drag shape. A pause can come from the operating system. Check `td_action_taken` for copy and `td_export` for TXT. |
| Did they compare the result and keep it? | Clean Audio reports playback controls, changes of track, pause shortening, undo and the version chosen for export or transcription. `save_clean` records a press. Check the matching `td_export` for the download outcome. |
| Did they listen to a clip, caption or edit? | Caption, Clip, Clip Proof, Speaker Turns, Bleep and Edit Audio send `td_playback` (`player: media`) at the basic level: starts, pauses, seeks and ends of their own players, joined by `run`. Detailed reports add the `player.*` and `video.*` presses. |

The [allowed labels](../src/worker/observability.js) contain no typed text, transcript, audio, filename or link. Detailed controls require opt-in. Basic diagnostics exclude them. An action before a run can lack a run ID. Generic `td_interaction` events can cover the same gesture, so keep them out of control counts. A Clean Audio play press records intent. Speech to Text observes the player event. Neither proves someone heard the audio.

Join an eligible panel start to a server request by `call_id`, then join controls and exports by `run`. An ordinary website visit has no MCP call. Use `view_id` and `seq` to order events within a view. Count a missing observation as unknown. A browser download can still be cancelled and a host acknowledgment cannot verify a file on disk.

This read-only query counts distinct observed Clean Audio runs at each step, grouped by surface and source. It excludes basic diagnostics and local tests. A run may appear in several columns. Use the same time window and release filter for each step.

```sql
SELECT surface, source, count() AS starts,
       countIf(compared = 1) AS compared,
       countIf(clean_requested = 1) AS chose_clean_wav,
       countIf(exported = 1) AS any_version_export_started,
       countIf(finished = 0) AS outcome_unknown
FROM (
  SELECT properties.run AS run_id, properties.surface AS surface,
         anyIf(properties.action, event = 'td_run_started') AS source,
         countIf(event = 'td_run_started') AS started,
         max(event = 'td_run_finished') AS finished,
         max(event = 'td_audio_control' AND properties.action = 'compare_original') AS compared,
         max(event = 'td_audio_control' AND properties.action = 'save_clean') AS clean_requested,
         max(event = 'td_export' AND properties.action IN ('browser_started','host_confirmed')) AS exported
  FROM events
  WHERE timestamp >= now() - INTERVAL 7 DAY
    AND properties.release != 'local' AND properties.tool = 'clean-audio'
    AND properties.run IS NOT NULL AND coalesce(properties.basic, false) = false
    AND event IN ('td_run_started','td_run_finished','td_audio_control','td_export')
  GROUP BY run_id, surface
  HAVING started > 0
)
GROUP BY surface, source
ORDER BY starts DESC
```

## Is Read Aloud telemetry arriving?

Run this read-only query in ToolDrawer PostHog project 817129. It shows the
latest event at each observed stage in the last 24 hours. An absent row means
no evidence for that stage. Replays and seeks can produce multiple events.
Use the call and run joins above for attribution. Keep unknown clients unknown.

```sql
SELECT event,
       if(event = '$mcp_tool_call', properties.$mcp_client_name, properties.client) AS client_label,
       if(event = '$mcp_tool_call', 'server', properties.surface) AS source,
       if(event = 'td_playback', properties.action, '') AS playback_action,
       count() AS events_seen, max(timestamp) AS latest
FROM events
WHERE timestamp >= now() - INTERVAL 24 HOUR
  AND properties.release != 'local'
  AND ((event = '$mcp_tool_call' AND properties.$mcp_tool_name = 'read_aloud')
    OR (event IN ('td_run_started','td_run_finished','td_playback','td_export') AND properties.tool = 'voice'))
GROUP BY 1,2,3,4
ORDER BY latest DESC
```

A server call can arrive even if the card never opens. Card events need a
ticket or opt-in and an accepted origin. A temporary iPhone test connector and
the local Mac speech adapter run outside the production Worker. Keep those
diagnostics local. Use a signed-in test to verify each supported host before
claiming playback coverage. A playback start only confirms player activity.

## Reading the 30-day health tables

The six health tables in [app-health.mjs](../scripts/app-health.mjs) and seven [voice queries](../scripts/voice-health.mjs) exclude local releases, audit events, debug browsers and known QA windows. Run either module with Node to print the definitions offline. Check the saved insights after changing a query or the catalog. The catalog table embeds the live IDs when generated.

* [Usage and reliability](https://us.posthog.com/project/817129/dashboard/2504998) lists every live tool, the reported actions and gaps in the client sequence. Zero means no observation. A fresh random `view_id` and increasing `seq` belong to one consent period on one page. Count gaps across the whole view even when a host identifies itself late. Missing final batches and wholly silent views cannot be measured this way.
* [MCP activity](https://us.posthog.com/project/817129/dashboard/2505016) separates protocol calls from panel reports. The server groups eligible requests in batches of up to 50. Notifications without IDs have no response to measure. A host can report its underlying provider. Only an explicit T3 name earns the T3 label. Opaque origins require a signed ticket.
* [Outcomes and quality](https://us.posthog.com/project/817129/dashboard/2505563) groups starts by release, tool and surface. The failure rate excludes samples, workflow steps and starts less than an hour old. A missing ending is unknown. Closing a page or withdrawing consent can cause one.
* [Voice playback](https://us.posthog.com/project/817129/dashboard/2506327) separates model progress, generation, fallback speech, player starts, interruptions, buffering, recovery and export. Transfer percentages are approximate milestones during a run. Warm starts may skip them. Device speech uses the speech API callbacks. A browser download click gives no confirmation that a file was written.

After opt-in, `td_interaction` records fixed categories such as editing, picking files and changing options. It never records field contents, filenames or button text. `td_lifecycle` tracks visibility, connectivity, restores and exits. `td_demo` records homepage demo states separately from tool runs. No session replay is enabled. To verify delivery, compare unique synthetic event IDs in PostHog after ingestion. HTTP 202 only establishes collector acceptance.

### Signed card diagnostics

Each MCP endpoint includes a separate 30-minute signed reporting ticket in the tool result metadata when both reporting switches and the session key are configured. The random ticket is independent of the analytics call ID. It grants no file or tool access. The panel holds it in memory and accepts it only after the requested tool opens, so card events name the right tool. Basic diagnostics start when a ticket arrives unless Global Privacy Control or Do Not Track is set. If a tool opened before diagnostics started, the card sends one `tool_opened` for it. **Card diagnostics** turns reports off for that card, including subsequent results. A fresh card starts independently. **Device & privacy** separately enables detailed reports with fresh IDs.

When a signed MCP session identifies a caller, the reporting ticket carries only its coarse family. The collector adds `mcp_family` to card events after signature verification. This can differ from `client`, the app rendering the card, and from `host_app`. A missing value means no family was established. Never pair a call and a card by timestamp alone. Count actual player starts per view separately from connections.

For JavaScript voices, `download_ms` measures acquiring and verifying the model, including any cache read. `init_ms` measures parsing it. The total `load_ms` also covers the parallel dictionary and tokenizer work. A buffered load reports verified model size at readiness. That size does not measure network usage.

For a chat save, `requested` records the tap, `dialog_opened` records the consent prompt, `approved` records permission and `host_requested` records dispatch after encoding. Only `host_confirmed` means the client acknowledged the request. Leaving the app or failing to receive a final event leaves the outcome unknown.

Filter for `basic=true` to isolate basic reports from the website and cards. Use `surface` to tell them apart. GPU availability differs from the actual run backend. Missing memory or processor values are unknown. Device labels describe the browser environment and never identify a particular phone.

Playback reports include rounded position in seconds, playback rate in percent and, for seeks, direction and distance. One drag yields one seek. Compare first chunk, load and compute milliseconds with generated audio duration. Use `elapsed_ms` to order events by time since the view began. `generation_pct` divides fresh audio duration by compute duration and multiplies by 100. A value of 150 means synthesis ran at 1.5× real time, independent of playback speed. Cached, reused and fallback results omit this estimate. Recovery reports carry the individual stall duration. The finished run carries the total. Browser save attempts do not prove a file reached disk. Basic reports carry only the run's `call_id` ([basic call link](#basic-call-link)) and omit host results and late links, detailed device properties, quality scores, controls and interaction events. Do not use these reports to infer unique people or chat-to-run conversion.

Ticketed cards send batches to `/api/panel-events` as plain-text POSTs to avoid a preflight in the sandbox. This route checks the ticket (allowing up to 60 seconds of edge clock skew within the 30-minute lifetime), origin category (`PANEL_ORIGINS`, same-origin, ChatGPT `web-sandbox.oaiusercontent.com` sandboxes, 32-hex `claudemcpcontent.com` sandboxes, `https://grok.com`, `sand-mcp-app://`, `vscode-webview://`, opaque `"null"`, or an absent `Origin` header — never arbitrary origins and never wildcard `Access-Control-Allow-Origin: *`), rate, size, schema, bounded client label and panel surface. The unsigned `/api/events` collector continues to accept only same-origin and exact `PANEL_ORIGINS` matches and to reject null or missing origins. Neither the ticket nor its signature is forwarded to analytics. A ticket can be reused during its lifetime and proves only that a tool response was issued; once a ticket expires locally or the collector returns `401`/`403`, the card drops it and stops sending until a fresh ticket arrives. Routine batches use normal `fetch`; `keepalive: true` is reserved for `pagehide` and hidden `visibilitychange` flushes. Host and device labels are self-reported. A stripped ticket, expired card or blocked network can leave gaps. See the [iPhone trial](../scripts/iphone-voice/README.md) for separate device verification.

## Validation and limits

The local check constructs both vendor requests in workerd with synthetic credentials and no vendor calls. Run `npm run check` and `npm run qa -- --grep @telemetry`. The Worker smoke exercises real routing against an in-memory sink. Browser tests intercept reports locally, verify the web and panel choices separately, reject private canaries and check non-silent WAV output. They do not establish that an authenticated host permits network access.

The collector accepts at most eight events in 8 KiB, validates IDs, enums, types and numeric limits, and applies a rate limit. Eight detailed `td_error` events with a full `err_msg` and every device field fit under 8 KiB. The client omits credentials and referrers. Two rate limits apply. `EVENT_IP_LIMIT` allows 300 requests a minute from one connecting IP. `EVENT_LIMIT` then allows 120 a minute for each visit at that IP, so busy pages and many cards behind one address keep their own budgets. Rotating visit IDs still stops at the address cap. Without `EVENT_IP_LIMIT`, `EVENT_LIMIT` keys on the IP alone. The IP is a transient key and is excluded from event payloads. The client sends up to eight events a request and retries a 429 after 1.5 seconds and again after 15 to 20 seconds. Origin checks and rate limits reduce noise but cannot authenticate public telemetry. Website basic reports get the same same-origin, content-type, size and rate checks as detailed ones. A 202 acknowledges at least one accepted event. X-Accepted-Events reports how many passed validation. A bad item is discarded without dropping its valid neighbors. Delivery is best effort with no persistent queue. Offline clients, closing tabs, throttling, blockers and vendor outages can drop reports. `td_collector_rejects` counts what the collector refused.

Client budgets per view:

| Event | Limit |
| --- | --- |
| `td_error` | 25, and an identical stage, code and name within 2 s is dropped |
| `td_model_load` | 80 (worker-forwarded Kokoro and Kitten records: 120 per page) |
| `td_control` | 400 total, 80 per ID |
| `td_panel` | 60 (`theme` 6 and `resize` 12 per page) |
| `td_ttfv` | 100 |
| `td_playback` from tool media players | 150 per tool |
| `td_issue` window errors | 3 |

What is never captured: typed or pasted text, transcripts, audio, images, file contents, filenames, links, search words, voice names from the system, button text, chat content, raw argument values, response bodies, raw error strings in basic reports, stacks, cookies, account IDs or IP addresses in payloads. No session replay.

Known gaps:

* `backend_chosen` and `context_limit` panel actions are never emitted.
* The Audiobook narrator reports as tool `voice`. Speech to Text engines send no `tool` on their model events unless the caller passes one.
* `backend` is per tool. An event that does not name its own backend carries the last one reported for its tool (`tool`, or the page's current tool), never another tool's. A tool that never set one sends none. The once-per-page Wasm block sets `javascript` for the current tool only. `gpu_vendor` describes the device and stays page-wide.
* `/compare-apps` and the inline homepage scripts have no metrics module, so their failures are not reported.
* Native video controls on Takes, Clean Audio stereo encode time and AudioContext suspend and resume rejections are not reported.
* Media player `td_playback` cannot tell a person's pause from one the app makes, such as Clip stopping at the end of a range or one player pausing when another starts.
* A fast session, such as several saves in a row in one card, can still get a 429 twice and lose that batch. Many cards behind one shared address share the 300-a-minute address cap.
* Mirror failures that fall back to the backup model host report `mirror_fallback: true` and the first switch's fixed `fallback_reason` in a load; any later switch in the same load is not listed separately.
* A browser download blocked silently by a sandbox (no exception) cannot be detected.
* `td_control` presses and coalesced key seeks that end by teardown without blur are not sent.

Before release, verify the vendor projects and retention settings, confirm synthetic events in each destination, check signed-in host origins and update disclosures for any changes. Keep raw Cloudflare request logging and request bodies out of this pipeline. To roll back collection, turn off the affected switch through an approved release.
