# ToolDrawer telemetry

There are three independent kinds of evidence. A client can read the catalog without opening a tool. It can open a panel without running anything. A run can produce a file that the person never saves.

| Question | Where to look | What the signal establishes |
| --- | --- | --- |
| When and how did an MCP client use ToolDrawer? | Cloudflare Analytics Engine, `tooldrawer_mcp` | Discovery request, initialization, search, routing, protocol result and resource read. Includes automation and probes. |
| Did a panel or website visit lead to a result? | PostHog, `td_*` | Opted-in actions, processing, playback and handoff. Follow one random visit and run ID. |
| Which failures recur after a release? | Sentry, ToolDrawer project | Grouped error categories by tool, surface, stage and release. No stack or raw error string. |

## Enable independently

All three switches in [wrangler.toml](../wrangler.toml) default to `off` locally. The [production release](../scripts/release.mjs) enables them with explicit overrides. To disable a stream, change its release override and publish an approved release. The existing Worker handles all dispatch. There is no new customer account, remote model, recording upload, session replay or analytics SDK on the page.

* `MCP_METRICS=on` writes bounded operational data to the Cloudflare `MCP_USAGE` binding. This is independent of the optional browser reports.
* `MCP_POSTHOG=on` sends native PostHog protocol events through the same Worker. This requires the PostHog settings below and works independently of Cloudflare counts and client reports. A separate random secret `MCP_SESSION_KEY` of at least 32 characters enables signed, short-lived session grouping. A missing key leaves only request-level grouping.
* `APP_METRICS=on` enables `POST /api/events`. Set the project ingestion token as `POSTHOG_PROJECT_TOKEN`, and `POSTHOG_REGION` to `us` or `eu`. Set `SENTRY_DSN` to the ToolDrawer browser project DSN. Each destination can work alone. Use Worker secrets for the keys. OAuth grants administration access and stays out of the Worker.
* Local overrides belong in ignored `.dev.vars`. Use the same variable names. Keep live delivery off during ordinary QA. Production changes follow the repository release process and require approval.
* The web choice is at `/privacy#usage`. The panel choice under **ToolDrawer home → Device & privacy** lasts for one panel. A previous website opt-in never enables a panel. The collector rejects cross-origin reports unless `PANEL_ORIGINS` lists the exact HTTPS origin, comma-separated with no spaces. The two pinned Claude domains are derived from the exact MCP URLs. Confirm actual host delivery separately. Do not add guessed ChatGPT origins. Opaque origins are unsupported. Avoid wildcard permissions.
* A visit uses a random ID. Web loads in the same tab can reuse it within 30 minutes of the last initialization. An active page can stay open longer. A panel gets a fresh ID on opt-in. There is no reliable count of people or installations. A single random call ID can link a server offer to an opted-in panel result when the host preserves tool metadata. It carries no content or account identity.

To bootstrap or rotate the Worker secrets with a release, set `TOOLDRAWER_SECRETS_FILE` to a private JSON file outside the repo containing only `POSTHOG_PROJECT_TOKEN`, `SENTRY_DSN` and a production-only `MCP_SESSION_KEY` (32 random bytes in lowercase hex). Remove it after publishing. Omit the variable for normal releases to retain existing secrets.

The release tests use `X-ToolDrawer-Probe: smoke` to suppress MCP and discovery writes. Synthetic end-to-end probes use `X-ToolDrawer-Probe: audit`. These appear as `release=local` with `audit_release` set to the deployed commit in PostHog, as `audit-<commit>` in Cloudflare and in the Sentry `audit` environment. These labels are reporting hints, not authentication. Exclude them when measuring adoption.

## Native MCP Analytics

