# Reproducing ToolDrawer bugs

Use a synthetic reproduction of the complaint. Keep user recordings, documents, chat history and tokens out of test data. Start in the repo with Node 24, Bun, Wrangler and Google Chrome on PATH or installed in the usual system location. Run `npm ci` once.

For shared controls, motion, sound, switching and tool outputs, use the [tool quality checklist](tool-quality.md).

For repeatable runs on multiple computers, see [fleet QA](qa-fleet.md).

## Pick the smallest matching test

For a release sweep, follow the [sample and export checklist](sample-checks.md). It includes the three output and layout checks from the December 12 audit.

```sh
npm run qa -- --list
npm run qa -- --grep "switch samples" --repeat-each=3
npm run qa -- --grep "@voice"
npm run qa -- --grep "@transcribe|@mic"
npm run qa -- --grep "@redact|@spreadsheet"
npm run qa -- --grep "@embedded"
npm run qa -- --grep "@mcp"
npm run qa -- --grep "@connect"
npm run qa -- --grep "switch samples" --headed --debug
```

Other tags include `@extract`, `@cutout`, `@clean-audio`, `@clip`, `@caption`, `@audiobook`, `@site`, `@error`, `@keyboard`, `@desktop`, `@mobile` and `@host-output`. For an individual test use its file and line number from `--list`, for example `npm run qa -- tests/qa/voice.spec.mjs:23`. Use `--last-failed` after a failure. To run everything use `npm run check && npm run qa`. The first command builds the UI, runs the unit tests, the discovery and held-out discovery checks, the metrics smoke test and a Wrangler dry run, then checks HTTP, MCP, search and agent contracts against a local Worker ([check.mjs](../scripts/check.mjs)). The second launches a local Worker, exercises the browser and shuts the Worker down. It never deploys.

`npm test` runs `tests/*.test.mjs` and `tests/voice-loop/*.test.mjs` only. The other folders under `tests/` run elsewhere: `tests/qa/` holds the browser specs for `npm run qa`, `tests/queries/` and `tests/holdout/` are discovery phrases read by `tests/discovery-bench.mjs --check` in `npm run check`, `tests/local-package/` holds helpers for `tests/local-package.test.mjs` and `npm run verify:local-package`, which the local-package workflow and `npm run release` run, and `tests/fixtures/` holds data the tests read.
For agents, `npm run qa -- --list --json` lists every flow with its tools, surfaces (`web`, `panel`, `mcp`), simulated hosts, backend, emulated device tags, required env, typical duration and the exact command with a `{port}` placeholder. Tags come from the specs: Playwright tags, `Set X=1` skip reasons and the spec path. Tool tags use registry ids or MCP names, and a host is the one a panel test's title names. A spec that registers tests only behind an env flag needs that flag in `GATES` in [flows.mjs](../scripts/qa/flows.mjs). `tests/qa-flows.test.mjs` fails when a spec file is missing from the listing. Durations come from earlier local reports under `dist/qa*` when present, otherwise from an estimate. To turn a field finding into commands, use `node scripts/loop/repro.mjs` ([agent loops](agent-loop.md#reproduce-a-finding)).

The browser config runs one worker, no retries, and fails on `test.only`. A pass means zero failed tests. Some tests skip unless an env flag or cache is present, for example `QA_MODEL_CACHE=1`, `QA_DESIGN=1`, `QA_WEBGPU=1` or `QA_TEXT_FILE`. A skipped test is not a pass. Report skips with their reason.

## Telemetry coverage

Run `npm run qa:coverage` in a heavy-job slot to check that every live tool and every CLI command still sends its full basic event set. It runs each tool's own sample on the website, judges the captured reports with the real collector and writes `dist/telemetry-coverage/<port>/matrix.json` plus score records. Add `--tools voice,clip` or `--cli-tools speak` for a subset, and `QA_MODEL_CACHE=1` to reuse the pinned weights in `dist/qa-models`. Add `--alone` to run each tool in its own empty browser profile, which catches a tool that passes only on weights an earlier tool cached. The browser half is also `npm run qa -- --grep @coverage` (filter with `TD_COVERAGE_TOOLS=voice,clip`). A full run downloads every model the first time. See [Coverage run](telemetry-reference.md#coverage-run-every-tool-sends-the-full-set) for the required items.

