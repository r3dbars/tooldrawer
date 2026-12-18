# Local model scorecard

Keep the defaults. **Test Tesseract Fast on more receipts and screenshots first.** It read the small email address correctly where the shipped recognizer missed two characters. Kitten is worth a listening test for smaller downloads. Neither has passed the device or quality gates below.

See the [offline audit](model-benchmark-audit.md) for reproducible scoring failures and limits on interpreting these results.

## Reproduce

Use Node 24, npm and installed Google Chrome. From the repository root run these commands on an idle machine.

```sh
npm ci
npm run check
QA_PORT=8978 npm run bench:models -- --run all
QA_PORT=8978 node scripts/bench/scorecard.mjs
```

Replace `all` with one or more of `voice transcribe ocr cutout cleanup`. Voice now runs three adapters: `kokoro`, `kitten` and `kitten08` (KittenTTS Nano 0.8 int8, added after the December 11 table). Voice includes Moonshine grading. Without `--run` the command only prints usage. `QA_PORT` defaults to 8978 here, so it does not clash with browser QA on 8937. No server or account is needed. Playwright intercepts the loopback origin, loads synthetic fixtures locally and downloads public model and runtime files over HTTPS. No input goes to a hosted inference service.

Allow about 300 MB of network traffic for all pairs. Candidates run serially, each in a disposable Chrome instance with a 180 s deadline. Avoid other benchmarks during the run. Inspect `dist/bench-8978/results.json` for raw trials, input hashes, transcripts, scores and environment. Each run replaces that port's report. Errors cause a nonzero exit. `scorecard.mjs` also exits nonzero on a report with missing or nonfinite scores. The offline suite tests metrics and inventory only.

### What the benchmark cannot measure

`bench:models` does not use the app's model loading. [run.mjs](../scripts/bench/run.mjs) serves a blank page and loads each model through the adapters in [models.mjs](../scripts/bench/models.mjs), on the page rather than in the app's worker. Kokoro, for example, comes from `kokoro-js` on a CDN, and Kitten, OCR and RNNoise have their own loaders. The adapters call the app's `installDelivery` without its compact decoder, so the compact files listed in [model-files.json](../src/tools/model-files.json) are never used.

So **cold bytes cannot show savings from compact or gzip delivery**. Treat the column as upstream bytes for the adapter, not what a user downloads. A compact Kokoro change measured the same 65.9 MB in this benchmark before and after, while the app's own download fell from about 301 MB to 32 MB. To measure delivery, test through the app: [kokoro-compact.spec.mjs](../tests/qa/kokoro-compact.spec.mjs) checks the compact download and its fallback, and the [gzip delivery benchmark](#gzip-delivery-benchmark) times transfers. Use `bench:models` for quality and compute time only.

A lossy model (quantized, pruned or re-encoded) also needs more than this small fixture set. Judge it on held-out inputs that were not used to tune it, compared pair by pair with the shipped file. See [model compression](model-compression.md).

## Measurements

Measured December 11, 2026 (Chicago) on a shared Apple M5 Max, macOS 27, Chrome 159.0.8154.58, Node 24.21.0, application base `ce601d4`. Shipped option first in each pair. Speech recognition scores follow clean / 10 dB / 0 dB and cleanup follows 10 dB / 0 dB. The small sample screens candidates for follow-up.

| Task | Adapter | Cold bytes | First ms | Repeat ms | RSS Δ MiB | Quality |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| voice | kokoro | 96891677 | 20841 | 3872 | 810 | Round-trip WER 0.0% (0/25) |
| voice | kitten | 26376026 | 5601 | 1191 | 425 | Round-trip WER 8.0% (2/25) |
| transcribe | moonshine | 37831983 | 4395 | 177 | 823 | WER 0.0 / 0.0 / 50.0% |
| transcribe | whisper | 48750222 | 6098 | 1168 | 1609 | WER 0.0 / 0.0 / 41.7% |
| ocr | best-int | 4121639 | 799 | 88 | 175 | CER 1.2% (2/170) |
| ocr | fast | 5280716 | 849 | 52 | 134 | CER 0.0% (0/170) |
| cutout | ormbg | 50080012 | 13753 | 7395 | 1403 | IoU 0.999, MAE 0.0025 |
| cutout | modnet | 12355152 | 5269 | 794 | 625 | IoU 0.101, MAE 0.2857 |
| cleanup | rnnoise | 3163438 | 597 | 203 | 45 | Aligned gain 5.7 / 12.0 dB |
| cleanup | jitsi | 101435 | 127 | 41 | 13 | Aligned gain 5.1 / 9.6 dB |