Open [MCP Analytics](https://us.posthog.com/project/817129/mcp-analytics), [MCP activity](https://us.posthog.com/project/817129/dashboard/2505016) or [usage and reliability](https://us.posthog.com/project/817129/dashboard/2504998). The dashboards exclude local releases. Native views can include development probes. Filter out `release = local` before reporting adoption.

[The Worker adapter](../src/worker/mcp-analytics.js) emits the [PostHog MCP event format](https://posthog.com/docs/mcp-analytics/events) directly for the custom JSON-RPC handler. It sends a maximum of 50 eligible events per HTTP request. Attach only one producer to avoid duplicates.

| Event | Evidence |
| --- | --- |
| `$mcp_initialize` | Negotiated protocol, normalized client, major and minor version when available, UI and elicitation capabilities |
| `$mcp_tools_list` | Public names advertised by this edition, tool count |
| `$mcp_tool_call` | Registered method, resolved tool ID, static description, known argument keys, route, input kind, top match, match count, status, duration, error category and random call ID |
| `$mcp_resources_list`, `$mcp_resource_read` | Catalog and UI resource traffic with bounded resource category and outcome |
| `td_host` | Opted-in panel receipt, unchanged or stale payload, busy state and context acknowledgment |

A valid initialize response can issue a signed MCP session header. Clients that echo it within 30 minutes in the same edition produce `session_evidence = continued`. A transport session can span multiple user requests. Unrecognized, expired or missing handles fall back to `request`, which groups only messages from that one HTTP request. Session handling never gates tool access. The signed header is excluded from analytics. The random identifier inside it groups events. Distinct IDs count temporary groups. They cannot measure unique people. A client can omit or misstate its name.

Compare `call_id` on the server offer and the opted-in panel's `result` notification. Deduplicate each side by call ID before joining. Duplicate, stale and busy results can all be delivered without changing the visible tool. A missing receipt can mean a stripped metadata field, no permission, no opt-in or a closed panel. Follow subsequent panel activity by visit, tool and run. Subsequent actions have no guaranteed one-to-one attribution to that call. No conversations, free-form agent goals, raw request IDs, user files, tool responses, scripts or arguments are uploaded to PostHog. Intent clustering and cross-reconnect identity are deliberately absent.

To diagnose a shift, check release, client evidence and session coverage first. Compare failed validations with successful retries in the same continued session. Check whether searches lead to the suggested tool, whether agents routinely select a different tool, and whether the host can open the panel and accept exports. Separate a search miss from a protocol error. Use offline fixtures for semantic accuracy.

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

* Text to Speech reports requested and final model when available, warm state, GPU fallback, execution path, first segment time, compute time, sentence count, reuse and output seconds. Playback timing measures the wait until the browser accepts Play. Split recordings and cached audio from fresh synthesis. A mixed take's full duration includes reused segments.
* Transcribe reports decoding and model stages, source seconds, processed seconds, completed and empty chunks and compute time. Sum processed_ms once per run and divide by 60,000 for observed minutes. The dashboard uses processed_s rounded per run. Pasted and fetched captions have no local inference minutes. Processed audio can be silent.
* GPU availability indicates the WebGPU API exists. Backend is the selected runtime. Neither establishes exact GPU hardware, VRAM, utilization or operator placement. Browser major version, OS family, rounded RAM and core counts, viewport band, touch, isolation, data saver and Worker support help narrow regressions. Missing or zero capability data can mean unavailable.

## Validation and limits

The local check constructs both vendor requests in workerd with synthetic credentials and no vendor calls. Run `npm run check` and `npm run qa -- --grep @telemetry`. The Worker smoke exercises real routing against an in-memory sink. Browser tests intercept reports locally, verify the web and panel choices separately, reject private canaries and check non-silent WAV output. They do not establish that an authenticated host permits network access.

The collector accepts at most eight events in 8 KiB, validates IDs, enums, types and numeric limits, and applies a rate limit. The client omits credentials and referrers. The rate limiter uses the connecting IP as a transient key. It is excluded from event payloads. Origin checks and rate limits reduce noise but cannot authenticate public telemetry. A 202 acknowledges at least one accepted event. X-Accepted-Events reports how many passed validation. A bad item is discarded without dropping its valid neighbors. Delivery is best effort with no persistent queue. Offline clients, closing tabs, throttling, blockers and vendor outages can drop reports.

Before release, verify the vendor projects and retention settings, confirm synthetic events in each destination, check signed-in host origins and update disclosures for any changes. Keep raw Cloudflare request logging and request bodies out of this pipeline. To roll back collection, turn off the affected switch through an approved release.

## Reusable dashboard

Run `node scripts/telemetry-dashboard.mjs` for the twelve product insights and `node scripts/mcp-dashboard.mjs` for the sixteen MCP insights offline. Each insight is limited to a named ToolDrawer event and excludes local releases. On the chosen project, search for the dashboard first. Validate each query with the connector's `query-trends` before creating or updating insights. Attach each new insight to the returned dashboard ID and read the dashboard back. The definitions alone do not create a hosted dashboard. An empty chart before launch is expected.
