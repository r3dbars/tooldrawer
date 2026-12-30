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
npm run qa -- --grep "@clean-audio"
npm run qa -- --grep "@cutout|@upscale"
npm run qa -- --grep "@embedded"
npm run qa -- --grep "@mcp"
npm run qa -- --grep "@connect\b"
npm run qa -- --grep "switch samples" --headed --debug
```

Other tags include `@site`, `@telemetry`, `@coverage`, `@error`, `@keyboard`, `@desktop`, `@mobile` and `@host-output`. For an individual test use its file and line number from `--list`, for example `npm run qa -- tests/qa/voice.spec.mjs:<line>`. Use `--last-failed` after a failure. To run everything use `npm run check && npm run qa`. The first command runs the `STEPS` in [check.mjs](../scripts/check.mjs), the last of them against a local Worker. The second launches a local Worker, exercises the browser and shuts the Worker down. It never deploys.

[tests/AGENTS.md](../tests/AGENTS.md) says what each folder under `tests/` holds and what runs it.

For agents, `npm run qa -- --list --json` lists every flow with its tools, surfaces (`web`, `panel`, `mcp`), simulated hosts, backend, emulated device tags, required env, typical duration and the exact command with a `{port}` placeholder. Tags come from the specs: Playwright tags, `Set X=1` skip reasons and the spec path. Tool tags use registry ids or MCP names, and a host is the one a panel test's title names. A spec that registers tests only behind an env flag needs that flag in `GATES` in [flows.mjs](../scripts/qa/flows.mjs). `tests/qa-flows.test.mjs` fails when a spec file is missing from the listing. Durations come from earlier local reports under `dist/qa*` when present, otherwise from an estimate. To turn a field finding into commands, use `node scripts/loop/repro.mjs` ([agent loops](agent-loop.md#reproduce-a-finding)).

The browser config runs one worker, no retries, and fails on `test.only`. A pass means zero failed tests. Some tests skip unless an env flag or cache is present, for example `QA_MODEL_CACHE=1`, `QA_DESIGN=1`, `QA_WEBGPU=1` or `QA_TEXT_FILE`. A skipped test is not a pass. Report skips with their reason.

## The required set

Run `npm run qa:required` before a release and after any change to a tool, the panel or the shared kit. It takes a few minutes and runs the tests tagged `@required`: each tool does one real job on the website and one in a simulated chat panel, with its own sample and model, and the test checks the file it saved. Text to Speech has four more, for what can go wrong while it speaks: a cancel, a new voice, a script that plays while it is still being made and a graphics card that fails. The command prints one line per tool and surface and fails when a tool has no run, or one that failed or was skipped. Give it a `QA_PORT` and a heavy-job slot like any other browser run. It fetches about 2.3 GB of models each time. While you work, run `npm run models -- --cache` once and set `QA_MODEL_CACHE=1` to use saved ones. The run before a release must fetch them, so `npm run score:candidate` ignores the flag.

`npm run release` refuses a commit without these scores, and `npm run score:candidate` makes them ([release gate](agent-loop.md#release-gate)). `npm run check` does not run a browser. A new tool needs a `@required` test on both surfaces; `tests/qa-required.test.mjs` names the one that is missing.

## Telemetry coverage

Run `npm run qa:coverage` in a [heavy-job slot](agent-loop.md#heavy-job-slots) to check that every live tool and every CLI command still sends its full basic event set. It runs each tool's own sample on the website, judges the captured reports with the real collector and writes `dist/telemetry-coverage/<port>/matrix.json` plus score records. Add `--tools voice,cutout` or `--cli-tools speak` for a subset, and `QA_MODEL_CACHE=1` to reuse the pinned weights in `dist/qa-models`. Add `--alone` to run each tool in its own empty browser profile, which catches a tool that passes only on weights an earlier tool cached. The browser half is also `npm run qa -- --grep @coverage` (filter with `TD_COVERAGE_TOOLS=voice,cutout`). Without `QA_MODEL_CACHE=1` every run downloads the models again, about 0.7 GB for the website half. See [Coverage run](telemetry-reference.md#coverage-run-every-tool-sends-the-full-set) for the required items.

## Embedded browser regressions

Playwright uses its pinned browser builds by default. For a local run with a compatible cached Playwright build, set `QA_WEBKIT_PATH` or `QA_FIREFOX_PATH` to its executable. Record the actual build with the result. The WebKit script-error proof also uses `QA_WEBKIT_PATH`.

With a cross-browser Playwright configuration, run `embedded.spec.mjs` with `--grep 'open accessible panels|auto-sized chat panels|Grok Bot iPhone preserves|@host-output @(transcribe|clean-audio|cutout|upscale) '`. Keep the build fixed during the run. Changing the Worker bundle also changes the resource URI that the simulated host verified at startup.

If several Linux WebKit tools reject the same recording before inference, check the media stack before investigating file delivery. Run `gst-inspect-1.0` for each of `qtdemux`, `avdec_aac`, `deinterleave`, `wavparse` and `id3demux` in the runner environment. The M1 lab uses the GStreamer Good and libav plug-ins. Verify that WebKit can decode `public/examples/street.m4a` and `public/examples/story.mp4` and rerun the actual export checks. Decoding alone does not confirm a successful export.

## Homepage and setup

Run `npm run qa -- tests/qa/start.spec.mjs tests/qa/field/onboarding.spec.mjs tests/qa/telemetry.spec.mjs` after changing the homepage or setup. Setup tests use a mock destination, so actual client installation and physical phone interaction stay unverified.

Run `npm run qa -- tests/qa/e2e-images.spec.mjs` after changing Cutout or Upscale, or their reports. Each tool runs on the website and in a simulated ChatGPT card with synthetic pictures. The spec presses every control in its catalog, checks the saved file, and replays the reports through the Worker in memory. It covers basic, detailed and off on both surfaces, Global Privacy Control and Do Not Track, and one blocked model download per tool. With `E2E_PROD=1` the website and card flows run against production as `X-ToolDrawer-Probe: audit`, and `E2E_OUT=<file>` lists the event IDs to look up in PostHog.

For an offline comparison of the preview and the saved pixels, export [`RUNTIME_CACHE`](#replay-cached-runtimes-in-local-chrome) and run `QA_MODEL_CACHE=1 npm run qa -- image-preview.spec.mjs image-export-proof.spec.mjs` in a slot. These two tests read pinned files directly because the installed video runtime differs from the upscaler's. They serve only the exact version the page asks for and fail by name on any other. Without `RUNTIME_CACHE` they download each pinned file once into `dist/qa-runtimes`. Both check the website and a simulated panel.

## Image Generator

Run `npm run qa -- tests/qa/image-generator.spec.mjs` after changing the private generator's panel or its progress. It mounts the real panel with the site's styles in desktop Chrome and scripts the engine, so it needs no GPU or model files. It checks the action and Cancel through a download and a drawing, a cancelled download, editing consent, **View full size** and the saved PNG. It also checks that Clear cache on the ordinary site deletes a saved image model only after a yes, and never while another tab uses it. It doesn't cover inference or the preview server.

## Chat panel size

Run `npm run qa -- --grep 'auto-sized chat|vertical swipes'`.

- The chat test resizes a simulated host after a long paste. It counts resize messages to catch a panel that keeps changing its own height.
- The Text to Speech test plays real speech, pauses and swipes up from the waveform. Only a tap or sideways drag should change the playback position.

## Without a connection

Run `QA_MODEL_CACHE=1 npm run qa -- tests/qa/offline-restart.spec.mjs tests/qa/offline-second-file.spec.mjs` after changing the service worker, a worker's libraries or how a model is saved. The first closes a real browser and opens it again with no connection. It also checks an ordinary online visit with the worker on: the site's own files, the usage reports and a release that has no `/sw.js`. Every other browser test blocks the service worker, because `page.route()` does not see requests made through one. See [what works without a connection](model-delivery.md#without-a-connection).

## Replay cached runtimes in local Chrome

Use this for a development test that needs the real JavaScript and WebAssembly while offline. Start with an isolated Mac, a disposable Playwright profile and a trusted local command that honors `QA_CHROME_PATH`. Keep the run's network restrictions in place. The helper handles Chrome runtime requests only. It does not isolate the command, supply models or samples, or cover browsers launched separately. The stock `scripts/qa/local-only.mjs` guard blocks Chrome's profile socket. Use a browser-capable offline environment, and stop if one is unavailable.

Point `RUNTIME_CACHE` at an existing directory outside Git. Each of the 12 entries in [runtime-pins.json](../scripts/qa/runtime-pins.json) needs one file. Its name is the lowercase hex SHA-256 of the UTF-8 string `https://cdn.jsdelivr.net` followed by the exact path. Its contents must match the listed length and SHA-256. There is no download step or network fallback. When updating a runtime, review its exact paths against [offline-code.js](../src/tools/offline-code.js) and verify the new bytes independently before changing the pins.