## Embedded browser regressions

With a cross-browser Playwright configuration, run `embedded.spec.mjs` with `--grep 'open accessible panels|auto-sized chat panels|Grok Bot iPhone preserves|@host-output @(transcribe|clean-audio|spreadsheet|caption|audiobook|clip|handwriting) '`. Include `table-overflow.spec.mjs` separately for keyboard scrolling and resizing. Keep the build fixed during the run. Changing the Worker bundle also changes the resource URI that the simulated host verified at startup.

If several Linux WebKit tools reject the same recording before inference, check the media stack before investigating file delivery. Run `gst-inspect-1.0` for each of `qtdemux`, `avdec_aac`, `deinterleave`, `wavparse` and `id3demux` in the runner environment. The M1 lab uses the GStreamer Good and libav plug-ins. Verify that WebKit can decode `public/examples/street.m4a` and `public/examples/story.mp4` and rerun the actual export checks. Decoding alone does not confirm a successful export.

## Homepage tour and setup

Run `npm run qa -- tests/qa/in-chat-home.spec.mjs tests/qa/in-chat-audio.spec.mjs tests/qa/field/onboarding.spec.mjs tests/qa/telemetry.spec.mjs` after changing the tour or setup.

Run `npm run qa -- tests/qa/e2e-images.spec.mjs` after changing Cutout, Erase, Upscale, Blur Faces, Product Photos, Trace, Find a Screenshot or Grab, or their reports. Each tool runs on the website and in a simulated ChatGPT card with synthetic pictures. The spec presses every control in its catalog, checks the saved file, and replays the reports through the Worker in memory. It covers basic, detailed and off on both surfaces, Global Privacy Control and Do Not Track, and one blocked model download per tool. With `E2E_PROD=1` the website and card flows run against production as `X-ToolDrawer-Probe: audit`, and `E2E_OUT=<file>` lists the event IDs to look up in PostHog.

Run `npm run qa -- grab-engine.spec.mjs` after changing Grab's model or worker. It taps one of two touching synthetic objects, checks the exported PNG against the known shape and that every opaque pixel matches the original, picks the other object without a second download, and blocks the ONNX runtime to check the MagicTouch fallback.

The homepage tests exercise all five panels, check the space before setup and the footer, and switch the dot logos with both hover and keyboard focus. They also check the rendered editor colors with motion enabled. Setup tests verify the ChatGPT clipboard and popup with a mock destination, the Claude link, the decoded Grok Build and VS Code settings, and the terminal commands. A passing run leaves actual client installation and physical phone interaction unverified.

## Mobile scrolling and chat panel size

Run `npm run qa -- --grep 'first swipe|stable spacing|native scrolling|tracks the CSS box|full catalog uses|moving drawer|setup button leaves|without scroll timelines|drawer responds|auto-sized chat|vertical swipes'`.

- The mobile tests exercise the first swipe, rotate the screen, close and reopen the drawer, and check the smaller icons. They also pause the page's animation callbacks during a scroll. The plug, logo, drawer and setup button should stay in sync with the page. A separate run disables scroll timelines to exercise the canvas fallback.
- The chat test resizes a simulated host after a long paste and checks synthetic transcript and photo results. It counts resize messages to catch a panel that keeps changing its own height.
- The Text to Speech test plays real speech, pauses and swipes up from the waveform. Only a tap or sideways drag should change the playback position.

On a phone, open `/?tour=1` and swipe while the title is still visible. The tour should move on that swipe. Let the browser toolbar hide and show as you scroll. The messages should stay in place. Scroll into the catalog, tap each tile, then scroll down and back up. The drawer should close and reopen. Check that “Add to your AI” rejoins the tool count as soon as you scroll back up. With Reduce Motion on, the drawer should stay still and its buttons should still respond. The browser tests do not measure frame delivery on a physical phone.