### What won on these fixtures

- **Voice — Kokoro for intelligibility, Kitten for cost.** Kitten transferred 73% fewer bytes and generated the first prompt in about a third of the repeat time. Moonshine dropped “noon” and read “plates” as “play” on Kitten. Both produced non-silent PCM with zero clipped samples. Listen for lost endings before considering the smaller model.
- **Transcribe — Moonshine.** Both were exact on clean and moderate noise. Whisper made one fewer error at 0 dB (5 vs 6), at over six times the repeat latency and nearly twice the measured memory increase. Keep Whisper for timed words.
- **OCR — Fast for accuracy and repeat time.** It avoided the small email error and saved 36 ms per repeat at the cost of 1.16 MB more traffic. Only best-int used gzipped language data, which affects cold bytes. Retest both with identical compression before selecting an OCR model. A missed address can prevent a redaction suggestion. Check sensitive-span recall before switching.
- **Cutout — OR-MBG.** MODNet's lower cost came with poor mask overlap on this mug. This test says nothing about portrait quality.
- **Cleanup — shipped RNNoise for aligned gain.** Raw gains were −12.1 / −2.0 dB vs Jitsi +5.1 / +9.7 dB. Both shipped outputs still lagged by 480 samples (10 ms), Jitsi by zero. The follow-up below covers the fix in [sound.js](../src/tools/sound.js). Jitsi is smaller and faster but loses over 2 dB of aligned gain at 0 dB.
  - The two-frame flush in the app and benchmark compensates the 960-sample delay of the pinned Shiguredo build. A local Chrome rerun on 2026-12-17 measured zero lag, no clipping and raw gains of +5.7 dB and +12.0 dB on the same two noise levels. Four browser exports (street, podcast, story and JFK) each kept the decoded sample count. Their strongest correlation with the original moved from 480 samples to zero. The [export check](../tests/qa/craft-clean.spec.mjs) compares zero lag against a one-frame slip with a noisy speech fixture.

### How to read the numbers

- **Scope.** Model calls in desktop Chrome with touch and a 390 × 844 mobile viewport, WebGPU hidden and no cross-origin isolation. WASM runs single-threaded. All ten adapters in the December 11 run completed this profile. Standalone UI, playback, export, word timing, chat hosts, WebGPU, physical iOS and Android remain untested here. No battery estimate without reliable per-workload instrumentation.
- **First** starts just before library import and ends at the first whole sentence of PCM, transcript, OCR text, alpha plane or cleaned clip. Fixture construction and decoding are excluded. **Repeat** is the median of three more inferences on that input with the loaded model. It excludes UI take caches and page reloads. **Cold** sums Playwright HTTPS response body bytes through first output, including runtime, weights and voice. Origins, compression and network conditions vary. One cold trial per candidate is directional.
- **Memory** is the increase over pre-load renderer RSS, summed across this Chrome instance's renderers via CDP and `ps`, sampled about every 125 ms through the extra quality cases. Sampling can miss short peaks, counts shared pages and excludes other processes. Do not interpret desktop RSS as a phone memory limit.
- **Quality** uses the [synthetic fixtures](../scripts/bench/fixtures.mjs). Each pair must match input SHA-256s. Voice uses three prompts, 24 kHz mono at default speed, resampled to 16 kHz for a separate Moonshine pass after timing. Word error rate (WER) pools edits over 25 words, ignoring case, punctuation and digit formatting for three and twelve. It cannot judge naturalness or separate synthesis errors from recognizer errors. Transcribe uses the same 12 words of [Kokoro narration](../public/examples/story.mp4) clean and with seeded white noise at 10 and 0 dB signal-to-noise ratio (SNR). No word timestamps requested.
- OCR character error rate (CER) preserves punctuation and case, collapses whitespace and pools the same invoice at 480 and 240 px. Cutout averages foreground intersection over union (IoU at alpha ≥128) and absolute alpha error (0–1) for a drawn mug against plain and striped backgrounds. Cleanup uses the narration at 48 kHz and the two noise levels. SNR gain compares to the clean waveform, without fitting gain. After the app's one-frame flush, also test 0, 10 and 20 ms residual delays over a common window excluding the final 20 ms.

## Inventory and source checks

The original ten tools in this benchmark share six model families. OCR applies to images and rendered pages. Extract can read embedded PDF text directly. Caption and Clip need Whisper word timestamps even if Transcribe uses another model. Weight revisions and digests for shipped ONNX files are in the [delivery manifest](../src/tools/model-files.json). Candidate versions are pinned in the [adapters](../scripts/bench/models.mjs).