For example, with cached weights and two free loopback ports, run a single selected flow in a slot.

```sh
QA_PORT=59460 QA_MODEL_CACHE=1 QA_OFFLINE_WEIGHTS=1 \
TOOLDRAWER_DIAGNOSTICS=audit TOOLDRAWER_QA_RUN="$(uuidgen)" QA_RUN="$(node scripts/loop/qa-run.mjs)" \
npm run loop:slot -- run --owner "local runtime replay" -- \
  node scripts/qa/runtime-replay.mjs --cache "$RUNTIME_CACHE" --port 59461 -- \
  npm run qa -- botanical-example.spec.mjs --grep "macaw.webp saves a 4x PNG"
```

The helper checks every file before starting the command. Both `cdn.jsdelivr.net` and `fastly.jsdelivr.net` use the same checked bytes on loopback. On the first CPU retry in a chat card, the Kokoro and Transformers 4.3.2 imports with `?session=1` use the same checked files. Other query strings are refused. Chrome gets a temporary launcher and trusts only the additional key generated for this run by Node and OpenSSL. Other nonlocal hostnames fail resolution. Neither a system certificate nor a browser preference is installed.

Match the printed `qa_run` to the Playwright report. Check the counts for each host and inspect the saved output. A denied request, zero runtime GETs or a failed command fails the replay. The counts alone cannot prove inference or a successful export. Keep release and real delivery tests on their usual path without replay.

