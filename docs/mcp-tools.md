# Adding a tool to MCP and the chat panel

This page covers one stage of [the new tool playbook](new-tool-playbook.md): exposing a tool over MCP and opening it in the chat panel. Build and check the tool on the website first. For the terminal and stdio server see [the agent CLI guide](agent-cli.md). For host checks see [host acceptance](host-acceptance.md).

## How it works

- One Worker serves MCP at `/mcp` (full) and `/mcp/claude` (focused). Both are in [src/worker/mcp.js](../src/worker/mcp.js). Both are anonymous Streamable HTTP over JSON-RPC.
- Each endpoint lists at most 11 tools that open directly, plus `find_tool` and `open_tool`. `MAX_DIRECT_LIST_TOOLS` in [edition.js](../src/edition.js) sets the limit. The 11 tools that ship today fill it. A later tool stays callable by name and through `find_tool` and `open_tool`, but `tools/list` leaves it out until someone decides which tools stay direct. The [reference table](../README.md#tool-reference) maps browser tools to hosted calls.
- A call returns no result yet. It returns `structuredContent` with `tab`, `webUrl` and `note`, plus `_meta.ui.resourceUri`, and every tool declares that shape as its `outputSchema`. The host then shows the panel. The person chooses files in the panel and the work runs on their device. When a run ends, the panel tells the host how it ended ([run outcomes](#run-outcomes)), never what it produced.
- There is one panel for all tools. It is a single HTML resource, `ui://tooldrawer/app-<hash>.html`, built from [src/ui/embedded.js](../src/ui/embedded.js) by [scripts/build-html.mjs](../scripts/build-html.mjs). The panel reads `tab` and switches to that tool. The focused endpoint lists only the tools in `directoryIds` (Speech to Text today) and serves its own build, `ui://tooldrawer/claude-<hash>.html`.

## Steps

1. **Declare a drawer.** Follow [stage 6](new-tool-playbook.md#6-build-the-panel-from-shared-components). Check the entry in [drawers.js](../src/tools/drawers.js) or the [registry](../src/tools/registry.js) and the matching [guide](../src/guides.js).
2. **Describe the result.** Read `DRAWER_TOOLS` in [src/worker/mcp.js](../src/worker/mcp.js). Use a specific verb, name the result and distinguish similar tasks. Someone who wants to hear a script needs `read_aloud`. Someone who wants words from a recording needs `transcribe_audio`.
3. **Decide what the host can send.** File tools take `{}`. The person picks a file in the panel. For a script already in chat, Text to Speech can accept text. Check both [host input](../src/ui/host-input.js) and the Worker schema before extending that contract.
4. **Update the hand-written contracts.** These lists do not read the catalog on purpose. Each fails until you add the tool. `npm run new-tool` ends with a search for other hand-written lists that still miss it.
   - `calls` in [tests/catalog.test.mjs](../tests/catalog.test.mjs).
   - `FILE_DRAWERS` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs), with `fields: ["text"]` if it takes text.
   - Drawers only: `calls` in [tests/qa/embedded.spec.mjs](../tests/qa/embedded.spec.mjs), with the label and first button name.
   - Ten unique discovery phrases each in `tests/<set>/<id>.json` for every set in [tests/discovery-sets.mjs](../tests/discovery-sets.mjs). The bench fails on a missing file. Then rebuild the `find_tool` word model with `node scripts/build-search-model.mjs`. See [search measurement](search-measurement.md).
5. **Decide whether it belongs on the focused endpoint.** `/mcp/claude` lists only Speech to Text today. Do not add an id to `directoryIds` in [src/edition.js](../src/edition.js) without the owner's decision (see [connector submission](connector-submission.md#claude)). If the tool uses a model from the lock file and it is in the edition, add a `dirSet.has(...)` line for it where `dirModels` is filled in [scripts/build-html.mjs](../scripts/build-html.mjs). Then update the focused list at the end of [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs).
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
| Server instructions: open the panel with one call, files are chosen privately in the panel, never ask for an upload or invent content, omit optional arguments unless supplied. Do not weaken this text. Both endpoints share `INSTRUCTIONS_BASE` and add their own ending, so a rule that must hold on both goes in the base. | `MCP_INSTRUCTIONS` in [src/worker/mcp.js](../src/worker/mcp.js); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) checks key phrases; [tests/mcp-editions.test.mjs](../tests/mcp-editions.test.mjs) checks the focused edition; the snapshot pins the text |
| Descriptions say what the person gets, where the work runs, and when to use a sibling tool instead ("For a transcript use transcribe_audio."). Each has its own purpose sentence, 150 to 500 characters plus 40 for each argument after the first, and no em dashes. Every argument has a description. A sibling pointer names only calls the endpoint serves. | [tests/mcp-tool-quality.test.mjs](../tests/mcp-tool-quality.test.mjs) for both endpoints; catalog routing by [tests/discovery-bench.mjs](../tests/discovery-bench.mjs) `--check` (run by `npm run check`) |
| Every tool scores at least 4.5 of 5 on the directory rubric (TDQS) and every near-sibling pair points to each other. A description that reads as a change ("mute", "erase") says the call changes no file, so it cannot contradict `readOnlyHint`. | [tests/tool-grade.test.mjs](../tests/tool-grade.test.mjs) with [scripts/tool-grade](../scripts/tool-grade/rubric.mjs); `npm run tools:grade` explains each score. See [tool grading](tool-grading.md). |
| Every tool declares an `outputSchema` that its `structuredContent` matches. Panel calls share one shape (`tab`, `webUrl`, `note`, plus `text`, `voice` or `localCli` where the call returns them), each field with a few words of description. A field you add to a result goes in the schema too, or SDK clients reject the call. Its bytes have their own cap, apart from what a model reads. | `outputSchema` in [src/worker/mcp.js](../src/worker/mcp.js); [tests/mcp-output-schema.test.mjs](../tests/mcp-output-schema.test.mjs) validates every call's result with the SDK's Ajv and cfworker validators on both endpoints; the size cap in [tests/mcp-tool-quality.test.mjs](../tests/mcp-tool-quality.test.mjs) |
| No file, URL or blob arguments. Only optional string `text`, plus the listed exceptions (`voice`, `query`, `tool_id`). Every schema sets `additionalProperties: false`. Add no "just in case" fields: OpenAI review rejects inputs the tool does not use. | `assertSchema` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs); `tools/call` rejects unknown keys and non-strings without echoing the value. It ignores the retired `hint` and rejects a `youtube_url` on `transcribe_audio` with a plain error, so older cached tool lists still work. |
| Every call is `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`. `openWorldHint` is `false` on every call. | `TOOL_ANNOTATIONS`; [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| Every call except `find_tool` carries `_meta.ui.resourceUri`, `ui/resourceUri` and `openai/outputTemplate`, all equal to the listed resource. `find_tool` carries none. | `UI_TOOL_META`; `assertUiMeta` and `assertTextOnly` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| A call never says a file was processed. Its `note` says nothing ran yet and offers `webUrl` if the host shows no panel. It also says a `tooldrawer_run` status may follow (`RUN_OUTCOME_NOTE`). | Notes in [src/worker/mcp.js](../src/worker/mcp.js); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs); snapshot |
| A job no tool can finish (PDF to Word, format conversion, compression, document translation) lists no tool. `find_tool` returns an empty `readyNow`, an `unsupported` label and an `instead` list of related tools; the search boxes on the website and in the panel show the same message for the rules in `search-boundary.js`. `find_tool` also knows the rules in `search-boundary-more.js` (PDF pages, photo and media edits, making music or images, writing, code) and answers `no-tool` when no tool shows evidence of the job. That answer says only that no match is clear, and its `instead` lists what every tool makes ([search measurement](search-measurement.md#how-find_tool-ranks)). A new tool that does one of these jobs must remove its rule. | [src/tools/search-boundary.js](../src/tools/search-boundary.js); [src/tools/search-boundary-more.js](../src/tools/search-boundary-more.js); [tests/search-boundary.test.mjs](../tests/search-boundary.test.mjs); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| Arguments and queries never reach analytics. | [tests/mcp-no-content.test.mjs](../tests/mcp-no-content.test.mjs) |
| Each live tool has exactly one MCP call name and one catalog entry. | [tests/catalog.test.mjs](../tests/catalog.test.mjs) |
| The panel is one self-contained HTML file: no `<script src>`, CSS inlined as gzip. Both builds stay under [the size budget](#the-panel-size-budget). | [tests/perf-build-bundle.test.mjs](../tests/perf-build-bundle.test.mjs); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| The resource URI contains the HTML hash. Older `ui://tooldrawer/app-<hash>.html`, `ui://pocketgpu/app.html` and `ui://pocketgpu/app-<hash>.html` URIs return the current HTML, so a host cache can't pin an old panel. `/mcp/claude` does the same for any older `ui://tooldrawer/claude-<hash>.html` and serves nothing else. Any other URI gets -32602 and a pointer to `resources/list`. | `isSupportedUiUri`, `FOCUSED_UI_URI_RE`; [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| Models and runtimes load only from the hosts in `CSP_CONFIG`. A new host goes there, in `connectDomains` or `resourceDomains`. Never use unpkg. | `CSP_CONFIG` in [src/worker/mcp.js](../src/worker/mcp.js); `assertNoUnpkg` in [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) |
| The panel sends no content to the chat until the person presses Send (`ui/update-model-context`). Opening a tool sends no message, download, link or context. After a run it may send only the content-free [run outcome](#run-outcomes). Never send a chat message (`ui/message`, `sendMessage` in the SDK): Claude answers one with a red warning about malicious content. | `@connector-fuzz` and `@embedded` tests in [tests/qa/embedded.spec.mjs](../tests/qa/embedded.spec.mjs); `@run-outcome` in [tests/qa/run-outcome.spec.mjs](../tests/qa/run-outcome.spec.mjs); [tests/run-outcome.test.mjs](../tests/run-outcome.test.mjs) |
| The chat build uses [src/ui/directory-app.js](../src/ui/directory-app.js) in place of the SDK `App`. It must behave the same. | [tests/directory-app.test.mjs](../tests/directory-app.test.mjs) |
| `serverInfo.version`, `package.json` and `server.json` match. | [tests/server-manifest.test.mjs](../tests/server-manifest.test.mjs); [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) pins the number |

### The panel size budget

The host fetches the whole panel through `resources/read` before anything shows, so every byte delays the first panel. [tests/perf-build-bundle.test.mjs](../tests/perf-build-bundle.test.mjs) holds our limit for both builds, `UI_HTML` and `DIRECTORY_HTML`. When it fails, first move the new code into a file the panel loads on demand, as the video tools and the [unfinished file checks](../scripts/copy-check-asset.mjs) do. Code that only the website uses belongs in the chat swaps in [compact-chat.mjs](../scripts/compact-chat.mjs), for every file that imports it. That script also gives repeated strings and built-in names one short constant, so writing `document` often costs little. Raise the limit last, with the reason in the commit message.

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
| `tool` | The panel's tool id, such as `voice`, `transcribe`, `cutout` |
| `status` | `ok`, `failed` or `cancelled`. Run results `ready`, `step_complete` and `empty` are `ok`; `timeout` and `blocked` are `failed` |
| `err_code` | Failed runs only. One `ERROR_CODES` label from [src/telemetry/vocab.js](../src/telemetry/vocab.js), such as `fetch_failed`, `timeout`, `sandbox_blocked`, `unknown` |
| `stage` | Failed runs only, when known. An `ERROR_STAGES` label, or the last stage the run reached (`RUN_MARK_STAGES`), such as `load` or `infer` |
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
| `tooldrawer-local` | The local stdio server (`npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp`) |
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
| `models` | One row per entry in [src/tools/model-files.json](../src/tools/model-files.json): `id`, `revision_short` (12 hex, `null` for a file pinned by npm version), `files`, `bytes`, `mirror_path` (the largest file on `models.tooldrawer.app`) |
| `manifest_sha` | SHA-256 of the lock's compact JSON (`JSON.stringify`). `tooldrawer doctor` compares it with the CLI's copy |
| `metrics` | `{app, mcp, posthog}`: `on` or `off` from `APP_METRICS`, `MCP_METRICS`, `MCP_POSTHOG`. Names only, never keys |
| `checks` | `{mirror, ms, age_s}`. `mirror` is `skipped` unless the request has `?check=mirror`, then `ok` or `fail` |

`?check=mirror` sends one `HEAD` for the smallest pinned object, with a 2.5-second timeout. Each isolate caches the result for five minutes and shares it between callers, so `age_s` says how old it is. Requests with the check count against the collector's per-address limit (`EVENT_IP_LIMIT`, key `status|<address>`) and get a 429 when over it. The payload never includes bindings, secrets, tokens or internal URLs. [tests/status-api.test.mjs](../tests/status-api.test.mjs) pins the shape. [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) (`npm run test:mcp`) checks it against a running Worker, and that its `manifest_sha` matches the checkout. Server errors on this route count under the `health` route category.

<a id="edit-video-in-chat"></a>

### Remove Fillers & Pauses in chat

`edit_video` takes `{}` and opens the Remove Fillers & Pauses panel. The person picks an English video up to 30 minutes long there. **Clean up video** cuts the fillers and shortens the long pauses in one press. **Remove fillers**, **Shorten pauses** and the transcript do it piece by piece. The video, its transcript and the cut copy stay on the device: the Worker has no route that accepts them, and [tests/mcp-video.test.mjs](../tests/mcp-video.test.mjs) checks that the runtime route refuses a POST.

The local stdio server has a call with the same name and a different job:

| Server | Arguments | What comes back |
| --- | --- | --- |
| Hosted (`/mcp`, `/mcp/claude`) | `{}` only. It takes no file or path. | A panel, or a `webUrl`. Nothing has been edited yet. |
| Local stdio, [0.8.0 or later](agent-cli.md#remove-fillers-and-pauses-locally) | `inputPath`, with optional `outputPath`, `removeFillers`, `shortenPauses`, `overwrite` and `offline`. 0.9.0 or later adds `full`. 0.12.0 or later adds `analyzeOnly` and `cuts`. | A finished MP4 at `path`, or a numbered transcript with `analyzeOnly`. Pass it to the local `transcribe` for a separate SRT file. |

With `{}`, the local call returns the web link and makes no file. The local call cuts fillers, long pauses and, from 0.12.0, [words chosen by number](agent-cli.md#cut-words-you-choose). Picking words on screen needs the panel or the website. The hosted result also carries `localCli`, and its note says the same. Neither one adds captions to the picture.

- **Two downloads on first use.** The editor is one file, `/edit-video-local-<hash>.js`, imported with a pinned SHA-256. The analysis worker, its libraries and their WebAssembly are in `/edit-video-runtime/`. The models are about 580 MB in all. They come from Hugging Face, except two small sound preprocessors inside a Python package on `https://files.pythonhosted.org`. That host is in `connectDomains` only, because the file is read as data and never run.
- **Headers on `/edit-video-runtime/`.** [video-runtime.js](../src/worker/video-runtime.js) serves these files through the Worker (`run_worker_first` in `wrangler.toml`). Panels are on another origin, so they need `Access-Control-Allow-Origin: *`. The website page is cross-origin isolated, so the scripts it starts as threads need `Cross-Origin-Embedder-Policy: require-corp`. Only `?v=<this build>` is cached for good. The other names have no hash, so they revalidate with an ETag.
- **Starting the worker.** A panel starts a small `blob:` module worker. Some hosts only allow our origin in `script-src`. The worker waits for the first message, loads the code with `import()`, then passes that message to the installed handler. This works with a blob-only `worker-src` in Chrome. Firefox also applies that rule to static imports in the files the worker loads, so the Transformers.js bundle loads ONNX Runtime with `import()` too. If startup fails, the panel offers Retry and a link to the same tool in the browser. Panels lack cross-origin isolation, so WebAssembly runs on one thread there and takes longer than on the website.
- **Hosts without video codecs.** The panel needs `VideoDecoder`, `VideoEncoder`, `AudioDecoder` and `AudioEncoder` ([support.js](../src/tools/edit-video/support.js)). If one is missing it says "This chat can't edit video" and links to the website before the file picker opens or anything downloads.
- **Saving.** Up to 200 MiB, a video can go through the host's save request after the person allows it. Above that the save dialog offers a direct browser download, as Clean Up Audio does, because the host requires one base64 string.

Run `QA_PORT=9456 npm run qa -- embedded.spec.mjs --grep '@edit-video'`. The full job in a panel also needs `QA_MODEL_CACHE=1` and the cached models, and skips without them. Real signed-in hosts have not been checked.

### Reframe Video in chat

`reframe_video` takes `{}` and opens the Reframe Video panel. The person picks a wide video up to 30 minutes long, checks the vertical preview and saves it there. The hosted call returns a panel or a `webUrl`, and nothing has been reframed yet. The local stdio call has the same name. It takes `inputPath`, with [optional framing and output settings](agent-cli.md#reframe-video-local), and returns a finished MP4 at `path`. It needs tooldrawer 0.9.0 or later.

- **Shared files.** It uses the same `/edit-video-local-<hash>.js` file, `/edit-video-runtime/` folder and `blob:` worker as Remove Fillers & Pauses, so the notes above apply. Its own models are about 23 MB, all from Hugging Face.
- **Hosts without video codecs.** The panel needs `VideoDecoder`, `VideoEncoder` and `OffscreenCanvas` ([support.js](../src/tools/reframe-video/support.js)). If one is missing it says so and links to the website before the file picker opens.

Real signed-in hosts have not been checked.

### Long recordings in Clean Up Audio

The website and both chat resources accept recordings up to two hours. Over 10 minutes or 200 MiB, Clean Up Audio decodes and cleans in 20-second blocks. Stereo of any length takes the same path: each side is cleaned on its own and the WAV keeps both. Two sides that hold the same sound, or a cable wired backwards, are cleaned once and saved as mono. Keep the tab open and allow several GB of temporary space. Shorten pauses cuts both sides at the same instants and builds its WAV from slices of the stored clean one, so it needs no second copy. Transcribe takes the clean WAV up to the Speech to Text limit of 500 MiB. A larger stereo one, or one with a voice on a single side, goes over as a single channel at full level.

Chat loads the decoder from a content-addressed ToolDrawer asset with a pinned SHA-256. If the host blocks blob media, Web Audio reads five-second windows from the local WAVs. Above 200 MiB the save dialog offers a direct browser download because the host requires one base64 string. Some sandbox policies block direct downloads too. The dialog offers the website for a separate run and keeps the panel result available.

Run the simulated panels with `QA_PORT=9455 npm run qa -- directory-acceptance.spec.mjs --grep 'long panel'`. Set `QA_LONG_WAV` to a synthetic two-hour WAV with audible speech in the last second for real inference. Signed-in host permissions need a separate check.
