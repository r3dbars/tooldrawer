# ToolDrawer telemetry reference

Read the [rules in telemetry](telemetry.md#rules) before adding or changing a report. This page holds the event catalog, error vocabulary, dashboards and runbooks.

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

#### Client identity

`$mcp_client_name` says which agent client made the call, and `client_evidence` says how the Worker knows. Every value is a fixed label from `MCP_CLIENT_NAMES` and `MCP_CLIENT_EVIDENCE` in [observability.js](../src/worker/observability.js). The raw name a client sends at initialize is matched in the Worker and never leaves it.

| `client_evidence` | `$mcp_client_name` | Meaning |
| --- | --- | --- |
| `reported` | `claude`, `claude-code`, `claude-desktop`, `openai`, `chatgpt`, `codex`, `cursor`, `github-copilot`, `vscode`, `windsurf`, `gemini`, `zed`, `cline`, `goose`, `lm-studio`, `inspector`, `sdk-default`, `grok`, `t3` | The client's initialize name matched the allowlist (`harness()` in [mcp-analytics.js](../src/worker/mcp-analytics.js)). `sdk-default` is the bare name `mcp` that an MCP SDK sends when the app sets none. |
| `reported` | `unlisted` | The client sent a name that matches nothing on the list. It is a real name, so it is kept apart from no name. |
| `hint` | `claude`, `openai` | No name, but the user agent names a chat host. |
| `inferred` | `node`, `python`, `curl` | No name and no session, so only the HTTP client family is known. A coarse runtime, not an app. |
| `unknown` | `unknown` | None of the above. |

The label from initialize, `unlisted` included, is signed into the session handle, so later calls in the session keep it. A client that sends no name, or does not echo the session, is labelled per request. Such a request also carries `$mcp_protocol_version` from its `MCP-Protocol-Version` header (`other` when not a known version). To add a client, add its match to `harness()`, the label to `MCP_CLIENT_NAMES` and `CLIENTS` in [agents.mjs](../scripts/analytics/agents.mjs), and a test.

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

`$mcp_duration_ms` wraps the whole handler, including ticket issuance. Every reply is fully buffered, so there is no separate time-to-first-byte. It counts only time spent waiting on I/O inside the handler, and MCP handlers wait on none, so it reads 0 ms: 2 of 777 calls in the 30 days to 2026-12-18 were above 0, both test traffic. For CPU and wall time use the `cf-worker-timing` pull. See [Worker clock](#worker-clock). Body parsing and session checks happen before the timer starts. The server never sends an error message, since messages can echo arguments. `$mcp_error_message` is one of the fixed labels in `MCP_ERROR_MESSAGES` ([mcp-analytics.js](../src/worker/mcp-analytics.js)): an input check result such as `wrong_type` or `missing`, `error`, `exception` or `other`, or a JSON-RPC code from `-32768` to `-32000`. Anything else becomes `other`.

### Sessions and call links

A valid initialize response can issue a signed MCP session header. Clients that echo it within 30 minutes in the same edition produce `session_evidence = continued`. A transport session can span multiple user requests. Unrecognized, expired or missing handles fall back to `request`, which groups only messages from that one HTTP request, and the client label falls back to a hint or an inferred family ([Client identity](#client-identity)). Session handling never gates tool access. The signed header is excluded from analytics. The random identifier inside it groups events. Distinct IDs count temporary groups. They cannot measure unique people. A client can omit or misstate its name.

Use the [outcomes and quality dashboard](https://us.posthog.com/project/817129/dashboard/2505563) to check demand, missing capabilities, failures and model latency. Its four charts use the [saved definitions](../scripts/outcomes-dashboard.mjs). Six more (search misses, votes, quality checks, return frequency, retries) are parked: they count detailed reports, and no opted-in production report arrived in the 30 days to 2026-12-18 ([Dashboards](#dashboards)).

For an opted-in panel, join the server offer to the host result by random `call_id`. The first observed start for the same accepted tool can consume that binding once. A fresh panel starts with detailed call linking off; basic cards link their runs as in [Basic call link](#basic-call-link). Read Aloud can hold the current prefilled request’s random ID in memory for up to 30 minutes while you open the library to opt in and return to the unchanged draft. Only the first run after opt-in emits `td_host` with action `linked` and the same `call_id` and `run` as its start. This is evidence of a post-consent start. The panel never replays a pre-consent result or earlier actions. Editing the draft, changing voice, starting before opting in or revoking consent discards the pending link. An intervening switch, stale payload, cancellation, missing metadata or opt-out can also leave the call unlinked. In the report, `host_results` counts observed host results only. The handoff funnel’s `result` also includes validated late links, shown separately as `linked`. The link must match the first run in the visit, including its tool and run ID. The start and link must arrive within ten seconds of one another to allow for split batches. Conflicting evidence is excluded. Do not interpret missing links as abandonment. Within a visit, use `run` for one attempt, `workflow` for later steps and `retry_of` for an explicit retry after failure. A restored Voice take links subsequent exports to the original generation where possible. The report drops ambiguous joins. Separate a host acknowledgment from a file persisted to disk or a result read by an agent.

#### Basic call link

Basic card diagnostics, on by default, join a server call to the run it led to with no opt-in step. The Worker mints a random UUID for each `tools/call` (`crypto.randomUUID()` in [index.js](../src/worker/index.js)), records it as `call_id` on `$mcp_tool_call` and returns it to the card as `_meta["tooldrawer/call"]`. The card holds it in memory for the result it accepted, and the first run of that tool sends it as `call_id` on `td_run_started` and `td_run_finished`. To join, match `$mcp_tool_call.call_id` to `td_run_started.call_id` and follow `run` from there. `mcp_family` and timing are no longer the only link.

Rules for the basic link:

* Only the server's value. The card reads it only as a UUID v4 from tool-result metadata, sends it only on the run that consumed that binding (a run ID to call ID map in memory) and drops any other `call_id` a caller passes. The collector strips a basic `call_id` that is not a UUID v4 on a panel run start or finish.
* It follows basic exactly. No ID is held or sent when GPC or DNT is set, when **Card diagnostics** is off or on the website. A result accepted while reports were off stays unlinked when basic is turned back on, and opting in to detailed drops a basic binding (detailed keeps its own Read Aloud hold).
* Nothing new about the person. It names one server response, which is already random and already in `$mcp_tool_call`. It is never written to web storage and ends with the card.
* Why there is no link. Every card `td_run_started` carries `call_link`, one fixed label from `CALL_LINKS` ([vocab.js](../src/telemetry/vocab.js)), at basic and detailed: `linked` (it carries the call ID); `late_detailed` (a Read Aloud run linked after opt-in); `no_result` (no result reached the card first: a run before the result, or a card the person opened themselves); `no_meta` (the host delivered the result without `_meta["tooldrawer/call"]`); `edited` (the person changed the script, voice or sample, or a late copy of the result came after a local edit); `other_tool` (the call opened another tool, or the person switched tools); `stale` (a newer request superseded the result); `busy` (the result came while the card was recording); `consumed` (an earlier run in the card already used the call); `cancelled` (the host cancelled the call); `reset` (reporting restarted after the result) or `other` (such as a refused launch). The collector keeps it only on a card `run_started`. Cards built before the label send none; readers show those as `not_sent`.
* A result for a tool whose code was not loaded yet (split card builds load each tool family on first use) now opens that tool once it loads and binds the call. Before 2026-12-19 such a result never opened the tool, so its runs could not join.
* `host.result` and `host.linked` stay detailed. In basic traffic a call with no run is indistinguishable from a card that never reported, so do not read a missing link as abandonment. The handoff funnel in [handoffs.mjs](../scripts/analytics/handoffs.mjs) still requires a `host.result` or `host.linked`, so basic links appear in joins on `call_id`, not yet in its `result` stage. Its `card_runs` counts every card run start, those with a call ID, and the rest by `call_link` (`unlinked`); `npm run analytics:report` names the most common reason in its next steps.

Why the call ID and not the reporting ticket's random UUID: the call ID is already on both sides of the join, already validated by the collector on panel run events, and bound by the card to one accepted result and the next run of that tool. The ticket is a bearer credential reused for every event of the card for 30 minutes, may come from the resource page rather than a call, and its UUID is not on `$mcp_tool_call`; using it would mean exposing part of a credential in analytics and adding a field to server events.

For MCP search, the Worker derives a fixed task category from the query. Web and panel searches do this locally. A direct tool call uses the resolved tool ID. Inspect `intent_source` and `missing_capability` together. The classifier can mistake a substring for a task, especially outside its limited vocabulary. These labels cannot establish motivation or whether an agent or a person initiated the request. No conversation, query text, raw argument values, user files, scripts or tool response bodies are sent to analytics.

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
| `other_mcp` | Cursor, VS Code, Windsurf, GitHub Copilot, Grok, T3, other listed agents, unlisted and unknown clients | Any other card | Any other stdio agent |
| `web` | — | Website events (`surface = web`) | — |
| `cli` | — | — | `surface = cli` (a terminal) |

`--by client` shows the label inside each bucket, such as `claude-code` against `claude-desktop`, or `claude_ios` against `claude_web`. Local runs name the tool by its command (`speak`, `ocr`), not the web tool ID.

Read the gaps before the rates:

* MCP discovery and activation join only within a session. A client that does not echo the signed session header gets a new session per request, so its activation rate reads low. Check `session_evidence` on `$mcp_*` events first.
* Server activation and card activation are separate evidence. A host can offer a panel and never render it. Cards report only with a ticket, an accepted origin and basic diagnostics left on.
* Result means a finished run, a first value or a started save. It does not prove that someone kept or read the result.
* Local runs report only with `TOOLDRAWER_DIAGNOSTICS=1`, so the `cli` row is an opt-in sample. A failed run carries a fixed `err_code` (an `ERROR_CODES` value), and a run whose model download fell back carries the first `fallback_reason`. For `speak`, `session_failed` there means the float version of the voice model could not start and the run used the verified Q8 file. A run that loaded a model names it with `model_rev`, `model_variant` and `runtime` ([model-identity.mjs](../packages/tooldrawer/src/core/model-identity.mjs)): the same labels as the website for files in the shared manifest, `super-resolution-10-395472c` for Upscale, `rnnoise-weights-<version>` with variant `bundled` for Clean Audio's weights inside the RNNoise package, `cohere-transcribe-2-0-nano-onnx-772ddbc` with variant `q4` and runtime `transformers-4-4-0-next-1` for Remove Fillers & Pauses, and `ort-node-<version>`, `tesseract-<version>` or `rnnoise-<version>` for the library. The label of the command's largest model file wins, so a tokenizer or voice file never names the run. Every row also carries cohort labels ([diagnostics.mjs](../packages/tooldrawer/src/core/diagnostics.mjs)): `arch` (`x64`, `arm64` or `other`), `node_major`, `os_major` (the kernel major from `os.release()`, so 24 on macOS 15, 6 on a current Linux and 10 on Windows) and `process`, a random UUID made once per package process, so one CLI run or one stdio MCP server's rows group together and one looping process reads as one. It is never stored or reused. A failed run also names its `stage` ([stage.mjs](../packages/tooldrawer/src/core/stage.mjs)), the step under way when it failed: `model_fetch` (model lookup and download), `model_session` (onnxruntime session), `model_infer`, `input_read`, `output`, `network` (the YouTube caption lookup) or `run` (anything else). An error keeps the step it came out of, even when steps ran side by side. All of these are optional, so older packages keep working, and the collector stores a well-formed label it does not list yet as `other`. The collector accepts a row of up to 768 bytes; the largest row a current package can send is under 600. These labels reach people only with the next package release.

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
| client | `$mcp_client_name` mapped onto `claude-ai` (`claude`), `claude-code`, `claude-desktop`, `chatgpt` (`openai`, `chatgpt`), `codex`, `cursor`, `vscode` (`vscode`, `github-copilot`), `gemini`, `windsurf`, `zed`, `cline`, `goose`, `lm-studio`, `grok`, `t3`, `inspector`, `sdk-default`, `other` (a label this report does not know yet), `unlisted` (sent a name the Worker does not list), `inferred` (no name and no session; `node`, `python` or `curl` from the HTTP client) and `unknown` (no signal). Calls recorded before `unlisted` and `inferred` existed show both as `unknown`. |
| sessions | Signed MCP sessions whose first `tools/call` falls in the window. This is the unit for "first calls". |
| repeat sessions | Sessions that made two or more calls. This is the unit for "came back". |
| one-off calls | Calls from a client that did not echo the session header (`session_evidence = request`). They cannot be followed, so they are not sessions. |
| find_tool, open_tool, direct | Calls by route (`search`, `open`, `direct`). Per-tool counts are in the second table. |
| panel offers | Calls that returned a panel (`outcome_category = panel`). |
| linked runs | Panel offers whose call ID came back on a card run ([Basic call link](#basic-call-link)). |
| ok, failed, cancelled, no end | The linked run's ending: `ready` or `step_complete`; `failed`, `timeout`, `blocked` or `empty`; `cancelled`; or no `td_run_finished` yet. |
| saved | The linked run started a save (`td_export` `browser_started` or `host_confirmed`, same `run`). |
| host app | The card's `host_app` on the linked run. MCP calls carry no host app, so it is known only through the join. |
| host app and MCP caller | Every real panel run by its own `host_app` and the `mcp_family` signed into its ticket, with no join. A mismatch says the calling client's name does not match the app showing the card. |
| local failures | Failed `tooldrawer_local_run` rows by `os`, `arch`, `node_major`, `stage` and `err_code`, with the number of distinct random `process` IDs behind them. Older packages show `unknown`. |
| local package | `tooldrawer_local_run` by `agent` and `surface`. One install is one cache folder: `return_band = first` is a new install and `same_day`, `week`, `month` or `later` is a returning one. |

**What counts as an install.** Remote MCP has no install ID, by design: a signed session lasts 30 minutes and nothing survives between conversations ([Return within seven days](#return-within-seven-days)). So for hosted MCP the report counts sessions, and "repeat" means more calls in the same session, not a return visit days later. A client that opens a new session per conversation (ChatGPT does) shows one session per call. Only the local package measures return, through its opt-in `return_band`.

### How to read it

1. Read **Coverage** first. It says how much of the traffic the other tables can see:
   * *client reported its name*: calls whose client sent a name at initialize, listed or not.
   * *client named*: calls with a listed name or a host hint. *unlisted* and *inferred* are the shares that sent an unknown name, or sent none and kept no session. The rest is `unknown`.
   * *session followed*: the share of calls on a session that can be followed.
   * *Card runs without a call ID, by reason*: since the call link, every card run start that carries no call ID, by its `call_link` ([Basic call link](#basic-call-link)). `not_sent` is a card build from before the label. Read this before the join rate: `consumed` and `edited` are expected, `no_meta` points at the host, `no_result` at timing.
   * *join*: linkable panel offers that came back on a card run. Offers before `CALL_LINK_SINCE` (the first release whose basic cards send the call ID) do not count. A low join rate is a broken or blocked link (no card diagnostics, a host that drops tool metadata, a card that never rendered), not low completion. Completion rates are only as good as this number.
   * *host app on panel runs*: real panel runs whose card named its host app, and how many card builds the rest came from. A run without one comes from a card build whose basic events carried no device fields; current builds always send it.
   * *panel runs carrying a call ID*: the card side of the join. A card sends the call ID only on the first run after a call, so later runs in the same panel stay unlinked.
   * *runs linked to a call outside the pull*: a card named a call ID the pull never saw. It should stay near 0.
   * *PostHog real calls / Cloudflare real calls*: PostHog delivery against the Worker's own count. Cloudflare can only drop audit traffic, so PostHog reads somewhat lower once debug browsers and the historical QA windows are left out.
2. Then read **By agent client**: each cell is `current (previous)`.
3. The last table shows real and test events side by side, so a QA burst cannot pass as adoption.

Every input is self-reported and none is authenticated. The team's own use without an audit mark counts as real. Use the [QA connector](telemetry.md#enable-independently) for test traffic.

### Score records

`--scores` writes one [score record](agent-loop.md#score-records) per client and measure for the current window: `check: "agents-wild"`, `source: "field"`, metrics `<client>.sessions`, `.repeat_sessions`, `.calls`, `.panel_offers`, `.linked_runs`, `.ok_runs`, `.saved`, `.join_rate` and `.ok_rate` (client `all` included), `coverage.client_known`, `coverage.client_unlisted`, `coverage.client_inferred`, `coverage.session_followed`, `coverage.call_id`, `coverage.join`, `coverage.card_runs_with_call_id`, `coverage.host_app_on_runs`, and `local.<agent>.<surface>.runs` and `.returning`. `at` is the pull time. Rates with no denominator are `null` with verdict `skip`. Save them past `dist/` with `npm run score:history -- save`.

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

* `blob1` (method) is one of the MCP spec methods a client may send a server (`MCP_METHODS` in `src/worker/observability.js`), in lower case, whether or not ToolDrawer answers it: `prompts/list`, `completion/complete` or `logging/setlevel` are counted by name, so a rise in `-32601` (method not found) says which method clients wanted. `parse_error` is a body that did not parse, `unsupported` any other method string (never the string itself), and `other` a message with no method. Discovery rows use `discovery` and Worker rows `server_error` or `upstream`.
* Split public discovery documents from `tools/list`, `tools/call` and `resources/read`. A host can cache a resource, fetch it speculatively or never render it. Batch items count separately. The protocol does not establish who initiated a call, the agent's reasoning, or whether a human was present.
* For `tools/call`, compare `browse`, `search`, `open` and `direct`. Compare `no_matches`, negative JSON-RPC codes including `-32602`, and `panel_offered`. An HTTP 200 can contain an RPC error. Compare launch, text prefill and video link categories. No search string, link, prompt, tool arguments, conversation ID or result body is stored.
* Client family comes from the reported client name on initialize or an OpenAI/Claude request header hint. Neither is authenticated. Subsequent calls can be unknown. Do not join them by proximity, network or presumed identity.
* `blob9` is the release and `blob10` is batch/single or the discovery HTTP method. `blob11` is the QA run id on audit rows that name one, else empty. `double1` is Worker handler milliseconds across awaited I/O only, so it reads 0 for every MCP method (max 0 over the 24 hours to 2026-12-18; [Worker clock](#worker-clock)). `double2` is ready matches, `double3` HTTP status. On discovery rows all three are 0 placeholders. For server CPU and wall time use `cf-worker-timing`; for perceived delay use browser timings.
* This dataset has no error name, error code, JSON-RPC code or argument shape for MCP calls. Use PostHog `$mcp_tool_call` for those.

### Server failures

A Worker failure on any route is recorded. An exception is rethrown unchanged. A 5xx that a route returns is recorded with `err_name = none` and `err_code` from the status (`http_502`, `http_503` and so on), and the reply is unchanged. YouTube caption lookups record unexpected failures themselves and still answer 503. A blocked or busy lookup is a known outcome and is not a server failure. Three sinks:

* **Cloudflare Analytics Engine**: every occurrence on a non-MCP route, one row with `index1 = 'server'` (below).
* **PostHog** [`td_server_error`](#td_server_error): non-MCP routes, rate limited.
* **Sentry**: every route, including `/mcp`, rate limited the same way. MCP calls already have their own Analytics Engine row and PostHog `$mcp_*` event, so an MCP failure adds only the Sentry issue.

| Column | Value |
| --- | --- |
| `blob1` | `server_error` |
| `blob2` | Route category: `home`, `page`, `tool_page`, `directory`, `asset`, `sample`, `health` (`/health` and `/api/status`), `discovery`, `events`, `panel_events`, `youtube`, `mcp`, `other`. The path itself is never kept. |
| `blob4`, `blob5` | `err_code`, `err_name` (`none` for a returned 5xx) |
| `blob3`, `blob6`–`blob8` | `none` |
| `blob9`, `blob10` | Release (`audit-<sha>` for audit probes), `error` |
| `blob11` | QA run id on audit rows that name one, else empty |
| `double1` | YouTube only: milliseconds the lookup waited on its upstream before it failed (also `upstream_ms` on `td_server_error` and in the Sentry `extra`). 0 on other routes |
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
| `extra` | `repeats`: occurrences folded in since the last send for that key; `upstream_ms` on YouTube failures |
| `release`, `environment` | `RELEASE_SHA` (or `local`); `production`, `audit` for audit probes, `development` without a release |

Each isolate sends one event per route, name, code and status per minute and at most 20 per minute, like `td_server_error`. No URL, path, query, header, body, stack or error message is sent, scrubbed or not: a Worker error can echo request content, and the route, name, code and status are enough to group it.

#### Delivery failures

A failed send to PostHog or Sentry is counted per destination and class: `3xx` (refused redirect), `4xx`, `5xx`, `timeout` (3.5 s), `transport` (connection failed) and `build` (the payload or DSN could not be prepared). Keys are `posthog_<class>` and `sentry_<class>`. At least a minute after the first count, the next request on any route sends the counts as [`td_delivery_failures`](#td_delivery_failures) to PostHog. When any `posthog_*` count is in it, Sentry also gets a `warning` with fingerprint `["td_delivery_failures", "posthog"]`, tag `destination: posthog` and the counts in `extra`, so a PostHog outage shows up in Sentry and a Sentry outage shows up in PostHog. A summary that also fails is counted for the next minute. Counts are per isolate: an evicted isolate loses up to a minute. Probe requests never flush. The same request also flushes [`td_collector_rejects`](#td_collector_rejects), so a quiet collector still reports.

#### Workers Logs

[wrangler.toml](../wrangler.toml) enables Workers Logs with invocation logs off and query strings redacted. The only lines left are the Worker's own: `Telemetry delivery failed <posthog|sentry> <status or class>`. Every line marks a failure, so the head sampling rate is 1: sampling would drop exactly the lines worth reading, and normal requests log nothing. An uncaught exception still appears in Cloudflare's own exception record. `tests/observability-worker-failures.test.mjs` fails if a new `console.*` call appears in `src/worker/`. Keep log arguments to fixed labels and numbers.

#### Worker clock

Inside a Worker, `Date.now()` and `performance.now()` advance only when the isolate waits on I/O, as a timing side-channel defense. Pure CPU work reads as 0 ms. So a Worker-side timer measures waiting, never computing. Every server timing, what it includes and what it does not:

| Metric | Where | Measures | Does not include | Reads |
| --- | --- | --- | --- | --- |
| `$mcp_duration_ms` | PostHog `$mcp_*` | Handler time across awaited I/O, including ticket signing | CPU work, body parsing, session checks, network to the client | 0: MCP handlers wait on no I/O |
| `double1` on MCP rows | Analytics Engine, `index1` an edition | The same handler time | The same | 0 for every method |
| Upstream wait, `double1` on `upstream` rows | Analytics Engine, `index1 = 'server'`, `blob1 = 'upstream'` | Time awaiting an upstream: YouTube or the caption origin, the asset store for sample clips and Worker-fetched assets, PostHog and Sentry delivery, the collector's rate limiter | CPU work; the body of an asset reply that streams to the client after the headers (a byte-range sample reads the body, so that wait is in) | Real milliseconds ([Upstream waits](#upstream-waits)) |
| `upstream_ms` | `td_server_error`, Sentry `extra`, `double1` on YouTube `server_error` rows | How long a failed YouTube lookup waited before it failed | The same | Real milliseconds |
| CPU time p50/p95/p99 | `cf-worker-timing` (Cloudflare Workers analytics) | CPU per invocation, garbage collection included, measured by Cloudflare outside the isolate | Waiting on I/O | Real milliseconds, every route of the script together |
| Wall time p50/p95/p99 | `cf-worker-timing` | Invocation start until no more JavaScript runs: I/O waits and `waitUntil` work after the reply, such as PostHog and Sentry delivery | Network to the client | Real; higher than request time because delivery runs after the reply |
| Request duration p50/p95/p99 | `cf-worker-timing` | First request byte until the response finishes | `waitUntil` work | Real; the server part of what a client waits for |

Cloudflare does not split CPU, wall or request time by path, so MCP shares them with every other route. On 2026-12-18, over 24 hours and 48,275 requests: CPU p50 0.52 ms, p95 2.6 ms, p99 5.6 ms; wall p50 0.89 ms, p95 86 ms, p99 215 ms; request p50 0.79 ms, p95 3.7 ms, p99 11 ms. The baseline week had CPU p95 3.3 ms and request p95 4.6 ms over 53,310 requests. For perceived delay end to end, use browser timings. `/api/status?check=mirror` reports its own mirror `ms` and is not recorded.

#### Upstream waits

The Worker times each awaited upstream with `Date.now()` on either side, which is real time under the Worker clock. Rows go to Analytics Engine with `index1 = 'server'` and `blob1 = 'upstream'`, only when `MCP_METRICS` is on. Smoke probes write nothing; audit probes carry `audit-<sha>` and the QA run id, as elsewhere.

| Column | Value |
| --- | --- |
| `blob2` | Route category (as in [Server failures](#server-failures)), or `background` for work after the reply |
| `blob3` | Upstream: `youtube`, `caption_origin`, `assets`, `posthog`, `sentry`, `ratelimit` (`UPSTREAMS` in [observability.js](../src/worker/observability.js)) |
| `blob4` | Outcome class: `2xx`, `3xx`, `4xx`, `5xx`, `timeout`, `transport` |
| `blob9`, `blob11` | Release and QA run id, as on other rows |
| `blob10` | `request`: one row per request (YouTube lookups, sample clips, Worker-fetched assets). `minute`: per-isolate sums written at most once a minute (PostHog and Sentry delivery, the rate limiter) |
| `double1` | `request`: the wait in ms. `minute`: the summed wait |
| `double2` | Upstream calls (a YouTube lookup makes one to three) |
| `double3` | `request`: the reply status. `minute`: 0 |
| `double4` | The longest single call in ms |

A YouTube lookup's `double1` covers its whole lookup, which is upstream waits plus a little parsing. `blob4` on a lookup follows the reply: a busy or blocked lookup is `5xx` with status 503, a video with no captions `4xx`. Summed rows come from deliveries in any request, including audit ones, and an evicted isolate loses up to a minute. Waits are capped at ten minutes.

```sql
SELECT blob2 AS route, blob3 AS upstream, sum(_sample_interval) AS requests,
       quantileExactWeighted(0.5)(double1, _sample_interval) AS p50_ms,
       quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_ms
FROM tooldrawer_mcp
WHERE index1 = 'server' AND blob1 = 'upstream' AND blob10 = 'request' AND blob9 NOT LIKE 'audit-%'
  AND timestamp >= now() - INTERVAL '7' DAY
GROUP BY route, upstream ORDER BY requests DESC
```

For summed rows, the mean is `sum(_sample_interval * double1) / sum(_sample_interval * double2)`. `npm run telemetry:pull -- cf-worker-timing` pulls both shapes with the Cloudflare quantiles ([Pull telemetry without a copy step](telemetry.md#pull-telemetry-without-a-copy-step)).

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
| `err_site` | Which catch site in our own code reported it, a fixed id from `ERROR_SITES` in [vocab.js](../src/telemetry/vocab.js), such as `recent_tools`, `storage_estimate` or `tour_clip`. When the error itself gives no reason (a bare `TypeError` from a storage API, a media element with no `MediaError` code), the site's own code replaces `unknown`: `storage_blocked`, `cache_unavailable`, `idb_failed`, `module_load_failed`, `fetch_failed`, `media_failed`, `decode_failed` or `encode_failed`. Never derived from the error. |
| `status` | HTTP status, 0–599, when known |
| `online` | `navigator.onLine` at the time |
| `model_id`, `backend`, `attempt` (≤ 10), `fallback`, `ms` | When the caller knows them |
| `load` | Model stages only: the load the error belongs to, when known. Its `td_model_load` events carry the [model and runtime labels](#which-model-and-runtime-ran). |
| `asset`, `transfer` | Which model file and how it arrived: `weights`, `tokenizer`, `lexicon`, `voice`, `runtime`, `other`; `stream`, `native`, `gzip`, `parts`, `cache`, `other` |
| `format`, `bytes_mb` | MIME major type (`audio`, `video`, `image`, `text`, `application`, `other`) and size in MB (≤ 1024) |
| `err_msg` | Detailed only, and only for an error thrown with a `code` from `ERROR_CODES`. A scrubbed developer message, 1–160 characters. |

An identical stage, code and name within 2 seconds is dropped. A recovery (`fallback: true`) and the failure after it are different reports, so a retry that fails the same way still sends its final error. Code that reports an error marks it with `Symbol.for("td.reported")`, so the drawer, Voice and Speech to Text runners skip it. The first three `script` and `promise` window errors per view also send `td_error`, alongside the existing `td_issue`. A `script` error with no thrown value from a file outside the page's origin sends neither and does not count toward the three. One with no thrown value from the page's own origin, and a rejection with no reason, get a code from the browser's wording when a rule matches, else `script_no_value` or `promise_no_value`; the message stays on the page. The browser's benign ResizeObserver loop notice sends one `td_error` per page with `resize_loop`, no `td_issue`, and does not count toward the three. Browsers mute errors from other origins that way, and Firefox on iPhone injects scripts into every page; such an error has nothing to act on. Our own scripts are inline or load with CORS, so their errors keep the thrown value.

A storage failure the model cache swallows so the load can go on ([cached-model.js](../src/tools/cached-model.js): a full disk on write, Cache Storage that will not open, a cached entry with the wrong hash or size) is reported by the JavaScript Kokoro and Moonshine workers as a `td_error` at `model_cache` or `model_verify` with `fallback: true` and its fixed code (`quota_exceeded`, `cache_unavailable`, `hash_mismatch`, `size_mismatch`). It is a recovery, so error and failure rates leave it out; the `storage_quota` and `model_cache_write_failed` [fault signatures](telemetry.md#fault-signatures) count it. Before, these failures sent nothing.

Sentry gets every accepted `td_error`:

* message `td_error <stage> <err_code>`, with `unknown` when there is no code
* fingerprint `[tool, stage, err_code]`
* tags: `stage`, and when present `tool`, `surface`, `err_name`, `err_code`, `err_site`, `backend`, `model_id`, `host_app`, `platform`, `browser`, `device_class`, `os_major`, `major` (browser major version; `0` when the user agent names none, as in a chat app's webview on iPhone), `app_build`, `status`
* `extra.err_msg` for detailed reports only. No visit, run, view or call ID.

Sentry also still gets every `td_issue` and any other event whose action is `failed`, `timeout` or `blocked`, except `td_model_load`, `td_panel` and `td_control`. A model load failure reaches Sentry once, through its paired `td_error`.

### `td_model_load`

One timeline per cold model load. See [Model loading](#model-loading) for each engine.

| Field | Values |
| --- | --- |
| action | `start`, `fetch_start`, `fetch_done`, `cache_hit`, `cache_miss`, `verify_done`, `decode_done`, `session_created`, `first_infer`, `ready`, `failed`, `fallback`, `cancelled` |
| `model_id` | `kokoro`, `kokoro_compact`, `kitten`, `moonshine`, `whisper`, `parakeet`, `silero_vad`, `denoise`, `vision`, `segment`, `detect`, `ocr`, `embed`, `upscale`, `device_speech`, `yamnet`, `ner`, `translate`, `diarize`, `handwriting`, `face`, `cohere`, `filler`, `marblenet_vad`, `firered_vad`, `ced`, `leanscene`, `yunet`, `dfine`, `lr-asd`, `other` |
| `backend` | `javascript`, `webgpu`, `wasm`, `webgl`, `other`; `none` only on a run that computed nothing (a cached or recorded take, or a run with no model load whose tool has no backend yet) |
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

One event per press, committed edit or finished gesture. Detailed reports only. Basic reports reject it. The action is a control ID `<area>.<name>`. The full list is in [src/telemetry/controls/](../src/telemetry/controls/index.js), about 135 IDs.

A control is sent one of two ways, never both for one gesture: a `data-td-control="<id>"` attribute, which [interaction.js](../src/ui/interaction.js) sends on a trusted click, or an explicit `control(id, data)` call. An empty `data-td-control=""` blocks a parent tag from counting the same press.

Allowed data: `tool`, `on`, `rate_pct` (≤ 200), `position_s`, `jump_s`, `direction` (`forward`, `backward`), `drag`, `drag_ms`, `voice_id`, `requested`, `model`, `chars`, `chars_added`, `chars_removed`, `index` (≤ 100,000), `count`, `run`. Anything else is dropped. Numbers are rounded and clamped. Edits are sent as lengths from one editing session (focus to change), never the text. Sliders and scrubbers send one event per gesture. Held keys and arrow steps are coalesced. `voice_id` is a Kokoro voice, a `quick_*` voice, `device` or `other`. A system voice name never becomes a label.

| Area | File | What it covers |
| --- | --- | --- |
| `voice` | [voice.js](../src/telemetry/controls/voice.js) | Text to Speech: play, pause, replay, generate, speed, scrub and seek, sentence jump, voice picker, audition, samples, edits, model, save, copy, send, device-voice fallback buttons |
| `transcribe` | [transcribe.js](../src/telemetry/controls/transcribe.js) | Speech to Text: edit save and cancel, handoffs to Voice, Redact and Sort notes |
| `clean_audio` | [clean_audio.js](../src/telemetry/controls/clean_audio.js) | Empty on purpose. Clean Audio presses stay in `td_audio_control`. |
| `edit_video` | [edit_video.js](../src/telemetry/controls/edit_video.js) | Remove Fillers & Pauses: clean up video in one step, cut, put back, remove fillers, shorten pauses, undo, redo, seek by word. `count` is how many words and pauses changed |
| `reframe_video` | [reframe_video.js](../src/telemetry/controls/reframe_video.js) | Reframe Video: play, pause, speed, jump to a cut, pick a face, nudge, layout, scope, show framing, undo, redo, reset, sample, cancel, save. No counts or positions, and never who or what is in the picture |
| `player` | [player.js](../src/telemetry/controls/player.js) | Shared audio transport: play, pause, scrub drag, seek, key seek, speed |
| `studio` | [studio.js](../src/telemetry/controls/studio.js) | File tool shell: pick, sample, cancel, retry, start over |
| `documents` | [documents.js](../src/telemetry/controls/documents.js) | Quote check and review player |
| `vision` | [vision.js](../src/telemetry/controls/vision.js) | Background Remover |
| `photos` | [photos.js](../src/telemetry/controls/photos.js) | Image Upscaler |
| `delivery` | [delivery.js](../src/telemetry/controls/delivery.js) | Open in browser from a failed chat save, large-file browser link |
| `host` | [host.js](../src/telemetry/controls/host.js) | Handoffs, open link, open site, send to chat |
| `app` | [app.js](../src/telemetry/controls/app.js) | App shell: drawer, switcher, clear models, page drop and paste |
| `library` | [library.js](../src/telemetry/controls/library.js) | Tool library, favorites, recent tools, settings |
| `atelier` | [atelier.js](../src/telemetry/controls/atelier.js) | Actions menu and the `/tools` list |
| `extras` | [extras.js](../src/telemetry/controls/extras.js) | Setup dialog, header switcher and sound toggle |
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
| `warm` | `true` when a model was already loaded and none loaded since the input; `false` when a load ran after the input, or the input waited for one already running; omitted when unknown |
| `cache`, `transfer` | From a model load after the input. Omitted on warm values. |
| `model_id`, `backend`, `run` | When known |

### Runs that stop without finishing

A run with `run_started` and no `run_finished` used to be only "unknown". A tab the browser kills for memory, common on iPhone with large models, looked the same as a person closing it. Three basic events now tell them apart. They carry fixed labels only, follow the same basic and detailed rules, GPC and DNT as every other event, and need `run`.

| Event | When | Action | Fields |
| --- | --- | --- | --- |
| `td_run_hidden` | The page turned hidden while the run was active. Sent at once with `keepalive`, because a hidden page may be frozen or killed. | Last stage: `work`, `load`, `read`, `decode`, `infer`, `output` | `run`, `ms` since the run started, `model_id`, `backend`, `heap_pct` where the browser has `performance.memory` |
| `td_run_closed` | `pagehide` while the run was active: the person closed the tab, reloaded or left. In a chat card, also when the host app tells the card it is closing, sent at once with `keepalive`, because the host may remove the frame without `pagehide`. | Last stage | As above, plus `hidden` (was it hidden first) |
| `td_run_interrupted` | The next website load in the same tab and visit found a run with neither `run_finished` nor `pagehide`: the page died. | How this page loaded: `reload`, `navigate`, `back_forward`, `other` | `run` (the lost run's ID), `stage`, `elapsed_band` (`under_10s`, `under_1m`, `under_5m`, `under_30m`, `over_30m` since it started), `hidden`, `model_id`, `backend`, `heap_pct` last seen |

How to read them:

* A run with `run_closed` and no `run_finished` was left by the person, or by a reload they started.
* A run with `run_interrupted` was cut off without `pagehide`. `action = 'reload'` is the closest observable sign of a memory kill: Safari and Chrome reload a tab that crashed when the person returns to it. `hidden = true` means it died in the background.
* A run with neither stays unknown: the tab was closed after it crashed, the visit ID expired (30 minutes) or the run was in a chat card.
* The stage starts at `work`. Model loads move it to `load`, `ready` or `first_infer` to `infer`, and the first value to `output`, only forward. A tool can name its own stage with `runStage(id, stage)`.
* Chat cards send `run_hidden` and `run_closed` but never `run_interrupted`, because cards write nothing to web storage. A website page whose storage is blocked or partitioned sends the marks and silently skips the note.
* On a card, `run_hidden` followed by nothing is the closest sign that the host app or the system killed it: a card cannot leave a note for a later load. A card killed while visible leaves only `run_started`.

Readers: [runs.mjs](../scripts/analytics/runs.mjs) splits each tool and surface's `unknown` runs into `interrupted`, `closed` and `hidden` (went hidden and never came back), with `hidden_stages` by the stage reached, and the findings report a rise in `hidden` as `vanished_hidden_rate`. The diagnostics summary counts `run_hidden_rate` and `run_closed_rate` per run started, by tool, host app, browser, platform, device class, build and release, so a rise in one host app fires a flag.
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
| `snapshot` | Once per page as soon as its probes finish after the first tool open that was reported, and always just before the first `run_started` of a visit that has none yet (`beforeFirstRun` in [metrics.js](../src/ui/metrics.js)), so every run's visit has one. A storage probe that has not settled in a second is left out. Nothing is probed while reporting is off. | `wasm_simd`, `wasm_threads` (`WebAssembly.validate` of a tiny module each, never compiled or run), `sab` (SharedArrayBuffer exists; `isolated` is already on every event), `storage_band`, `persisted`, `rec_audio`, `rec_mp4`, `rec_webm`, `canvas_stream` |
| `adapter` | Once per page, only when a tool asks for a WebGPU adapter. The request is shared through `requestAdapterOnce`, so the page asks once. | `gpu_adapter`; with an adapter `gpu_vendor`, `gpu_fallback` (software adapter), `gpu_f16` (`shader-f16`), `gpu_subgroups` (`subgroups`), `gpu_buf` (`maxBufferSize`), `gpu_bind` (`maxStorageBufferBindingSize`); without one `gpu_probe`: `null`, `timeout` (1.5 s) or `error`. `tool` and `model_id` name the first caller. |
| `backend` | Where a tool chose to run a model: once per tool, model and backend per page. A GPU run that falls back to the CPU sends a second record. | `model_id`, `backend`, `gpu_vendor`, and `cpu_reason` whenever the backend is not `webgpu` or `webgl` |

Values:

* `storage_band` (detailed only; quota tracks free disk space, so it stays out of basic traffic): `navigator.storage.estimate()` quota in decimal order-of-magnitude bands: `lt1g`, `1g` (1–10 GB), `10g`, `100g` (100 GB and up). `persisted` is `navigator.storage.persisted()`. Either is left out when the browser refuses, as an opaque card may.
* `gpu_buf`, `gpu_bind` (detailed only, to keep basic traffic coarse): power-of-two bands `lt128m`, `128m`, `256m`, `512m`, `1g`, `2g`, `4g` (4 GiB and up), each band from its value up to the next.
* `rec_mp4`, `rec_webm`: `MediaRecorder.isTypeSupported` for the two types video export tries (`src/tools/video.js` (retired)). `rec_audio`: MediaRecorder exists, which Speech to Text and tab capture need. `canvas_stream`: `canvas.captureStream` exists.
* `cpu_reason`, first match wins: `save_data`, `slow_net` (2G or 3G), `low_ram` (under 8 GB), `ipad`, `mobile` (Android, iPhone, iPod; the voice player may use an iPhone GPU), `linux` (Linux and ChromeOS, where Mesa GPUs garble Kokoro) from the page; `no_webgpu` (no `navigator.gpu`), `no_adapter` (null, timed out, rejected or software adapter); `gpu_failed` (the GPU run failed and retried on the CPU); `small_model` (the small voice was chosen); `cpu_only` (the model runs only on the CPU here: Moonshine, the quick voices); `policy_other` (anything else).

Today the shared engine ([engine.js](../src/tools/engine.js)) records `backend` for Text to Speech, Audiobook, Speech to Text and the voice frame, which relays its choice and adapter summary to the outer page as `capability` notes. The `model_load` `fallback` for missing WebGPU now carries the calling tool and model instead of always `voice` and `kokoro`. Cutout records its choice too: `webgpu`, or `wasm` with the reason (`cpu_only` in a chat panel, where the GPU is not tried yet). Engines that always run on the CPU and never choose (the other image, vision, Whisper and workflow workers) send no `backend` record yet; their `model_load` events already say `wasm`.

Why these are basic. Every value is a yes/no flag or one of at most seven bands, and the visit ID that groups them lasts 30 minutes at most, so they cannot follow a person between visits. Most flags follow from the browser and major version that basic already sends. The bands are coarse on purpose: browsers already round adapter limits into a few tiers, and the quota bands are a factor of ten wide because quota tracks free disk space. Nothing here sends an adapter's description, architecture or exact limits, an exact quota or usage, a codec list or a feature list beyond the two named features.

### `td_server_error`

Sent by the Worker when `APP_METRICS` or `MCP_POSTHOG` is on with a token, for non-MCP routes. Properties: `route` (the categories above), `err_name` (`none` for a returned 5xx), `err_code`, `status`, `repeats` (occurrences folded in since the last send), `upstream_ms` (YouTube only: how long the lookup waited before it failed, see [Worker clock](#worker-clock)), `release` and `audit_release`. `distinct_id` is `tooldrawer-worker`. Person profiles and GeoIP are off. Each isolate sends one event per route, name, code and status per minute, and at most 20 per minute. No URL, query, body, header or message.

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
| Media | `decode_failed`, `unsupported_format`, `audio_context_failed`, `autoplay_blocked`, `mic_denied`, `mic_unavailable`, `encode_failed`, `seek_failed`, `media_failed`, `canvas_lost` (the browser dropped a 2D canvas, as when its graphics process crashes) |
| Host | `host_timeout`, `host_refused`, `host_unsupported`, `sandbox_blocked`, `download_blocked` |
| Captions | `lookup_blocked`, `video_unavailable` |
| Generic | `cancelled`, `busy`, `empty_input`, `too_large`, `permission_denied`, `security_error`, `not_supported`, `invalid_state`, `unknown` |
| Local package | `invalid_input` |
| Uncaught | `script_no_value`, `promise_no_value`, `resize_loop` |

New codes are appended to the list. Keep the existing order.

`classifyError` takes the first match: an HTTP status (`http_<code>`, `http_4xx`, `http_5xx`), an `err.code` that is already a fixed code, a media element's numeric `MediaError` code (1 `aborted`, 2 `fetch_failed`, 3 `decode_failed`, 4 `unsupported_format`, anything else `media_failed`), an AbortError that says "cancel", offline plus network wording, message rules, then name rules. Message rules cover the usual Chrome, Safari and Firefox wording for failed fetches, lost connections, DNS, certificates, blocked requests, failed module imports and JSON errors, plus WebGPU, Wasm memory, WebGL and session creation failures. A content security policy that blocks WebAssembly compilation (`Refused to compile or instantiate WebAssembly`, `wasm-unsafe-eval`, `blocked by CSP` on a `WebAssembly.*()` call) is `wasm_compile`, so the engine files it under `model_session`; other CSP refusals stay `csp_blocked` under `model_fetch`. The local package maps a cache path that is a file, or a file where a folder belongs (`ENOTDIR`, `EISDIR`, `EEXIST`), to `cache_unavailable`; before, it read as `unknown`. Product code attaches fixed codes to its own validation errors (`bad_format`, `too_large`, `empty_input` and others) so they group without a message.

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
| Download host switch in verified delivery ([delivery.js](../src/tools/delivery.js)): Voice, Speech to Text, the Whisper speech worker, Cutout, Erase, Handwriting, and Clean Audio's RNNoise module (mirror to jsDelivr) | `td_model_load` `ready` | `mirror_fallback: true`, `fallback_reason` (the first switch in the load, or why earlier loads died halfway when that made this one ask the pinned source first). Voice and Speech to Text detailed run events also carry both. |
| GPU to CPU retry in the shared engine | `td_model_load` `fallback` | `backend: wasm`, `attempt: 2`, `fallback: true`, `fallback_reason` (`gpu_*`). The paired `td_error` keeps `err_code`. |
| Cutout from the GPU to the CPU ([inference.js](../src/tools/inference.js)) | `td_model_load` `fallback`, on the CPU's own `load` | `backend: wasm`, `attempt: 2`, `fallback: true`, `fallback_reason` (`gpu_*`). The GPU's `failed` and its `td_error` have `fallback: true` and keep `err_code`. A `td_capability` `backend` record follows with `cpu_reason: gpu_failed`. |
| Retry of a cold download the network dropped, in the shared engine | `td_model_load` `fallback` | same `backend`, `attempt: 2`, `fallback: true`, `fallback_reason` (`mirror_network` or `truncated`). The paired `td_error` has `fallback: true` and keeps `err_code`. |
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

`err_msg` exists to tell two failures with the same code apart. `reportError` sends it only for an error that carries a fixed `code` from `ERROR_CODES`, because only code we wrote sets one. It is the only source: an `err_msg` a caller puts in the data of `metric()` or any other event is dropped, because a name without quotes can pass the scrubber. A browser `DOMException`, a worker `ErrorEvent` or a library error can quote a filename, a link or text, so its message stays in the local Diagnostics log. A worker `ErrorEvent` never sends its message, even when the caller adds a fixed code. `scrubMessage()` runs on the page, and the collector runs it again. Errors at the `host` stage never send a message, because a chat host can echo a filename or draft text in its own error. Scrubbing removes known patterns only: an unquoted name or sentence inside a message would survive, so keep user text out of thrown messages.

* Links become `<url>`, including `blob:`, `data:`, `file:`, `www.`, bare common domains, any dotted host followed by a port or a path, IPv4 addresses and `localhost`.
* File names with a document, image, audio, video or subtitle extension (`.pdf`, `.docx`, `.heic`, `.wav`, `.srt` and similar) become `<file>`. Code and model files such as `.js`, `.wasm` and `.onnx` stay. Words before the name are not removed, so `Cannot open Jane Smith resume.pdf` becomes `Cannot open Jane Smith <file>`.
* Emails become `<email>`, including addresses with an undotted domain such as `name@corp`.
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

Each cold load sends one `td_model_load` timeline. Warm loads send nothing. On the website most loads start before the person gives any input: see [Loads that start before the input](#loads-that-start-before-the-input). `ms` on each mark is the time since the previous mark. Stage totals carry forward:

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
| Moonshine (Speech to Text) | `moonshine`, `wasm` | Shared engine sequence | One timeline per cold load. Speech to Text no longer runs its own timer. On the website it starts [before the input](#loads-that-start-before-the-input). Otherwise it starts when a file is chosen or a recording starts, alongside reading, decoding or capture. `first_infer` is the first job alone. For a recording, `start` comes before `td_run_started`. |
| Visual worker (Grab, Takes, Attention, Charts, Whiteboard) | `segment`, `vision`, `detect`; `wasm` | `start` → `cache_hit` or (`cache_miss` → `fetch_start`) → `fetch_done` → `verify_done` → `session_created` → `ready` → `first_infer` | Marks also cover warm prepares. `attempt` counts loads in one worker. A worker crash or 90 s silence fails the load at the stage after the last mark. |
| OCR (Tesseract) | `ocr`, `wasm` | `start`, `fetch_start`/`cache_hit`, `fetch_done`, `session_created`, `ready`, `first_infer` | Middle stages come from the library's status strings. If the pinned language file fails, a `td_error` with `fallback: true` and a `fallback` mark at `attempt: 2` come before the backup source. |
| Whisper speech worker (Caption, Clip, Clip Proof, Speaker Turns, Bleep, Edit Audio) | `whisper`, `wasm` | `start` → `fetch_start` → `fetch_done`, `session_created`, `ready` together → `first_infer` | Cold workers only. Stages come from the worker's loading statuses and its first window, so `fetch_done` includes the runtime import and `session_created` has no time of its own. A cancel before `ready` sends `cancelled`. |
| Workflow worker models | `ocr` (Handwriting), `segment` (Product Photos cutout), `translate`, `diarize`; `wasm` | `start` → `fetch_start` → `fetch_done`, `session_created`, `ready` together → `first_infer` | Stages come from the worker's status messages, so `fetch_done` through `ready` land at once. No cache or byte information. |
| Image, embedding and name workers ([inference.js](../src/tools/inference.js)) | `segment` (Cutout), `upscale`, `vision` (Trace, Erase), `embed` (Note Sorter, related-wording search, What Changed?, Fit This Thread), `ner` (Wrong Client Check, Private Copy); `wasm`, or `webgpu` for Cutout on the website where the computer has a real GPU ([cutout-gpu.js](../src/tools/cutout-gpu.js)) | `start` → `fetch_start` → `cache_hit`/`cache_miss` → `fetch_done`, `session_created`, `ready` together → `first_infer` | A job that spawns its worker starts the clock; a reused idle worker that still has to load starts it at its first "Loading" status and makes the run cold. `cache_hit` means every model file came from browser storage. A failure before `ready` is reported once at the worker's stage (`model_fetch` for a blocked download, `model_session` when the session cannot start). A Cutout load that fails on the GPU ends with `failed` and `fallback: true`. The CPU then has its own `load`, with a `fallback` mark after `start`. The GPU load checks one test picture before `ready`, inside `fetch_ms`. A prepared load (below) has its own timeline. |
| Prepared loads ([warm.js](../src/tools/warm.js), `prepareModel`) for the image, embedding, name, Whisper and workflow workers | As the worker type; `wasm` | `start` → `cache_hit` → `session_created` → `ready` → `first_infer`, sent together when the worker reports | Chat panels only for Cutout and Upscale; the website uses [the load below](#loads-that-start-before-the-input). A preparation reads only cached weights while the tool is open. It sends nothing until the worker says how it went, and nothing at all when the model was not cached. `session_created` carries the whole preparation time. The first result of the job that claims the worker marks `first_infer` on the same `load`. A preparation that fails (the library, a cache read, the session) sends `failed` and a `td_error` at its stage with `fallback: true`, and the worker is dropped, so the next job starts a fresh one instead of stalling on a broken one. A parked worker that crashes or posts a message the page cannot read is a `worker` error (`worker_crashed`, `worker_failed`) with its `tool` and `model_id` and `fallback: true`. |
| Blur Faces (BlazeFace) | `detect`, `wasm` | `start`, `fetch_start`, `fetch_done`, `session_created`, `ready`, `first_infer` | Main thread. |
| Denoiser (Clean Audio) | `denoise`, `wasm` | `start` → `fetch_start` → `fetch_done` → `session_created` → `ready` | `fetch_done` is the module download from the model mirror and its import. A switch to the jsDelivr copy puts `mirror_fallback` and `fallback_reason` on `ready`. `session_created` is Wasm compile and instantiate. `first_infer` comes from a separate timer around the first frame, so it has no `load_ms`. On the website the module is also saved on the device, but no `cache_hit` or `cache_miss` is sent. The faster denoiser layer has no label of its own: it runs where the visit's `td_capability` snapshot has `wasm_simd: true`. |
| YAMNet (Find Sound) | `yamnet`, `wasm` | `start` → `fetch_start` → `fetch_done` → `session_created` → `ready` → `first_infer` | `fetch_done` covers the runtime, Wasm files and weights (`bytes_mb: 4`). `first_infer` is the first 1 s frame. |
| Face Landmarker (sticker) | `vision`, `wasm` | `start` → `fetch_start` → `fetch_done` → `session_created` → `ready` → `first_infer` | `fetch_done` covers the bundle, Wasm and the 3.6 MB task file. |

### Loads that start before the input

A website tool loads its model when it opens. With no copy on this device it downloads one. With a saved copy it reads that and downloads nothing, so the load has `cache_hit`. Data Saver, 2G and 3G stop both. A remembered Cancel or Delete stops only the download. Speech to Text and Text to Speech do not read a saved copy early on phones, tablets, touch screens or with less than 8 GB of memory, and Text to Speech does so only for the Kokoro voices. Pressing Choose on a computer loads the model if opening did not, for example after a failed load or a cancelled job. Chat panels never download early.

An early load is an ordinary timeline with these differences:

* It has no `run`, and no `td_run_started`, `td_ttfv` or `td_run_finished` goes with it. Only the visit's `td_capability` records may, where the tool picks a backend. A visit whose only model events are a load never used the tool. Do not count loads as use or activation.
* A job that starts during the load waits for it. There is still one `load`, the job's `td_ttfv` and `td_run_finished` name it, and both say `warm: false`. A job that starts after the load has `warm: true` on its `td_ttfv`.
* Cancel in the model line, or opening another tool, ends the load with `cancelled` and no error. The next job sends a new `load`.
* A saved copy that turns out to be damaged or incomplete ends the load of a drawer with `cancelled`. Nothing downloads until Choose or a file.
* A failed early load of a drawer has `fallback: true`, also on its `td_error`, because the job tries again. If that fails too, the job's own `failed` has no `fallback`.
* A failed early load of Speech to Text or Text to Speech has no `fallback`, though the next job tries again. A model `td_error` with no `run` was early.
* Speech rendered before Play sends no run, first value or playback until Play. It does mark the load's `first_infer`. The run's `compute_ms` counts it, and its `first_ms` is near 0.

How long people waited, and what the early start saved, comes from existing fields. Join `td_ttfv` to `td_model_load` on `view_id` and `load`. All times are `elapsed_ms`, one clock per page:

| Question | Answer |
| --- | --- |
| When did the person give the input? | `ttfv.elapsed_ms - ttfv.ttfv_ms` = `input` |
| Did the load start early? | `start.elapsed_ms < input` |
| How long did they still wait for the model? | `max(0, ready.elapsed_ms - input)` |
| How much of the load was hidden? | `min(ready.elapsed_ms, input) - start.elapsed_ms` |

Compare `ttfv_ms` between early and late loads with the same `model_id`, `backend`, `cache` and `device_class`. Late loads come from slower connections and people who pressed Cancel, and Data Saver also keeps Cutout on the CPU, so the hidden time is the fairer measure.

### Which model and runtime ran

Every `td_model_load` carries a random `load` UUID. `modelTimer` makes one per timer, and `timer.load` returns it. A worker record forwarded with no ID gets a new one at `start`, and that tool's later stages for the same `model_id` share it. The tool's `td_run_finished`, `td_ttfv` and model-stage `td_error` events carry the tool's latest `load`, so a run joins the load that served it, warm or cold. A warm run names the earlier load. `td_run_started` carries no load, because a cold run's load starts after it.

Three fixed labels say exactly what ran. The collector accepts only the listed values, and the client sends any other string as `other`.

| Field | Values | Source |
| --- | --- | --- |
| `model_rev` | `<repo slug>-<first 7 hex of the pinned revision>`, such as `kokoro-82m-v1-0-onnx-1939ad2`. A file pinned by URL and digest (Tesseract, YAMNet, BlazeFace) uses its SHA-256. RNNoise, whose weights are compiled into its package, uses the package version (`rnnoise-weights-2025-1-5`). | Generated into [model-labels.js](../src/telemetry/model-labels.js): `MODEL_REVS` from [model-files.json](../src/tools/model-files.json), `SOURCE_REVS` from the pins in source (`owner/repo/resolve/<commit>/`, a `"owner/repo", "<commit>"` pair, or a `mediapipe-models` URL followed by its SHA-256) |
| `model_variant` | `fp32`, `fp16`, `q8`, `q4`, `q4f16`, `compact`, `mixed`, `bundled`, `other` | The weight file the session loaded. `compact` means a decoded compact download (`compact: used`). `mixed`: one session loads files of two precisions (EdgeTAM). `bundled`: the weights ship inside the runtime package, so there is no file to choose (RNNoise). |
| `runtime` | `<library>-<version>`, such as `ort-1-23-2`, `transformers-4-3-2`, `kokoro-js-1-2-1`, `tesseract-6-0-1`, `mediapipe-vision-0-10-21`, `rnnoise-2025-1-5`; `tooldrawer-js` for the in-repo JavaScript Kokoro and Moonshine engines, whose version is `app_build` | Generated from the `package@version` pins in `src` |

`node scripts/model-labels.mjs` regenerates the labels. `npm run add-model` runs it after changing the manifest. [telemetry-model-identity.test.mjs](../tests/telemetry-model-identity.test.mjs) fails when the file is stale, or when a `modelLabels(file, variant, library)` call names a file or library that is not pinned. A version bump without regenerating fails the test instead of sending unknown labels.

[telemetry-model-coverage.test.mjs](../tests/telemetry-model-coverage.test.mjs) lists every model load site in `src`. It fails when a file gains a model loader (`InferenceSession.create`, `pipeline`, `from_pretrained`, MediaPipe `createFrom…`, `loadAndCompile`, `Rnnoise.load`, Tesseract `createWorker`, `loadRecorder`) or a `modelTimer` that is not listed, when a `modelTimer` spreads no labels, when a `modelLabels` call can produce a load without all three labels, when a pinned model is named by no `modelLabels` call, or when an `infer()` job type, visual tool or forwarded worker model has no labels or no load timer. It prints the label table for every site.

The precision of a file whose name does not state it was read from the file once: the ONNX graph's weight types (upscale, Trace, Erase and PP-DocLayout hold only FP32 weights; both Kitten files are int8 dynamically quantized), or a byte-for-byte match with MediaPipe's own `float16` file (Gesture Recognizer, Face Landmarker). The MagicTouch task file holds int8 graphs. A new pin of such a file needs the same check before its variant is written down.

| Engine | `model_rev` | `model_variant` | `runtime` |
| --- | --- | --- | --- |
| Shared engine, Kokoro | Kokoro | `fp32` on WebGPU, `q8` on Wasm, `compact` when the compact file served it | `kokoro-js-1-2-1` |
| Shared engine, Moonshine | Moonshine | `q8` | `transformers-4-3-2` |
| Shared engine and forwarded records, Kitten | Kitten Nano 0.8 int8 or Nano 0.2 (the worker's record says which) | `q8` | `ort-1-22-0` |
| JavaScript Kokoro and Moonshine workers | Kokoro, Moonshine | `q8` | `tooldrawer-js` |
| Whisper speech worker, Cutout on the CPU | Whisper, ormbg | `q8` | `transformers-4-3-2` |
| Cutout on the GPU | ormbg | `fp16`, or `fp32` on a GPU without `shader-f16`. The same `q8` file downloads and the worker widens it, so this is what ran, not what was downloaded. | `ort-1-31-0-dev-20260914` |
| Workflow models (Handwriting, Product Photos cutout, translate, diarize) | TrOCR, ormbg, opus-mt-es-en, pyannote-segmentation-3.0 | `q8` | `transformers-4-3-2` |
| Note Sorter and related-wording search (`cluster`) | bge-micro-v2 | `q8` | `ort-1-23-2` |
| What Changed? (`compare`) | all-MiniLM-L6-v2 | `q8` | `ort-1-23-2` |
| Fit This Thread | granite-embedding-30m-english | `q8` | `ort-1-23-2` |
| Wrong Client Check, Private Copy | ettin-32m-nemotron-pii | `fp16` | `ort-1-23-2` |
| Upscale on the website | realesr-general-x4v3 | `fp32` | `ort-1-31-0-dev-20260914` on the GPU, `ort-1-23-2` on the CPU |
| Upscale in chat panels, Trace | super-resolution-10, teed | `fp32` | `ort-1-23-2` |
| Erase | migan | `fp32`, or `compact` when the worker read the decoded compact file | `ort-1-23-2` |
| Visual worker: Grab | EdgeTAM; MagicTouch after a `fallback` | `mixed` (FP16 encoder, Q4F16 decoder); MagicTouch `q8` | `ort-1-23-2`; MagicTouch `mediapipe-vision-1-4-0` |
| Visual worker: Takes | Gesture Recognizer | `fp16` | `mediapipe-vision-1-4-0` |
| Visual worker: Charts | PP-DocLayout-S | `fp32` | `ort-1-23-2` |
| Visual worker: Attention, Whiteboard | UniSal, M-LSD tiny | `fp16` | `litert-2-6-0` |
| OCR (Tesseract) | tesseract | `q8` (the integer `best_int` file) | `tesseract-6-0-1` |
| Blur Faces | BlazeFace short range | `fp16` | `mediapipe-vision-0-10-21` |
| Face Landmarker (Dumpling) | Face Landmarker | `fp16` | `mediapipe-vision-0-10-21` |
| YAMNet | YAMNet | `fp32` | `mediapipe-audio-0-10-21` |
| Remove Fillers & Pauses, words | Cohere Transcribe 2 Nano | `q4` | `transformers-4-4-0-next-1`, built from a pinned commit |
| Remove Fillers & Pauses, sound checks | filler-detector, silero-vad, marblenet-vad, firered-vad, pyannote-segmentation-3.0, and the two sound preprocessors from onnx-asr; ced-tiny | `fp32`; ced-tiny `q8` | `ort-1-31-1` |
| Reframe Video | dfine-nano-coco, leanscene, face-detection-yunet-2026may, lr-asd-talkset, silero-vad | `fp32` | `ort-1-31-1` |
| Denoiser | `rnnoise-weights-2025-1-5` | `bundled` | `rnnoise-2025-1-5` |

The Erase worker tells the page whether the graph it opened was the decoded compact file. A cache entry saved by this build records which file it holds. An entry saved by an older build is hashed once and compared with the compact file's decoded SHA-256.

These four fields are basic. They describe the app's files and libraries, not the person or the input, and `load` is a random ID like `run`.

Related errors outside the timeline:

* WebGPU: once per page, on devices that would otherwise use the GPU, a `model_load` `fallback` with `webgpu_unavailable` or `webgpu_no_adapter` (null adapter, a 1.5 s timeout or a software adapter), labelled with the tool and model that asked. `gpu_vendor` comes from the adapter info. The adapter summary and the reason for the CPU are in [`td_capability`](#td_capability).
* Wasm compile blocked: once per page, `model_session` with `wasm_compile`, and the backend becomes `javascript`.
* Worker errors: `worker_failed` before boot (the page falls back to in-page work), `worker_crashed` after boot. In an opaque card, where Chrome never starts a module worker, the in-page fallback is expected: it is a `model_load` `fallback` with `execution: main`, `err_name` and `err_code`, not an error.
* Storage estimate refused in an opaque card: a `lifecycle` `storage_blocked` with `err_name` and `err_code`, not an error. Elsewhere it stays a `storage` error.
* Cached files: a bad cached entry is deleted and reported as `model_verify` with `hash_mismatch` or `size_mismatch`. Cache open and write failures are `model_cache` with `quota_exceeded` (a `QuotaExceededError`) or `cache_unavailable`, sent with `fallback: true` because the model still runs from memory. A device that re-downloads a model every visit shows these instead of plain `cache_miss`. Every model path reports them: the JavaScript Kokoro and Moonshine workers ([cached-model.js](../src/tools/cached-model.js)), Kokoro and Moonshine ONNX in the shared engine (a failed weights write, once per worker; a voice file check that cannot open Cache Storage; a damaged saved copy, which fails that load), the image, embedding and name workers (open, read, damaged copy and write, once per kind per worker) and the Background Remover and Whisper workers (a failed library write, once per worker; a damaged saved copy, found after it failed to start).
* Worker messages that cannot be read (`messageerror`): the job fails at once with `worker_failed` at stage `worker`, instead of waiting out the 90 or 120 second stall timer. Image, embedding, name, Whisper and visual workers, and the shared engine.
* WebGPU device lost: the shared engine watches each device the model library asks for during a GPU load. A lost device fails the load (`model_session`) or the job in progress (`model_infer`) at once with `webgpu_device_lost`, and the CPU retry follows as for any GPU failure, so the error has `fallback: true` when the retry runs. A device lost while idle fails the next job the same way.
* Cancels and skipped uncached downloads are never errors.
* Remove Fillers & Pauses: its worker posts fixed notes and the page reports them ([loads.js](../src/tools/edit-video/loads.js)). The transcriber has the full timeline. Each sound check has only `start` and `ready` (with `cache`), when its session is made, and a run keeps the transcriber as its model and load. A sound check that cannot download adds `start` and `failed`. Browser storage failures are sent once per kind per job. Failures to read the video are `input_decode` or `input_read`, and failures to save it are `export`.
* Reframe Video: the same arrangement ([loads.js](../src/tools/reframe-video/loads.js)). D-FINE Nano has the main timeline because it is most of the download, and the other models are helpers. If the speaker check fails, the job goes on without it and the error has `fallback: true`.
  * Two workers can load the same model. That is one load, and each stage is sent once.
  * Each load has the backend its model ran on. Only D-FINE Nano and LR-ASD can say `webgpu`. When one leaves the GPU, its error has `backend: webgpu` and `fallback: true`: `model_session` while it was loading, `model_infer` after that. If it was still loading, a `fallback` with a [GPU reason](#fallback-reasons) comes first and the load goes on as `wasm`.
  * A failed job starts again once, in one worker on the CPU. The first try's error has `fallback: true`, its unfinished loads end as `cancelled`, and the second try has loads of its own. If the cause was a lost GPU, which the model has already reported as `webgpu_device_lost`, it is not sent again.
  * A lost canvas is `input_decode` with `canvas_lost`, because it spoils the pictures and not a model.

Known gaps:

* The shared engine never marks `verify_done` or `decode_done`. Delivery verifies while streaming.
* Forwarded worker notes in the shared engine carry main-thread arrival time.
* There is no worker spawn stage. It shows as the `ms` of `fetch_start`.
* `first_infer_ms` of an early or prepared Cutout or Upscale load counts from the start of the first job. Releases up to 0.7.0 counted from `ready`, so there it includes the time the person spent finding a file.
* When Cutout moves from the GPU to the CPU, the CPU's load says `cache_miss` although it reuses the saved weights: two config files of 310 bytes in all still download.
* A load with a `start` and no ending was cut off when the page closed. `cancelled` is marked too late to be sent then.
* Cancel in the model line and opening another tool both read as `cancelled`. Detailed reports have no control for Cancel, only an unnamed button press.
* Delete in the model line sends the same `app.clear_cache` control and `cache_clear` action as clearing every model, in detailed reports only.
* The reason a WebGPU device was lost (`destroyed` or `unknown`) is not sent; only the code and stage are.
* `face` and `handwriting` are in the vocabulary but unused. Face Landmarker reports `vision`, and Handwriting reports `ocr`, shared with Tesseract; `model_rev` tells them apart.
* Native fetch integrity in cards without Web Crypto cannot tell an integrity failure from a network failure. Both read as `fetch_failed`.
* A load that falls back reports under both backends, with one `load` ID. Count distinct `load` values for distinct loads. Earlier builds send no `load`.
* A Kokoro model read from browser storage (`compact: cached`) keeps its dtype variant, since storage can hold either file.
* The tokenizer library that the embedding and name workers load (`@huggingface/tokenizers`) and the JavaScript Kokoro's dictionary are not named; `runtime` names the library that runs the model.
* The local CLI (`packages/tooldrawer`) sends `tooldrawer_local_run`, not `td_model_load`, so it has no load stages. Its row names the model with the same `model_rev`, `model_variant` and `runtime` labels.
* Local Remove Fillers & Pauses (`edit-video`, `edit_video`) sends that one row and nothing else. Chrome runs the editor in a page that can reach only the command's own local server, and the page has no reports of its own. Node looks up and downloads the models, so `hits`, `attempts`, `bytes` and `download_ms` count them as for any command. Files download side by side and `download_ms` adds up each one, so it can be longer than `ms`. The page answers a failure with a fixed code, and the row takes its `stage` from that code: `decode_failed` and `too_large` are `input_read`, `session_failed`, `wasm_compile` and `wasm_unsupported` are `model_session`, `inference_failed` is `model_infer`, `encode_failed` is `output`, and any other is `run`. How long the video is and what was cut are never sent.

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

Which of these signals each chat app actually gives us, per surface, is in the [host visibility matrix](host-visibility.md).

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

`host_app` is the card's own view and can differ from the MCP client that asked for the card (`mcp_family` on ticketed card events). On 2026-12-17 and 18 every real Grok card carried `mcp_family = cursor`: the Grok connector's client name matches the `cursor` rule, so trust `host_app` for the app and treat `cursor` calls as possibly Grok until the two can be told apart. The agents report shows both side by side.

Basic card events carry `host_app` on every event, run starts and finishes included, before and after the host names itself ([telemetry-client.test.mjs](../tests/telemetry-client.test.mjs)). Real panel runs without one all came from five card builds of 2026-12-17 whose basic events carried no device fields.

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
* `warm` for drawers depends on model timers or the drawer's own flag. Every `infer()` job type now has a load timer. A job that has to load a model, or waits for an early load to finish, is never warm, even on a reused worker.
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

**No dead charts.** Every published chart must show production data. A chart whose query cannot return any today is **parked**: its definition stays in the script with `park(def, reason)` from [posthog-scope.mjs](../scripts/posthog-scope.mjs), the publisher skips it, and `--check` prints it with its reason and whether a saved copy still sits on a dashboard. Restore it by removing `park(...)` once `--check` shows its events. Parked on 2026-12-18, from a `--check` and an event count over 30 days:

| Parked chart | Reason |
| --- | --- |
| Text to Speech, Speech to Text and Audio Enhancer controls; Website actions; Controls used; Controls · Most used per tool; Outcomes · Unmet search intent, Result feedback, Unhelpful feedback by tool, Quality check issues, Return frequency, Retries by tool | Detailed (opt-in) events only (`td_audio_control`, `td_action_taken`, `td_control`, `td_feedback`, `td_quality`, `return_band`, `retry`). Every detailed report in those 30 days was test traffic. |
| MCP · Audio Enhancer calls | Server events need no opt-in, but no production client called the Audio Enhancer in those 30 days. |
| MCP · Processing time | `$mcp_duration_ms` reads 0 ([Worker clock](#worker-clock)). |
| Voice · Recovery clues | No production voice run was cancelled, fell back, or was regenerated or restored; the last two are detailed only. |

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

The six health tables in [app-health.mjs](../scripts/app-health.mjs) and seven [voice queries](../scripts/analytics/voice-health.mjs) exclude local releases, audit events, debug browsers and known QA windows. Run either module with Node to print the definitions offline. Check the saved insights after changing a query or the catalog. The catalog table embeds the live IDs when generated.

* [Usage and reliability](https://us.posthog.com/project/817129/dashboard/2504998) lists every live tool, the reported actions and gaps in the client sequence. Zero means no observation. A fresh random `view_id` and increasing `seq` belong to one consent period on one page. Count gaps across the whole view even when a host identifies itself late. Missing final batches and wholly silent views cannot be measured this way.
* [MCP activity](https://us.posthog.com/project/817129/dashboard/2505016) separates protocol calls from panel reports. The server groups eligible requests in batches of up to 50. Notifications without IDs have no response to measure. A host can report its underlying provider. Only an explicit T3 name earns the T3 label. Opaque origins require a signed ticket.
* [Outcomes and quality](https://us.posthog.com/project/817129/dashboard/2505563) groups starts by release, tool and surface. The failure rate excludes samples, workflow steps and starts less than an hour old. A missing ending is unknown. Closing a page or withdrawing consent can cause one.
* [Voice playback](https://us.posthog.com/project/817129/dashboard/2506327) separates model progress, generation, fallback speech, player starts, interruptions, buffering, recovery and export. Transfer percentages are approximate milestones during a run. Warm starts may skip them. Device speech uses the speech API callbacks. A browser download click gives no confirmation that a file was written.

After opt-in, `td_interaction` records fixed categories such as editing, picking files and changing options. It never records field contents, filenames or button text. `td_lifecycle` tracks visibility, connectivity, restores and exits. `td_demo` records homepage demo states separately from tool runs. No session replay is enabled. To verify delivery, compare unique synthetic event IDs in PostHog after ingestion. HTTP 202 only establishes collector acceptance.

### Signed card diagnostics

Each MCP endpoint includes a separate 30-minute signed reporting ticket in the tool result metadata when both reporting switches and the session key are configured. The random ticket is independent of the analytics call ID. It grants no file or tool access. The panel holds it in memory and accepts it only after the requested tool opens, so card events name the right tool. Basic diagnostics start when a ticket arrives unless Global Privacy Control or Do Not Track is set. If a tool opened before diagnostics started, the card sends one `tool_opened` for it. **Card diagnostics** turns reports off for that card, including subsequent results. A fresh card starts independently. **Device & privacy** separately enables detailed reports with fresh IDs.

When a signed MCP session identifies a caller, the reporting ticket carries only its coarse family. A caller with an `unlisted` name carries `other`. The collector adds `mcp_family` to card events after signature verification. This can differ from `client`, the app rendering the card, and from `host_app`. A missing value means no family was established. Never pair a call and a card by timestamp alone. Count actual player starts per view separately from connections.

For JavaScript voices, `download_ms` measures acquiring and verifying the model, including any cache read. `init_ms` measures parsing it. The total `load_ms` also covers the parallel dictionary and tokenizer work. A buffered load reports verified model size at readiness. That size does not measure network usage.

For a chat save, `requested` records the tap, `dialog_opened` records the consent prompt, `approved` records permission and `host_requested` records dispatch after encoding. Only `host_confirmed` means the client acknowledged the request. Leaving the app or failing to receive a final event leaves the outcome unknown.

Filter for `basic=true` to isolate basic reports from the website and cards. Use `surface` to tell them apart. GPU availability differs from the actual run backend. Missing memory or processor values are unknown. Device labels describe the browser environment and never identify a particular phone.

Playback reports include rounded position in seconds, playback rate in percent and, for seeks, direction and distance. One drag yields one seek. Compare first chunk, load and compute milliseconds with generated audio duration. Use `elapsed_ms` to order events by time since the view began. `generation_pct` divides fresh audio duration by compute duration and multiplies by 100. A value of 150 means synthesis ran at 1.5× real time, independent of playback speed. Cached, reused and fallback results omit this estimate. Recovery reports carry the individual stall duration. The finished run carries the total. Browser save attempts do not prove a file reached disk. Basic reports carry only the run's `call_id` ([basic call link](#basic-call-link)) and omit host results and late links, detailed device properties, quality scores, controls and interaction events. Do not use these reports to infer unique people or chat-to-run conversion.

Ticketed cards send batches to `/api/panel-events` as plain-text POSTs to avoid a preflight in the sandbox. This route checks the ticket (allowing up to 60 seconds of edge clock skew within the 30-minute lifetime), origin category (`PANEL_ORIGINS`, same-origin, ChatGPT `web-sandbox.oaiusercontent.com` sandboxes, 32-hex `claudemcpcontent.com` sandboxes, `https://grok.com`, `sand-mcp-app://`, `vscode-webview://`, opaque `"null"`, or an absent `Origin` header — never arbitrary origins and never wildcard `Access-Control-Allow-Origin: *`), rate, size, schema, bounded client label and panel surface. The unsigned `/api/events` collector continues to accept only same-origin and exact `PANEL_ORIGINS` matches and to reject null or missing origins. Neither the ticket nor its signature is forwarded to analytics. A ticket can be reused during its lifetime and proves only that a tool response was issued; once a ticket expires locally or the collector returns `401`/`403`, the card drops it and stops sending until a fresh ticket arrives. Routine batches use normal `fetch`; `keepalive: true` is reserved for `pagehide` and hidden `visibilitychange` flushes. Host and device labels are self-reported. A stripped ticket, expired card or blocked network can leave gaps. See the [iPhone trial](../scripts/iphone-voice/README.md) for separate device verification.

## Validation and limits

The local check constructs both vendor requests in workerd with synthetic credentials and no vendor calls. Run `npm run check` and `npm run qa -- --grep @telemetry`. The Worker smoke exercises real routing against an in-memory sink. Browser tests intercept reports locally, verify the web and panel choices separately, reject private canaries and check non-silent WAV output. They do not establish that an authenticated host permits network access.

The collector accepts at most eight events in 8 KiB, validates IDs, enums, types and numeric limits, and applies a rate limit. Eight detailed `td_error` events with a full `err_msg` and every device field fit under 8 KiB. The client omits credentials and referrers. Two rate limits apply. `EVENT_IP_LIMIT` allows 300 requests a minute from one connecting IP. `EVENT_LIMIT` then allows 120 a minute for each visit at that IP, so busy pages and many cards behind one address keep their own budgets. Rotating visit IDs still stops at the address cap. Without `EVENT_IP_LIMIT`, `EVENT_LIMIT` keys on the IP alone. The IP is a transient key and is excluded from event payloads. The CLI and stdio event endpoint ([local-events.js](../src/worker/local-events.js)) reads `CF-Connecting-IP` only as its rate-limit key. It is never sent to PostHog or Sentry, never logged and never stored. The client sends up to eight events a request and retries a 429 after 1.5 seconds and again after 15 to 20 seconds. Origin checks and rate limits reduce noise but cannot authenticate public telemetry. Website basic reports get the same same-origin, content-type, size and rate checks as detailed ones. A 202 acknowledges at least one accepted event. X-Accepted-Events reports how many passed validation. A bad item is discarded without dropping its valid neighbors. Delivery is best effort with no persistent queue. Offline clients, closing tabs, throttling, blockers and vendor outages can drop reports. `td_collector_rejects` counts what the collector refused.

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
* Speech to Text engines send no `tool` on their model events unless the caller passes one. On a tool page the event takes the page's tool.
* `backend` is per tool. An event that does not name its own backend carries the last one reported for its tool (`tool`, or the page's current tool), never another tool's. A tool that never set one sends none. The once-per-page Wasm block sets `javascript` for the current tool only. `gpu_vendor` describes the device and stays page-wide.
* Native video controls on Takes, Clean Audio stereo encode time and AudioContext suspend and resume rejections are not reported.
* Media player `td_playback` cannot tell a person's pause from one the app makes, such as Clip stopping at the end of a range or one player pausing when another starts.
* A fast session, such as several saves in a row in one card, can still get a 429 twice and lose that batch. Many cards behind one shared address share the 300-a-minute address cap.
* Mirror failures that fall back to the backup model host report `mirror_fallback: true` and the first switch's fixed `fallback_reason` in a load; any later switch in the same load is not listed separately.
* A browser download blocked silently by a sandbox (no exception) cannot be detected.
* `td_control` presses and coalesced key seeks that end by teardown without blur are not sent.

### Coverage run: every tool sends the full set

`npm run qa:coverage` (in a heavy-job slot) proves that no tool has quietly stopped reporting. It opens every live tool in the catalog on the website in Chrome, runs the tool's own sample (Try a sample; Text to Speech plays the Draft check example, Speech to Text its sample clip, YouTube Transcript a synthetic caption lookup, the review tools press their review button, Audiobook and Listening Queue play chapter 1, and a drawer whose sample opens with no model takes the step that runs one: Support Ticket and Missing Receipts get a synthetic screenshot or receipt photo, Compare Estimates presses Related wording), captures every `/api/events` body at the default basic level and judges it with [telemetry-coverage.mjs](../scripts/qa/telemetry-coverage.mjs). Then it runs every CLI command once with `TOOLDRAWER_DIAGNOSTICS=1` on a bundled or synthetic input, captures the `/api/local-events` request it would send and replays that exact request through the real Worker in memory. It writes `dist/telemetry-coverage/<port>/matrix.json` (tool × item → `ok`, `missing`, `invalid` or `exempt`) and score records with `check: "telemetry-coverage"` in `dist/scores/<commit>.jsonl`, and fails on any missing or invalid item.

By default the tools share one browser profile, so later tools find weights earlier ones cached, as a returning person would. `--alone` gives each tool its own empty profile: a tool that reports a model load only because another tool left the weights behind fails there.

Each tool's page stays open until every run it started has finished, its first value arrived and every model load it began has reached `ready`, `failed` or `cancelled` (`settledWeb`), for up to 60 seconds. A first value can need no model: Text to Speech's Draft check plays a recorded take while the model it prepares on open is still loading. A `model_load` gap that names `model_load/open_at_close` means a load was still running when the page closed.

Use `npm run qa:coverage -- --card --web-only` for the hosted tools inside the full chat resource in a simulated MCP host. Website-only tools stay in the website run. The host reads the resource from the local Worker, opens the requested tool, and answers panel reports locally. The separate `card` matrix checks basic panel events. A Voice load during startup cannot earn credit for another tool. Signed-in clients still need the [host audit](host-visibility.md).

Required for each website or simulated card run:

| Item | Passes when |
| --- | --- |
| `valid` | Every event the page sent passes the collector's own `validEvent` unchanged, so a basic event with a field outside the contract fails instead of being trimmed |
| `tool_opened` | The page named the tool |
| `capability` | A device snapshot for the visit arrived before the first run started |
| `run_started`, `run_finished` | Every `run_started` of the tool has a `run_finished` with the same `run` |
| `outcome` | Each `run_finished` action is a collector result and a failure (`failed`, `timeout`, `blocked`) names its `problem`; at least one run ends `ready` or `step_complete` |
| `ttfv` | A `td_ttfv` for the tool with `ttfv_ms`, `ttfv_stage` and `input_kind` |
| `model_load` | At least one load reaches `ready`. Every load ID has a start and an ending stage for this tool. |
| `load`, `backend`, `model_rev`, `model_variant`, `runtime` | On every `td_model_load` event of the page; `other` counts as missing |
| `run_backend` | Every `run_finished` of the tool names its `backend`, cold or on a prepared worker: `javascript`, `webgpu`, `wasm` or `webgl`, or `none` for a run that computed nothing. `other` or no backend counts as missing |

The run outcome is the `run_finished` action, set by `begin()` in [metrics.js](../src/ui/metrics.js): `ready`, `step_complete`, `empty`, `cancelled`, `failed`, `timeout` or `blocked`. `problem` maps the error's name to a fixed label, and drawers add the last `stage` on a failure. A coverage run uses the tool's own sample, so it must succeed.

Tools marked `noModel` in the [catalog](../src/worker/catalog.js) (YouTube Transcript, Clean Contacts, Fill Forms) are exempt from the five model items only. For each CLI command the row must be the only report, pass `validLocalEvent`, get 204 from the Worker and be stored with the run's `qa_run`, name the command, end `ok` with exit code 0, and carry `ms`, `download_ms`, `hits`, `attempts` and `bytes`. Commands that load a model must also carry `model_rev`, `model_variant` and `runtime`. `edit-video` edits the narrated sample `story.mp4`. It needs Google Chrome, and `tooldrawer cache prepare edit-video` first, because a run that has to download about 580 MB can pass the five-minute limit and fail. There is no allowlist: a tool or command that cannot name its model fails the run until its telemetry is fixed.

Use `--tools voice,cutout` and `--cli-tools speak` for a subset, `--web-only` or `--cli-only` for one half, and `QA_MODEL_CACHE=1` to serve pinned weights from `dist/qa-models`. Tools share one browser context, so a model downloaded for one tool stays cached for the next, while each tool gets a fresh page and so still reports its load. The website half drives Chrome on desktop through the local Worker only. It does not cover chat cards, other browsers or phones.

### Privacy canary

[telemetry-privacy-canary.test.mjs](../tests/telemetry-privacy-canary.test.mjs) proves that no content leaves, for every field now and later. It is part of `npm test`.

* **Canaries.** A sentence, a filename (`canary-7f3a.pdf`), a link on `example.com`, an email, a long error message, a JSON-RPC argument value and a client name with spaces. Fragments are made-up words, so a random ID never matches by chance.
* **Entry points.** Every collector field (`schemaFields()` in [observability.js](../src/worker/observability.js)) and every event type and action, on `/api/events` and `/api/panel-events`, basic and detailed; the real client (`metrics.js`) on the website and in a card at both levels, with content passed by mistake and thrown in errors; a chat host's payloads through [host-input.js](../src/ui/host-input.js); every MCP tool the Worker lists with every argument key it declares, `initialize` `clientInfo`, unknown methods, batches, parse errors, headers and query strings; Worker failures, failed deliveries and refused reports; and `/api/local-events`.
* **Sinks.** What the page sends to the Worker, PostHog batches, Sentry envelopes (client errors and the Worker's own), Analytics Engine data points and the Worker's log lines. None may hold a canary or a fragment of one. The one exception is documented above: a detailed `err_msg` is a bounded, scrubbed developer message, so the test checks that the scrubber removed the canary's link, email, filename, path and quoted text, and pins the limit that unquoted free text in a thrown message would survive.
* **New-field guard.** Every collector field must have a rule of a known kind: bounded enum (fixed labels only), number, flag or ID, with `err_msg` as the single scrubbed field. Every property a sink carries must have a class too: Worker-built properties are listed in the test's `WORKER_KEYS` or match a pattern there (`*_ms`, `*_count`, `arg_<key>_type`). A new field of a known kind is covered with no change to the test; an unclassified one fails until someone checks that it can never carry content and classifies it.

Before release, verify the vendor projects and retention settings, confirm synthetic events in each destination, check signed-in host origins and update disclosures for any changes. Keep raw Cloudflare request logging and request bodies out of this pipeline. To roll back collection, turn off the affected switch through an approved release.