## Photo Upscaler and Note Sorter

Run `npm run qa -- --grep '@cluster|@upscale|@embedded'` for real local models and the simulated host. Add `QA_DESIGN=1` to capture sample editors at phone and desktop widths. The 320 px file tests check both tile boundaries, transparency and the actual exported pixels, plus note grouping, repeated lines, edits and TXT bytes. The host tests verify that neither a download nor an updated chat context is sent before the user chooses it.

## Repeat inference tests with fewer downloads

Run `npm run models -- --cache` once to verify the public weights and keep them under `dist/qa-models`. Then use `QA_MODEL_CACHE=1 npm run qa -- --grep @voice`. Chrome still loads the real model, synthesizes speech and decodes the WAV. Playwright serves matching model files from disk. The scripts-only Grok playback test always fetches weights from the public model host because that sandbox blocks local redirects. Missing files, runtime scripts and samples still need a connection. The cache contains public weights only.

Leave the flag unset to test actual model delivery. The standalone audio benchmark always uses real requests and an isolated browser profile. Its playback measurement begins at the click and ends when the generated recording’s playback clock advances. It excludes the silent unlock clip.

Run `QA_MODEL_CACHE=1 npm run qa -- embedded.spec.mjs --grep "cached Kokoro converts"` to test the FP32 to Q8 conversion. The test seeds the pinned FP32 model in a disposable Chrome profile, plays and exports speech from three simulated cards, then checks the Q8 digest and compares the WAV files. It exercises a successful patch, direct Q8 reuse and fallback after a corrupt patch. The mock hosts share one storage partition. Separate applications may have isolated storage.

The patch at `public/voice/32c7d09e86ad.br` is specific to the pinned Kokoro pair. Its decoded SHA-256 starts with the filename. It contains a little-endian uint32 JSON length, a JSON array of base size, target size and ordered tensor operations, then the remaining bytes from the Q8 graph. The Worker serves the already compressed file with Brotli encoding. The loader verifies the decoded recipe before using any offsets and checks the complete rebuilt model against the Q8 hash before returning it. A different target hash disables conversion. Never fetch the larger model to enable this shortcut.

To check persistent model reuse, start `npm run dev` and run `node tests/model-cache-bench.mjs http://127.0.0.1:8787 --opaque` against that build. This uses a disposable Chrome profile and real network requests. It runs CPU Voice on the web, loads the JavaScript voice runtime in a same-origin frame, then repeats in a new frame and a new Chrome process. The first frame may request the pronunciation dictionary. Later frames must produce speech without fetching any model or dictionary. The optional `--opaque` step opens two scripts-only frames without Web Crypto and reports fetch requests. A request can hit the browser HTTP cache. These may each download another full model. This simulates browser restrictions and cannot establish what a specific signed-in app retains.

### Comparing the Grok Bot voice downloads

For a native trial, use two dedicated QA connectors. Use `/mcp?td_probe=audit` for the whole model and `/mcp?td_probe=audit&td_parts=1` for the 23 gzip pieces. Only an opaque workerless Kokoro card with the second ticket can select the pieces. Each uses the existing 4 MiB digest in the manifest and native fetch integrity. The last piece is shorter. A failed part falls back to the whole verified download. Cancellation stops the remaining requests.

For each connector open two fresh cards in the same app with the same synthetic sentence and voice. Check playback and compare time to first audio. In PostHog confirm `release=local` and the expected `audit_release` on both `$mcp_tool_call` and `td_playback`. Check `td_model_load` at `fetch_done` for `transfer=parts` on the trial. A cache miss here only rules out the app cache. HTTP cache reuse needs network evidence. Neither `storage_blocked` nor the decoded model size establishes downloaded bytes.