<a id="photo-upscaler"></a>

## Image Upscaler

Run `npm run qa -- --grep '@upscale|@embedded'` for real local models and the simulated host. Add `QA_DESIGN=1` to capture sample editors at phone and desktop widths. The 320 px file tests check both tile boundaries, transparency and the actual exported pixels. The host tests verify that neither a download nor an updated chat context is sent before the user chooses it.

On a computer with hardware WebGPU, run `npm run qa -- upscale-gpu.spec.mjs --grep 'GPU restart after'` in a slot. It restarts the isolated test browser's GPU process after the preview appears. It checks both sides of the comparison and reopens the full-size and resized downloads. A blank PNG can still have the right dimensions.

## Repeat inference tests with fewer downloads

Run `npm run models -- --cache` once to verify the public weights and keep them under `dist/qa-models`. Then use `QA_MODEL_CACHE=1 npm run qa -- --grep @voice`. Chrome still loads the real model, synthesizes speech and decodes the WAV. Playwright serves matching model files from disk. The scripts-only Grok playback test always fetches weights from the public model host because that sandbox blocks local redirects. Missing files, runtime scripts and samples still need a connection. The cache contains public weights only.

Remove Fillers & Pauses’ 580 MB comes from Hugging Face and PyPI, not our mirror. `npm run models -- --cache` keeps those files too. To fetch only them, run `node scripts/qa/video-models.mjs`. Add `--from <folder>` to copy files you already have. Each one is checked against its pin, and files already cached are not fetched again. Then `QA_MODEL_CACHE=1 npm run qa -- --grep @edit-video` runs the real models from disk. The simulated directory host enforces a content policy, so [its spec](../tests/qa/directory-acceptance.spec.mjs) also allows the local model server while the flag is set. Run it once without the flag to check the declared domains against the real download redirects.

Leave the flag unset to test actual model delivery.

Run `QA_MODEL_CACHE=1 npm run qa -- embedded.spec.mjs --grep "cached Kokoro converts"` to test the FP32 to Q8 conversion. The test seeds the pinned FP32 model in a disposable Chrome profile, plays and exports speech from three simulated cards, then checks the Q8 digest and compares the WAV files. It exercises a successful patch, direct Q8 reuse and fallback after a corrupt patch. The mock hosts share one storage partition. Separate applications may have isolated storage.

The patch at `public/voice/32c7d09e86ad.br` is specific to the pinned Kokoro pair. Its decoded SHA-256 starts with the filename. It contains a little-endian uint32 JSON length, a JSON array of base size, target size and ordered tensor operations, then the remaining bytes from the Q8 graph. The Worker serves the already compressed file with Brotli encoding. The loader verifies the decoded recipe before using any offsets and checks the complete rebuilt model against the Q8 hash before returning it. A different target hash disables conversion. Never fetch the larger model to enable this shortcut.

