# Adding a tool to MCP and the chat panel

This page covers one stage of [the new tool playbook](new-tool-playbook.md): exposing a tool over MCP and opening it in the chat panel. Build and check the tool on the website first. For the terminal and stdio server see [the agent CLI guide](agent-cli.md). For host checks see [host acceptance](host-acceptance.md).

## How it works

- One Worker serves MCP at `/mcp` (full) and `/mcp/claude` (focused). Both are in [src/worker/index.js](../src/worker/index.js). Both are anonymous Streamable HTTP over JSON-RPC.
- Every hosted tool has one direct MCP call. Its name is the tool id with `-` changed to `_`. Seven of them are not listed: a close sibling's call opens them with an optional `mode` ([calls with a mode](#calls-with-a-mode)). Two more calls exist: `find_tool` returns text only, and `open_tool` opens any tool by `tool_id`.
- A call returns no result yet. It returns `structuredContent` with `tab`, `webUrl` and `note`, plus `_meta.ui.resourceUri`, and every tool declares that shape as its `outputSchema`. The host then shows the panel. The person chooses files in the panel and the work runs on their device. When a run ends, the panel tells the host how it ended ([run outcomes](#run-outcomes)), never what it produced.
- There is one panel for all tools. It is a single HTML resource, `ui://tooldrawer/app-<hash>.html`, built from [src/ui/embedded.js](../src/ui/embedded.js) by [scripts/build-html.mjs](../scripts/build-html.mjs). The panel reads `tab` and switches to that tool. The focused endpoint serves a smaller build, `ui://tooldrawer/claude-<hash>.html`.
- Today: 45 hosted tools and 40 listed calls on `/mcp`; 16 tools and 16 listed calls on `/mcp/claude`.

## Steps

`npm run new-tool -- <id> --kind drawer|workflow ...` does the declaration and every contract list below in one step ([playbook stage 6](new-tool-playbook.md#6-build-the-panel-from-shared-components)). The steps stay here as the reference for what it touches. After `npm run new-tool -- <id> --remove`, restore the snapshot with `git checkout -- tests/fixtures/mcp-responses.json`.

1. **Declare the tool.** Add `workflow(...)` in [src/tools/workflow-list.js](../src/tools/workflow-list.js) or `drawer(...)` in [src/tools/drawers.js](../src/tools/drawers.js). Both set `status: "live"`, `path` and `mcpToolName`. The registry, catalog, `find_tool`, `open_tool`, `/docs` and the panel pick it up from there.
2. **Write the MCP description.**
   - Workflow: add a lead to `WORKFLOW_LEADS` in [src/worker/index.js](../src/worker/index.js): what the person gets, when to use it, then the sibling to use instead. Without one the tagline stands in. The description is `lead + " " + panelCall(inputs) + " " + limit`. `panelCall` says "This call opens the panel where the user does this on their own device: call with {}. The user picks <inputs> there; nothing runs before that, and the result stays on the device until saved or sent." `callFirst` puts that block right after the purpose sentence. Keep the purpose sentence the job itself, and don't write that the call "processes nothing": after a purpose that processes something, the judge reads that as a contradiction ([tool grading](tool-grading.md#what-moved-the-judge-pass-by-pass)). `inputs` is the plain phrase beside each type in [src/tools/workflow-list.js](../src/tools/workflow-list.js). A workflow that needs more than files, such as a typed question, sets `WORKFLOW_STEPS[name]` to replace "picks <inputs>". `limit` is `WORKFLOW_LIMITS[name]`, a sentence written for a model, or else the guide entry's limit from [src/workflow-guides.js](../src/workflow-guides.js). A missing guide entry fails the Worker at load with an error that names the workflow.
   - Drawer: add `drawerTool(name, description, textDescription?)` to `DRAWER_TOOLS` in [src/worker/index.js](../src/worker/index.js). Nothing adds it for you. Build the call sentence with `panelCall(inputs)`, or `textCall(...)` for a tool that takes chat text.
   - Both: open with one purpose sentence of your own that starts with the task verb (input, then result). Name every sibling it could be confused with in its own sentence as `use <call>.`, for example "For a transcript use transcribe_audio.", and add the same pointer back on the sibling. The focused endpoint drops any sentence that names a call it does not serve, so never join two siblings in one sentence. If that leaves a focused description with no sibling it serves to contrast, add a `FOCUSED_SWAPS` entry that rewords one sentence for that endpoint only. Say where the work runs, what the call itself does (it opens a panel and changes no file) and, for a call without arguments, to call with `{}`. End with a real limit from the guide. Then run `npm run tools:grade` ([tool grading](tool-grading.md)): every tool must score at least 4.5 of 5 and no near pair may overlap. [tests/mcp-tool-quality.test.mjs](../tests/mcp-tool-quality.test.mjs) and [tests/tool-grade.test.mjs](../tests/tool-grade.test.mjs) check this on both endpoints.
3. **Decide whether chat may pass text.** Most tools take no arguments. Files are never arguments. If the panel has a paste field and chat text is useful, do all four:
   - pass `textDescription` to `drawerTool`;
   - add the id to `TEXT_CAPABLE_TOOL_IDS` in [src/worker/index.js](../src/worker/index.js);
   - add the id to `acceptsText` in [src/ui/host-input.js](../src/ui/host-input.js);
   - add the tool name to the `text` description of `open_tool` in [src/worker/index.js](../src/worker/index.js).
   No test checks that these four agree. Miss one and chat text is dropped without an error.
4. **Update the hand-written contracts.** These lists do not read the catalog on purpose. Each fails until you add the tool.
   - `calls` in [tests/catalog.test.mjs](../tests/catalog.test.mjs).
   - `FILE_DRAWERS` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs), with `fields: ["text"]` if it takes text.
   - Drawers only: `calls` in [tests/qa/embedded.spec.mjs](../tests/qa/embedded.spec.mjs), with the label and first button name. Workflows are added from `workflow-list.js`.
   - Ten unique discovery phrases each in `tests/<set>/<id>.json` for every set in [tests/discovery-bench.mjs](../tests/discovery-bench.mjs) (`DISCOVERY_SETS`). The bench fails on a missing file. Then rebuild the `find_tool` word model with `node scripts/build-search-model.mjs`. See [search measurement](search-measurement.md).
5. **Focused Claude build (optional).** Add the id to `directoryIds` in [src/edition.js](../src/edition.js) only if it belongs in the Claude directory edition. If it uses a model from the lock file, add it to the matching `anyInDir([...])` list near `dirModels` in [scripts/build-html.mjs](../scripts/build-html.mjs). Then update the focused list at the end of [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs). Never add narration or other speech generation there (see [connector submission](connector-submission.md#claude)).
6. **Rebuild and run the tests.**

   ```sh
   npm run build:ui
   node --test tests/catalog.test.mjs tests/perf-build-bundle.test.mjs tests/mcp-snapshot.test.mjs
   ```

   The snapshot test fails because `tools/list` changed. Read the diff, then update it (step 7).
7. **Update the MCP snapshot.** [tests/mcp-snapshot.test.mjs](../tests/mcp-snapshot.test.mjs) hashes every reply, header and analytics payload into [tests/fixtures/mcp-responses.json](../tests/fixtures/mcp-responses.json).

   ```sh
   MCP_SNAPSHOT_DUMP=dist/mcp-before.txt node --test tests/mcp-snapshot.test.mjs   # optional: full replies, dumped before the change
   MCP_SNAPSHOT_BASE=dist/mcp-before.txt node --test tests/mcp-snapshot.test.mjs   # optional: failures as a line diff against that dump
   UPDATE_MCP_SNAPSHOT=1 node --test tests/mcp-snapshot.test.mjs
   ```

   A failure lists every changed case. Without `MCP_SNAPSHOT_BASE` it prints the new reply, since the fixture keeps only hashes.

   Only update after the build. Without `src/worker/html.generated.js` the test is skipped and passes. Commit the fixture with the change that caused it. A changed hash you did not expect is a bug, not a snapshot to refresh. Rebuilding the panel alone does not change the hashes.
8. **Run the panel in simulated hosts.**

   ```sh
   QA_PORT=8977 npm run qa -- tests/qa/embedded.spec.mjs --grep '@mcp'
   QA_SEED=826 npm run qa -- --grep @connector-fuzz
   ```

   Also run the tool's own `@<id>` spec. Then `npm run check`, which builds and runs `tests/mcp-smoke.mjs` and `tests/mcp-client.mjs` against a local Worker.
9. **Check a real client before calling it done.** Use [signed-in checks](host-acceptance.md#signed-in-checks). Add a row to the prompt table in [connector submission](connector-submission.md#manual-acceptance).

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Server instructions: open the panel with one call, files are chosen privately in the panel, never ask for an upload or invent content, omit optional arguments unless supplied. Do not weaken this text. The focused Claude edition (`/mcp/claude`) gets the same rules without routing to tools it does not list. | `MCP_INSTRUCTIONS` in [src/worker/index.js](../src/worker/index.js); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) checks key phrases; [tests/mcp-editions.test.mjs](../tests/mcp-editions.test.mjs) checks the focused edition; the snapshot pins the text |
| Descriptions say what the person gets, where the work runs, and when to use a sibling tool instead ("For a transcript use transcribe_audio."). Each has its own purpose sentence, 150 to 500 characters plus 40 for each argument after the first, and no em dashes. Every argument has a description. A sibling pointer names only calls the endpoint serves. | [tests/mcp-tool-quality.test.mjs](../tests/mcp-tool-quality.test.mjs) for both endpoints; catalog routing by [tests/discovery-bench.mjs](../tests/discovery-bench.mjs) `--check` (run by `npm run check`) |
| Every tool scores at least 4.5 of 5 on the directory rubric (TDQS) and every near-sibling pair points to each other. A description that reads as a change ("mute", "erase") says the call changes no file, so it cannot contradict `readOnlyHint`. | [tests/tool-grade.test.mjs](../tests/tool-grade.test.mjs) with [scripts/tool-grade](../scripts/tool-grade/rubric.mjs); `npm run tools:grade` explains each score. See [tool grading](tool-grading.md). |
| Every tool declares an `outputSchema` that its `structuredContent` matches. Panel calls share one shape (`tab`, `webUrl`, `note`, plus `text`, `voice` or `localCli` where the call returns them), each field with a few words of description. A field you add to a result goes in the schema too, or SDK clients reject the call. Its bytes have their own cap, apart from what a model reads. | `outputSchema` in [src/worker/index.js](../src/worker/index.js); [tests/mcp-output-schema.test.mjs](../tests/mcp-output-schema.test.mjs) validates every call's result with the SDK's Ajv and cfworker validators on both endpoints; the size cap in [tests/mcp-tool-quality.test.mjs](../tests/mcp-tool-quality.test.mjs) |
| No file, URL or blob arguments. Only optional string `text`, plus the listed exceptions (`voice`, `query`, `tool_id`, `mode`). Every schema sets `additionalProperties: false`. Add no "just in case" fields: OpenAI review rejects inputs the tool does not use. | `assertSchema` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs); `tools/call` rejects unknown keys and non-strings without echoing the value. It ignores the retired `hint` and rejects a `youtube_url` on `transcribe_audio` with a plain error, so older cached tool lists still work. |
| Every call is `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`. `openWorldHint` is `false` on every call. YouTube Transcript, which reads public YouTube captions, is on neither hosted endpoint (`hostedMcpOmits` in [src/edition.js](../src/edition.js)); it runs on the website and in the CLI. A new tool that fetches public or arbitrary destinations sets `true` ([OpenAI guidelines §6.3](https://developers.openai.com/plugins/plugin-guidelines)). | `TOOL_ANNOTATIONS`; [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| Every call except `find_tool` carries `_meta.ui.resourceUri`, `ui/resourceUri` and `openai/outputTemplate`, all equal to the listed resource. `find_tool` carries none. | `UI_TOOL_META`; `assertUiMeta` and `assertTextOnly` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| A call never says a file was processed. Its `note` says nothing ran yet and offers `webUrl` if the host shows no panel. It also says a `tooldrawer_run` status may follow (`RUN_OUTCOME_NOTE`). | Notes in [src/worker/index.js](../src/worker/index.js); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs); snapshot |
| A job no tool can finish (PDF to Word, format conversion, compression, document translation) lists no tool. `find_tool` returns an empty `readyNow`, an `unsupported` label and an `instead` list of related tools; the website search shows the same message for the rules in `search-boundary.js`. `find_tool` also knows the rules in `search-boundary-more.js` (PDF pages, photo and media edits, making music or images, writing, code) and answers `no-tool` when no tool shows evidence of the job ([search measurement](search-measurement.md#how-find_tool-ranks)). A new tool that does one of these jobs must remove its rule. | [src/tools/search-boundary.js](../src/tools/search-boundary.js); [src/tools/search-boundary-more.js](../src/tools/search-boundary-more.js); [tests/search-boundary.test.mjs](../tests/search-boundary.test.mjs); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| Arguments and queries never reach analytics. | [tests/mcp-no-content.test.mjs](../tests/mcp-no-content.test.mjs) |
| Each live tool has exactly one MCP call name and one catalog entry. Seven of those names are unlisted aliases that a listed call's `mode` also opens. | [tests/catalog.test.mjs](../tests/catalog.test.mjs); [tests/mcp-call-modes.test.mjs](../tests/mcp-call-modes.test.mjs) |
| The panel is one self-contained HTML file: no `<script src>`, CSS inlined as gzip. Both builds stay under 540,000 bytes. | [tests/perf-build-bundle.test.mjs](../tests/perf-build-bundle.test.mjs); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| The resource URI contains the HTML hash. Older `ui://tooldrawer/app-<hash>.html`, `ui://pocketgpu/app.html` and `ui://pocketgpu/app-<hash>.html` URIs return the current HTML, so a host cache can't pin an old panel. `/mcp/claude` does the same for any older `ui://tooldrawer/claude-<hash>.html` and serves nothing else. Any other URI gets -32602 `Unknown resource.` | `isSupportedUiUri`, `FOCUSED_UI_URI_RE`; [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| Models and runtimes load only from the hosts in `CSP_CONFIG`. A new host goes there, in `connectDomains` or `resourceDomains`. Never use unpkg. | `CSP_CONFIG` in [src/worker/index.js](../src/worker/index.js); `assertNoUnpkg` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| The panel sends no content to the chat until the person presses Send (`ui/update-model-context`). Opening a tool sends no message, download, link or context. After a run it may send only the content-free [run outcome](#run-outcomes). | `@connector-fuzz` and `@embedded` tests in [tests/qa/embedded.spec.mjs](../tests/qa/embedded.spec.mjs); `@run-outcome` in [tests/qa/run-outcome.spec.mjs](../tests/qa/run-outcome.spec.mjs); [tests/run-outcome.test.mjs](../tests/run-outcome.test.mjs) |
| The chat build uses [src/ui/directory-app.js](../src/ui/directory-app.js) in place of the SDK `App`. It must behave the same. | [tests/directory-app.test.mjs](../tests/directory-app.test.mjs) |
| `serverInfo.version`, `package.json` and `server.json` match. | [tests/server-manifest.test.mjs](../tests/server-manifest.test.mjs); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) pins the number |

### The panel size budget

Both chat resources (`UI_HTML` and `DIRECTORY_HTML`) must stay under 565,000 bytes. The full panel is about 553 KB today and the focused one about 389 KB. The host fetches this file through `resources/read` before anything shows, so every byte delays the first panel. The limit was 535 KB and rose to 540 KB for the inline compact Kokoro decoder, which saves about 270 MB of model download, then to 565 KB when that work merged with the audit fixes, each of which had grown the panel. The repo does not record a host's hard limit; treat 565 KB as our own ceiling. To raise it, change both tests and say why in the comment beside each assertion, as was done before. Prefer loading tool code lazily over raising it. The focused check at the end of `tests/mcp-smoke.mjs` still uses 535,000.

## Calls with a mode

Seven tools share a call with a close sibling, so `/mcp` lists 40 calls including two discovery calls for 45 hosted tools. The owner approved these merges in December 2026 to cut look-alike siblings: directory graders mark down a long list of tools that read alike. Each panel and web page stays as it was. Only the call that opens it changed.

| Listed call | `mode` (first is the default) | Opens |
| --- | --- | --- |
| `clip` | `excerpt`, `context` | Clip, Clip the Proof (`clip-proof`) |
| `cutout` | `subject`, `object` | Background Remover, Grab Anything (`grab`) |
| `extract` | `printed`, `handwriting` | Extract, Read Handwriting (`handwriting`) |
| `compare` | `versions`, `estimates` | What Changed?, Compare Estimates (`compare-estimates`) |
| `cluster` | `topics`, `feedback` | Note Sorter, Feedback Themes (`feedback`) |
| `find_source` | `documents`, `screenshots` | Find the Source, Find a Screenshot (`find-screenshot`) |
| `edit_audio` | `cut`, `mute` | Edit by Words, Bleep Audio (`bleep`) |

- **One map.** [src/tools/call-modes.js](../src/tools/call-modes.js) holds the table. The Worker, `find_tool`, the discovery files, analytics, the panel and the trial scorer all read it.
- **The argument.** `mode` is an optional string enum, the one schema exception beside the arguments listed above. Omitting it, or passing the default, opens the call's own panel. A value outside the enum gets -32602 without echoing it. `compare` and `cluster` refuse `text` with the `estimates` or `feedback` mode, because those panels have no paste field.
- **Descriptions.** Each surviving description says when to pass the mode ("Pass mode object for one of several things in a photo."), and the argument's own description names every value and the default. Other descriptions point to the call, not the old name: "To lift an object out or remove the whole background use cutout."
- **Old names still work.** `tools/list` drops `clip_proof`, `grab`, `handwriting`, `compare_estimates`, `feedback`, `find_screenshot` and `bleep`, but `tools/call` still accepts each, with no arguments, and opens the same panel, so a host with a cached tool list or an old prompt keeps working. Their replies and analytics events are byte-for-byte what they were: the snapshot keeps their cases under the old labels. `open_tool` with the tool id works as before.
- **Where they point.** `find_tool`, `open_tool` suggestions, `tools.json`, `llms.txt`, the tool Markdown pages and the agent skill name the listed call and its arguments: `mcpToolName: "cutout"`, `mcpArgs: {"mode":"object"}` and "Call cutout with {"mode":"object"}, or call open_tool with {"tool_id":"grab"}."
- **The focused edition** serves Compare Estimates and Feedback Themes, so `compare` and `cluster` keep their modes there, and the aliases `compare_estimates` and `feedback` answer. It has no handwriting or screenshot panel, so `extract` and `find_source` take no mode there and their descriptions drop the sentence (`FOCUSED_SWAPS`).
- **Analytics** record the tool the panel opens: `cutout` with mode `object` counts as `grab`, and so does the old `grab` call.
- **The panel** reads the mode from the tool input, so it opens the right tool before the result arrives ([src/ui/host-input.js](../src/ui/host-input.js)).
- **Agent trials** count a call with a mode as a pick for the tool it opens, and the old name too ([scripts/agent-trials/score.mjs](../scripts/agent-trials/score.mjs)).

A panel-level merge, one panel with a switch, is a separate product decision. Nothing here changes a panel.

## How the panel talks to the host

The panel uses the MCP Apps messages over `postMessage`:

- In: `ui/notifications/tool-input` (arguments) and `ui/notifications/tool-result` (the call result). Either may come first, twice or late. [src/ui/host-input.js](../src/ui/host-input.js) keeps the newest request and the person's own choice. ChatGPT may also deliver through `window.openai`.
- Out: `ui/notifications/size-changed`, `ui/open-link` (open the website), `ui/download-file` (save a result, 60 s timeout) and `ui/update-model-context` (Send to chat, and the [run outcome](#run-outcomes)). The panel checks `getHostCapabilities()` before each one. If a host lacks download, the panel offers the tool's web link.
- `_meta["tooldrawer/call"]` and `tooldrawer/report` link a call to panel analytics. Keep them on results.

## Run outcomes

An agent that opens a panel can't see the person's file or the result. It can still check whether its suggestion worked. When a run in the panel ends, [src/ui/run-outcome.js](../src/ui/run-outcome.js) sends one `ui/update-model-context` with fixed labels only:

```json
{ "tool": "transcribe", "status": "ok", "ms_band": "5_30s", "output_kind": "text", "saved": "no" }
```

| Field | Values |
| --- | --- |
| `tool` | The panel's tool id, such as `voice`, `transcribe`, `redact` |
| `status` | `ok`, `failed` or `cancelled`. Run results `ready`, `step_complete` and `empty` are `ok`; `timeout` and `blocked` are `failed` |
| `err_code` | Failed runs only. One `ERROR_CODES` label from [src/telemetry/vocab.js](../src/telemetry/vocab.js), such as `fetch_failed`, `timeout`, `sandbox_blocked`, `unknown` |
| `stage` | Failed runs only, when known. An `ERROR_STAGES` label, or `load` (before a result showed) and `work` (after) |
| `ms_band` | `under_1s`, `1_5s`, `5_30s`, `30s_2m`, `2_10m`, `over_10m` |
| `output_kind` | `ok` runs only, when known: `text`, `audio`, `image`, `video`, `file`, or `none` for an empty result. Text to Speech and Transcribe set it at the end of the run; other tools set it when the person saves |
| `saved` | `yes` once a browser download started or the host confirmed a save, else `no` |

How it is sent:

- `structuredContent.tooldrawer_run` holds the object when the host accepts structured content. A text-only host gets one fixed sentence built from the same labels, such as `ToolDrawer voice run finished (time 1_5s, output audio, saved no).` Every update carries `_meta["tooldrawer/run-outcome"]: true`, so hosts and tests can tell it from a share.
- It goes out about 250 ms after the run ends, so a cancel followed by a new run, or a run followed by a save, sends one update. A repeat of the same outcome is skipped. A save after the run sends it again with `saved: "yes"`.
- A host keeps one model context per panel and each update replaces the last. After the person has pressed Send, each outcome carries that earlier share unchanged beside it, so an outcome never removes what the person chose to share. Nothing new from the result is added.
- Hosts without `updateModelContext` get nothing, and failures are silent. The website build never sends it. It follows the card's diagnostics switch: when Card diagnostics is off, or the browser sends Global Privacy Control or Do Not Track, no outcome is sent. The panel's **Device & privacy** section says so.
- The tool's own result, text, file, file name, transcript and error message never appear. The tool id must be a registered tool, and every other value comes from the fixed lists above. [tests/run-outcome.test.mjs](../tests/run-outcome.test.mjs) runs the builder with canary strings in every input.
- Simulated hosts in `tests/qa` keep outcome updates in `window.outcomes`, apart from `window.sent`, so a test that counts shares counts only what the person sent.
- `npm run proof -- --only panel-outcome` runs [tests/qa/run-outcome.spec.mjs](../tests/qa/run-outcome.spec.mjs) and checks every payload the simulated host received, including Card diagnostics off ([proofs](proofs.md#panel-outcome-the-run-outcome-reaches-the-host-content-free)).

Real hosts not yet checked: Claude (web, desktop, iPhone), ChatGPT (web, desktop, phone, and its `window.openai` path), Grok Bot and Codex. Check that the outcome reaches the model on the next turn and that it keeps an earlier share.

## Host differences

Hosts are detected from the `User-Agent` of `resources/list` and `resources/read` (`resourceHost`). It is a hint only.

| Host | What the Worker returns | Watch for |
| --- | --- | --- |
| Claude (web, desktop, iPhone) | `_meta.ui.domain` = first 32 hex of SHA-256 of the MCP URL + `.claudemcpcontent.com`. The focused endpoint always uses this. | |
| ChatGPT | `domain` `https://tooldrawer.app`, plus `openai/widgetDomain`, `openai/widgetCSP` and related keys | May block WebAssembly. Text to Speech then runs in `/voice-engine.html` through a `frameDomains` entry, which only `/mcp` sends. |
| Grok Bot and links-only hosts | Neutral metadata | Opaque sandbox (`sand-mcp-app:`), often only `openLinks`. Speech and Transcribe use the plain-JavaScript engines in [src/ui/grok-voice.js](../src/ui/grok-voice.js). |
| Unknown or mixed agents | Neutral metadata, no `domain` | Must still open the panel or offer `webUrl`. |
| Codex plugin | Same as unknown | Codex 0.177.1 skips a server with a per-server `extensions` field. Only the review ZIP adds it (`npm run package:plugin`). |

## Names

| Name | Where |
| --- | --- |
| `tooldrawer` | `serverInfo.name`, the plugin name and the CLI install commands in [src/connectors.js](../src/connectors.js) |
| `tooldrawer-local` | The local stdio server (`npx -y tooldrawer mcp`) |
| `ToolDrawer` | Display name and the Claude prefilled connector name |
| `io.github.r3dbars/tooldrawer` | MCP Registry name in [server.json](../server.json) |
| `https://tooldrawer.app/mcp` | `HOSTED_MCP_URL`. Setup always points here, even from a local preview. |

## Status endpoint

`GET /api/status` tells an agent what is running and whether it is healthy. `/health` is a cached card of the build. `/api/status` is `no-store` and adds the pinned models and a live mirror check:

| Field | Meaning |
| --- | --- |
| `ok` | `false` only when a requested mirror check failed (then HTTP 503) |
| `release`, `app_build`, `version` | Release SHA (`local` in development), UI build hash, `serverInfo.version` |
| `mcp_editions` | `[{path, tools}]` for `/mcp` and `/mcp/claude` |
| `tools` | `{live, total}` catalog counts |
| `models` | One row per entry in [src/tools/model-files.json](../src/tools/model-files.json): `id`, `revision_short` (12 hex, `null` for Tesseract), `files`, `bytes`, `mirror_path` (the largest file on `models.tooldrawer.app`) |
| `manifest_sha` | SHA-256 of the lock's compact JSON (`JSON.stringify`). `tooldrawer doctor` compares it with the CLI's copy |
| `metrics` | `{app, mcp, posthog}`: `on` or `off` from `APP_METRICS`, `MCP_METRICS`, `MCP_POSTHOG`. Names only, never keys |
| `checks` | `{mirror, ms, age_s}`. `mirror` is `skipped` unless the request has `?check=mirror`, then `ok` or `fail` |

`?check=mirror` sends one `HEAD` for the smallest pinned object, with a 2.5-second timeout. Each isolate caches the result for five minutes and shares it between callers, so `age_s` says how old it is. Requests with the check count against the collector's per-address limit (`EVENT_IP_LIMIT`, key `status|<address>`) and get a 429 when over it. The payload never includes bindings, secrets, tokens or internal URLs. [tests/status-api.test.mjs](../tests/status-api.test.mjs) pins the shape. [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) (`npm run test:live`) checks it against a running Worker, and that its `manifest_sha` matches the checkout. Server errors on this route count under the `health` route category.
