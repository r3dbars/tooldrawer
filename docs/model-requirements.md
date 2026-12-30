# Model requirements for the device check

The [live catalog](https://tooldrawer.app/health?td_probe=audit) matched release `660c74fe5` on 2026-12-29. All eleven tools have a local CPU path. It covers only models people can already use here.

## Where to start

These tiers are **estimates** for one short job in a fresh session. They describe installed RAM, not available memory. A browser may report the same memory bucket on very different machines.

| Device | Start locally | Check first |
| --- | --- | --- |
| 8 GB phone | Text to Speech on CPU, Speech to Text, Clean Up Audio, Image Upscaler | Background Remover without IS-Net, Identify Speakers, Remove Background Music and Find Video Moments with short inputs. For Reframe Video, Add Captions and Remove Fillers & Pauses, check codecs and memory before loading. |
| 16 GB laptop | All live tools, with WASM if GPU checks fail | |
| 32 GB+ Mac | All live tools | |

Never route a file to a server from this table.

**M** means measured, including file lengths and existing published timings. **E** means estimated. The labels in column headings cover every value in that column unless a cell overrides them. MB and GB are decimal. Model names, quantization widths, input sizes and device tiers identify configurations. No new device measurements were made for this table.

## Live tools

Default CPU profile, excluding alternative voices and the conditional second mask. Times are **M** warm Darwin fixture medians from [the scorecard data](../scripts/loop/noise.json), except Reframe Video, which uses the [desktop interview run](model-benchmarks.md#reframe-video-on-the-gpu). The fixtures differ. These times cannot predict a phone's speed.

| Tool | Download MB M | Load peak MB E | Run peak MB E | Warm job M | Model keys |
| --- | ---: | ---: | ---: | ---: | --- |
| Text to Speech | 34.54 | 650 | 950 | 3412.3 ms | kokoro |
| Speech to Text | 20.95 | 400 | 950 | 134 ms | transcribe |
| Image Upscaler | 4.53 | 100 | 600 | 296.1 ms | upscale |
| Clean Up Audio | 3.18 | 45 | 100 | 202.1 ms | clean-audio |
| Find Video Moments | 89.26 | 450 | 800 | 41.8913 ms | find-moments |
| Identify Speakers | 83.13 | 500 | 1000 | 591.41 ms | identify-speakers |
| Remove Background Music | 42.77 | 350 | 1300 | 3513.7 ms | remove-music |
| Background Remover | 30.2 | 500 | 1600 | 7248.7 ms | cutout |
| Add Captions | 547.27 | 2100 | 2700 | 2676.74 ms | nano |
| Remove Fillers & Pauses | 578.93 | 2400 | 3200 | 7.78 s | nano, silero, marble, fire, pyannote, ced, preprocess, clarity |
| Reframe Video | 22.88 | 700 | 1900 M (GPU) | 18–20 s GPU analysis | lean, yunet, dfine, lr-asd, silero |

## Models and variants

W = WASM, G = WebGPU, N = native, J = restricted-host JavaScript. **No current browser profile requires shader-f16.** OR-MBG uses it when available and can rebuild in FP32. GPU acceleration for LR-ASD covers the front only. Follow [runtime selection](local-runtime-plan.md) and keep the CPU path on phones. The speed column uses the CPU fixture unless it names another backend. A dash means no smaller profile identified.

| Key | Model | MB down M | Load / run MB E | Backend | Rough speed | Smaller or alternate |
| --- | --- | ---: | ---: | --- | --- | --- |
| `kokoro` | Kokoro 82M Q8 | 34.54 | 650 / 950 | W/N/J | 3412.3 ms repeat M | kitten08, kitten |
| `kokoro-gpu` | Kokoro 82M FP32 | 31.87 | 1350 / 1700 | G | 1–4 s/short script E | kokoro |
| `kitten08` | Kitten Nano 0.8 INT8 | 27.65 | 250 / 500 | W | 1103.2 ms repeat M | kitten |
| `kitten` | Kitten Nano 0.2 | 23.81 | 250 / 500 | W | 1011.5 ms repeat M | — |
| `phonon` | Phonon 31M Q8 (flag only) | 64.79 | 400 / 700 | W | 1–5 s/short script E | kitten |
| `transcribe` | Moonshine Tiny Q8 | 20.95 | 400 / 950 | W/J/N | 134 ms repeat M | — |
| `clean-audio` | RNNoise | 3.18 | 45 / 100 | W | 202.1 ms repeat M | — |
| `cutout` | OR-MBG Q8 | 30.20 | 500 / 1600 | W/G/N | 7248.7 ms repeat M | — |
| `isnet` | IS-Net FP32 (conditional) | 38.62 | 850 / 1800 | W/N | 2–10 s/photo E | — |
| `upscale` | Real-ESRGAN x4v3 | 4.53 | 100 / 600 | W/G/N | 296.1 ms repeat M | — |
| `find-moments` | TinyCLIP Q8 | 89.26 | 450 / 800 | W/N | 41.8913 ms repeat M | — |
| `identify-speakers` | Nemotron 3 Diarization Q4 | 83.13 | 500 / 1000 | W/N | 591.41 ms repeat M | — |
| `remove-music` | SCNet FP32 | 42.77 | 350 / 1300 | W/N | 3513.7 ms repeat M | — |
| `nano` | Cohere Transcribe 2.0 Nano Q4 | 547.27 | 2100 / 2700 | W | 2676.74 ms captions repeat M | — |
| `silero` | Silero VAD | 2.20 | 35 / 50 | W | 0.17 ms/32 ms step M | — |
| `marble` | MarbleNet VAD | 0.46 | 30 / 60 | W | <1 s/min audio E | — |
| `fire` | FireRed VAD | 2.39 | 45 / 90 | W | <1 s/min audio E | — |
| `pyannote` | Pyannote segmentation 3 | 5.99 | 70 / 180 | W | 1–5 s/min audio E | — |
| `ced` | CED Tiny | 6.68 | 80 / 180 | W | 1–5 s/min audio E | — |
| `preprocess` | ONNX ASR preprocessors | 0.34 | 20 / 50 | W | <1 s/min audio E | — |
| `clarity` | Clarity filler detector | 13.59 | 120 / 240 | W | <1 s/window E | — |
| `lean` | LeanScene | 1.59 | 50 / 100 | W | 1.8 ms/features batch M | — |
| `yunet` | YuNet | 0.23 | 30 / 65 | W | 7.6 ms/frame M | — |
| `dfine` | D-FINE Nano | 15.43 | 160 / 350 | W/G | 96/16 ms CPU/GPU frame M | — |
| `lr-asd` | LR-ASD | 3.43 | 180 / 850 | W/G | 240/13 ms CPU/GPU front + 1.2 ms CPU back M | — |

## Reading the estimates

- **Download** counts the preferred cold model payload, excluding runtime code, retries, per-voice selections and incidental metadata. Use [the inventory](../src/tools/local-model-inventory.js), [delivery policy](model-delivery.md) and [pins](../src/tools/model-files.json) for exact scope. Kokoro's GPU transfer is smaller than Q8 but expands to 325.53 MB M versus 92.36 MB M. The browser may fetch originals instead. The Kitten bundles include their voice banks. Phonon requires `?phonon=1`. The worker-only search classifier has no device download.
- **Pipelines** count the shared ASR wheel once, exclude the two unused optional Nano files and reuse Silero across edit and reframe. A cached Nano can serve captions and editing. [IS-Net](model-benchmarks.md#background-remover-second-opinion) adds 38.62 MB M only for eligible desktop masks. Combined OR-MBG and IS-Net peaked at 1.66 GB M in Node WASM and 5.5 GB M in the native CLI with its arena off. Reframe's measured run value covers all of Chrome with two workers. Its CPU single-worker peak was 1.1 GB M.
- **Peaks** represent separate planning allowances for loading and inference. Use the larger value, never their sum. For browser models the estimates allow for file copies, decoded weights, session initialization, then activations and working buffers. They use [historical RSS deltas](model-benchmarks.md#measurements) as scale checks, without treating them as phase peaks. These are rough budgets, not OOM limits.
- **Workloads** assume a short script, a minute or less of audio or video, or a single photo. Long recordings, video export, large canvases and simultaneous jobs need separate allowances. For example, [a long cleanup job](model-benchmarks.md#audio-enhancer) used about 1.5 GB M in the CLI. Estimated speeds indicate orders of magnitude on an accelerated desktop, without downloads.
- **Fallbacks** are suggestions requiring a capability check and user choice. A different voice changes the result, and smaller weights can change quality. Never silently substitute them.

## Import contract

[model-requirements.json](../data/model-requirements.json) contains its own Draft 2020-12 schema in `schema`. Validate the whole document against that property. The schema version and release identify the format and live inventory.

```js
import requirements from "../data/model-requirements.json" with { type: "json" };

const tool = requirements.tools["edit-video"];
const components = tool.required.map(id => requirements.models[id]);
const peakMB = Math.max(tool.peakLoadMB, tool.peakRunMB);
```

Use the tool budget for a default job. For an alternative voice use only that profile. Check optional components separately. `artifactBytes` is the original package length before preferred transport compression, not the in-memory tensor size. `evidence` labels each numeric field and the speed text. `speedSource` identifies the fixture or reference. Each `tiers` entry is an estimate. `try` means attempt locally under existing guards, `probe` needs a runtime check, and `skip` means avoid preselecting that variant at the named baseline. Unknown memory is inconclusive. Always respect backend availability, existing file limits and [physical-device QA](device-qa.md).

### Handing a profile to the browser check

The [device check](device-check-spec.md) reads this map through `src/tools/model-needs.generated.js`. After changing the table, run `node scripts/model-needs.mjs`; a unit test fails when that file is stale. The map uses [model storage](../src/tools/model-storage.js) keys, including `kokoro` for default speech. It carries the existing rounded first-download estimates in decimal `downloadMB`, including runtime overhead where the app includes it. Keep runtime callbacks, copy, cache buckets and thread policy in code. List only models people can already use.

`gpu` and `f16` express **requirements**, so both are false for these CPU-capable entries. `estimatedPeakMB` is an advisory allowance: the check can warn over it, and no more. Never copy it into the check's `peakMB` field, which can block a job. Even the measured Reframe Video peak includes the browser and a specific GPU workload, so this map leaves `peakMB` absent throughout. When someone measures a peak in a browser, add `peakMB` with `"peakMB": "measured"` in the evidence. The generator refuses it otherwise.
