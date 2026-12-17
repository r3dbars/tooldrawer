# ToolDrawer telemetry

There are three independent kinds of evidence. A client can read the catalog without opening a tool. It can open a panel without running anything. A run can produce a file that the person never saves.

| Question | Where to look | What the signal establishes |
| --- | --- | --- |
| When and how did an MCP client use ToolDrawer? | Cloudflare Analytics Engine, `tooldrawer_mcp` | Discovery request, initialization, search, routing, protocol result and resource read. Includes automation and probes. |
| Did a panel or website visit lead to a result? | PostHog, `td_*` | Basic card diagnostics and opted-in detailed activity. Follow one random visit and run ID. |
| Which failures recur after a release? | Sentry, ToolDrawer project | Grouped error categories by tool, surface, stage and release. No stack or raw error string. |

## Enable independently

All three switches in [wrangler.toml](../wrangler.toml) default to `off` locally. The [production release](../scripts/release.mjs) enables them with explicit overrides. To disable a stream, change its release override and publish an approved release. The existing Worker handles all dispatch. There is no new customer account, remote model, recording upload, session replay or analytics SDK on the page.

* `MCP_METRICS=on` writes bounded operational data to the Cloudflare `MCP_USAGE` binding. This is independent of the optional browser reports.
* `MCP_POSTHOG=on` sends native PostHog protocol events through the same Worker. This requires the PostHog settings below and works independently of Cloudflare counts and client reports. A separate random secret `MCP_SESSION_KEY` of at least 32 characters enables signed, short-lived session grouping. A missing key leaves only request-level grouping.
* `APP_METRICS=on` enables `POST /api/events`. Set the project ingestion token as `POSTHOG_PROJECT_TOKEN`, and `POSTHOG_REGION` to `us` or `eu`. Set `SENTRY_DSN` to the ToolDrawer browser project DSN. Each destination can work alone. Use Worker secrets for the keys. OAuth grants administration access and stays out of the Worker.
* Local overrides belong in ignored `.dev.vars`. Use the same variable names. Keep live delivery off during ordinary QA. Production changes follow the repository release process and require approval.
* The web choice is at `/privacy#usage`. The panel choice under **ToolDrawer home → Device & privacy** lasts for one panel. A previous website opt-in never enables a panel. The unsigned collector rejects cross-origin reports unless `PANEL_ORIGINS` lists the exact HTTPS origin, comma-separated with no spaces. The two pinned Claude domains are derived from the exact MCP URLs. ChatGPT sent its panel preflight from `https://tooldrawer-app.web-sandbox.oaiusercontent.com` during a signed-in test on 2026-12-14. Confirm delivery separately in each host. Only allow origins verified in actual panel requests. Only the signed collector accepts opaque origins. Avoid wildcard permissions.
* A visit uses a random ID. Web loads in the same tab can reuse it within 30 minutes of the last initialization. An active page can stay open longer. A panel gets fresh IDs when diagnostics begin or the reporting level changes. There is no reliable count of people or installations. A single random call ID can link a server offer to an opted-in panel result when the host preserves tool metadata. It carries no content or account identity.

To bootstrap or rotate the Worker secrets with a release, set `TOOLDRAWER_SECRETS_FILE` to a private JSON file outside the repo containing only `POSTHOG_PROJECT_TOKEN`, `SENTRY_DSN` and a production-only `MCP_SESSION_KEY` (32 random bytes in lowercase hex). Remove it after publishing. Omit the variable for normal releases to retain existing secrets.

The release tests use `X-ToolDrawer-Probe: smoke` to suppress MCP and discovery writes. Synthetic end-to-end probes use `X-ToolDrawer-Probe: audit`. These appear as `release=local` with `audit_release` set to the deployed commit in PostHog, as `audit-<commit>` in Cloudflare and in the Sentry `audit` environment. These labels are reporting hints, not authentication. Exclude them when measuring adoption.

## Native MCP Analytics