To check persistent model reuse, start `npm run dev` and run `node tests/model-cache-bench.mjs http://127.0.0.1:8787 --opaque` against that build. This uses a disposable Chrome profile and real network requests. It runs CPU Voice on the web, loads the JavaScript voice runtime in a same-origin frame, then repeats in a new frame and a new Chrome process. The first frame may request the pronunciation dictionary. Later frames must produce speech without fetching any model or dictionary. The optional `--opaque` step opens two scripts-only frames without Web Crypto and reports fetch requests. A request can hit the browser HTTP cache. These may each download another full model. This simulates browser restrictions and cannot establish what a specific signed-in app retains.

### Comparing the Grok Bot voice downloads

For a native trial, use two dedicated QA connectors. Use `/mcp?td_probe=audit` for the whole model and `/mcp?td_probe=audit&td_parts=1` for the 23 gzip pieces. Only an opaque workerless Kokoro card with the second ticket can select the pieces. Each uses the existing 4 MiB digest in the manifest and native fetch integrity. The last piece is shorter. A failed part falls back to the whole verified download. Cancellation stops the remaining requests.

For each connector open two fresh cards in the same app with the same synthetic sentence and voice. Check playback and compare time to first audio. In PostHog confirm `release=local` and the expected `audit_release` on both `$mcp_tool_call` and `td_playback`. Check `td_model_load` at `fetch_done` for `transfer=parts` on the trial. A cache miss here only rules out the app cache. HTTP cache reuse needs network evidence. Neither `storage_blocked` nor the decoded model size establishes downloaded bytes.

Run `node tests/isolated-voice-cache.mjs` after the UI build and model cache setup to count asset bytes served over loopback in Chrome and Playwright WebKit. The test fetches the pinned dictionary once unless `QA_LEXICON` points to its local JS file. Set `QA_RETRY_WAV` to a path under `dist/` to keep the retry audio. The test interrupts the workerless speech engine during synthesis, blocks all model and dictionary fetches, retries with new text, and checks the PCM against a fresh card. It checks that clearing the engine drops the in-memory copy. Verified assets can survive cancellation for 60 seconds in the same card. The two isolated runs compare whole and split delivery at the server and require identical PCM. Report repeat traffic separately for each browser. Cache eviction varies.

HTTP cache reuse in an isolated frame varies by browser and eviction. Only the same-origin control requires zero asset bytes on the next card. These results cover simulated frames on desktop, and need separate verification in each signed-in host.

ToolDrawer stores public model files in the current browser storage partition. Verified Kokoro files share the web loader's keys. The pronunciation dictionary and the other compact models use the compact model cache. Clear cache removes those entries, along with text recognition data that earlier versions stored. Host storage policies, eviction and private browsing can cause fresh downloads. An installed model still needs its runtime scripts. Run `npm run qa -- tests/qa/stress/cache.spec.mjs tests/qa/stress/storage.spec.mjs` to check clearing and denied storage.


## Check an interruption or a mobile complaint

Run `npm run qa -- tests/qa/field/` for the expanded cases. These tests use the same local server and reports as the other browser tests. For one report, leave out the folder and use its pattern: `npm run qa -- --grep "<pattern>"`. Some of those tests are in other folders.

| Report | Pattern | What to inspect |
| --- | --- | --- |
| Wrong sound after switching text | `"switch samples\|CPU exports"` | The latest script wins. The downloaded WAV matches the playing blob byte for byte, including a return to the first take. |
| Model stuck loading | `"stalled Kokoro\|worker is blocked"` | Delay a real import, replace the script or block the inference worker. Verify the replacement plays and the fallback produces a non-silent WAV. |
| Trouble saving or sharing | `"@host-output\|downloadFile\|late handshake"` | Check consent, refused downloads, failed sends and recovery with the edit preserved. |
| Cropped or unreachable controls | `"Pixel 7\|inset\|@tablet\|@desktop"` | Test safe edges, rotation, keyboard height, large type, focus and hit targets. |
| Lost file or recording | `"@retry\|@mic\|dropping story"` | Retry interrupted intake, verify the transcript, and release late microphone grants. |
| Setup or data handling | `"@connect\b\|@privacy\|@widget"` | Check the provider destination, denied clipboard access, late host input and synthetic markers in requests and browser storage. |