Run `node tests/isolated-voice-cache.mjs` after the UI build and model cache setup to count asset bytes served over loopback in Chrome and Playwright WebKit. The test fetches the pinned dictionary once unless `QA_LEXICON` points to its local JS file. Set `QA_RETRY_WAV` to a path under `dist/` to keep the retry audio. The test interrupts the workerless speech engine during synthesis, blocks all model and dictionary fetches, retries with new text, and checks the PCM against a fresh card. It checks that clearing the engine drops the in-memory copy. Verified assets can survive cancellation for 60 seconds in the same card. The two isolated runs compare whole and split delivery at the server and require identical PCM. Report repeat traffic separately for each browser. Cache eviction varies.

HTTP cache reuse in an isolated frame varies by browser and eviction. Only the same-origin control requires zero asset bytes on the next card. These results cover simulated frames on desktop, and need separate verification in each signed-in host.

ToolDrawer stores public model files in the current browser storage partition. Verified Kokoro files share the web loader's keys, and the dictionary, EdgeTAM and MediaPipe models use the compact model cache. Tesseract stores its English language data under a digest-specific IndexedDB key. Clear cache removes those entries. Host storage policies, eviction and private browsing can cause fresh downloads. An installed model still needs its runtime scripts. Run `npm run qa -- tests/qa/stress/cache.spec.mjs tests/qa/stress/storage.spec.mjs` to check clearing and denied storage.


## Check an interruption or a mobile complaint

Run `npm run qa -- tests/qa/field/` for the expanded cases. These tests use the same local server and reports as the other browser tests. Add `--grep` and one of the patterns below to narrow a run.

| Report | Pattern | What to inspect |
| --- | --- | --- |
| Wrong sound after switching text | `"switch samples\|CPU exports"` | The latest script wins. The downloaded WAV matches the playing blob byte for byte, including a return to the first take. |
| Model stuck loading | `"stalled Kokoro\|worker is blocked"` | Delay a real import, replace the script or block the inference worker. Verify the replacement plays and the fallback produces a non-silent WAV. |
| Trouble saving or sharing | `"@host-output\|downloadFile\|late handshake"` | Check consent, refused downloads, failed sends and recovery with the edit preserved. |
| Cropped or unreachable controls | `"Pixel 7\|inset\|@tablet\|@desktop"` | Test safe edges, rotation, keyboard height, large type, focus and hit targets. |
| Lost file or recording | `"@retry\|@mic\|dropping story"` | Retry interrupted intake, verify the transcript, and release late microphone grants. |
| Setup or data handling | `"@connect\|@privacy\|@widget"` | Check the provider destination, denied clipboard access, late host input and synthetic markers in requests and browser storage. |

