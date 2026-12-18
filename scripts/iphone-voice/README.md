# Private iPhone voice trial

This test lets an iPhone try Kokoro FP32 via WebGPU without changing the public site or the chat integrations. It uses the ToolDrawer engine and its existing worker, delivery, timeout and CPU fallback paths. No user text is accepted.

From the repo root run `node scripts/iphone-voice/serve.mjs`. In a second terminal run `tailscale serve --https=19445 http://127.0.0.1:19525` on the same Mac. Use the first command's randomized HTTPS link on the owner's phone. The loopback server checks the Tailscale user header and stops accepting connections after two hours. Stop the Serve proxy with Ctrl-C afterward.

Tap Run voice test in Safari over Wi-Fi. Keep the page open and compare both recordings. A cold run can fetch roughly 418 MB of models plus runtime files. Run again for cached measurements. If iOS reloads the tab, record the last stage, as the test cannot report a process kill.

Local results in `dist/iphone-voice/results.jsonl` contain a random run ID, time, iPhone user-agent flag, step and numeric values. The flag is self-reported. The test records no text or audio.

- cpu, gpu and unverified values are load ms, first synthesis ms, second synthesis ms, worker GPU queue submissions during synthesis, audio seconds, RMS amplitude and clipped samples. The audio measurements are for the second take.
- A GPU pass requires a WebGPU backend and observed queue submissions. Some operators may run on CPU. A fallback or an unobservable queue cannot earn a GPU pass.
- played and finished use 0 for the CPU control and 1 for the trial player. These events establish media progress only. Listen for pronunciation and distortion separately.
- failed values identify the player and stage (0 load, 1 or 2 synthesis, 3 audio validation). Unavailable means the adapter eligibility check failed.

This is a short listening test. It cannot establish sustained article performance, background playback or the capabilities of Grok Bot's embedded view.

## River article in a real host

Build the player with `npm run build:ui`, then run `node scripts/iphone-voice/article.mjs` for a local test. Only when a shared preview has been requested, add `--share` to start a temporary Tailscale Funnel on a free port 8443. Use the printed URL as a remote HTTPS connector without authentication. Anyone with that URL can run the fixed sample while it is live. The endpoint expires in two hours. Stop early with Ctrl-C. Remove the test connector from the client afterward.

Call `read_river_article` with no arguments. It returns a fixed fictional story. No client file or custom article is accepted. The matching browser comparison uses the same URL with the final `mcp` replaced by `listen`. It loads the same player in a browser host. Confirm that the last sentence is “The children plan to return next year.” Follow the [physical phone checklist](../../docs/device-qa.md) for voice chat, retrieval and lock screen tests.

The fixture records MCP methods and coarse test events under `dist/grok-article/`. The card and comparison use separate labels. The iPhone flag comes from the user agent and can also be true in emulation. For the opened event, the first number is a bit mask (1 for WebAssembly compilation, 2 for navigator.gpu). Other events record player seconds and the highest observed GPU queue submission count. The provider can block event delivery. Use the on-card label and listen to the output as well. A client calling the tool, rendering the card and running local inference are separate observations.

Use the default article test for live generation. Confirm that the recording URL returns 404. An optional comparison with a previously generated sample requires an explicit `--recording` and a local `dist/grok-article/river.m4a` made from the fixed story. Record this as playback of a file only. To refresh a running shared test, stop it and use `--share --resume` to keep the same address and original expiration.

The native event records the playback offset when the media element accepts the generated audio. A native-error indicates a rejected play request. Check the advancing clock and audible sound separately. A policy event reports the blocked directive by number (1 worker, 2 script, 3 connection, 4 media, 5 frame). Speech-reason codes are 1 canceled, 2 interrupted, 3 not allowed, 4 audio busy, 5 audio hardware, 6 synthesis failed, 7 voice unavailable and 0 unknown. No article text, error string or blocked URL is logged.

### Direct in-card trial

Use `--inline` to serve the fixed river story with the **Read here** button. This is a dedicated test card, separate from the general Text to Speech panel. Use it without `--recording`. Its bundled JavaScript runs Michael on the page, yields between graph nodes, and feeds local WAV data to a single audio element. Up to three sentences are held at once. The first tap downloads the verified weights and dictionary. Pause stops playback and further scheduling after any in-flight sentence.