| Tools | Shipped path | Comparison and upstream license evidence |
| --- | --- | --- |
| Voice, Audiobook | [Kokoro 82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231) q8, af_heart. Optional FP32 GPU excluded | [KittenTTS Nano 0.2](https://huggingface.co/KittenML/kitten-tts-nano-0.2/tree/9c81564aa56c6fb79f83780e87099357b88d6617), expr-voice-2-f, [reference tokenizer and trim](https://github.com/KittenML/KittenTTS/blob/0.1/kittentts/onnx_model.py). Both model cards declare Apache-2.0. |
| Transcribe | [Moonshine Tiny](https://huggingface.co/onnx-community/moonshine-tiny-ONNX) q8, MIT | Compare the next row on identical PCM. |
| Caption, Clip | [Whisper Tiny English](https://huggingface.co/Xenova/whisper-tiny.en) q8 | ONNX card Apache-2.0, [OpenAI project MIT](https://github.com/openai/whisper/blob/main/LICENSE). |
| Redact, Extract, Spreadsheet | Tesseract.js 6.0.1, [English best_int](https://www.npmjs.com/package/@tesseract.js-data/eng/v/1.0.0) | [English Fast](https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd) vs [English traineddata](https://github.com/tesseract-ocr/tessdata), Apache-2.0. Shipped npm data wrapper MIT. |
| Cutout | [OR-MBG](https://huggingface.co/onnx-community/ormbg-ONNX) q8 | [MODNet](https://huggingface.co/Xenova/modnet/tree/fa2fa546052fba4c08921230a26cc69a333fca12) q8 is a [portrait specialist](https://github.com/ZHKKKe/MODNet#license). Both Apache-2.0. |
| Clean Audio | [Shiguredo RNNoise WASM 2025.1.5](https://www.npmjs.com/package/@shiguredo/rnnoise-wasm/v/2025.1.5) | [Jitsi 0.2.1 async](https://cdn.jsdelivr.net/npm/@jitsi/rnnoise-wasm@0.2.1/README.md) uses older RNNoise 0.1. Both wrappers Apache-2.0, [Xiph code BSD-3-Clause](https://github.com/xiph/rnnoise/blob/main/COPYING). |

These are upstream declarations. Before redistribution, verify notices and transitive dependencies, especially the [Apache-licensed phonemizer wrapper](https://cdn.jsdelivr.net/npm/phonemizer@1.2.1/package.json) around [GPL-3.0 eSpeak NG](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING). No weights or third-party runtimes are vendored by this benchmark.

## Proposed swap gates

The numeric gates below live in [`scripts/loop/budgets.mjs`](../scripts/loop/budgets.mjs). Change them there, not here. `node scripts/bench/scorecard.mjs <results.json> --budgets` checks every adapter against the shipped one for its task and exits 1 when any fails. `npm run score -- compare` applies the same budgets to score records ([agent loops](agent-loop.md#comparing-two-commits)). Listening votes, device flows and license review still need a person.

Treat missing evidence as a hold. Re-run paired trials in alternating order on iPhone Safari and Android Chrome, at least five cold and five repeat runs per model per device. Verify the [device flows](device-qa.md), including export and handoff, with no crashes, failed loads or extra network destinations for user data. Require redistribution review, at least 20% lower median first time, repeat time or cold bytes, and no more than 10% regression on the other costs or peak memory. Use at least 30 distinct synthetic or openly licensed inputs per task, including long, noisy or difficult cases.

| Task | Additional pass criteria |
| --- | --- |
| Voice | Round-trip WER within 1 percentage point of Kokoro, no missing endings, silent or nonfinite clips, <0.1% clipped samples, and at least half of blinded listening votes across voices. |
| Transcribe | Within 1 WER point per noise band and accent group. Retest long chunk boundaries. Preserve word timing for Caption and Clip if they change. |
| OCR | CER within 0.5 points of baseline, no additional missed sensitive spans, receipt amount or table cell errors. |
| Cutout | Mean IoU ≥0.95 and alpha MAE ≤0.03 per subject group, including portraits, objects and fine edges. |
| Cleanup | Positive aligned gain per noise band, at most 1 dB behind baseline, no residual frame offset or audible truncation and no worse downstream WER. |

## Cutout execution options

Measured December 17, 2026 in desktop Chrome 159 on the shared M5 Max under heavy load. Compare the ratios, not the absolute times. Each figure is one 1024 × 1024 OR-MBG session run on the cutout sample and four synthetic images. Masks are compared with the shipped q8 WASM output.

- **Shipped q8 WASM, one thread.** The session run takes 10.0–10.9 s here and about 5 s on a quieter machine. That is over 95% of a Cutout. Decoding, resizing, preprocessing, the mask and both PNG encodes take about 160 ms together.
- **FP32 or FP16 on WASM.** 9.6–10.6 s, so no faster. Both downloads are larger.
- **q8 WASM with cross-origin isolation.** Two threads take 5.4 s and four take 2.9 s, with byte-identical masks. This needs COOP and COEP headers on the site, which chat hosts may not allow in the embedded panel.
- **WebGPU.** q8 takes 10.7 s because `ConvInteger` falls back to the CPU. FP32 takes 62–82 ms and FP16 51–57 ms after a first run of about 470 ms. Mask IoU against q8 is 0.998–0.9999, with a maximum alpha difference of 12–22 and 108 on one ambiguous synthetic image.
- **A float graph rebuilt from the shipped q8 weights.** Replacing each `DynamicQuantizeLinear`, `ConvInteger`, `Cast` and `Mul` chain with a `Conv` on dequantized weights keeps the 44 MB download. It takes 63–93 ms on WebGPU, unchanged on WASM, and uses about 176 MB of weights in memory. IoU against q8 is 0.9984–0.99999, with a maximum alpha difference of 5–9 and 104 on the same ambiguous image. WASM produces the same mask, so the difference comes from dropping activation quantization, not from the GPU. Shipping it needs the WebGPU runtime build, a WASM fallback and checks on phones.

## Repeat runs and first downloads

Measured December 17, 2026 in desktop Chrome 159 on the shared M5 Max under heavy load (load average 50–180), with `tests/qa/perf/tool-latency.spec.mjs`. Base `c36c669` and this change ran in alternating passes with network replayed from disk. Each cell is the median of three repeats in the same page after Start over. Compare within a row.

| Tool | Repeat, base (ms) | Repeat, now (ms) | What changed |
| --- | ---: | ---: | --- |
| Blur Faces | 312–337 | 44–47 | The face detector stays loaded while the tool is open. |
| Extract | 664–758 | 314–345 | One Tesseract engine per open scanning tool, prepared on open from the cached English model. |
| Searchable PDF | 708–725 | 297–340 | Same engine reuse. |
| Caption | 2437–2502 | 1594–2038 | The Whisper worker is prepared on open from cached weights and kept. |
| Cutout | 8776–8980 | 7429–8510 | Same for OR-MBG. Over 95% is the session run (see above). |

Every output hash matched the base. Handwriting's cold read downloaded each TrOCR weight file twice, because a failed cached-only warm-up let its pending loads reach the network. A cold read now transfers 66.7 MB instead of 132.7 MB, and the CPU-only runtime build is 1.8 MB on the wire instead of 4.1 MB. Text was identical on 25 lines, and Translate Subtitles and Speaker Turns outputs were identical on synthetic sets. Moving Handwriting to transformers 4.3.1 changed 17 of 25 lines, so it stays on 3.8.1.

Cold first-run bytes on the real network: Cutout 33.1 MB, Caption 27.7 MB, Erase 30.1 MB, Handwriting 66.7 MB, Find Sound 5.5 MB, Searchable PDF 4.3 MB, Extract 4.1 MB, Clean Audio 3.1 MB, Blur Faces 2.4 MB, Upscale 2.2 MB.

Clip, Bleep, Clip Proof and Edit Audio now prepare and keep the same Whisper worker as Caption. Measured the same evening with the same spec (`QA_LATENCY_REPEATS=3`, `QA_LATENCY_THINK=2000`), base `f5a2a10` against this change in three alternating passes, load average 16–30. Each cell is the range of the three pass medians, in ms. A return card is a new chat card in the same profile, with weights cached.

| Tool | Repeat, base | Repeat, now | Repeat in a card, base | Now | Return card first result, base | Now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Clip | 1480–1923 | 847–1110 | 2260–2320 | 1277–1744 | 2303–2411 | 1409–1843 |
| Bleep | 1664–1864 | 829–1099 | 2155–2414 | 1394–1686 | 2103–2597 | 1477–1865 |
| Clip Proof | 1614–1746 | 1011–1129 | 1991–2408 | 1390–1689 | 2073–2560 | 1460–1852 |
| Edit Audio | 1497–1746 | 832–1074 | 2261–2584 | 1425–1734 | 2242–2434 | 1510–1918 |

The first result in a fresh profile did not change (1991–3132 ms base, 1760–2808 ms now), because nothing is cached to prepare from. Every output and the Clip WAV matched the base hash. One more pass on `fd4ace0`, with Transformers.js 4.3.2 and the word-timing fix, at load average 6–10: repeat medians 1214–1330 ms base and 814–849 ms now, with identical outputs. Closing the tool terminates the prepared worker and its runtime worker.

## Photo Upscaler and Note Sorter

These tools use pinned, unmodified publisher files in the [compact worker](../src/tools/compact-worker.js). The [public notices](../public/licenses/compact.txt) include the MIT notice and a reference to the Apache license. No new model binaries are distributed in the app. The first run also downloads ONNX Runtime Web and, for notes, the tokenizer library. Model sizes below exclude runtime code.

- [ESPCN from ONNX Model Zoo](https://huggingface.co/onnxmodelzoo/super-resolution-10/tree/395472c4b6b92f788357237983d83fd913cfe7e3) is Apache-2.0. The 240,078-byte graph takes a fixed 224 × 224 luminance tile and produces 672 × 672 pixels. One worker processes a tile at a time and discards an eight-pixel input halo. The 600,000-pixel input cap bounds output to 5.4 MP. At the limit each RGBA buffer takes 21.6 MB and multiple buffers coexist during comparison and export.
- [TaylorAI BGE Micro v2](https://huggingface.co/TaylorAI/bge-micro-v2/tree/3edf6d7de0faa426b09780416fe61009f26ae589) is MIT. The quantized graph is 17,409,774 bytes plus 713,225 bytes of tokenizer data. English lines are embedded individually with mean pooling. Average-link clustering uses a heuristic cosine threshold of 0.58. Changing the count reuses the vectors. Up to 120 lines and 30,000 characters bound computation. Group headings come from the source words.

A desktop Chrome run with touch and a 390 × 844 viewport took 1.34 s to enlarge the drawer thumbnail and 0.83 s after reload. Grouping the nine sample notes took 2.38 s and 0.37 s after reload, including opening the sample. One context ran both tools in that order, so the second tool could reuse runtime code. These single observations are provisional. Physical phone memory, speed and battery usage are unmeasured.

For a visual sanity check, the 256 × 171 thumbnail was enlarged to 768 × 513 and compared with the source artwork drawn at that size over the same blue background. RGB PSNR was 26.96 dB at zero detail, 27.33 dB at the default 50% and 26.72 dB at full detail. This one synthetic illustration cannot establish general photo quality. Check halos and text manually. The [browser tests](browser-qa.md#photo-upscaler-and-note-sorter) cover downloaded results and host consent.

## Gzip delivery benchmark

Run these commands from the repository root with Node 24, Chrome and Playwright WebKit installed. Allow roughly 1 GB of public downloads and 2 GB of local disk space for a fresh run. An existing model cache in `dist/qa-models` or `QA_MODEL_DIR` reduces the download. The study never uploads models or changes app delivery.

```sh
node scripts/bench/gzip.mjs --prepare
node scripts/bench/gzip.mjs --measure
node scripts/bench/gzip.mjs --first
```

- **Prepare** inventories shipped browser model files, including shared assets, alternative voices and the embedded RNNoise bundle. It checks pinned hashes where available, compresses each file with gzip level 9 and checks the SHA-256 after decompression. It records the original HTTP content encoding when available. Remove the study cache before comparing new encodings from the same source URLs.
- **Measure** times one raw and one gzip transfer per group in each desktop browser, alternating order. The loopback server limits each independent lane to 80 Mbps. Each lane fetches a group's files serially. Timing includes reading the local files, browser decompression and integrity checks. The raw baseline intentionally shows uncompressed size even for assets already served compressed. Use `additionalBytesSaved` once per group to estimate incremental savings. It excludes files already served encoded, unknown encodings, existing .gz files and size increases.
- **First** runs Chrome with the benchmark's synthetic fixtures for Whisper, Moonshine, OR-MBG and Kokoro Q8. It warms the runtime libraries, then compares two pairs in reverse order, clearing model storage between pages. Concurrent model files share 80 Mbps. The loader still verifies downloaded chunks. The test checks the weight transfers and compares SHA-256 of the input and first output for each pair. Voice timing ends when the complete sample is generated. It does not measure audible playback.

Results are local to `dist/gzip-lab/` in `assets.json`, `results.json` and `first.json`. These controlled comparisons omit real mobile network behavior, signed-in chat hosts and physical devices. Report transfer times separately from time to first result. A cached model can skip the transfer entirely.
