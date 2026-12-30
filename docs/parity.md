# Surface parity

A tool can run in five places: the website, the chat panel (the hosted MCP resource inside a chat app), the directory edition's panel, the `tooldrawer` CLI and the local stdio MCP server. Given the same input and model, each should give the same result. Image Upscaler must still reproduce the pixels it shipped with. `npm run parity` checks that by running every tool on every surface it has and comparing the saved results. If two surfaces drift apart, a `parity.<tool>` score goes red.

## Run it

It starts a local Worker and Chrome, so run it in a [heavy-job slot](agent-loop.md#heavy-job-slots) with your own `QA_PORT`:

```sh
npm run parity -- --port 9371                          # every case on every surface
npm run parity -- --port 9371 --tools cutout,voice     # some tools
npm run parity -- --port 9371 --surfaces cli,local-mcp # no browser
npm run parity -- --port 9371 --variants second        # only the second cases
npm run parity -- --port 9371 --variants stereo        # Clean Up Audio on the website and in chat
```

It exits 0 when every pair matches, 1 when a pair differs or a surface saved nothing, and 2 on bad arguments or when they leave no case with two surfaces to compare. The report is `dist/parity-<port>/report.json`. Inputs and saved results are deleted at the end unless you pass `--keep`; `--compare-only` then compares a kept run again without running the surfaces, for example after changing a tolerance. `--no-scores` compares without writing records.

The CLI and local MCP use the package's model cache with `--offline`, so a missing model fails instead of downloading. Fill it with `npx tooldrawer cache prepare <tool>`, or `npm run models -- --cache` for `dist/qa-models`, which the package and the browser both read (`QA_MODEL_CACHE=1` is set when that folder exists). Remove Fillers & Pauses and Reframe Video also need Google Chrome. Their models are about 580 MB and 23 MB.

## Which tools, on which surfaces

`scripts/parity/inventory.mjs` builds the tool × surface matrix from the code that defines each surface. Nothing in it is typed by hand:

| Surface | Comes from |
| --- | --- |
| `web` | a live tool with a page in `TOOLS_CATALOG` (`src/worker/catalog.js`) |
| `panel` | a tool the hosted `/mcp` lists (`tools/list` from the real Worker), opened in the chat panel |
| `directory` | a tool the directory endpoint lists, opened in that edition's own focused build |
| `cli` | `LOCAL_TOOLS` in `packages/tooldrawer/src/catalog.mjs` |
| `local-mcp` | each `server.registerTool` in `packages/tooldrawer/src/mcp-server.mjs` |

The hosted editions are the Worker's own list (`mcp_editions` in `/api/status`), and each maps to a surface in `EDITION_SURFACES`. The test fails when the Worker serves an edition that is no surface, so a new hosted edition needs one before `npm run check` passes. Hosts that differ only in metadata share one surface.

Image Upscaler runs on web, panel, CLI and local MCP. It is not in the Claude directory edition. Every surface enlarges 4× with Real-ESRGAN general v3. The website and chat save a JPG for a JPG or HEIC with nothing see-through. Every other save is a PNG. Each must match its own [released reference](#checking-the-photo-tools). Remove Fillers & Pauses’ command and stdio tool run in a headless Chrome on the same computer. They cut chosen words by number, so the shared case that clicks a sentence in the transcript runs on the website and in a panel only. A package tool sits on the web tool whose `LOCAL_CLI_EXAMPLES` command runs it (`src/connectors.js`), so `voice` is `tooldrawer speak`.

Every tool on two or more surfaces needs a case in `PARITY_CASES` (`scripts/parity/cases.mjs`) that names each of them: in `surfaces` to compare it, or in `leftOut` with the reason it cannot give the same result. `tests/parity.test.mjs` fails when one is missing, so a tool that gains a surface needs a case before `npm run check` passes.

Each surface gets the same input. On the website it is chosen or typed, and the voice is picked from the list. In the panels the text and voice go with the `read_aloud` call and files are chosen in the panel. The CLI runs as a subprocess. The local MCP server gets a real `tools/call` over stdio. The runner builds the inputs at run time (`scripts/parity/inputs.mjs`) except for one fixed synthetic PNG and pinned saved audio inputs kept outside Git.

For Remove Background Music, use the saved `remove-music-44k.wav` from the five-second parity probe. [The input loader](../scripts/parity/inputs.mjs) checks its length, SHA-256 and stereo 44.1 kHz PCM format before copying it unchanged. It searches `TOOLDRAWER_PARITY_MEDIA_DIR` first, then `TOOLDRAWER_BENCH_MEDIA_DIR`. A missing or changed recording stops the run.

```sh
export TOOLDRAWER_PARITY_MEDIA_DIR="$HOME/tooldrawer-media/parity"
QA_PORT=9371 npm run loop:slot -- run --owner parity-audio -- npm run parity -- --port 9371 --tools remove-music --no-scores
```

There are two sets of cases:

- **First cases**, one short input per tool at the model's own sample rate: a sentence in the default voice, two clips and two pictures from the model benchmark's seeded builders (`scripts/bench/fixtures.mjs`), plus an MP4 with a visible clock, two fillers and a long pause. Remove Fillers & Pauses cleans it up: **Clean up video** on a page, `tooldrawer edit-video` and `edit_video` with their defaults. Both fillers and part of the pause go, and all four spoken parts stay. Reframe Video gets a wide picture of one person at a microphone, left of the middle. Each saved file has to be 720 × 1280, as long as the original, and an undistorted cut of it around that person.
- **Second cases**, for the three audio tools and Remove Fillers & Pauses. The audio tools get a script of six sentences in another voice, and a 44.1 kHz MP3 of over a minute with background noise, in stereo for Speech to Text and in mono for Clean Up Audio, where the website keeps stereo and the package does not. Every surface has to decode, resample and split it, which the short WAV files never ask for. ffmpeg makes the MP3 from the website's own voice samples, so a full run needs ffmpeg. Remove Fillers & Pauses gets the same MP4 on the website and in both panels, where the opening sentence is selected and deleted, then **Remove fillers** and **Shorten pauses** are pressed. The package has no such action, so the case leaves it out. Scores sit beside the first case's under `second.<a>:<b>.<field>`.

- **Stereo cleanup** compares only the website and chat panel. Each gets the same three seconds of noisy speech on the left, half a second of silence and then the same passage on the right. Both saved WAVs must keep two channels at 48 kHz for 6.5 seconds. Each passage must have at least 20 dB of channel separation in the right direction and the two exports must agree sample for sample. Scores use `stereo.web:panel.` so both mono comparisons stay separate.

## Surface contracts

`npm run parity` compares saved results. `tests/surface-parity.test.mjs` compares the contracts agents and people read: tool names, titles, option limits, format lists and duration/size copy. A future PR that changes one surface's schema or advertised formats without the others fails that test.

The same input should produce the same result where the runtime and model are the same. These differences are intentional and must stay documented rather than "fixed" into equality:

| Topic | Website and hosted panels | CLI and local MCP |
| --- | --- | --- |
| Text to Speech length | No 30,000 character cap on `read_aloud` | `speak` refuses more than 30,000 characters |
| Text to Speech speed | The saved WAV uses the selected speed | Baked into the saved WAV |
| Speech to Text | 500 MB file, 60 minute microphone take, TXT | 12 hours, ffmpeg formats, `text` / `json` / `srt` / `vtt` (`txt` is an alias for `text`) |
| Clean Up Audio | Up to 2 hours. Distinct stereo channels stay separate. Files over 200 MiB use streaming | Up to 12 hours via ffmpeg. Saves mono |
| Remove Background Music | 15 min on a computer, 5 min on a phone, WAV export | Multi-hour, ffmpeg formats, video remux including M4V. Default video dest keeps WebM/MKV and remuxes MOV/M4V to MP4 |
| Find Video Moments formats | MP4, MOV or WebM in the page (HTML video) | MP4, M4V, MOV, MKV or WebM via ffmpeg |
| Find Video Moments duration | 30 minutes in the page | No extra duration cap beyond ffmpeg |
| Find Video Moments pad | Page buttons 2 / 5 / 10 seconds | `--pad` 0–60 seconds |
| Find Video Moments stills | PNG frames on the page | JPEG thumbnails via `--thumbnails` |
| Identify Speakers | 500 MB, WAV-first in the page; TXT export | 12 hours, ffmpeg formats; canonical `txt` (`text` is an alias) |
| Add Captions defaults | Solo / Sky in the panel | `highlight` / `gold` in the catalog |
| Image Upscaler Detail | 100 on the website and in chat | 50 in the CLI/MCP catalog |
| Remove Fillers FFmpeg fallback | 30 minutes in Chrome | FFmpeg path: 5 minutes and 4,096 px per side |

Limits that *are* shared live in `src/tools/limits.js` (website and panels) and `packages/tooldrawer/src/core/composition.mjs` (file types the package can open, plus the package numbers for duration, speech length, speaker count and upscale copy). Hosted `/mcp` descriptions interpolate the website numbers so they cannot drift from the page. Package catalog and MCP `inputPath` descriptions are built from `recordingFormats()` / `formatList()` so they cannot omit a type `compositionFor` accepts. `defaultRemoveMusicOutputExt` is the one default destination for batch, CLI and local MCP. Schema bounds for `chunkSec`, `fps` and `minTurnSec` are enforced in the tool functions, not only by Zod.

## What is compared

Every pair of a case's surfaces is compared. `hash_equal` says whether the saved bytes are identical. The fields compared depend on the result:

| Result | Fields |
| --- | --- |
| WAV | `rate_equal`, `duration_diff_ms`, `pcm_mae` (mean absolute sample difference over full scale); for speech, `heard_wer` (word error rate between what the package's Speech to Text hears in each file) |
| Video | `tracks_equal`, `duration_diff_ms`, `frames_diff`, `pixel_mae` across decoded frames, `pcm_mae` and `heard_wer`. Reframe Video and Add Captions also check `encoder_input_equal`. Add Captions checks `default_export_ok` on each surface. |
| PNG and other images | `size_equal`, `pixel_mae` (mean absolute RGBA difference over 255), `alpha_iou` and `alpha_mae` when a result has transparency |
| Text | `text_equal`, `wer`, `cer` over the words. The website's TXT starts each part of a recording over 25 seconds with its time (`[00:24]`) in a new paragraph. The CLI and local MCP return the words alone, so times and line breaks are left out of the comparison |

Surfaces that agree can still agree on a wrong video, so each saved video is also checked on its own (`editedProblems` in `scripts/parity/media.mjs`). The clock in each frame and the sound say which moments of the original are left. The check fails when a filler or a deleted sentence is still there, a sentence that should stay is missing, the pause is too long or gone entirely, or the sound is more than 60 ms off the picture. For the CLI and local MCP, the reported paths, lengths, cut counts, bytes and SHA-256 must match the saved file. A video that fails is kept for the comparison, but the run exits 1 and its totals go under `parity.partial`.

`match` is 1 when every field is within its limit. Pairs using the same runtime and model must agree exactly. Pairs that cross from the browser to Node get the case's measured tolerance in `TOLERANCES` (`scripts/parity/compare.mjs`). The video tools have no tolerance: the package runs the page's own code in Chrome, so all ten pairs must agree exactly in tracks, length, frames, picture, sound and words. Only the bytes may differ.

### Checking the photo tools

The website saves twice. The first run uses the normal defaults, including WebGPU when available. The second uses the CPU for a repeatable comparison with the other surfaces. The browser checks the actual backend on both finished jobs. The report records the default backend, dimensions and error under `photos.webDefault`. A CPU-only run requires exact agreement and provides no evidence about the GPU.

For Background Remover the CPU comparisons keep their original limits. The GPU comparison uses the same pixel and mask limits as the browser-to-package check below. Image Upscaler uses its GPU suite's limits of identical alpha, a maximum color difference of 2 levels out of 255 and a mean below 0.01. A missing default save fails either tool.

For Image Upscaler, `scripts/parity/upscale-text.png` is the 240 × 180 synthetic text input from the seeded benchmark. Keeping that input fixed removes differences in fonts across computers. The content of `scripts/parity/upscale-reference.json` comes from the following saved PNGs, decoded to RGBA with `readImage` and measured with `fingerprint` in `photos.mjs`.

| Surface | Finished backend | Expected picture | Source |
| --- | --- | --- | --- |
| Website | CPU, forced | 960 × 720 | Chrome save with the edge correction in `keepColor` |
| Hosted chat panel | CPU | 960 × 720 | Chrome save matching the website pixels |
| CLI and local MCP | WebGPU | 960 × 720 | Package save at Detail 100 on an Apple M5 Max |
| CLI and local MCP | CPU | 960 × 720 | The same, with the faster routes refused. 105 of 691,200 pixels differ from WebGPU, by 1 level |
| CLI and local MCP | Core ML | **Unverified** | Nobody has measured it, so a save that finishes there fails |

The GPU and the CPU round a few pixels differently, so the package has an exact reference for each. `runPackage` watches the package's model sessions ([backend.mjs](../scripts/parity/backend.mjs)) and records the route that finished, after any fallback, in `<surface>.backend.json`. The save must match that route's hash. Matching another route's hash fails, and so does a save with no recorded backend. The [saved-output audit](output-audit.md) requires both records and checks them again. The command and local MCP must still agree on every pixel, so a run where one finishes on the GPU and the other on the CPU fails that pair, even when each matches its own reference. The tool's own result and telemetry do not change. The CPU hash comes from an Apple silicon Mac. A different processor may round differently and would fail until it is measured. A null in `upscale-reference.json` means unmeasured. Replace it only with a hash from a run that recorded that backend.

The package defaults to Detail 50. This case requests 100 so it compares the same blend on all four surfaces. Each save must match its own dimensions and decoded pixel hash exactly. Pairs that share a rasterizer still compare pixels. Pairs that mix the website with another surface record `basis: "shipped-models"`, `reference_size_equal`, `reference_pixels_equal` and the actual file hashes, because canvas, GPU and Detail defaults can still differ. No result is resized. Use `--keep` to inspect all the PNGs, including `web-default.png`. For a model change, compare the old and new pictures and review small text before updating a reference. A matching hash proves repeatability. Tiny letters can already change in a released model.

For Reframe Video and Add Captions each surface also records what it gives the encoder ([encoder.mjs](../scripts/parity/encoder.mjs)), including the settings, time, quality and SHA-256 of every full-size frame. `encoder_input_equal` is 1 only when all of it is identical, and a missing or incomplete record fails. This catches a crop that is 0.03 pixels off, which `pixel_mae` on scaled-down frames can hide.

Before saving, Reframe Video encodes random dots twice to see whether H.264 follows a chosen quality. Those dots are never the same, so only their hash is left out. The number of tests, their settings and their quality still have to match. The command and the MCP tool each find the scenes themselves, without the saved analysis, so that pair proves something too.

Add Captions saves twice on each surface. In four runs on an Apple Silicon Mac, Chrome sometimes encoded identical pictures differently. Accelerated canvas also varied at the edge of a letter. The exact comparison uses software canvas and software H.264 in a separate browser. All 12 reference saves matched across all 335 frames.

The other save uses normal Chrome settings. Each surface must match its own reference on encoder settings, frame options and times, tracks, duration and decoded audio. FFmpeg checks every full-size decoded frame against its reference. Each must reach 40 dB PSNR (at most 1% RMS error on the full scale). The worst frame in 12 normal saves measured 43.69 dB. A missing or unreadable default export fails the run.

All five surfaces round the analysis the same way before they plan a crop (`src/tools/reframe-video/settle.js`). On a computer the website and the package may use the graphics card, while panels always use the processor. The clip here gives the same crop on both. A long real video may not ([same framing, almost](local-runtime-plan.md#how-reframe-video-picks-gpu-or-cpu-exists)).

## Score records

The run writes its records through the shared gate writer (`writeGateScores("parity", …)`, gate `parity` in `scripts/loop/gate-scores.mjs`):

| `check` | `tool` | Metrics | Threshold |
| --- | --- | --- | --- |
| `parity.<tool>` | the tool id | `<a>:<b>.match` (bool) for each surface pair; `<a>:<b>.<field>` for each field above; `surfaces_ran` (count); the same under `second.` for the second case | `match == 1`; each field's limit; `surfaces_ran >= surfaces` |
| `parity` | null | `pairs_matched`, `pairs_mismatched`, `pairs_failed` (count) | none mismatched or failed |

A surface that saved nothing makes each of its pairs `fail` with no value, never `skip`. Compare two commits with `npm run score -- compare <base> <head>`.

## Measured

On December 21, 2026, on an M5 Mac (macOS, Node 24, Chrome), `QA_PORT` 9377, in a heavy-job slot: three separate full runs. Every surface is deterministic: the runs gave the same value for every field, so each limit is the measured value rounded up in its second significant digit.

| Case | Same runtime | Browser vs Node (6 pairs) |
| --- | --- | --- |
| `transcribe`, both cases | exact | exact words |
| `voice` | exact bytes | same words (`heard_wer` 0); 125 ms longer in Node (limit 130) |
| `voice`, second case | exact bytes | same words (`heard_wer` 0); 800 ms longer in Node over 22.4 s (limit 800) |
| `clean-audio` | exact bytes | `pcm_mae` 1.82e-5 (limit 1.9e-5) |
| `clean-audio`, second case | exact bytes | `pcm_mae` 3.4347e-5 (limit 3.5e-5); one sample longer in Node (limit 0.021 ms) |
| `cutout` | exact bytes | `pixel_mae` 0.00298, `alpha_iou` 0.99823, `alpha_mae` 0.00130 (limits 0.0031, 0.998, 0.0014) |
| `upscale` | exact bytes | `pixel_mae` 0.00136 (limit 0.0014), without the website |

The second Clean Up Audio case uses `recording-mono.mp3` (SHA-256 `c808b0d74f76cd25f053631f827e39c87b08ab67dca8a1c5018df8c329b0077d`). Six browser-to-package comparisons on December 29 gave the same mean absolute error of 3.4347e-5. The limit applies only to this mono case across runtimes. Measure again if the encoded file changes. Comparisons within a runtime still require identical bytes.

The video tools are not in this table. Remove Fillers & Pauses’ cleanup case has not been measured on the CLI and local MCP yet, and Reframe Video's case has run only there, not on the pages. If a pair differs there, find out why before adding a limit.

Why four of the tools are not exact between the browser and Node:

- **Text to Speech.** The website's CPU voice runs Kokoro through the npm library kokoro-js in WebAssembly (not `src/tools/kokoro-js`, the engine for chats that block WebAssembly); the package runs the same Q8 model in onnxruntime-node, on a Mac with its [convolutions in float](model-compression.md#variant-keep-a-quantized-graph-kokoro-cpu-path). The tokens and style vector are the same, but the duration predictor rounds a few phonemes differently, so a take is about 4% longer and the samples after the first shifted word no longer line up. The words heard and the length are compared instead. Both split the script into the same sentences, so the pauses fall in the same places.
- **Clean Up Audio.** The same RNNoise build (same SHA-256) gets the same samples in Chrome and in Node and still returns slightly different output. Our code around it matches for mono. For stereo the website cleans each side and saves both, and the package averages them first.
- **Background Remover.** The website resizes the photo to the model's 1024 square, and the mask back, with canvas; the package uses sharp. Only edge pixels differ.
- **Image Upscaler.** Every surface uses Real-ESRGAN 4×. The smooth base under the detail comes from canvas in the browser and a bicubic sharp affine in Node. The website also has a GPU path.

## Subtitle timing

Moonshine returns words without times. The CLI and local MCP time each subtitle cue from the audio (`src/tools/subtitle-cues.js`), matching punctuation to pauses. A silence of a second or more also ends a cue, because the recognizer can leave out the full stop there. Subtitle files come from the CLI and local MCP only: the website saves TXT.

On December 21, 2026, on 15 synthesized recordings whose sentence times are known, some with added noise, the start of a cue was off by 7 ms at the median, 31 ms at the 90th percentile and 750 ms at worst (196 starts). Cues ran 1.3 to 6.1 seconds and at most 83 characters, with every word kept and no overlap. That is synthetic speech with clear pauses. Expect larger errors in fast or overlapping talk.

## Release gate

Parity is one of the release's required checks (`requiredChecks()` in `scripts/loop/release-scores.mjs`). The candidate needs all three totals from one clean, full run. `npm run score:candidate` runs parity when those totals are missing. Filtered runs and `--compare-only` store totals under `parity.partial` for diagnosis. The run totals (`pairs_matched`, `pairs_mismatched`, `pairs_failed`) are gated, so a pair that stops matching fails the release; the per-tool `parity.<tool>` records stay in history for `npm run score -- compare`.

`npm run score:seed` has a `parity` part that runs the commit's own `npm run parity -- --port <port>`. A commit from before parity has no `scripts/parity/run.mjs`: the seed leaves the part out without failing, and the gate then shows the candidate's parity keys as new, not missing. `tests/release-candidate.test.mjs` covers seeding. `tests/release-scores.test.mjs` verifies that a mismatch in the candidate's first parity run still fails.

## Failed comparisons

Before scratch cleanup, fresh runs save failed cases in `~/.local/share/tooldrawer-loop/parity-failures/`. Each numbered directory holds one case with its input, saved results, default exports, metadata and [offline replay instructions](output-audit.md#reopen-a-failed-comparison). If a surface run fails without an identified case, the runner attempts to preserve the selected cases. A comparison exception preserves the case being read and still throws.

Only known built-in fixtures are archived automatically. Use `--retain-external` only with permission to retain outside media and its derivatives. The pinned Remove Background Music fixture requires this opt-in. As before, `--keep` explicitly keeps **all** scratch media including outside inputs until the port is reused. `--compare-only` does not create archives.

Eight slots hold at most 96 MiB each, including the manifest. The runner logs missing or oversized files and warns when full. It never evicts earlier evidence. Ask the storage owner to move reviewed slots before another run. Successful runs clean up as usual.