The `inline-open`, `inline-start`, `inline-ready`, `inline-made`, `inline-playing` and `inline-ended` events distinguish opening the card, a user tap, model readiness, generation, playback and completion. Check all 90 sentence endings and listen for silent output or gaps. An `inline-denied` event means the player rejected play. An `inline-failed` event means generation failed. A completed card still needs an audible check on the phone. Keep the phone awake for the first run, then repeat separately with voice chat and screen lock.

Run `npm run qa -- tests/qa/inline-voice.spec.mjs` for a three-sentence Chromium regression with workers and nested frames disabled. The test verifies decoded playback progression and checks WAV contents for each line. It cannot establish host policy or speaker output.

### Regular player on Grok Bot for iPhone

Run `npm run build:ui`, then `node scripts/iphone-voice/article.mjs --integrated`. This mode serves the normal Text to Speech card and its matching integrity-checked script from the temporary test origin. It accepts only the fixed story. Use the sharing and expiration rules above. Request a new `read_river_article` card, select **Michael** and tap **Play**. A card with **Read here** is the earlier prototype. The integrated card has no saved recording.

First keep the app open through the final sentence. On a separate run, lock for 30 seconds after one minute. Record whether you heard speech while locked and whether the player continues from the same point on return. Repeat with Grok voice chat active. Hidden and visible events only establish visibility changes. The phone listener must confirm audibility.

For an automated run, build the UI and run `node scripts/iphone-voice/full-article.mjs` with Chrome or add `--webkit` for Playwright WebKit. It takes several minutes at normal speed. The simulation loads the built bundle, downloads the public model assets, and checks for stalls, playback restarts, an incomplete WAV, clipping and silence. It uses a synthetic host on this computer. It cannot verify background audio, phone memory limits or the actual Grok Bot sandbox.

After a rebuild, ask for a **new** card. A previously rendered card can reference a retired script. The fixture logs `engine stale` when that happens. For a current card look for `engine served`, then `engine-loaded` in the client. An `engine-error` without a request can indicate client policy blocking the script. A load error after `engine-loaded` calls for checking the model and dictionary next.

### Grok Bot card reporting trial

Use `node scripts/iphone-voice/article.mjs --integrated --diagnostics` after building the UI. Sharing still requires approval. Treat the random link as private. Ask for a new `read_river_article` result. Confirm **River test · Card diagnostics · on** above the article, tap Play and then pause and resume. The test opens this section automatically. Basic diagnostics start automatically unless a privacy signal is present. Request a fresh card if the 30-minute reporting ticket expires.

This mode replaces the usual trial observer. It sends the signed reports only to the local test server, using the production validator with vendor forwarding disabled. Check `dist/grok-article/events.jsonl` for a diagnostics status of 202 and accepted playback actions. A tools/call entry alone only proves a request. The test also places a backup ticket in the temporary HTML. The ticket-source label shows whether the result or resource supplied it. Production HTML remains content-addressed and does not include a per-request ticket. The test saves coarse origin and device categories, status, fixed action labels, rounded hardware bands, playback positions, speeds and timing measurements. It never logs ticket values or speech input. Local success cannot confirm PostHog ingestion.

### Progressive Q8 trial

After building, run `node scripts/iphone-voice/article.mjs --integrated --diagnostics --early`.
The temporary connector offers only `read_kite_early` with no inputs. It opens the
regular player with Michael and “The red kite flew home.” The signed audit ticket
selects the progressive transfer only on a workerless, opaque iPhone voice card.
The normal connector keeps its existing model. When sharing is explicitly approved,
add `--share` and use a free Funnel port 10000. The random URL expires after two
hours. Remove the connector and stop the server when finished.

The trial verifies the existing compact object in 512 KiB slices from a single
request. To regenerate the checksums, run `node scripts/iphone-voice/pin-early.mjs`
with the compact object in `dist/qa-models`, or pass its path. The generator checks
the full file against the manifest before writing any pins. While one slice is
being verified, the next can download. Verified tensors decode in order while
the graph runs. The complete decoded hash must pass before reuse or playback.

Use a fresh card for each measurement. Confirm the player advances and listen
for the singular “kite”. Check the local diagnostic log for `compact=used` on
the ready event, a roughly 35 MB fetch and `ttfv_ms` on first audio. Load and
inference now overlap, so their timings cannot be added. Record failures and
original-model fallbacks separately. Keep simulated and physical runs in separate
logs. The iPhone label comes from the user agent and is insufficient by itself.