The phone and tablet profiles in this suite run in Chrome. For a Safari check on an iPhone or simulator, open Text to Speech, select Draft check, press Play, switch to Pitch while generation is in progress and press Play again. Expect only Pitch to finish. Pause and resume, switch back, and check that the toolbar leaves the controls and footer reachable. Track [signed-in Claude, ChatGPT and Grok Bot checks](host-acceptance.md#signed-in-checks) separately.

## Run the swarm regressions

Run `npm run qa -- tests/qa/swarm/` for just these cases. They use synthetic text and built-in samples. To isolate one case, append a filter such as `--grep "Shorten pauses"`.

- **Search** opens the tool switcher, checks that every search keeps every tool listed, and counts how often the expected tool comes first for the 100 requests in `tests/fixtures/search-phrases.json` that name a current tool. Run `npm run qa -- swarm/suggestions`. This is a regression set used during tuning. It measures order, not task completion.
- **Text to Speech** tries two samples at 320 px, then checks that Undo sample restores the original draft and voice without requesting a model.
- **Clean Audio** inserts three seconds of silence between two copies of the story sample and checks that Shorten pauses cuts more than a second from the saved WAV.
- **Cutout** fully reveals the original photo, then compares the white and dark PNGs pixel by pixel with the transparent cutout on each background.

## Website search and demo links

```sh
npm run qa -- site-search-parity.spec.mjs directory-handoff.spec.mjs
npm run qa -- demo-links.spec.mjs demo-labels.spec.mjs botanical-example.spec.mjs podcast-example.spec.mjs
```

- **Search** checks that the in-tool switcher puts the right tool first for a fixed set of synthetic phrases. The directory tests carry the typed filter to `/tools` through session storage and fail if the phrase appears in any URL or request.
- **Demo links** open each demo at `/<tool>#example`. The tool must show its sample and wait for a click before fetching the sample or starting speech. The example specs then run the daisy, butterfly, noisy recording and podcast samples through real models and check the saved files.

`QA_MODEL_CACHE=1` only serves weights already stored by `npm run models -- --cache`. Libraries, samples and upstream model hosts still go over the network, except Remove Fillers & Pauses’ pinned files. The chat views here are simulated, so they say nothing about a real Claude or ChatGPT client or a physical phone. Check those separately with the [device checklist](device-qa.md).

## Stress tests and connector checks

Run `npm run qa -- tests/qa/stress/` for cancellation, blocked storage, microphone loss, browser history, private links and export integrity. Use `--grep "15 rapid taps"` to reproduce repeated Play and sample changes. This case checks the number of inference workers, which script generated audio, and which audio actually played. Use `--grep "cache access|reading caches|CacheStorage"` to try restricted environments.

`npm run check` exercises a local Worker with raw protocol checks and an MCP SDK client. Run `node tests/mcp-client.mjs https://example.invalid` with the origin of an approved preview to verify discovery, UI integrity and every direct and routed launch of each tool. It sends synthetic arguments. It never renders the UI or signs in to a chat provider. Use the [device checklist](device-qa.md) to verify real clients separately.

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

Choose Heart, Bella, Nova, Sky, Michael, Adam, Emma or George. Speeds are 0.8, 1, 1.25 and 1.5. This local test types into the editor, renders and validates a WAV, plays it, pauses and resumes. Ordinarily Text to Speech tests request the smaller CPU model. To measure real cold and warm GPU or CPU runs, use the separate [benchmark](model-benchmarks.md#what-a-person-waits-for-on-the-website). First use needs network access for libraries, model weights and samples. A warm model cache alone does not prove offline startup.

## Audio tools end to end

`npm run qa -- e2e-audio.spec.mjs` runs Text to Speech, Speech to Text and Clean Audio on the website and in a simulated chat card. Each test checks the saved file, presses every control in that tool's catalog and passes each report batch through the real collector in memory. It checks basic reports by default, the first value, start and finish pairs, forced failures, the off switches, GPC and DNT, and that no typed text or filename leaves the page.

To repeat the flows as audit probes against production, run `E2E_PROD=1 E2E_AUDIT_LOG=<file outside the repo> npx playwright test --config=tests/qa/e2e-prod.config.mjs e2e-audio.spec.mjs`. Then look up the logged event IDs in PostHog by `uuid` with `properties.audit_release` set to the deployed commit, or select the whole run with `node scripts/loop/qa-run.mjs --query <qa_run>`. The collector limits each page and each address ([limits](telemetry-reference.md#validation-and-limits)), so parallel probes from one machine can see 429s that the page retries once. Keep runs small.

## Review the evidence

- Every invocation has one QA run id: `QA_RUN` if set, else a new one from [playwright.config.mjs](../tests/qa/playwright.config.mjs). Workers inherit it, `results.json` keeps it in `config.metadata.qa_run`, and production audit requests send it as `X-ToolDrawer-QA-Run`, so each event the run caused carries `qa_run` ([telemetry](telemetry.md#qa-traffic-one-run-id-per-test-run)). Local runs keep it only in the report. A malformed `QA_RUN` stops the run.
- `dist/qa/results.json` contains statuses, timings, failures and attachments. `npm run qa:report` opens the interactive local report for `dist/qa` only. A new run replaces the previous default report. Set `QA_PORT=8940` to run on a different loopback port and preserve a separate `dist/qa-8940` report. Open it with `npx playwright show-report dist/qa-8940/html`.
- Every run starts its own Worker on port 8937 unless `QA_PORT` is set, and never reuses a running server ([playwright.config.mjs](../tests/qa/playwright.config.mjs)). A second run on the same port, including `npm run qa:voice`, fails to start. Give each concurrent run its own free port, for example `QA_PORT=8941`. `npm run bench:models` defaults to 8978.
- On failure, inspect the screenshot and run `npx playwright show-trace <path-to-trace.zip>` using the exact path in the output. The timeline includes events, DOM snapshots and network requests. Successful runs attach output files and Text to Speech media events. Traces can contain test input, document pixels and model data. Keep them local.
- Record the Git SHA, route or MCP tool name, test name, input, host profile and first incorrect observable result. For playback, compare the source, elapsed time and audio signal. A button label alone cannot prove sound.
- For a new complaint, add a case to the closest spec. Reproduce the failure first and keep the case after fixing it. `fixture.mjs` supplies an isolated clipboard, real media events, file downloads, WAV signal checks, error monitoring and layout checks. Use `setInputFiles` with synthetic buffers as in `everyday.spec.mjs`. The embedded suite loads the actual MCP resource and drives it with JSON-RPC host messages.
- Recheck the affected suite and the full suite. Browser tests use fresh Chrome contexts, muted output, synthetic microphone input, and simulated host permissions. Unexpected page writes and uncaught exceptions fail the tests. The setup test intercepts the settings destination to avoid editing accounts. The host tests use real processing and a local host adapter. They do not install a connector in a real account or establish compatibility with a particular iOS or Android release. Use the [host checklist](connector-submission.md) for those claims.

## Inspect the interface

Run `QA_DESIGN=1 QA_MODEL_CACHE=1 npm run qa -- 'design/'` to exercise phone and desktop layouts, keyboard controls, reduced motion and missing assets. Open the local report with `npm run qa:report`. The screenshots under `@design` cover the homepage, drawer, setup, documentation and each tool. The `@results` cases run real models with built-in examples and capture the loaded editors at 320, 390 and 1280 pixels. Check the actual images for visual quality. Automated checks catch overflow and clipping but cannot judge composition. Keep test reports local.

For the per-host acceptance matrix, see [ToolDrawer inside Claude and ChatGPT](host-acceptance.md).

## Lab checks on a development worker

Run `npm run qa:lab` with the same prerequisites as the full browser suite. It runs every test tagged `@lab`: loading a model before a file is chosen (`early-load.spec.mjs`, by far the most), simulated chat layouts, first results and speech round trips on the CPU. Run `npm run qa:lab -- --list` to see the selection. These checks use synthetic input and simulated hosts. Signed-in clients and physical phones need separate verification.

For the additional hardware check, use `QA_WEBGPU=1 npm run qa:lab` on a machine with a graphical session. The speech round trips run in headed Chrome. Use a Mac or a Windows computer: Text to Speech stays on the CPU on Linux, so its GPU test fails there. Each run downloads about 32 MB for the accelerated voice model (326 MB once decoded). Set `QA_MODEL_CACHE=1` to reuse verified local weights. Missing assets may still download.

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

## Scheduled coverage

Run `QA_PORT=49731 QA_MODEL_CACHE=1 node scripts/qa/nightly.mjs --list` with a free port. Remove `--list` to run the local browser plan with cached models. The plan takes its tools from the live catalog and includes website results, simulated host results, privacy switches, recovery and connector controls. A successful simulated card does not verify a signed-in client or a phone.

Compare the planned JSON with the executed report using `fullMatrix` in [qa-matrix.mjs](../scripts/qa-matrix.mjs). Missing tests, missing successful web or card journeys and absent control capture stay blocked. The control inventory keeps shared and current tool labels plus any additional observed controls. Compare missing actions only across labels common to both plans.
