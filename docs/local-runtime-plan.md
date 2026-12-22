# Running models on this device

Every ToolDrawer model runs on the person's own device, in the browser or in the local CLI. Nothing here adds a server for inference. This page says how each path picks GPU or CPU, what it downloads, how it falls back, and how to add and test a new model.

Status labels: **Exists** means the code does it today (paths cited). **Plan** means it is a goal, not shipped behavior.

Related docs: [model delivery](model-delivery.md) (hosts, hashes, gzip, caches), [model compression](model-compression.md) (compact files), [new tool playbook](new-tool-playbook.md), [device QA](device-qa.md), [browser QA](browser-qa.md), [model scorecard](model-benchmarks.md).

## What runs where (Exists)

Only Kokoro speech and Image Upscaler can use the GPU through WebGPU. Every other model runs on the CPU through WebAssembly (WASM).

| Model / tool | Code | Runtime | Backend | Weights |
| --- | --- | --- | --- | --- |
| Kokoro voice, GPU | `src/tools/engine.js`, `engine-runtime.js` | kokoro-js 1.2.1 (bundles Transformers 3.5.1) | `webgpu`, `fp32` | `onnx/model.onnx`, 326 MB decoded |
| Kokoro voice, CPU | same | same | `wasm`, `q8` | `onnx/model_quantized.onnx`, 92 MB |
| Kokoro voice, no WASM (Grok Bot) | `src/tools/kokoro-js/`, `src/ui/grok-voice.js` | pure JavaScript graph, optional WebGL 2 matrix products | `javascript` | Q8 file only |
| Quick voices (Kitten) | `src/tools/kitten.js` | onnxruntime-web 1.22.0 | `wasm`, 1 thread | Kitten files, SHA-256 checked |
| Transcribe (Moonshine) | `engine.js`, `engine-runtime.js`, `transcribe.js` | Transformers 4.3.1 | `wasm`, `q8` | `moonshine-tiny-ONNX` |
| Transcribe, no WASM (Grok Bot) | `src/tools/moonshine-js/`, `src/ui/grok-voice.js` `localSpeech` | pure JavaScript graph (Kokoro kernels plus If, Slice steps, exact integer ops) | `javascript` | Q8 encoder, merged decoder, `tokenizer.json`; 26 MB transferred |
| Whisper, cutout | `src/tools/inference.js` | Transformers 4.3.1 | `wasm`, `q8` | `whisper-tiny.en`, `ormbg-ONNX` |
| Image Upscaler | `src/tools/compact-worker.js`, `upscale-tiles.js` | onnxruntime-web 1.23.2 | `webgpu` on desktops that pass the voice's GPU rules (`upscaleBackend` in `inference.js`), else `wasm`; threads only on a cross-origin isolated page | Real-ESRGAN general v3 through `installDelivery`: fp16 on WebGPU, fp32 on WASM; ESPCN as the fallback and as the quick model for images over 50,000 pixels on the CPU |
| Handwriting, translate subtitles, speaker turns | `src/tools/workflow-models.js` | Transformers 3.8.1 | `wasm`, `q8`, 1 thread | pinned revision |
| Takes, charts, attention, whiteboard, grab | `src/tools/visual-model.js`, `visual.js` | MediaPipe, LiteRT or onnxruntime-web 1.23.2 | `wasm`, no threads | pinned URL plus SHA-256 |
| OCR | `src/tools/local-vision.js` | tesseract.js 6.0.1 | `wasm` | `eng.traineddata.gz` |
| CLI speech | `packages/tooldrawer/src/tools/speak.mjs` | onnxruntime-node | CPU, 4 threads (up to 8 on a Mac) | Q8, from `models.tooldrawer.app`. On a Mac its convolutions run in float ([how](model-compression.md#variant-keep-a-quantized-graph-kokoro-cpu-path)) |

Libraries load from `cdn.jsdelivr.net`. `engine-runtime.js`, `inference.js` and `compact-worker.js` retry the library import once on `fastly.jsdelivr.net` and move the WASM paths with it. A network that blocks all of `jsdelivr.net` blocks both. The pinned files, hashes and sizes are in `src/tools/model-files.json`. For mirrors, gzip and cache keys, see [model delivery](model-delivery.md).

## How the voice picks GPU or CPU (Exists)

`voiceBackend()` in `src/tools/engine.js` decides, with the page rules in `cpuPolicyReason()` (`src/telemetry/capabilities.js`). It returns CPU when any of these is true:

- Data saver is on, or the connection reports 2g or 3g (`deferVoiceDownload`).
- `navigator.deviceMemory` is below 8.
- The user agent is Android, iPhone, iPad or iPod. Only the CPU-versus-GPU measurement page in `scripts/iphone-voice/` passes `allowIPhoneGPU`; Text to Speech never does. On a physical iPhone 14 Pro Max (December 2026) the 326 MB WebGPU session crashed the page after the download, before any error could be reported, and Safari reloaded it until it gave up. Reports showed 7 iPhone GPU starts and none ready. Turn it back on only with a physical-phone benchmark that reaches `ready`.
- iPadOS in desktop mode (`MacIntel` with touch points).
- Linux or ChromeOS (`Linux`, `X11` or `CrOS` in the platform or user agent). In December 2026, Chromium 153 on Mesa Vulkan drivers (Asahi Apple M1 Pro and RADV Radeon RX 580) produced the same unintelligible buzz from fp32 Kokoro, with a click at the start and a tone burst at the end. Transcription found no speech even after a 20 dB boost. The same model on SwiftShader WebGPU and on WASM matched the expected waveform. Turn the GPU back on for a Linux driver only after its WebGPU take transcribes correctly.
- `navigator.gpu` is missing, `requestAdapter()` takes over 1.5 s or returns null, or the adapter is a software fallback.

After that, `voice.js` can still choose the small CPU model:

- `onlySmallVoiceCached()` reuses Q8 weights already in Cache Storage instead of starting the 326 MB GPU download.
- `preferSmallVoice()` reads the saved choice (`tooldrawer:voice-model`) and the speed history (`tooldrawer:voice-speed-v1`). After a GPU failure it stays on CPU for 24 hours. It also picks CPU when CPU measured at least 15% faster.
- The person can pick **WebGPU** or **CPU** under Change voice → Advanced settings (`#v-model`, values `fast` and `small`). That control shows only when a GPU is available. Its labels give compact download sizes.

The GPU path uses `fp32`. Both fp16 variants produced NaNs and unintelligible audio on Apple Metal (comment in `engine-runtime.js`).

Transcription never asks for the GPU. `canAccelerate()` returns false for every kind except voice, because Q8 Moonshine measured faster on WASM.

## Fallbacks (Exists)

In order, from `src/tools/engine.js`:

1. **GPU fails.** The engine retries once in a fresh CPU runtime (`attempt 2`) and shows a "fallback" phase. It does not retry for quota errors, network errors or a stalled load (`retriesOnCpu`). A cancelled job never retries.
2. **The network drops a cold download.** The engine retries the same file once, on the same backend, in a fresh worker (`attempt 2`, `retriesDownload`). This applies to `fetch_failed`, `connection_reset` and `truncated` before the model is ready. It never applies while the browser is offline, after the model loaded (a voice file outage keeps the model), or in a page whose voice frame runs the engine, because the frame retries on its own. A `TypeError` at `model_fetch` counts as `fetch_failed` (`failureCode`): the Fetch spec rejects every network failure with one, and iPhone WebKit words it after the network error ("cancelled", "Could not connect to the server."). Wording that reads like a bug in our code ("is not a function", "undefined") stays `unknown` and gets no retry. On iPhone a second load in the same visit worked every time this failed in the field.
3. **Blob worker blocked.** `makeWorker()` builds a module worker from a Blob URL. If it fails to start in 5 s, or throws, `directRuntime()` runs the same code on the page. Page runs cannot be terminated, so the next job waits for the old one to unwind.
4. **WASM cannot compile.** `canCompile()` in `src/tools/capabilities.js` compiles an empty module. If that fails in a framed page, the panel is **restricted**. See the host table below.
5. **Nothing local works.** Voice shows the alternate panel: device speech (`src/tools/device-speech.js`, local `SpeechSynthesis` voices only, no WAV), Copy text and Open in browser. Other tools show "Open in your browser" (`studio.js` `canOpen`, `transcribe.js` `canTranscribeHere`).

Inside the pure-JavaScript Kokoro engine, `kokoro-js/accelerator.js` uses WebGL 2 for large integer matrix products. On a lost context, a shader failure or out of memory it switches to CPU kernels for good and records one `fallback` event. The math is the same either way.

A lost WebGPU device is watched for: while a GPU load runs, the runtime listens on the `lost` promise of each device the library asks for. A loss fails the load (`model_session`) or the job in progress (`model_infer`) at once with `webgpu_device_lost`, which then takes the CPU retry in step 1. Before, a job could wait out the stall timer.

## Hosts and devices that need special handling (Exists)

| Where | What happens | Code |
| --- | --- | --- |
| Website, unrestricted chat panel | Worker plus WebGPU or WASM, as above. iPhone uses WASM. | `voice.js`, `engine.js` |
| Framed panel that cannot compile WASM (restricted) | Voice loads a hidden frame from `https://tooldrawer.app/voice-engine.html`. The frame probes its own GPU and storage, but never lets an iPhone use the GPU. Other model tools refuse and link to the browser. | `voice-frame.js`, `src/ui/voice-engine.js` |
| Opaque-origin sandbox (`self.origin === "null"`) | The frame must echo a random fragment before it gets any input. No Web Crypto, so downloads use native fetch integrity and show a buffered phase. The stall timer is four times longer. | `voice-frame.js`, `engine.js` `progress()` |
| Grok Bot, desktop | No WASM and no nested frame. The pinned `kokoro-local-<hash>.js` script is fetched with SRI and run as a blob worker. | `src/ui/grok-voice.js` `localWorker` |
| Grok Bot, iPhone | No worker. The same script runs in the card through a `<script>` tag with SRI. `synthesizeInPage` yields between graph steps. Audio plays as `data:` URLs. | `grok-voice.js` `inCard`, `kokoro-js/worker.js` |
| Grok Bot, Transcribe | The sample, Choose audio and Record run Moonshine in the pinned `moonshine-local-<hash>.js` script: a blob worker on desktop, the card itself on iPhone, yielding about every 16 ms between graph nodes. Audio decodes with Web Audio. No helper workers. Its blob worker has no Web Crypto or Cache Storage, so downloads use native SRI with no byte counts ("Loading speech model…") and rely on the HTTP cache. On a physical iPhone (December 2026) the card refuses `getUserMedia` without a prompt (`mic_denied`). On a phone, Record then opens the system capture screen through `<input capture>`, which needs no microphone permission in the card: video on iOS (web pages get no audio-only capture there; only the sound track is transcribed) and the sound recorder on Android. Later taps go straight to it (`mic_capture`). Desktop keeps the fixed codes (`mic_unavailable`, `mic_denied`, `timeout`) and Choose audio. | `transcribe.js`, `grok-voice.js` `localSpeech`, `moonshine-js/worker.js` |
| ChatGPT | Media URLs restricted; see browser QA. iPhone `canplay` handoff to the full WAV is skipped there. | `voice.js` |

The restricted frame and the Grok scripts always load from production `tooldrawer.app`. A local change to `src/ui/voice-engine.js`, `src/tools/kokoro-js/` or `src/tools/moonshine-js/` reaches a real chat only after release. Browser QA reroutes `https://tooldrawer.app/voice-engine*`, `kokoro-local-*` and `moonshine-local-*` to the local build (`tests/qa/embedded.spec.mjs`).

The `kokoro-js` engine only implements the operations in the Kokoro Q8 graph. Any other operation throws `Unknown Kokoro operation` (`graph.js`). It cannot run the FP32 file, a different model or a changed export.

`moonshine-js` runs only the pinned Moonshine Tiny Q8 encoder and merged decoder. It reuses the Kokoro kernels where their ONNX semantics match and adds named inputs and outputs, If branches, Slice with steps, Erf, InstanceNormalization, Trilu, and MatMulInteger and DynamicQuantizeLinear with ONNX Runtime's integer arithmetic and rounding. Constants fold once at load. The 288 × 32768 output projection stays uint8 (a transposed view of the embedding) instead of 38 MB of floats. Decoding matches the WebAssembly path: greedy from token 1, at most 6 new tokens per whole second, stop at token 2, special tokens skipped. Any other operation throws `Unknown Moonshine operation`.

Parity and speed (December 2026, Apple silicon desktop): `node scripts/bench/moonshine-parity.mjs` gave transcripts identical to Transformers.js 4.3.2 on ONNX Runtime for six clips (the 11 s sample, synthetic speech of 4.6 to 21.7 s and 3 s of noise). For the 11 s sample, desktop Chrome took about 1.1 s in the encoder and 14 ms per token (27 tokens), 1.45 s in all; WebKit was about the same. Parsing and constant folding took 0.3 to 0.4 s once per load. The WebAssembly library takes about 0.55 s for the same clip in Node. A 21.7 s chunk took 4.5 s in Node. A single graph node can hold the iPhone card's main thread; the longest gap measured in simulated-iPhone Chrome was 0.3 s. Physical-iPhone timing and memory are not measured yet.

## Workers, threads, warm-up and memory (Exists)

- **Workers.** Each model job runs in a worker built from a serialized function. Functions passed to `makeWorker`, `installDelivery`, `compactWorker`, `visualWorker` and `workflowModels` must stay self-contained. They cannot use imports or outer variables.
- **Threads.** Tool pages send COOP and COEP (`src/worker/index.js`), so `crossOriginIsolated` is true on the website and WASM can use threads. There Kokoro and Moonshine ask for half the cores, up to 4. Background Remover does the same on computers, with at least 2, and stays at 2 on phones and tablets until more is tested on a physical one (`cutoutThreads` in `inference.js`). All others use 1. A chat panel is isolated only if its host is, and otherwise runs one thread. No code picks a SIMD or non-SIMD build. The engine drops the `.asyncify.` WASM build for CPU-only paths because it is half the size.
- **Parallel helpers.** `helperCount()` adds up to two extra workers for long Whisper or Moonshine jobs. Only on desktops: no mobile user agent, no touch, and `deviceMemory` not below 8.
- **Warm-up.** `engine.warm()` loads only weights already in Cache Storage. It skips phones, touch devices, data saver, low memory and hidden pages. `src/tools/warm.js` keeps one idle worker per open tool. `prepareModel()` loads only cached weights. Nothing downloads before the person acts.
- **Timeouts.** Worker start 5 s, frame start 12 s, cold load stall 60 s, inference 90 s (`engine.js`). Other models stall at 120 s (`inference.js`). Each network read stops after 12 s without bytes (`delivery.js`).
- **Memory.** Low `deviceMemory` turns off the GPU voice, warm-up and helpers. A compact decode that runs out of memory falls back to the original file (`stats.compact = "memory"`). `QuotaExceededError` gives a storage message and no CPU retry. The WebGL 2 path caps its texture and buffer pools at 96 MB each.

## Add a new model (Exists as a pattern)

Start with the [new tool playbook](new-tool-playbook.md). Then:

1. **Pick the CPU path first.** Use an existing worker: `compact-worker.js` for a single ONNX session, `workflow-models.js` for a Transformers pipeline, `visual-model.js` for MediaPipe or LiteRT. Add a pinned revision, never `main`.
2. **Pin and verify the files.** Add them to `src/tools/model-files.json` and route them through `installDelivery`, or check SHA-256 as `visual-model.js` and `kitten.js` do. See [model delivery](model-delivery.md).
3. **Keep the worker self-contained** and send only fixed status, stage and error fields back. Report with a `MODEL_IDS` label (`src/telemetry/vocab.js`).
4. **Add GPU only with evidence.** Copy the voice pattern: a `supportsFastVoice`-style check with the same mobile, memory and data limits. Use a backend-specific dtype, retry once on CPU (`retriesOnCpu`), and never use the GPU on phones without a device test. Measure both backends with `npm run bench:models`. CPU won for Moonshine, so GPU is not the default.
5. **Handle restricted panels.** If the model needs WASM, add the tool to the blocked list in `studio.js` `canOpen` or check `canCompile()` before asking for a file. A pure-JavaScript path like `kokoro-js` is a separate project. It must implement every operation in the graph.
6. **Respect warm-up rules.** Prepare from cache only. Never download on open.

## Test it

- Unit: `npm test`. Engine choice and fallbacks are covered in `tests/engine.test.mjs` (GPU retry, small model on Android, iPadOS, low memory and data saver, iPhone opt-in). Frame and relay: `tests/telemetry-voice-frame-relay.test.mjs`. Pure-JS Kokoro: `tests/kokoro-js.test.mjs`, `tests/perf-kokoro-*.test.mjs`. Delivery: `tests/delivery.test.mjs`.
- Browser: `npm run qa -- --grep "@voice|@embedded"`. Real GPU speech: `QA_WEBGPU=1 npm run qa:lab` on a machine with a display. It rejects software adapters. See [browser QA](browser-qa.md).
- Benchmark: `npm run bench:models -- --run voice` (Chrome; downloads models). See [model scorecard](model-benchmarks.md).
- Phones and real clients: [device QA](device-qa.md).
- Before handoff: `npm run check`, then listen to or inspect the real output.

## Local CLI workflow (Exists)

The first milestone is a person making a voiceover, revising it and keeping a WAV. The same person should be able to open a second local assistant and transcribe that WAV without downloading the same weights again. Use public model files in a shared local directory. Keep the user's drafts, takes and permissions separate. A second assistant needs the user to choose the output file.

From the repository root with Node 24 and the package dependencies installed, use a dedicated cache. The preparation commands can download public model files. Add `--offline` to preparation to require existing verified copies.

```sh
export TOOLDRAWER_CACHE_DIR="$PWD/dist/local-runtime-demo/models"
mkdir -p dist/local-runtime-demo
runToolDrawerLocalDemo() { node packages/tooldrawer/bin/tooldrawer.mjs "$@"; }
runToolDrawerLocalDemo cache prepare speak --voice af_heart
runToolDrawerLocalDemo cache prepare transcribe
runToolDrawerLocalDemo speak "The red kite sailed over the dunes." --voice af_heart --offline -o dist/local-runtime-demo/kite.wav
runToolDrawerLocalDemo transcribe dist/local-runtime-demo/kite.wav --offline --json
runToolDrawerLocalDemo cache status --json
```

Listen to the WAV and compare the returned words with the script. Then run `npm --prefix packages/tooldrawer test` to exercise the separate stdio server using an SDK client. To try two coding assistants, configure each with the [local checkout command](agent-cli.md#running-from-a-local-checkout) and the same absolute cache directory. Restart both and repeat the task with a different script. Require a fresh output, no download and a transcript that matches. A successful SDK test alone cannot establish compatibility with a signed-in app.

## Priorities and evidence (Plan)

1. **Remove repeat work.** The local CLI and stdio servers share verified files on disk. A running process can also reuse a loaded speech model. Test a cold cache, a new process with cached files, a new script in a warm process and a replay separately. Measure the time from submitting the request to first playable audio, plus time to the complete WAV. Never count replay as fresh generation.
2. **Prove startup on phones.** On one device per host, run a fixed short sentence, a new sentence in that card, a fresh card in the same chat, a different chat and a fresh card after restarting the host. Record the build, bytes actually transferred, verified cache hits, tap to playback, errors and audible output. Keep missing byte counts unknown. A desktop stdio process cannot provide a storage partition for a mobile chat. Where the host denies storage, benchmark smaller verified assets and in-card reuse separately. Preserve the user's chosen voice.
3. **Test the six workflows.** Use the [fleet planner](qa-fleet.md) before scheduling hardware. For each release, validate the result using the checks below. Keep real client results separate from simulated hosts. Start with synthetic inputs and retain only aggregate measurements.
4. **Make extension repeatable.** Start with one new first-party workflow using the public JavaScript API. Declare it in the catalog, map CLI and MCP arguments, and require the same validation, cancellation, privacy and output checks. Test a second independently authored workflow before freezing an external API. Review permissions and packaging before enabling third-party code.
5. **Close runtime gaps.** Give Upscale a second model host (see [model delivery](model-delivery.md)).

| Workflow | Evidence of a useful output |
| --- | --- |
| Speech | Listen to the saved WAV and compare spoken words with the script. |
| Transcription | Check names and numbers against the recording and subtitle times against the audio. |
| Audio cleanup | Compare pauses and speech levels, then listen for clipped endings. |
| Cutouts | Check edge transparency, fine details and shadows over two backgrounds. |
| Documents | Inspect redaction pixels, re-run OCR and check preserved totals. Require human review for missed names and addresses. |
| Spreadsheets | Inspect row alignment and totals after export. Keep image/PDF extraction distinct from parsing a quoted CSV. |

## Decision rules

Use five seconds for cold speech and one second for a different script on a warm model as targets. Report median and p95 with sample counts, failures, cancellations and stalls by host and device. Label small or heavily loaded samples exploratory. Keep page startup, model download and generation separate. The browser model benchmark times whole fixture generation. A playback event confirms the player started, while audible quality needs a listener.

Use existing content-free diagnostics to separate runs, results, playback, copy, attempted downloads and confirmed saves. Never interpret missing diagnostics as success or join identities across hosts. Measure repeat workflows within a card where possible. The local package remains free of analytics.

Only promote a compression experiment as lossless after reproducing the original file digest. For compact alternatives, separately test intelligibility, voice quality, memory use and time to first playback on target hardware. Count the decoder and any uncached dependencies in cold transfer costs. See [model compression](model-compression.md).