The phone and tablet profiles in this suite run in Chrome. For a Safari check on an iPhone or simulator, open Text to Speech, select Draft check, press Play, switch to Pitch while generation is in progress and press Play again. Expect only Pitch to finish. Pause and resume, switch back, and check that the toolbar leaves the controls and footer reachable. Track [signed-in Claude, ChatGPT and Grok Bot checks](host-acceptance.md#signed-in-checks) separately.

## Run the swarm regressions

Run `npm run qa -- tests/qa/swarm/` for just these cases. They use synthetic text and built-in samples. To isolate one case, append a filter such as `--grep "Shorten pauses"`.

- **Search** checks that the homepage search, `/tools` and the tool switcher show the expected tool, hide an unrelated tool and keep the search phrase out of network requests. Run `npm run qa -- swarm/suggestions` to measure how often the expected tool appears anywhere in the results for the 250 synthetic requests in `tests/fixtures/search-phrases.json`, on the classic home and on the three surfaces that share the site ranking. When no tool matches every word of a longer request, those surfaces show up to three suggested tools. This is a regression set used during tuning. It measures visibility, not first place or task completion.
- **Text to Speech** tries two samples at 320 px, then checks that Undo sample restores the original draft and voice without requesting a model.
- **Spreadsheet** deletes a row or column, undoes the deletion and compares the downloaded CSV byte for byte with the edited copy.
- **Extract** checks exact matches, formatting changes and a negated quote at 320 px. Editing the source must clear a stale highlight.
- **Clean Audio** inserts three seconds of silence between two copies of the story sample and checks that Shorten pauses cuts more than a second from the saved WAV.
- **Cutout** fully reveals the original photo, then compares the white and dark PNGs pixel by pixel with the transparent cutout on each background.

## Website search, demo links, keyboard redaction and navigation

```sh
npm run qa -- site-search-parity.spec.mjs directory-handoff.spec.mjs
npm run qa -- demo-links.spec.mjs demo-labels.spec.mjs botanical-example.spec.mjs podcast-example.spec.mjs
npm run qa -- redact-keyboard.spec.mjs mask-group.spec.mjs table-overflow.spec.mjs
npm run qa -- tour-exit.spec.mjs compare-mobile.spec.mjs
```

- **Search** checks that the homepage search, `/tools` and the in-tool switcher agree on the top match for a fixed set of synthetic phrases. The directory tests carry the typed filter to `/tools` through session storage and fail if the phrase appears in any URL or request.
- **Demo links** open each homepage demo at `/<tool>#example`. The tool must show its sample and wait for a click before fetching the sample or starting speech. The example specs then run the daisy, butterfly, noisy recording and podcast samples through real models and check the saved files.
- **Keyboard redaction** prints a one-line synthetic PDF, toggles a detected word, adds a box, undoes it and compares the exported pixels. Text detection loads Tesseract from its CDN, so this test needs a connection even with `QA_MODEL_CACHE=1`.
- **Navigation** leaves the phone tour by Skip, Escape and Finish, and expects the compact drawer with focus inside it and the other query parameters kept. The compare test checks the first simulated chat view at phone sizes.

`QA_MODEL_CACHE=1` only serves weights already stored by `npm run models -- --cache`. Libraries, samples and upstream model hosts still go over the network. The chat views here are simulated, so they say nothing about a real Claude or ChatGPT client or a physical phone. Check those separately with the [device checklist](device-qa.md).

## Stress tests and connector checks

Run `npm run qa -- tests/qa/stress/` for cancellation, blocked storage, microphone loss, browser history, private links and export integrity. Use `--grep "15 rapid taps"` to reproduce repeated Play and sample changes. This case checks the number of inference workers, which script generated audio, and which audio actually played. Use `--grep "cache access|reading caches|CacheStorage"` to try restricted environments.

`npm run check` exercises a local Worker with raw protocol checks and an MCP SDK client. Run `node tests/mcp-client.mjs https://example.invalid` with the origin of an approved preview to verify discovery, UI integrity and every direct and routed launch (44 of each on December 17, 2026). It sends synthetic arguments. It never renders the UI or signs in to a chat provider. Use the [device checklist](device-qa.md) to verify real clients separately.

## Text to Speech inside a chat

Run `npm run qa -- --grep 'ChatGPT plays Nova|ChatGPT reports blocked'` for Read Aloud. The simulated panel restricts media URLs as observed in ChatGPT. The tests compare the samples scheduled for playback with the exported WAV, check pause, resume, replay, editing and sentence jumps, and capture opt-in playback events locally. In the signed-in client, verify the playback clock moves and check the download separately. A waveform alone can appear even if the browser blocks playback.

Run `npm run qa -- --grep 'restricted Voice|real embedded resource|Grok Bot plays|Links-only host'`. The T3 Code case uses a sandbox with scripts and forms enabled and an opaque origin. It checks the playback clock and decodes the exported Nova WAV. The other cases cover a normal origin, a refused frame, a mismatched frame identity and a local device voice. A device preview cannot export a Kokoro WAV.

The Grok Bot simulations use a scripts-only sandbox. One delays the player for six seconds and checks inline playback. The other interrupts startup, checks that only a user click opens the original chat draft, and verifies that Michael plays and exports a non-silent WAV in the browser. Private edits must stay out of the link. A browser export counts separately from inline playback.

For client acceptance, use the full `https://tooldrawer.app/mcp` endpoint in T3 Code, Codex, Grok Bot, Claude and ChatGPT. Record the client version and release for each test. Start a fresh conversation and ask “Use ToolDrawer to read ‘The red kite sailed over the dunes.’ with Nova.” Verify that the panel shows the sentence and Nova, press Play, listen to the line and check the WAV. Record tool access, inline rendering, speech and export separately. If playback fails, record the visible message and use Device & privacy → Copy diagnostics. Keep drafts out of reports.

## Reproduce a Text to Speech complaint

```sh
printf '%s\n' 'The price is $3.50. Read this twice.' > /tmp/td-example.txt
QA_TEXT_FILE=/tmp/td-example.txt QA_WIDTH=390 QA_VOICE=Emma QA_SPEED=1.25 npm run qa -- --grep @repro
```

Choose Heart, Bella, Nova, Sky, Michael, Adam, Emma or George. Speeds are 0.8, 1, 1.25 and 1.5. This local test types into the editor, renders and validates a WAV, plays it, pauses and resumes. Ordinarily Text to Speech tests request the smaller CPU model. To measure real cold and warm GPU or CPU runs, use the separate [benchmark](architecture.md#why-a-sample-can-play-so-quickly). First use needs network access for libraries, model weights and samples. A warm model cache alone does not prove offline startup.

## Audio tools end to end

`npm run qa -- e2e-audio.spec.mjs` runs Text to Speech, Audiobook, Clean Audio, Bleep, Edit Audio, Find Sound, Listening Queue and Takes on the website and in a simulated chat card. Each test checks the saved file, presses every control in that tool's catalog and passes each report batch through the real collector in memory. It checks basic reports by default, the first value, start and finish pairs, forced failures, the off switches, GPC and DNT, and that no typed text or filename leaves the page. Audiobook presses Play on chapter 1 right after Make audiobook and expects narration before that chapter is rendered. Each first value is annotated with whether it streamed and the run's gaps.

`npm run qa -- audiobook-stream.spec.mjs` checks chapter streaming with a scripted inference worker and the real chapter player, audio clock, WAV encoder and downloads. It covers playing during rendering, sentences joined back to back, the handoff to the WAV on pause at the same place and speed, byte-exact chapter and book exports, Play on a later chapter rendering it next, a stall reported as a gap, cancelling a stream and a narrator change before Make audiobook.

To repeat the flows as audit probes against production, run `E2E_PROD=1 E2E_AUDIT_LOG=<file outside the repo> npx playwright test --config=tests/qa/e2e-prod.config.mjs e2e-audio.spec.mjs`. Then look up the logged event IDs in PostHog by `uuid` with `properties.audit_release` set to the deployed commit, or select the whole run with `node scripts/loop/qa-run.mjs --query <qa_run>`. The collector limits each address to 60 batches a minute, so parallel probes from one machine can see 429s that the page retries once. Keep runs small.

## Review the evidence

- Every invocation has one QA run id: `QA_RUN` if set, else a new one from [playwright.config.mjs](../tests/qa/playwright.config.mjs). Workers inherit it, `results.json` keeps it in `config.metadata.qa_run`, and production audit requests send it as `X-ToolDrawer-QA-Run`, so each event the run caused carries `qa_run` ([telemetry](telemetry.md#qa-traffic-one-run-id-per-test-run)). Local runs keep it only in the report. A malformed `QA_RUN` stops the run.
- `dist/qa/results.json` contains statuses, timings, failures and attachments. `npm run qa:report` opens the interactive local report for `dist/qa` only. A new run replaces the previous default report. Set `QA_PORT=8940` to run on a different loopback port and preserve a separate `dist/qa-8940` report. Open it with `npx playwright show-report dist/qa-8940/html`.
- Every run starts its own Worker on port 8937 unless `QA_PORT` is set, and never reuses a running server ([playwright.config.mjs](../tests/qa/playwright.config.mjs)). A second run on the same port, including `npm run qa:voice`, fails to start. Give each concurrent run its own free port, for example `QA_PORT=8941`. `npm run bench:models` defaults to 8978.
- On failure, inspect the screenshot and run `npx playwright show-trace <path-to-trace.zip>` using the exact path in the output. The timeline includes events, DOM snapshots and network requests. Successful runs attach output files and Text to Speech media events. Traces can contain test input, document pixels and model data. Keep them local.
- Record the Git SHA, route or MCP tool name, test name, input, host profile and first incorrect observable result. For playback, compare the source, elapsed time and audio signal. A button label alone cannot prove sound.
- For a new complaint, add a case to the closest spec. Reproduce the failure first and keep the case after fixing it. `fixture.mjs` supplies an isolated clipboard, real media events, file downloads, WAV signal checks, error monitoring and layout checks. Use `setInputFiles` with synthetic buffers as in `files.spec.mjs`. The embedded suite loads the actual MCP resource and drives it with JSON-RPC host messages.
- Recheck the affected suite and the full suite. Browser tests use fresh Chrome contexts, muted output, synthetic microphone input, and simulated host permissions. Unexpected page writes and uncaught exceptions fail the tests. The setup test intercepts the settings destination to avoid editing accounts. The host tests use real processing and a local host adapter. They do not install a connector in a real account or establish compatibility with a particular iOS or Android release. Use the [host checklist](connector-submission.md) for those claims.

## Inspect the interface

Run `QA_DESIGN=1 QA_MODEL_CACHE=1 npm run qa -- 'design/'` to exercise phone and desktop layouts, keyboard controls, reduced motion and missing assets. Open the local report with `npm run qa:report`. The screenshots under `@design` cover the homepage, drawer, setup, documentation and each tool. The `@results` cases run real models with built-in examples and capture the loaded editors at 320, 390 and 1280 pixels. Check the actual images for visual quality. Automated checks catch overflow and clipping but cannot judge composition. Keep test reports local.

## Multi-file and review workflows

Run `QA_MODEL_CACHE=1 npm run qa -- workflows.spec.mjs --fully-parallel --workers=2` for the 20 standalone workflows and a two-form ZIP round trip. Add `QA_DESIGN=1` to retain the synthetic result screens. Run `npm run qa -- embedded.spec.mjs` for simulated chat calls, download consent and explicit text sharing. The isolated model cache covers the mirrored weights. Translation, speaker segmentation, handwriting, sound and face detection still need their upstream model hosts.

The fixtures test output formats, control flow and specific content. They do not establish accuracy on arbitrary voices, faces, receipts or handwriting. Verify important output against the original. Real Claude and ChatGPT sessions and physical mobile devices require separate checks.

For the per-host acceptance matrix, see [ToolDrawer inside Claude and ChatGPT](host-acceptance.md).

## Data and text tools end to end

Run `npm run qa -- e2e-data.spec.mjs` for Spreadsheet, Pull the Charts, Note Sorter, What Changed?, Compare Estimates, Clean Contacts, Wrong Client Check, Fit This Thread, Support Ticket, Feedback, Dumpling Double and Whiteboard Rescue. Each tool runs on its page and in a simulated chat panel with a signed reporting ticket. The tests press every control in the catalog, check the saved CSV, TXT, PNG, ZIP or GIF, force one failure, and read the reports: basic by default with time to first value, start and finish pairs, fixed error codes, detailed control IDs, the off switches, GPC and DNT, and no input text. Each batch goes through the real collector in memory.

`E2E_PROD=1 npx playwright test --config=tests/qa/e2e-prod.config.mjs` runs the same flows against the public site and sends each batch and MCP call as an `audit` probe. The public collector allows 60 requests a minute per address, so the run waits out 429s. Set `E2E_IDS_FILE` to a path under `dist/` to keep the delivered event IDs, then look them up in PostHog by `uuid` with `audit_release` set. A forced-failure code check fails until the deployed release includes the fix it checks.

## Document tools end to end

Run `npm run qa -- e2e-docs.spec.mjs` for Redact, Extract, Searchable PDF, Fill Forms, Handwriting, Find Source, Private Copy and Missing Receipts. Each tool runs as a website page and as a card in a simulated ChatGPT host. The first job checks the default basic reports: basic fields only, a start and end for every run, and time to first value. The test then opts in to detailed reports, presses every catalog control the tool owns, and checks the saved file: no text layer left in a flattened redaction, searchable words and rotation in the PDF, filled form fields, and exact CSV rows. Forced failures check the error stage and code, the off switches and Global Privacy Control or Do Not Track check that nothing is sent, and every report is checked for the synthetic names, file names and links. Card reports go through the real Worker and collector in memory.

`E2E_PROD=1` with `tests/qa/e2e-prod.config.mjs`, or `E2E_TARGET=prod`, runs the same flows against the public site and `/mcp`, with `X-ToolDrawer-Probe: audit` on every report and tool call. Set `E2E_LOG` to a file to keep the sent event IDs, then look them up by `uuid` in PostHog after a few minutes. Card reports are forwarded from Node with an opaque origin, as a sandboxed host would send them. Run this by hand and keep the volume small.

## Lab checks on a development worker

Run `npm run qa:lab` with the same prerequisites as the full browser suite. The 15 checks cover seven simulated chat layouts, two first results, Edit Audio in three flows, homepage player switching, CPU speech transcription and YouTube navigation. Run `npm run qa:lab -- --list` to see the selection. These checks use synthetic input and simulated hosts. Signed-in clients and physical phones need separate verification.

For the additional hardware check, use `QA_WEBGPU=1 npm run qa:lab` on a machine with a graphical session. The speech round trips run in headed Chrome. Linux uses X11 and Vulkan. Allow about 32 MB of download for the accelerated voice model on the first run (326 MB once decoded and cached). Set `QA_MODEL_CACHE=1` to reuse verified local weights. Missing assets may still download.

The hardware test records adapter information, rejects software fallback, checks the engine after export, validates non-silent PCM, and transcribes the saved WAV. Inspect the Playwright attachments alongside the commit ID. A GPU pass covers speech generation only.

### Grok iPhone voice startup

The simulated iPhone test uses the built card, an opaque frame with no Web Crypto, and real local speech. It types a short sentence, then replaces it with an article whose opening has a natural pause. It checks both WAVs by transcribing them, exercises pause and 1.5× resume, and checks the model request starts only after Play.

For a local test of the compressed model, populate the QA cache first with `npm run models -- --cache`. Then run

```sh
node scripts/pack-voice.mjs
QA_MODEL_CACHE=1 npm run qa -- --grep 'Grok Bot iPhone reads custom'
```

The packer verifies the original SHA-256 and the decompressed result before writing under `dist/voice-model/`. The QA server serves the gzip representation with `Content-Encoding: gzip`. Native fetch integrity checks the decoded bytes against the original model. A `compressed` load milestone followed by `buffered` indicates a retry on the original URL. The ready size is the decoded model size.

Gzip is enabled by the model manifest. The local mirror replays decoded files for assets without a packed fixture. Leave `QA_MODEL_CACHE` unset to exercise public gzip delivery. For the real phone check, follow [device QA](device-qa.md).

## Scheduled five-tool coverage

Run `QA_PORT=49731 QA_MODEL_CACHE=1 node scripts/qa/nightly.mjs --list` with a free port. Remove `--list` to run the local browser plan with cached models. The plan includes the five live routes, website results, simulated host results, privacy switches, recovery and connector controls. A successful simulated card does not verify a signed-in client or a phone.

Compare the planned JSON with the executed report using `fullMatrix` in [qa-matrix.mjs](../scripts/qa-matrix.mjs). Missing tests, missing successful web or card journeys and absent control capture stay blocked. The control inventory keeps shared and current tool labels plus any additional observed controls. Compare missing actions only across labels common to both plans. The dev package reports five stdio tools, including Upscale. Older installed npm packages have a separate catalog.