Open [MCP Analytics](https://us.posthog.com/project/817129/mcp-analytics), [MCP activity](https://us.posthog.com/project/817129/dashboard/2505016) or [usage and reliability](https://us.posthog.com/project/817129/dashboard/2504998). The dashboards exclude local releases. Native views can include development probes. Filter out `release = local` before reporting adoption.

[The Worker adapter](../src/worker/mcp-analytics.js) emits the [PostHog MCP event format](https://posthog.com/docs/mcp-analytics/events) directly for the custom JSON-RPC handler. It sends eligible calls in groups of up to 50 events per PostHog request, including subsequent groups in a large MCP batch. Attach only one producer to avoid duplicates.

| Event | Evidence |
| --- | --- |
| `$mcp_initialize` | Negotiated protocol, normalized client, major and minor version when available, UI and elicitation capabilities |
| `$mcp_tools_list` | Public names advertised by this edition, tool count |
| `$mcp_tool_call` | Registered method, resolved tool ID, static description, known argument keys, route, input kind, top match, match count, status, duration, error category and random call ID |
| `$mcp_resources_list`, `$mcp_resource_read` | Catalog and UI resource traffic with bounded resource category and outcome |
| `td_host` | Opted-in panel receipt, unchanged or stale payload, busy state and context acknowledgment |

A valid initialize response can issue a signed MCP session header. Clients that echo it within 30 minutes in the same edition produce `session_evidence = continued`. A transport session can span multiple user requests. Unrecognized, expired or missing handles fall back to `request`, which groups only messages from that one HTTP request. Session handling never gates tool access. The signed header is excluded from analytics. The random identifier inside it groups events. Distinct IDs count temporary groups. They cannot measure unique people. A client can omit or misstate its name.

Use the [outcomes and quality dashboard](https://us.posthog.com/project/817129/dashboard/2505563) to check demand, missing capabilities, retries, model latency and votes. Its ten charts use the [saved definitions](../scripts/outcomes-dashboard.mjs). A chart can remain empty until an instrumented release and eligible traffic reach the project.

For an opted-in panel, join the server offer to the host result by random `call_id`. The first observed start for the same accepted tool can consume that binding once. A fresh panel starts with call linking off. Read Aloud can hold the current prefilled request’s random ID in memory for up to 30 minutes while you open the library to opt in and return to the unchanged draft. Only the first run after opt-in emits `td_host` with action `linked` and the same `call_id` and `run` as its start. This is evidence of a post-consent start. The panel never replays a pre-consent result or earlier actions. Editing the draft, changing voice, starting before opting in or revoking consent discards the pending link. An intervening switch, stale payload, cancellation, missing metadata or opt-out can also leave the call unlinked. In the report, `host_results` counts observed host results only. The handoff funnel’s `result` also includes validated late links, shown separately as `linked`. The link must match the first run in the visit, including its tool and run ID. The start and link must arrive within ten seconds of one another to allow for split batches. Conflicting evidence is excluded. Do not interpret missing links as abandonment. Within a visit, use `run` for one attempt, `workflow` for later steps and `retry_of` for an explicit retry after failure. A restored Voice take links subsequent exports to the original generation where possible. The report drops ambiguous joins. Separate a host acknowledgment from a file persisted to disk or a result read by an agent.

For MCP search, the Worker derives a fixed task category from the query. Web and panel searches do this locally. A direct tool call uses the resolved tool ID. Inspect `intent_source` and `missing_capability` together. The classifier can mistake a substring for a task, especially outside its limited vocabulary. These labels cannot establish motivation or whether an agent or a person initiated the request. No conversation, query text, raw argument values, user files, scripts or tool response bodies are sent to analytics.

## Run an agent review

1. Run `npm run analytics:report -- --demo` for a synthetic example of an agent finding a tool and the host confirming an export.
2. Generate the two HogQL queries with `node scripts/agent-report.mjs --query` and `node scripts/agent-report.mjs --query --baseline`. Run them through the PostHog connector for ToolDrawer project 817129. They select adjacent windows of seven complete days, excluding today, local builds and audit probes. For release comparisons, also constrain the release and align the periods and traffic mix.
3. Save the two complete JSON responses in ignored `dist/current.json` and `dist/baseline.json`. The reader accepts event arrays, flat rows, column and result arrays, or the connector's pipe-separated results with the generated header. Check the source row count for silent limits. An explicit next page, incomplete row or more than 200,000 events per window stops the report. Narrow both periods if necessary.
4. Run `npm run --silent analytics:report -- dist/current.json dist/baseline.json`. The baseline is optional. Keep the temporary exports private and remove them after review. The local scorer needs no token and outputs counts, bounded categories and suggested investigations.
5. Read `coverage`, the excluded counts and `handoffs.by_client_tool` before `next`. If an offer has no observed start, check opt-in, host origins, release and metadata delivery. For a continued search, inspect which suggestion was opened next. Stateless calls stay unlinked. For a rise in failures or missing endings, recreate the issue with synthetic data on the affected surface and add a regression test. Compare like-for-like runs after an approved release.

The regression screen compares tool and surface groups with at least 30 observations and five distinct temporary groups in each window. It uses a multiple-comparison correction, routes concentrated increases to a watch list and includes starts without endings. Check missing delivery and runs crossing the window boundary first. Repeated requests, model routing and opt-in selection can bias these comparisons. The results direct investigation and do not establish causality.

## Reading quality and performance

* `td_quality` supports 51 fixed checks. Examples include blank OCR pages, malformed caption times, empty masks, changed spreadsheet rows and unmatched receipts. Check definitions live in [the event schema](../src/worker/observability.js) and the tool implementations. Compare the same check over time. A single row may have several blank cells, so `issues_per_item` can exceed one. A suggested merge or an unmatched receipt can be correct. Verify accuracy with known examples.
* `td_feedback` allows one helpful or unhelpful vote per displayed result. Votes are self-selected and can refer to an intermediate step. Keep `step_complete`, `ready`, playback, `td_artifact` restoration and successful export distinct. Report corrections, regeneration and explicit retries separately from first attempts.
* `return_band` uses the last opted-in web visit day in UTC, stored locally and cleared on opt-out. It counts gaps between page views. A new browser or cleared storage can look like a first visit. The navigation report uses the first observed view per visit.
* Model timings are optional. `load_ms` measures readiness, `import_ms` library import and `init_ms` setup that may include transfers. Pure compilation time is unavailable. `download_ms` and `verify_ms` accumulate waits across requests, so parallel work can exceed wall time. Do not add the phases together. Check transfer size, backup source, threads, cached versus fresh audio, fallback and warm state when available. Direct execution omits shared transfer stats.
* `heap_pct` is a coarse fraction of the JavaScript heap limit at the end of a run. Hidden-page state, long tasks and blocking time are best-effort diagnostics. Missing support leaves gaps. These fields cannot measure total memory, GPU utilization or prove a crash.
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
GROUP BY hour, edition, method, route, tool, outcome, client, evidence, input_kind, top_match
ORDER BY hour DESC, requests DESC
```

* Split public discovery documents from `tools/list`, `tools/call` and `resources/read`. A host can cache a resource, fetch it speculatively or never render it. Batch items count separately. The protocol does not establish who initiated a call, the agent's reasoning, or whether a human was present.
* For `tools/call`, compare `browse`, `search`, `open` and `direct`. Compare `no_matches`, negative JSON-RPC codes including `-32602`, and `panel_offered`. An HTTP 200 can contain an RPC error. Compare launch, text prefill and video link categories. No search string, link, prompt, tool arguments, conversation ID or result body is stored.
* Client family comes from the reported client name on initialize or an OpenAI/Claude request header hint. Neither is authenticated. Subsequent calls can be unknown. Do not join them by proximity, network or presumed identity.
* `blob9` is the release and `blob10` is batch/single or the discovery HTTP method. `double1` is Worker handler elapsed milliseconds, `double2` ready matches, `double3` HTTP status. Discovery-only numeric fields are placeholders. The Worker clock can have zero elapsed time within a compute step. Use browser timings for perceived delay.

## Product and reliability views

The [collector](../src/worker/observability.js) defines the allowed fields. PostHog receives `td_` events with schema version 1, a release and a visit as distinct ID. Person profile processing and GeoIP are disabled in the payload. Filter to ToolDrawer events and exclude release `local` for production views. Keep tests in their own view.

| Event | What to compare |
| --- | --- |
| `td_page_viewed`, `td_action_taken`, `td_tool_opened` | Home, web app and panel. Tour skips, live cards, setup, copy-on-open, drawer search hit or miss, switches and library visits. Only instrumented controls count. |
| `td_host` | Connected host capabilities, input and result notifications, cancel, teardown and context acknowledgment. Inputs and results can describe the same call. Acknowledgment cannot establish model consumption. |
| `td_run_started`, `td_run_finished` | Group by run. Split sample from script, file, mic, tab, pasted captions or caption lookup. Keep cancellation, failure, timeout, blocked, empty and missing endings visible. The workflow field links related steps and exports in the current visit. Generic drawer steps record `step_complete` even when review is still needed. |
| `td_playback`, `td_export` | Browser playback accepted, playback blocked, export requested, browser download initiated, chat confirmation, refusal, timeout or unconfirmed. None proves listening or durable disk persistence. |
| `td_issue` | Script and promise failures and interrupted recordings. Sentry also receives failed, blocked and timeout outcomes. Separate recoverable conditions from crashes. |

For a daily review, count distinct observed starts by release, tool, surface, source and browser. Join endings by run and keep missing ends unknown. Split fallback recoveries from first-try results. Report the median and 95th percentile of successful latency alongside failures. Avoid ranking groups with few samples.

* Text to Speech reports requested and final model when available, warm state, GPU fallback, execution path, first segment time, compute time, sentence count, reuse and output seconds. Split recordings and cached audio from fresh synthesis. A mixed take's full duration includes reused segments.
* For Read Aloud, use [the Voice verification runbook](voice-verification.md) and the weekly report's `chatgpt_voice` counts. Group by release, visit and run. A stream can start before a take is ready. A ready run without playback may be save-only. `web_audio` and `stream` observe clock advance in the new code. On release 372c42f streaming measured scheduling and reported on completion. `media` means the browser accepted Play. None proves audibility. Keep timed starts separate from blocks, recoveries and the new ChatGPT `paused`, `resumed`, `replayed`, `seek`, `speed` and `ended` actions. A control action may include `rate_pct` (125 means 1.25×). Old panels can report controls as extra starts even when the Worker has been upgraded.
* Transcribe reports decoding and model stages, source seconds, processed seconds, completed and empty chunks and compute time. Sum processed_ms once per run and divide by 60,000 for observed minutes. The dashboard uses processed_s rounded per run. Pasted and fetched captions have no local inference minutes. Processed audio can be silent.
* GPU availability indicates the WebGPU API exists. Backend is the selected runtime. Neither establishes exact GPU hardware, VRAM, utilization or operator placement. Browser major version, OS family, rounded RAM and core counts, viewport band, touch, isolation, data saver and Worker support help narrow regressions. Missing or zero capability data can mean unavailable.

## Validation and limits

The local check constructs both vendor requests in workerd with synthetic credentials and no vendor calls. Run `npm run check` and `npm run qa -- --grep @telemetry`. The Worker smoke exercises real routing against an in-memory sink. Browser tests intercept reports locally, verify the web and panel choices separately, reject private canaries and check non-silent WAV output. They do not establish that an authenticated host permits network access.

The collector accepts at most eight events in 8 KiB, validates IDs, enums, types and numeric limits, and applies a rate limit. The client omits credentials and referrers. The rate limiter uses the connecting IP as a transient key. It is excluded from event payloads. Origin checks and rate limits reduce noise but cannot authenticate public telemetry. A 202 acknowledges at least one accepted event. X-Accepted-Events reports how many passed validation. A bad item is discarded without dropping its valid neighbors. Delivery is best effort with no persistent queue. Offline clients, closing tabs, throttling, blockers and vendor outages can drop reports.

Before release, verify the vendor projects and retention settings, confirm synthetic events in each destination, check signed-in host origins and update disclosures for any changes. Keep raw Cloudflare request logging and request bodies out of this pipeline. To roll back collection, turn off the affected switch through an approved release.

## Reusable dashboard

Run `node scripts/telemetry-dashboard.mjs` for the fifteen product insights and `node scripts/mcp-dashboard.mjs` for the nineteen MCP insights offline. Each insight is limited to a named ToolDrawer event and excludes local releases. On the chosen project, search for the dashboard first. Validate each query with the connector's `query-trends` before creating or updating insights. Attach each new insight to the returned dashboard ID and read the dashboard back. The definitions alone do not create a hosted dashboard. An empty chart before launch is expected.

## What did someone do with an audio tool?

Start with the question you want to answer. A server request, a control press and a completed export each have their own signal.

| Question | PostHog evidence |
| --- | --- |
| What did the chat request? | On `$mcp_tool_call`, `audio_tool` resolves direct calls and `open_tool` aliases to `voice`, `transcribe` or `clean-audio`. `audio_start` distinguishes `chat_text`, `sample`, `local_input`, `youtube_link` and `none` for a rejected call. A link can take the user to YouTube Transcript. |
| Did they use a sample or their own input? | Read the action on `td_run_started`. The request gives the initial state. Someone can change it before starting. |
| Did they customize speech? | Text to Speech reports voice previews and changes, sample selection, edits and model choices in `td_audio_control`. Voice changes count once per picker opening and typing once per editing session. Use `td_playback` for speech playback, seeks and speed changes during playback. |
| Did they check the transcript? | Speech to Text reports recording controls and original audio play, pause, seek and end. A pause can come from the operating system. Check `td_action_taken` for copy and `td_export` for TXT. |
| Did they compare the result and keep it? | Clean Audio reports playback controls, changes of track, pause shortening, undo and the version chosen for export or transcription. `save_clean` records a press. Check the matching `td_export` for the download outcome. |

The [allowed labels](../src/worker/observability.js) contain no typed text, transcript, audio, filename or link. Detailed controls require opt-in. Basic card diagnostics exclude them. An action before a run can lack a run ID. Generic `td_interaction` events can cover the same gesture, so keep them out of control counts. A Clean Audio play press records intent. Speech to Text observes the player event. Neither proves someone heard the audio.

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

A server call can arrive even if the card never opens. Detailed client events
require opt-in and an accepted origin. A temporary iPhone test connector and
the local Mac speech adapter run outside the production Worker. Keep those
diagnostics local. Use a signed-in test to verify each supported host before
claiming playback coverage. A playback start only confirms player activity.

## Reading the 30-day health tables

The six [app queries](../scripts/app-health.mjs) and seven [voice queries](../scripts/voice-health.mjs) exclude local releases, audit events and known QA windows. Run either module with Node to print the definitions offline. Check the saved insights after changing a query or the catalog. The catalog table embeds the live IDs when generated.

* [Usage and reliability](https://us.posthog.com/project/817129/dashboard/2504998) lists every live tool, the reported actions and gaps in the client sequence. Zero means no observation. A fresh random `view_id` and increasing `seq` belong to one consent period on one page. Count gaps across the whole view even when a host identifies itself late. Missing final batches and wholly silent views cannot be measured this way.
* [MCP activity](https://us.posthog.com/project/817129/dashboard/2505016) separates protocol calls from panel reports. The server groups eligible requests in batches of up to 50. Notifications without IDs have no response to measure. A host can report its underlying provider. Only an explicit T3 name earns the T3 label. Opaque origins require a signed ticket.
* [Outcomes and quality](https://us.posthog.com/project/817129/dashboard/2505563) groups starts by release, tool and surface. The failure rate excludes samples, workflow steps and starts less than an hour old. A missing ending is unknown. Closing a page or withdrawing consent can cause one.
* [Voice playback](https://us.posthog.com/project/817129/dashboard/2506327) separates model progress, generation, fallback speech, player starts, interruptions, buffering, recovery and export. Transfer percentages are approximate milestones during a run. Warm starts may skip them. Device speech uses the speech API callbacks. A browser download click gives no confirmation that a file was written.

After opt-in, `td_interaction` records fixed categories such as editing, picking files and changing options. It never records field contents, filenames or button text. `td_lifecycle` tracks visibility, connectivity, restores and exits. `td_demo` records homepage demo states separately from tool runs. No session replay is enabled. To verify delivery, compare unique synthetic event IDs in PostHog after ingestion. HTTP 202 only establishes collector acceptance.

### Signed card diagnostics

Each MCP endpoint includes a separate 30-minute signed reporting ticket in the tool result metadata when both reporting switches and the session key are configured. The random ticket is independent of the analytics call ID. It grants no file or tool access. The panel holds it in memory. Basic diagnostics start when a ticket arrives unless Global Privacy Control or Do Not Track is set. **Card diagnostics** turns reports off for that card, including subsequent results. A fresh card starts independently. **Device & privacy** separately enables detailed reports with fresh IDs. The standalone site remains opt-in.

When a signed MCP session identifies a caller, the reporting ticket carries only its coarse family. The collector adds `mcp_family` to card events after signature verification. This can differ from `client`, the app rendering the card. A missing value means no family was established. Never pair a call and a card by timestamp alone. Count actual player starts per view separately from connections.

For JavaScript voices, `download_ms` measures acquiring and verifying the model, including any cache read. `init_ms` measures parsing it. The total `load_ms` also covers the parallel dictionary and tokenizer work. A buffered load reports verified model size at readiness. That size does not measure network usage.

For a chat save, `requested` records the tap, `dialog_opened` records the consent prompt, `approved` records permission and `host_requested` records dispatch after encoding. Only `host_confirmed` means the client acknowledged the request. Leaving the app or failing to receive a final event leaves the outcome unknown.

Filter for `basic=true` to isolate basic reports. They include platform, device family, rounded browser-reported logical processor and memory bands when available, GPU API and worker availability, tool, build, run and playback states, lifecycle, save outcomes and error categories. GPU availability differs from the actual run backend. Missing memory or processor values are unknown. Device labels describe the browser environment and never identify a particular phone.

Playback reports include rounded position in seconds, playback rate in percent and, for seeks, direction and distance. One drag yields one seek. Compare first chunk, load and compute milliseconds with generated audio duration. Use `elapsed_ms` to order basic events by time since reporting began within one view. `generation_pct` divides fresh audio duration by compute duration and multiplies by 100. A value of 150 means synthesis ran at 1.5× real time, independent of playback speed. Cached, reused and fallback results omit this estimate. Recovery reports carry the individual stall duration. The finished run carries the total. Browser save attempts do not prove a file reached disk. They omit call links, detailed device properties, quality scores, file sizes and interaction events. Do not use these reports to infer unique people or chat-to-run conversion.

Ticketed cards send batches to `/api/panel-events` as plain-text POSTs to avoid a preflight in the sandbox. This route checks the ticket, origin category, rate, size, schema, bounded client label and panel surface. The original collector continues to reject null origins. Neither the ticket nor its signature is forwarded to analytics. A ticket can be reused during its lifetime and proves only that a tool response was issued. Host and device labels are self-reported. A stripped ticket, expired card or blocked network can leave gaps. See the [iPhone trial](../scripts/iphone-voice/README.md) for separate device verification.
