# Running models on this device

Every ToolDrawer model runs on the person's own device, in the browser or in the local CLI. Nothing here adds a server for inference. This page says how each path picks GPU or CPU, what it downloads, how it falls back, and how to add and test a new model.

Status labels: **Exists** means the code does it today (paths cited). **Plan** means it is a goal, not shipped behavior.

Related docs: [model delivery](model-delivery.md) (hosts, hashes, gzip, caches), [model compression](model-compression.md) (compact files), [new tool playbook](new-tool-playbook.md), [device QA](device-qa.md), [browser QA](browser-qa.md), [model scorecard](model-benchmarks.md).

## What runs where (Exists)

Kokoro speech, Background Remover, Image Upscaler (on the website and, on Apple silicon Macs, the command line) and two of Reframe Video's five models can use the GPU through WebGPU. Every other model runs on the CPU through WebAssembly (WASM).

| Model / tool | Code | Runtime | Backend | Weights |
| --- | --- | --- | --- | --- |
| Kokoro voice, GPU | `src/tools/engine.js`, `engine-runtime.js` | kokoro-js 1.2.1 (bundles Transformers 3.5.1) | `webgpu`, `fp32` | `onnx/model.onnx`, 326 MB decoded |
| Kokoro voice, CPU | same | same | `wasm`, `q8` | `onnx/model_quantized.onnx`, 92 MB |
| Kokoro voice, no WASM (Grok Bot) | `src/tools/kokoro-js/`, `src/ui/grok-voice.js` | pure JavaScript graph, optional WebGL 2 matrix products | `javascript` | Q8 file only |
| Quick voices (Kitten) | `src/tools/kitten.js` | onnxruntime-web 1.22.0 | `wasm`, 1 thread | Kitten files, SHA-256 checked |
| Phonon voices, paused: only with `?phonon=1` | `src/tools/phonon.js` | phonon-tts 0.10.0 | `wasm` | `phonon-31m-en`, SHA-256 checked |
| Transcribe (Moonshine) | `engine.js`, `engine-runtime.js`, `transcribe.js` | Transformers 4.3.2 | `wasm`, `q8` | `moonshine-tiny-ONNX` |
| Transcribe, no WASM (Grok Bot) | `src/tools/moonshine-js/`, `src/ui/grok-voice.js` `localSpeech` | pure JavaScript graph (Kokoro kernels plus If, Slice steps, exact integer ops) | `javascript` | Q8 encoder, merged decoder, `tokenizer.json`; 21 MB transferred |
| Background Remover, GPU | `src/tools/cutout-gpu.js`, `cutout-float.js` | onnxruntime-web 1.31.0 (the dev build Transformers 4.3.2 uses) | `webgpu`, `fp16` or `fp32` | the CPU row's file, rewritten in memory |
| Background Remover, CPU | `src/tools/inference.js` | Transformers 4.3.2 | `wasm`, `q8`, up to 4 threads | `ormbg-ONNX`, 44 MB |
| Image Upscaler, GPU (website) | `src/tools/upscale-gpu.js` | the Background Remover GPU row's build (`ort-1-31-0-dev-20260914`) | `webgpu`, `fp32` | the CPU row's file |
| Image Upscaler, CPU | `src/tools/compact-worker.js` | onnxruntime-web 1.23.2 | `wasm`, up to 4 threads on computers, 1 on phones | `realesr-general-x4v3.onnx`, 4.9 MB ([hosts](model-delivery.md#summary)), same file on the website, in chat and in the CLI. SHA-256 checked on download and on every read from Cache Storage |
| Reframe Video, GPU: D-FINE Nano and the reader (`front`) of LR-ASD | `src/tools/reframe-video/accelerate.js`, `worker.js` | onnxruntime-web 1.31.1, JSPI build, served by ToolDrawer | `webgpu`, `fp32` | the CPU row's files |
| Reframe Video, CPU: the same two when there is no GPU, and always LeanScene, YuNet, Silero VAD and the scorer (`back`) of LR-ASD | `src/tools/reframe-video/worker.js` | onnxruntime-web 1.31.1, served by ToolDrawer | `wasm`, up to 4 threads on computers, 2 on phones and tablets | [five models, 23 MB](reframe-video.md#model-files), pinned in `src/tools/reframe-video/origins.json` |
| Clean Up Audio | `src/tools/sound.js`, `denoise-simd.js` | `@shiguredo/rnnoise-wasm` 2025.1.5 | `wasm` on the page, one function in SIMD | inside the package, pinned as `rnnoise` in `model-files.json` |
| Remove Fillers & Pauses, Add Captions | `src/tools/edit-video/worker.js` | onnxruntime-web 1.31.1 and Transformers.js, both served by us ([versions](edit-video.md#model-files)) | `wasm`, up to 4 threads on computers, 2 on phones | 580 MB and 547 MB ([files and pins](edit-video.md#model-files)) |
| CLI speech | `packages/tooldrawer/src/tools/speak.mjs` | onnxruntime-node | CPU, 4 threads (up to 8 on a Mac) | Q8, from `models.tooldrawer.app`. On a Mac its convolutions run in float ([how](model-compression.md#variant-keep-a-quantized-graph-kokoro-cpu-path)) |

Libraries load from `cdn.jsdelivr.net`, except the ones the two video tools use, which ToolDrawer serves itself. `engine-runtime.js`, `inference.js`, `cutout-gpu.js`, `upscale-gpu.js` and `compact-worker.js` retry the library import once on `fastly.jsdelivr.net` and move the WASM paths with it. A network that blocks all of `jsdelivr.net` blocks both. The pinned files, hashes and sizes are in `src/tools/model-files.json`. For mirrors, gzip and cache keys, see [model delivery](model-delivery.md).

## How the voice picks GPU or CPU (Exists)

`voiceBackend()` in `src/tools/engine.js` decides, with the page rules in `cpuPolicyReason()` (`src/telemetry/capabilities.js`). It returns CPU when any of these is true:

- Data saver is on, or the connection reports 2g or 3g (`slowConnection()` in `src/tools/device.js`).
- `navigator.deviceMemory` is below 8.
- The user agent is Android, iPhone, iPad or iPod. `allowIPhoneGPU` lifts this for a test on an iPhone. Text to Speech never passes it. On a physical iPhone 14 Pro Max (December 2026) the 326 MB WebGPU session crashed the page after the download, before any error could be reported, and Safari reloaded it until it gave up. None of the iPhone GPU loads in our reports had reached `ready`. Turn it back on only with a physical-phone benchmark that reaches `ready`.
- iPadOS in desktop mode (`MacIntel` with touch points).
- Linux or ChromeOS (`Linux`, `X11` or `CrOS` in the platform or user agent). In December 2026, Chromium 153 on Mesa Vulkan drivers (Asahi Apple M1 Pro and RADV Radeon RX 580) produced the same unintelligible buzz from fp32 Kokoro, with a click at the start and a tone burst at the end. Transcription found no speech even after a 20 dB boost. The same model on SwiftShader WebGPU and on WASM matched the expected waveform. Turn the GPU back on for a Linux driver only after its WebGPU take transcribes correctly.
- `navigator.gpu` is missing, `requestAdapter()` takes over 1.5 s or returns null, or the adapter is a software fallback.

After that, `voice.js` can still choose the small CPU model:

- `onlySmallVoiceCached()` reuses Q8 weights already in Cache Storage instead of starting the 326 MB GPU download.
- `preferSmallVoice()` reads the saved choice (`tooldrawer:voice-model`) and the speed history (`tooldrawer:voice-speed-v1`). After a GPU failure it stays on CPU for 24 hours. It also picks CPU when CPU measured at least 15% faster.
- The person can pick **WebGPU** or **CPU** under Change voice → Advanced settings (`#v-model`, values `fast` and `small`). That control shows only when a GPU is available. Its labels give compact download sizes.

The GPU path uses `fp32`. Both fp16 variants produced NaNs and unintelligible audio on Apple Metal (comment in `engine-runtime.js`).

Transcription never asks for the GPU. `canAccelerate()` returns false for every kind except voice, because Q8 Moonshine measured faster on WASM ([numbers](model-benchmarks.md#gpu-and-runtime-checks-that-changed-nothing)).

## How Background Remover picks GPU or CPU (Exists)

`cutoutRunner()` in `src/tools/cutout-gpu.js` decides once per page. The GPU is for computers on the website. It returns CPU when:

- The panel runs in a chat. Nobody has tried the GPU path in a chat frame yet.
- `cpuPolicyReason()` gives a reason. These are the voice rules above: data saver, a slow connection, low memory, phones, tablets, Linux and ChromeOS.
- `navigator.gpu` is missing, no adapter answers in 1.5 s, or the adapter is a software fallback.

**Same download.** The pinned file stores 8-bit weights for `ConvInteger`, which has no WebGPU kernel. `floatCutout()` (`cutout-float.js`) rewrites those bytes in the worker into ordinary float convolutions, so both paths share one file and one saved copy. The weights become 16-bit where the adapter has `shader-f16`, and 32-bit elsewhere. Only the runtime differs, and [the GPU build is larger](model-benchmarks.md#cutout-execution-options). A model the rewrite does not recognize throws, and the CPU takes over.

**Self-check.** Some drivers return wrong numbers without an error. Before any photo, the worker cuts out a drawn figure whose shape it knows. A mask that is off by 5% or more on average, or not a number, fails the load (`webgpu_validation`). The same run compiles the shaders.

**CPU fallback.** After a GPU failure the photo goes through the CPU pipeline, and the page stays on the CPU until the next visit. There are two exceptions:

- A failed weights download is an ordinary error with Retry, because the CPU needs the same file.
- If a worker that was already loaded fails, for example because the laptop slept, a new GPU session gets one try first.

**Restarts and errors.** The runtime can miss a GPU error and answer with zeros. Each run collects the errors it caused and stops waiting when the device is lost, and an all-clear or all-solid mask has to pass the self-check again. A restart also clears every canvas on the page without an error, so the cutout draws itself again from its PNG or the file. If the GPU restarts before the first PNG is ready, about 0.3 s after the picture shows, the page asks for the photo again. It never saves a blank file.

**Runtime size.** Where WebAssembly can wait for the GPU by itself (JSPI), `canPause()` picks the runtime's smaller build: 3.1 MB to download instead of 5.5 MB, with the same output.

The GPU mask is close to the CPU mask, not identical. Compare pictures, not hashes.

- **Holes get a second look on the CPU.** When the mask has a small hole inside the subject, the same worker loads IS-Net on one CPU thread and fills the holes it sees as subject. If that fails, the photo keeps the first mask and stays on the GPU. Its speed here is not measured yet. Phones and tablets skip this pass until a physical device has been tried.

**Untested.** The recorded runs are desktop Chrome on an Apple M5 Max. There is no recorded run on a physical phone, on Windows, in another browser, or of the 32-bit weights on a real GPU. Phones stay on the CPU. Windows and other browsers with a hardware adapter do get the GPU, with only the self-check and the CPU fallback behind them.

## How Image Upscaler picks GPU or CPU (Exists)

`upscaleRunner()` in `src/tools/upscale-gpu.js` follows the Background Remover's rules above, including the CPU fallback and its two exceptions. Chat panels stay on the CPU. The CLI and local MCP have their own faster routes on Apple silicon Macs (below).

- **Firefox stays on the CPU.** Firefox 162 on a Mac cannot compile one of the runtime's shaders for this model. Each visit would fetch the runtime and lose about 3 seconds before the CPU took over. Firefox on Windows is untested. The Background Remover's model does start there.
- **Same picture.** Both paths run the pinned 32-bit file. On 15 photos no color value differed by more than 1 of 255. 16-bit weights were up to 12 off and saved about 0.1 to 0.4 seconds a photo, so the GPU does not use them.
- **Tiles.** `tilePlan()` in `real-upscale.js` cuts a photo into tiles of one size, so the shaders compile once. A tile shares 34 px with its neighbor, which is as far as the network looks, so the joined picture equals one pass over the whole photo.
- **Black tiles.** The runtime can miss a GPU error and answer with zeros, or never answer once the device is lost. Each tile collects its own GPU errors, and any of them sends the whole photo to the CPU.
- **Self-check.** Before any photo, the worker enlarges a drawn pattern and compares 64 values with stored CPU answers. More than 1 level off on average fails the load (`webgpu_validation`). Work out the stored answers again if the model or the GPU tile size changes.

**Tested and untested.** On an Apple M5 Max: desktop Chrome, the Mac's own WebKit in a plain window (not Safari itself) and Playwright's WebKit. In WebKit a warm 1000 × 600 photo took 0.9 seconds on the GPU and 11 to 15 on the CPU. There is no recorded run on Windows or on a slow built-in GPU.

**Command line and local MCP.** `packages/tooldrawer/src/core/upscale-fast.mjs` runs the same pinned file through onnxruntime-node on Apple silicon Macs. It tries the GPU (`webgpu`) first, then Apple's Core ML on the CPU only (`coreml`), then the plain CPU path. A virtual Mac has no GPU of its own and starts with Core ML. Windows, Linux and Intel Macs use the plain CPU path. Before a photo each faster route enlarges a small drawn pattern, and 64 values are compared with stored CPU answers. After each tile the enlarged picture must still look like the original. A wrong answer or an error sends the whole photo to the next route. There is also a 20-second limit, but it only catches a route that returns control and never answers. onnxruntime-node runs the model on Node's main thread, so a call stuck inside it also stops the timer and the command waits. Nobody has seen that happen. Catching it would need a separate process that can be stopped. Work out the stored answers again with `checkLevels()` if the model changes. Core ML uses the regular small tiles, which it handles faster than one 512 px pass. Tested by hand on an Apple M5 Max only, where the GPU is several times faster than the CPU but Core ML is slower than the plain CPU path. With that chip's newest matrix instructions turned off, Core ML was the faster of the two. The packaged-install check on GitHub's Mac compares each route it has with the plain CPU path and prints the times.

## How Reframe Video picks GPU or CPU (Exists)

`allowWebGpu()` in `src/tools/reframe-video/analyze.js` decides on the page. `findCard()` in `accelerate.js` then looks for a hardware adapter in the worker. The GPU is for Chrome, or a browser built on it, on a Mac or Windows computer. The CPU does all the work when any of these is true:

- The device is a phone or tablet. An iPad that calls itself a Mac counts, and so does a Windows tablet whose main pointer is a finger.
- The browser is Safari or Firefox, or the system is Linux or ChromeOS.
- The panel runs in a chat, in any other frame or in an Electron app.
- Data saver is on, the connection reports 3g or slower, or `navigator.deviceMemory` is below 8.
- WebAssembly cannot wait for the GPU by itself (JSPI). The build that works without it is over Cloudflare's 25 MiB limit for one file.
- No adapter answers in 1.5 s, or the adapter is a software one. Windows' own stand-in may report only `microsoft` as its maker, so that counts as software.

The local command follows the same rules, except the one about frames and Electron.

**Two models only.** LeanScene, YuNet and the scorer of LR-ASD were no faster on the GPU over a whole video. **Never run Silero VAD on the GPU with this runtime.** It gave ordinary-looking numbers, no error and 232 wrong voice decisions out of 500.

**Self-check.** Each of the two models first runs a drawn input whose CPU answers are stored in `accelerate.js`. If any value is off by 0.002 or more, the load fails (`webgpu_validation`). Work out the stored answers again if a model or its input size changes. The same run compiles the shaders.

**CPU fallback.** Each run collects its own GPU errors. After the first one, the CPU repeats that input and does the rest of the video. A device or canvas lost while the pictures are still being read starts the whole job again, once, in one worker on the CPU. One crash can take both, and then nothing read around that moment is trusted. A result that is still in doubt after the restart is marked `doubtful`, and the local command does not keep it for the next run.

**Two workers.** `helpersFor()` adds a second worker on computers with at least 8 processor threads, or 4 where the page is not isolated. That worker runs D-FINE and Silero while the first finds the shots and faces. Then it runs LR-ASD, or half of it when both are on the CPU. Phones, tablets and computers with little memory use one. Only one worker holds the GPU, because two runs at once can stop the runtime.

**Runtime size.** Both workers load the same build, so a computer downloads one: 17.9 MB for the GPU (4.4 MB with gzip) or 14.8 MB for the CPU (3.8 MB). The GPU build also runs the CPU models, with the same numbers.

**Same framing, almost.** The GPU looks for bodies in every second picture. The CPU does so only when a face alone does not settle the framing. In a five-minute interview both chose the same cuts, layouts and people. The frame differed by 5% of its width or more in 4 of 69 sections, and by 11% at most. [Speed on both](model-benchmarks.md#reframe-video-on-the-gpu)

**Untested.** The recorded runs are Chrome on an Apple M5 Max. There is no recorded run on a Windows computer, on a slow built-in GPU or on a physical phone or tablet.

## The denoiser's SIMD layer (Exists)

The pinned RNNoise package was compiled without SIMD. As it starts, `loadDenoiser()` in `src/tools/denoise-simd.js` swaps one function, the linear layer, for a SIMD version. Rows add up in the original order, so the cleaned audio keeps the same bits. The original function stays when the browser has no SIMD, when the module is not the pinned one, or when the changed module does not start. The website, chat panels, CLI and local MCP all use the layer. `scripts/sync-cli-shared.mjs` copies the file into the package.

The source is `src/tools/denoise-simd.wat`. After editing it, rebuild and test:

```sh
node scripts/denoise-simd.mjs          # compile and store the body in denoise-simd.js
node scripts/denoise-simd.mjs --check  # exit 1 if the stored body is out of date
npm run models -- --cache              # save the pinned denoiser for the last test
node --test tests/denoise-simd.test.mjs
```

The script gets `wabt` 1.0.39 through `npx`. It is not a project dependency. The swap finds the function by its position and size (`LAYER`) and runs only when the whole module matches its SHA-256 (`PINNED`). A new package version would quietly lose the speedup, so update both with the package. The CLI package tests fail if either is out of date.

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

`moonshine-js` runs only the pinned Moonshine Tiny Q8 encoder and merged decoder. It reuses the Kokoro kernels where their ONNX semantics match and adds named inputs and outputs, If branches, Slice with steps, Erf, InstanceNormalization, Trilu, and MatMulInteger and DynamicQuantizeLinear with ONNX Runtime's integer arithmetic and rounding. Constants fold once at load. The 288 × 32768 output projection stays uint8 (a transposed view of the embedding) instead of 38 MB of floats. Decoding matches the WebAssembly path: greedy from token 1, stop at token 2, special tokens skipped. The limit is 6 new tokens per second of audio, rounded up and never below 8. The library rounds down, which leaves a clip under one second a single token, so do not copy that. Any other operation throws `Unknown Moonshine operation`.

Parity and speed (December 2026, Apple silicon desktop): `node scripts/bench/moonshine-parity.mjs` gave transcripts identical to Transformers.js 4.3.2 on ONNX Runtime for six clips (the 11 s sample, synthetic speech of 4.6 to 21.7 s and 3 s of noise). For the 11 s sample, desktop Chrome took about 1.1 s in the encoder and 14 ms per token (27 tokens), 1.45 s in all; WebKit was about the same. Parsing and constant folding took 0.3 to 0.4 s once per load. The WebAssembly library takes about 0.55 s for the same clip in Node. A 21.7 s chunk took 4.5 s in Node. A single graph node can hold the iPhone card's main thread; the longest gap measured in simulated-iPhone Chrome was 0.3 s. Physical-iPhone timing and memory are not measured yet.

## Workers, threads, warm-up and memory (Exists)

- **Workers.** The speech and photo models run in a worker built from the text of a function (`name.toString()`). That function must be self-contained, because the worker has none of its imports or outside variables. `tests/source-rules.test.mjs` checks every one. The video tools, `kokoro-js` and `moonshine-js` have worker files that the build bundles, so those can import. Clean Up Audio runs on the page.
- **Threads.** Tool pages send COOP and COEP (`src/worker/index.js`), so `crossOriginIsolated` is true on the website and WASM can use threads. There Kokoro and Moonshine ask for half the cores, up to 4. Background Remover on the CPU and Image Upscaler do the same on computers, with at least 2. On phones and tablets the Background Remover stays at 2 and the Upscaler at 1 until more is tested on a physical one (`cutoutThreads` and `upscaleThreads` in `inference.js`). The video tools use up to 4 on computers and 2 on phones and tablets (`threadCount()` in `edit-video/precise.js`). All others use 1, including the photo tools on the GPU. In the command line, Remove Background Music and Find Video Moments run the same WASM kernels with the website's thread count, up to 4. Do not raise the music tool's: the thread count can change the last bit of a few samples in a recording's short last chunk, so a different number there no longer matches the website's file. A chat panel is isolated only if its host is, and otherwise runs one thread. Only the denoiser chooses between SIMD and plain code. The engine drops the `.asyncify.` WASM build for CPU-only paths because it is half the size.
- **Parallel helpers.** `helperCount()` adds up to two extra workers for long Speech to Text jobs. Only on desktops: no mobile user agent, no touch, and `deviceMemory` not below 8 (`limitedDevice()` in `src/tools/device.js`). They stay loaded for a minute for the next file.
- **Before the audio is complete.** On the same desktops, Speech to Text starts on a file of 4 MB or more while it decodes: it decodes the first tenth on its own and transcribes that. While someone records for more than 30 s, it transcribes the finished chunks before Stop (`hearAlong()` in `transcribe.js`; WebM recorders only). Both keep that text only if the finished audio has the same samples and cuts there, so the transcript does not change.
- **Opening a tool.** On the website the model line (`start()` in `src/ui/model-note.js`) loads the tool's model 200 ms after it opens, through the tool's `preloadModel()`. With nothing saved it downloads, with one progress line and a Cancel. Remove Fillers & Pauses and Reframe Video wait for a file instead. With a saved copy it loads that quietly and downloads nothing, except in Add Captions, which then waits for a video. A remembered Cancel or Delete stops the download, not the saved copy. Data saver, 2g, 3g and hidden pages stop both. A chat panel only ever loads saved weights: `engine.warm()` for speech, `prepareModel()` for the two image tools. `engine.warm()` also skips phones, touch devices and low memory, on the website too. `src/tools/warm.js` keeps one idle worker per open tool.
- **Pressing Choose.** Choose asks the same line to load the model if opening did not, for example after a failed download or a cancelled job (`loadModel()`). A file or sample joins a load in progress. Phones, tablets, data saver and connections slower than 4g wait for the file (`loadsEarly()` in `src/tools/capabilities.js`). A browser that does not report its connection counts as ordinary.
- **Before Play.** On the website, on a computer whose voice runs on the GPU, Text to Speech renders the opening of the person's script once they pause for 400 ms (`lookAhead()` in `voice.js`). It stops when Play could start at once and keep going, usually after one sentence, or after 30 s of speech. The voice must already be loaded. Built-in examples are skipped because they have recordings. Other devices wait for Play. Chat panels do the same for text the chat sent, on GPU or CPU.
- **Timeouts.** Worker start 5 s, frame start 12 s, cold load stall 60 s, inference 90 s (`engine.js`). Other models stall at 120 s (`inference.js`). Each network read stops after 12 s without bytes (`delivery.js`).
- **Memory.** Low `deviceMemory` turns off every GPU path, `engine.warm()` and helpers. A compact decode that runs out of memory falls back to the original file (`stats.compact = "memory"`). `QuotaExceededError` gives a storage message and no CPU retry. The WebGL 2 path caps its texture and buffer pools at 96 MB each.

## Add a new model (Exists as a pattern)

Start with the [new tool playbook](new-tool-playbook.md). Then:

1. **Pick the CPU path first.** Use an existing worker: `compact-worker.js` for a single ONNX session, `inference.js` for a Transformers pipeline. Add a pinned revision, never `main`.
2. **Pin and verify the files.** Add them to `src/tools/model-files.json` and route them through `installDelivery`, or load them with `cachedModel` in `src/tools/cached-model.js`, which checks SHA-256 and keeps a copy on the device. See [model delivery](model-delivery.md).
3. **Keep the worker self-contained** and send only fixed status, stage and error fields back. Report with a `MODEL_IDS` label (`src/telemetry/vocab.js`).
4. **Add GPU only with evidence.** Copy `cutoutRunner()`: the `cpuPolicyReason()` limits, then a hardware adapter. Use a backend-specific dtype, check the output on a known input before the person's own, and go back to the CPU once on failure. Never use the GPU on phones without a device test. Measure both backends in the app with [`web-latency.mjs`](model-benchmarks.md#what-a-person-waits-for-on-the-website) and its `--off webgpu` option. `bench:models` runs the CPU only. CPU won for Moonshine, so GPU is not the default.
5. **Handle restricted panels.** `canOpen` in `studio.js` already refuses a file tool where WASM is blocked. A custom panel must check `canCompile()` before asking for a file. A pure-JavaScript path like `kokoro-js` is a separate project. It must implement every operation in the graph.
6. **Respect the loading rules.** Give the tool a `preloadModel(report, signal, savedOnly)` and let the model line call it. With `savedOnly` it must not download. In a chat panel, prepare from saved weights only.

## Test it

- Unit: `npm test`. Engine choice and fallbacks are covered in `tests/engine.test.mjs` (GPU retry, small model on Android, iPadOS, low memory and data saver, iPhone opt-in). Frame and relay: `tests/telemetry-voice-frame-relay.test.mjs`. Pure-JS Kokoro: `tests/kokoro-js.test.mjs`, `tests/perf-kokoro-*.test.mjs`. Delivery: `tests/delivery.test.mjs`. GPU cutout: `tests/cutout-gpu.test.mjs`. Reframe Video on the GPU, its self-check and its restart: `tests/reframe-video-vision.test.mjs` and `tests/reframe-video-assets.test.mjs`. SIMD denoiser: `tests/denoise-simd.test.mjs`. Loading before a file: `tests/early-load.test.mjs`.
- Browser: `npm run qa -- --grep "@voice|@embedded"`. Real GPU speech: `QA_WEBGPU=1 npm run qa:lab` on a Mac or a Windows computer with a display. It rejects software adapters. The photo tools on the GPU and their fallbacks: `npm run qa -- cutout-gpu.spec.mjs upscale-gpu.spec.mjs`, which skip without a hardware adapter. Loading before a file and speech before Play: `early-load.spec.mjs` and `voice-lookahead.spec.mjs`. See [browser QA](browser-qa.md).
- Benchmark: `npm run bench:models -- --run voice` (Chrome; downloads models). For waiting times in the real app, use `scripts/bench/web-latency.mjs`. See [model scorecard](model-benchmarks.md).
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

1. **Remove repeat work.** **Exists** for local speech. The CLI and stdio servers share verified files on disk (`packages/tooldrawer/src/core/assets.mjs`). A running process keeps compact and standard Kokoro sessions loaded (`voiceSessionCache` in `packages/tooldrawer/src/tools/speak.mjs`) and the stdio child reuses that session until idle (`packages/tooldrawer/src/core/jobs.mjs`). Measure a cold cache, a new process with cached files, a new script in a warm process and a replay separately with `npm run bench:local-speech` (`scripts/bench/local-speech.mjs`). Each result reports `firstAudioMs` (first playable sentence) and `wavMs` (complete WAV), plus `warmSession`, `replay`, `generatedGroups` and `reusedGroups`. Replay is never counted as fresh generation.
2. **Prove startup on phones.** On one device per host, run a fixed short sentence, a new sentence in that card, a fresh card in the same chat, a different chat and a fresh card after restarting the host. Record the build, bytes actually transferred, verified cache hits, tap to playback, errors and audible output. Keep missing byte counts unknown. A desktop stdio process cannot provide a storage partition for a mobile chat. Where the host denies storage, benchmark smaller verified assets and in-card reuse separately. Preserve the user's chosen voice.
3. **Test every tool.** Use the [fleet planner](qa-fleet.md) before scheduling hardware. For each release, validate the result using the checks below. Keep real client results separate from simulated hosts. Start with synthetic inputs and retain only aggregate measurements.
4. **Make extension repeatable.** Start with one new first-party workflow using the public JavaScript API. Declare it in the catalog, map CLI and MCP arguments, and require the same validation, cancellation, privacy and output checks. Test a second independently authored workflow before freezing an external API. Review permissions and packaging before enabling third-party code. **Exists for first-party authors.** `defineTool()`, `inspectRegisteredTools()` and `runDeclaredTool()` live in [packages/tooldrawer/src/core/tool-contract.mjs](../packages/tooldrawer/src/core/tool-contract.mjs). Two independently authored fixtures, [echo-bytes](../packages/tooldrawer/test/fixtures/echo-bytes-tool.mjs) and [count-lines](../packages/tooldrawer/test/fixtures/count-lines-tool.mjs), prove the API. Third-party packaging and a plugin loader remain Plan.
5. **Close runtime gaps.** Give Upscale a second model host (see [model delivery](model-delivery.md)).

| Workflow | Evidence of a useful output |
| --- | --- |
| Speech | Listen to the saved WAV and compare spoken words with the script. |
| Transcription | Check names and numbers against the recording and subtitle times against the audio. |
| Audio cleanup | Compare pauses and speech levels, then listen for clipped endings. |
| Cutouts | Check edge transparency, fine details and shadows over two backgrounds. |

## Decision rules

Use five seconds for cold speech and one second for a different script on a warm model as targets. Report median and p95 with sample counts, failures, cancellations and stalls by host and device. Label small or heavily loaded samples exploratory. Keep page startup, model download and generation separate. The browser model benchmark times whole fixture generation. A playback event confirms the player started, while audible quality needs a listener.

Use existing content-free diagnostics to separate runs, results, playback, copy, attempted downloads and confirmed saves. Never interpret missing diagnostics as success or join identities across hosts. Measure repeat workflows within a card where possible. CLI reports are off unless `TOOLDRAWER_DIAGNOSTICS=1` is set.

Only promote a compression experiment as lossless after reproducing the original file digest. For compact alternatives, separately test intelligibility, voice quality, memory use and time to first playback on target hardware. Count the decoder and any uncached dependencies in cold transfer costs. See [model compression](model-compression.md).
