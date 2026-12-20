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

Replace `all` with one or more of `voice transcribe ocr cutout cleanup`, or the [tool quality tasks](#tool-quality-metrics) `caption spreadsheet missing-receipts blur-faces translate-subtitles transcribe-hard cutout-hard`. Voice now runs three adapters: `kokoro`, `kitten` and `kitten08` (KittenTTS Nano 0.8 int8, added after the December 11 table). Voice includes Moonshine grading. Without `--run` the command only prints usage. `QA_PORT` defaults to 8978 here, so it does not clash with browser QA on 8937. No server or account is needed. Playwright intercepts the loopback origin, loads synthetic fixtures locally and downloads public model and runtime files over HTTPS. No input goes to a hosted inference service.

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

## Tool quality metrics

The first five tasks have continuous metrics, but on fixtures the shipped models already ace (0% WER, IoU 0.999). Most other tools only had pass/fail sample checks. These tasks add a metric to four more tools, a fifth that shares the OCR adapter, and a harder held-out tier for Transcribe and Cutout so a score has room to move. Five more cover the most-used tools that still lacked one: Image Upscaler, Trace My Toy, Who Said What, Clean Contacts and Find a Screenshot. Every run appends [score records](agent-loop.md#score-records) to `dist/scores/<commit>.jsonl`: check `bench.<task>` for the shipped adapter, with the thresholds in [tool-metrics.mjs](../scripts/bench/tool-metrics.mjs), and `bench.<task>.<adapter>` for a candidate, without them. A failed row records `completed` as fail and each gate as skip.

| Task | Tool (also covers) | Input, built at run time | Metric ([quality.mjs](../scripts/bench/quality.mjs)) |
| --- | --- | --- | --- |
| `caption` | Caption (Clip, Bleep, Edit Audio) | 30 words, each synthesized alone by Kokoro in four voices, trimmed to its sound and placed after a seeded gap; clean and 10 dB | Word timing: words aligned by text, then mean and p95 absolute start and end offset in ms, and the share of words found |
| `spreadsheet` | Spreadsheet | A typed purchase table with fictional merchants; clean, and dense (12 rows, 15 px, stripes, grain) | Cell precision, recall and F1 after aligning rows in order, and exact-row rate |
| `missing-receipts` | Missing Receipts | Four receipts each, clean and small and grainy | The same cell scores on the merchant, date and total the tool extracts |
| `blur-faces` | Blur Faces | The Blur Faces sample's cartoon face drawn at seeded places, sizes, skin and hair tones: one face, a group of four, six small tilted faces | Faces covered (95% of the skin oval under a mask) and mask IoU |
| `translate-subtitles` | Translate Subtitles | 24 Spanish cues with English references in [translate-es-en.json](../scripts/bench/references/translate-es-en.json): everyday, and hard (numbers, idioms, two-line cues) | Corpus chrF (sacreBLEU's default definition, 0–100) |
| `transcribe-hard` | Transcribe | The shipped voice samples joined into 27–55 s clips: two voices at 5 dB white noise, four voices under 3 dB babble, two small-model voices at 0 dB. Cut near pauses with the app's `speechCuts` | WER per clip and pooled |
| `cutout-hard` | Cutout | A subject with 160–220 hair-like strokes 1–3 px wide, on plain and busy ground, and a flat cartoon dog with dark eyes and nose | IoU, alpha MAE, boundary F-score (2 px tolerance) and false holes: holes cut through the subject, gated at 0 on the dog |
| `upscale` | Image Upscaler | Shapes and lines of text drawn at 720 × 540, then shrunk to 240 × 180 by averaging each 3 × 3 block; text-heavy and shape-heavy | PSNR on luminance against the drawing, and its gain in dB over the smooth 3× enlargement the panel starts from (3 px border left out) |
| `trace` | Trace My Toy | A toy of flat ellipses on plain paper, and faded into a grainy gradient with a soft shadow, slightly out of focus | Line precision, recall and F-score (3 px tolerance) of the ink at the panel's default Detail against the borders between colours |
| `speaker-turns` | Who Said What | 12 turns of phrases cut at pauses from the shipped voice samples: a male and a female voice, and two similar female voices at 10 dB white noise | Speaker accuracy: the share of speech, in 10 ms frames, whose A/B label in the panel is right (0.25 s collar at turn edges, A and B may swap) |
| `clean-contacts` | Clean Contacts | Fictional contact CSVs: easy (same email, extra spaces), and messy (also swapped letters, reversed names and three one-letter look-alikes who are other people) | Pair precision of the suggestions, merge recall and their F1 |
| `find-screenshot` | Find a Screenshot (Find the Source) | Ten phone screenshots, each with one line to find; light at 17 px, and crowded and dark at 12 px with a same-topic look-alike before each | Top-1 rate and mean reciprocal rank for remembered words and for related wording |

The newer tasks run the app's own worker programs, built as `infer()` builds them (`compactScript` for ESPCN, TEED and BGE Micro, `workflowModels` for Pyannote), and score the panel's own post-processing from small shared modules: the luminance merge and trace threshold in [photo-detail.js](../src/tools/photo-detail.js), the duplicate rule in [contact-match.js](../src/tools/contact-match.js), the search in [passage-search.js](../src/tools/passage-search.js) and the A/B labels in [speaker-labels.js](../src/tools/speaker-labels.js). Clean Contacts has no model: it lists every pair the rule would suggest if the person kept each pair separate. Find the Source uses the same search and model, so `find-screenshot` covers it. The Caption adapter uses the app's own `alignTokenTimes` and `trimPauses` and its padding of Whisper's word ends. Spreadsheet and Missing Receipts score the app's `tableRows` and `receipt` on the OCR output. Blur Faces uses the app's detector file, threshold and box padding; a test checks that they still match [workflow-images.js](../src/tools/workflow-images.js). The Moonshine adapter now stops at six tokens per second of audio, like the app's runtime; that left the earlier Transcribe scores unchanged.

Measured December 18, 2026 on the shared Apple M5 Max, macOS 27, Chrome 159, application base `8b97679`, `QA_PORT=9117`, under load from other work. Shipped adapter first. Two earlier runs that day gave the same quality numbers.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality |
| --- | --- | ---: | ---: | ---: | --- |
| caption | whisper-words | 29703283 | 7257 | 1464 | 87% / 90% of words found; mean error 171 / 190 ms; p95 741 / 726 ms (clean / 10 dB) |
| spreadsheet | best-int | 4120484 | 1353 | 240 | Cell F1 1.00 clean, 0.83 dense (exact rows 100% / 38%) |
| spreadsheet | fast | 5279562 | 2371 | 143 | Cell F1 1.00 clean, 0.78 dense (exact rows 100% / 46%) |
| missing-receipts | best-int | 4120388 | 1715 | 373 | Field F1 1.00 clean, 0.52 small |
| missing-receipts | fast | 5279575 | 927 | 223 | Field F1 1.00 clean, 0.96 small |
| blur-faces | blazeface | 2346050 | 970 | 10 | Faces covered 1/1, 2/4, 0/6; IoU 0.56, 0.29, 0 |
| translate-subtitles | opus-mt | 119029185 | 15214 | 1233 | chrF 83.9 everyday, 75.5 hard |
| transcribe-hard | moonshine | 25850668 | 4260 | 1200 | WER 13.9% / 72.2% / 141.7%, 75.0% pooled |
| transcribe-hard | whisper | 29703478 | 5773 | 2627 | WER 1.4% / 282.6% / 72.2% |
| cutout-hard | ormbg | 35102705 | 12110 | 7935 | IoU 0.989 / 0.840, boundary F 1.00 / 0.70, MAE 0.010 / 0.049 (plain / busy) |
| cutout-hard | modnet | 11508138 | 4515 | 918 | IoU 0.063 / 0.271, boundary F 0.22 / 0.35 |

The five newer tasks were measured December 18, 2026 on the same machine with Chrome 159, from this change, `QA_PORT` 4610–4619, one task at a time. A second run of each gave the same quality numbers.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality |
| --- | --- | ---: | ---: | ---: | --- |
| upscale | espcn | 2235473 | 6110 | 559 | +1.16 dB text, +1.18 dB shapes over the smooth enlargement (PSNR 25.4 / 31.3 dB) |
| trace | teed | 2243719 | 3641 | 327 | Line F 1.00 plain, 0.97 soft (precision and recall 0.97) |
| speaker-turns | pyannote | 4396705 | 7620 | 815 | Speaker accuracy 100% two voices, 69% similar voices at 10 dB |
| clean-contacts | rules | 0 | 1 | 0 | Pair F1 1.00 easy; 0.56 messy (5 of 8 suggestions right, 5 of 10 merges found) |
| find-screenshot | bge-micro | 23753301 | 9446 | 1245 | Top 1 light 100% words, 100% related; crowded and dark 100% words, 40% related (MRR 0.67) |

What this shows:

- **Caption timing is coarse.** Whisper's word spans run edge to edge, so each word absorbs the 60–240 ms pause next to it. `trimPauses` only trims pauses of 150 ms or more. The largest errors come after a misheard word: "wait for me. The quiet owl" became "wait for the quiet snow", and "quiet" took over the missing word's time.
- **Blur Faces misses small faces.** The short-range detector found the 300 px face but only two of four faces 110–190 px tall, and none of six 50–90 px tilted faces. A missed face is a privacy miss, so this is the first place to look for a better detector or a second pass.
- **Receipt fields need Fast.** On small, grainy receipts the shipped English model got 52% of merchant, date and total fields right and Fast 96%. On the dense table, the shipped model was slightly ahead (0.83 vs 0.78).
- **Noise and many voices break both recognizers.** Under babble or 0 dB noise, Moonshine and Whisper repeat a phrase until the token limit, so WER passes 100%. Moonshine's six-tokens-per-second cap does not stop a loop inside a 25 s chunk.
- **Thin strokes on a busy background are hard for OR-MBG.** It kept every stroke on plain ground (boundary F 1.00) but lost half of the boundary on a checkered one.
- **Similar voices get mixed up.** Who Said What labels a male and a female voice perfectly, but with two similar voices under noise 31% of speech gets the wrong label. Pyannote's class 0 is silence and the speakers came out as ids 2 and 3. The worker's cross-window flip only swaps ids 0 and 1, so it never realigns these speakers between its 10 s windows. That is the first place to look.
- **Clean Contacts misses common typos.** Its rule allows one changed letter, so swapped letters ("Jrodan") and reversed names ("Brennan Blair") are not suggested, while a different person one letter away is.
- **Related wording cannot tell look-alikes apart.** Exact words found every screenshot, even next to a same-topic look-alike. Related wording found 4 of 10 first there, though it found all ten when each topic appeared once.

The tool tasks download about 300 MB, plus about 100 MB of Kokoro to synthesize the caption words; fixture building is outside the cold-byte count. Synthetic inputs are a screen, not a field result. The caption words are synthesized one at a time, so they are cleaner than running speech. The faces are cartoons. Treat the thresholds as regression floors measured on these fixtures, not quality targets. The same limits apply as above: models load on a blank page, not through the app's worker, delivery or compact files.

### Adding a metric to a tool

`npm run new-tool` adds a `todo` entry to `TOOL_METRICS` and a stub at `scripts/bench/references/<id>.json`. [tests/tool-quality.test.mjs](../tests/tool-quality.test.mjs) fails until the entry has:

1. A reference built from a seed. Commit only generators, text or small JSON. Draw images and synthesize audio at run time. No evaluation audio, images or weights in Git. Use fictional names and example domains.
2. A task in `groups` in [run.mjs](../scripts/bench/run.mjs), an adapter in [models.mjs](../scripts/bench/models.mjs), cases in [tool-fixtures.mjs](../scripts/bench/tool-fixtures.mjs), a scorer in `toolScore` in [browser.mjs](../scripts/bench/browser.mjs) and the metric names in [scores.mjs](../scripts/bench/scores.mjs).
3. `tasks`, `reference`, its shipped adapter in `SHIPPED`, and a threshold measured on the shipped model. If there is no sensible gate yet, set `info` to the reason instead.
4. A harder tier the shipped model does not ace.

Tools without a metric are listed in `PENDING`. That list should only shrink.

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

## Background Remover model candidates

Measured December 18, 2026 on the shared M5 Max. The question: can a better model fix the holes the shipped OR-MBG cuts through a dog's eyes, within a download a phone can take?

**Held-out set.** 22 public-domain and CC0 photos from Wikimedia Commons with no identifiable people: dark-eyed dogs and cats on beds, rugs and floors, fur, mugs with handles, chairs, bikes, a glass of water, a product shot and a bike locked to a street stand. One more photo (a golden retriever on a rug, where OR-MBG cuts out both eyes) was used to find the defect and is reported apart. Reference masks come from BiRefNet (full size, fp16), checked by eye; this favors the BiRefNet family, so the hole counts and crops matter more than IoU. The photos, masks and scripts stay outside Git.

**False holes** (`enclosedHoles` in `scripts/bench/quality.mjs`): a clear region enclosed by the subject where at least half the reference is subject, at least 0.05% of the subject's area. A mug handle or the gap between spokes is clear in the reference too, so it does not count.

| Model (license) | Download, gzip | IoU vs reference | Boundary F | False holes (photos with any) | Runs in a browser tab |
| --- | ---: | ---: | ---: | --- | --- |
| OR-MBG q8 (Apache-2.0), shipped | 30.2 MB | 0.761 | 0.640 | 37 (7 of 22) | Yes, 8.2 s on a 12 MP photo (WASM, one thread) |
| BiRefNet lite fp16 (MIT) | 82.2 MB | 0.934 | 0.896 | 2 (2 of 22, thin gaps) | Not tried; 11.6 GB peak in Node |
| BiRefNet lite, int8 weights | 41.1 MB | 0.935 | 0.897 | 2 | No: crashed on WASM and WebGPU; 10.4 GB peak in Node |
| BiRefNet lite, 4-bit MatMul, block 32 | 32.1 MB | 0.935 | 0.899 | 1 | No: crashed on WASM |
| MODNet q8 (Apache-2.0) | 5.2 MB | 0.339 | 0.314 | 17 (7 of 22) | Yes; portraits only |

- **BiRefNet lite is much better on photos.** It keeps the retriever's eyes (OR-MBG: 2 false holes, 0.72% of the dog), keeps mug bodies solid where OR-MBG clears a third of a white mug, and drops the bed, ground and railing that OR-MBG keeps. Paired against fp16 on the held-out photos, the int8 copy ties (mean IoU change +0.0017, 95% interval −0.0012 to +0.0046, 5th percentile −0.0003).
- **But it does not fit in a tab.** Its input is fixed at 1024 × 1024, and the deformable convolutions in its first decoder block build 784 MiB intermediate tensors. ONNX Runtime peaks at 10.4 GB in Node with the memory arena off (12.9 GB with it), against 1.07 GB for OR-MBG. In Chrome 159 on a 12 MP photo the page crashed with the int8 file on WASM (4 GB limit) and on WebGPU, and with the 4-bit file on WASM. The fp16 file runs the same graph and was not tried in Chrome. Shrinking the weights does not change this.
- **It opens flat cartoon features.** On a flat drawn dog (the `pet-flat` fixture), BiRefNet lite cut out both eyes and the nose on white, grey, blue and rug backdrops; OR-MBG and full-size BiRefNet kept them. The fixture now gates `false_holes` at 0.
- **OR-MBG's eye holes come from the model, not the resize.** Every resized copy that kept the retriever's eyes was under 1024 px wide, so the model saw a softened picture. The resize method makes no difference. Exact area averaging, Lanczos, the CLI's cubic resize and the browser canvas all leave both eyes open. The holes are already in the 1024 × 1024 mask, so a better mask upscale cannot remove them. No synthetic drawing reproduced them, so the bench cannot gate them yet.

### Input and post-processing changes tried for the eye holes

Measured December 18, 2026 in Node with the shipped q8 file, on the 22 held-out photos and on 12 full-size pet photos (CC0, 1321 × 2049 to 4096 px). Two of the pet photos show eye holes: the retriever (both eyes) and a grey cat (one eye). None of these changes is safe to ship.

| Change to OR-MBG's input or mask | Held-out IoU | Boundary F | False holes (photos) | Retriever eyes | Cat eye | Cost |
| --- | ---: | ---: | --- | --- | --- | --- |
| Shipped CLI resize (cubic) | 0.762 | 0.643 | 34 (7) | 2 holes | hole | — |
| Exact area average | 0.757 | 0.647 | 36 (7) | 2 holes | hole | — |
| Browser canvas resize (bilinear) | 0.757 | 0.644 | 34 (7) | 2 holes | hole | — |
| Gaussian blur σ 0.6 at 1024 px | 0.772 | 0.653 | 42 (8) | fixed | hole | ~20 ms |
| Mirror and average (two runs) | 0.766 | 0.668 | 45 (8) | 1 hole | hole | 2× run |
| Letterbox to square | 0.43–0.88 on the retriever alone | | | 3–4 holes | | — |
| Gamma, lift or lower contrast | | | | 2–3 holes | hole | — |
| IS-Net general-use fp32 (Apache-2.0), same size and input | 0.869 | 0.841 | 20 (10) | fixed | fixed | 179 MB fp32 |

- **Blur and mirroring are unstable.** On full-size photos, σ 0.6 cleared about 37% of a cat lying on a bed and part of a dog's head. Gamma or contrast changes did the same to the dog photo. The model is brittle to small input changes, so a pre-filter trades one hole for a missing animal.
- **A refill cannot tell an eye from a real gap.** Holes enclosed by a thick, solid ring include both eyes and gaps in a bike frame, a headphone band and a chair. Colour does not separate them: the retriever's eye is 3 RGB levels from the nearest background pixels, a dark bookcase. A rule that fills dark holes would also fill a white mug's handle against a dark wall.
- **IS-Net general-use is the closest same-cost option, but not a clean swap.** It is the same architecture and input as OR-MBG, at about the same speed (0.5 s per photo in Node). It keeps both eyes and makes glass, mugs and a teapot nearly exact (IoU 0.62–0.75 → 0.99). But it turns the bodies of a long-haired black dog and a grey French bulldog puppy half transparent (IoU 0.965 → 0.599 on the black dog). It cuts new holes in a greyhound and a terrier. It needs its own quantized file, a mirror upload and the paired check in [model compression](model-compression.md) before it could ship.
- **IS-Net as a second opinion inside holes is the strongest lead.** Keep OR-MBG's mask, but fill an enclosed hole (up to 2% of the subject) where IS-Net's mean alpha is at least 0.5. On the held-out photos, false holes fall from 34 to 9. Real holes stay at 102 in total: one headphone gap filled, one bike gap gained. IoU rises from 0.762 to 0.766 and boundary F from 0.643 to 0.649. It closes both eye cases and leaves the black dog and the bulldog as OR-MBG drew them. It costs a second model run (about 5 s more on the website) and a second download. This was measured with the fp32 file only.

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

## Background Remover second opinion

Shipped on the branch that adds [`src/tools/cutout-holes.js`](../src/tools/cutout-holes.js). OR-MBG cuts false holes through some subjects, such as both eyes of a golden retriever in front of a dark bookcase and one eye of a grey cat. The holes are already in its 1024 × 1024 mask. After OR-MBG, the worker looks for clear regions (alpha under 128) that the subject fully encloses, from 0.05% to 2% of the subject and at least 16 px. Only then does it load IS-Net general-use (Apache-2.0, [pinned](../src/tools/model-files.json) as `IS-Net`) and fill each hole where IS-Net's mean alpha is at least half, taking the larger alpha per pixel and reaching up to 3 px into the hole's soft rim. A hole IS-Net also sees as clear stays clear. Any failure keeps OR-MBG's mask. Phones and tablets skip the second pass until a physical device has been tried. The CLI and local MCP run the same functions.

Measured December 18, 2026 in Node (ONNX Runtime, same 1024 px input as the CLI) on the 22 held-out photos and 18 full-size photos (CC0, 824 px to 23 MP, 14 pets and 4 products). The photos, reference masks and scripts stay outside Git.

| | OR-MBG alone | With the second opinion |
| --- | --- | --- |
| Held-out false holes (photos with any) | 37 (7) | 10 (5) |
| Held-out real holes kept | 107 | 105 (a headphone-band gap and a bike-stand gap filled) |
| Held-out IoU / boundary F vs reference | 0.7606 / 0.640 | 0.7641 / 0.644 |
| Retriever eyes, grey cat eye | 2 holes, 1 hole | 0, 0 |
| Enclosed holes left on the 18 full-size photos | 35 | 20, none through a pet (rug, bedding, floor and lamp-fringe gaps checked by eye) |
| Photos that load IS-Net | none | 13 of 22 held-out, 12 of 18 full-size |

- **What is left.** Bike frames, where IS-Net also sees the gap as clear, and white mug or teapot bodies that OR-MBG clears wholesale (16% and 52% of the subject), over the 2% cap. Without a cap, held-out IoU rises to 0.784 and false holes fall to 8 with real holes unchanged; that needs more photos before the cap moves.
- **Trigger rate.** The held-out and pet sets lean hard (bikes, chairs, mugs, pets on rugs), so most of them trigger. Plain studio shots and pets on plain floors do not.
- **Compact copy.** IS-Net's FP32 file is 178.6 MB (163.8 MB gzip). [`scripts/compress/tdk-rows.mjs`](../scripts/compress/tdk-rows.mjs) stores one 8-bit step per output row with rANS-coded indices: 38.6 MB, 7.0 bits per weight, weight SNR 35.2 dB. Paired against FP32 on all 40 photos, every one of 161 hole decisions is the same (largest gap in a hole's mean alpha 11 of 255), and the final cutout IoU change is 0 (95% interval −0.00001 to 0). IS-Net's own IoU against the reference ties (−0.0017, interval −0.0045 to +0.0011). A 7-bit copy (33.0 MB) also agreed, with less margin (gap 28); a 6-bit copy (27.4 MB) flipped 3 holes.
- **Bench gate.** `cutout-hard` now runs the app's own cutout worker and has a `pet-dark` case: the flat cartoon dog drawn at 1024 px on a brown backdrop the colour of its eyes. OR-MBG alone cuts both eyes out there; `false_holes.pet-dark` is gated at 0. Drawn at 512 px and upscaled, the holes came and went with the resize kernel, so the case is drawn at the model's size.
- **Memory.** ONNX Runtime's WASM build, one thread, the same build the site loads: OR-MBG then IS-Net in one heap peaked at 1.66 GB resident in Node, against 1.28 GB for OR-MBG alone. The native CLI build is heavier: a CLI run that loads IS-Net peaks at 5.5 GB with its memory arena off (6.1 GB with it), against 1.2 GB without the second pass.

## Audio Enhancer

Measured December 18, 2026 on the shared M5 Max under heavy load, with the CLI (`tooldrawer clean-audio`, the same RNNoise build and mix as the website). Input: a 22-second synthetic voice memo (Kokoro `af_heart`) with one second of lead-in and tail, mixed with five noises at 0, 5, 10 and 20 dB SNR, and three synthetic rooms (RT60 0.4, 0.6 and 0.8 s at direct-to-reverberant ratios of +6, 0 and −6 dB). Words were checked with Parakeet TDT 0.6B v3 as an independent listener. Its WER on the clean memo is 0.155, mostly from spelling out the name. DeepFilterNet3 (default settings, CPU) ran on the same files for comparison.

| Input | Noise floor drop, before → now | Parakeet WER: noisy, before, now, DeepFilterNet3 |
| --- | --- | --- |
| Pink noise, 0 dB | 45.7 → 38.9 dB | 0.155, 0.172, 0.207, 0.241 |
| Fan hum, 0 dB | 41.6 → 36.9 dB | 0.121, 0.138, 0.138, 0.121 |
| Street, 5 dB | 44.9 → 39.4 dB | 0.155, 0.172, 0.172, 0.155 |
| Keyboard, 10 dB | 57.3 → 57.3 dB | 0.121, 0.121, 0.121, 0.121 |
| Chatter, 5 dB | 4.0 → 2.9 dB | 0.155, 0.362, 0.224, 0.379 |
| Echoey room, 0 dB DRR | 12.2 → 10.9 dB | 0.155, 0.241, 0.190, 0.155 |
| Far from the mic, −6 dB DRR | 13.7 → 12.1 dB | 0.155, 0.362, 0.138, 0.155 |

On steady noise RNNoise clears more noise than DeepFilterNet3 and keeps the same words. In echo and chatter it removed parts of the words. Where RNNoise reports a voice, the [voice mix](../src/tools/voice-mix.js) now keeps a tenth of the original (−20 dB) under the cleaned track and fades it out over about 200 ms. A frame RNNoise cleared below about −54 dBFS gets no mix, so pauses stay 37–57 dB quieter than the input on steady noise and Shorten pauses still finds them. Without that rule the mix leaked into pauses and Shorten pauses found none on the fan, pink-noise and noisy speech fixtures. Speech level and the 4–8 kHz band stay within 1 dB of the clean reference on steady noise, and every output keeps the input's exact sample count. Chatter is still beyond this model: neither option cleans it.

A 30-minute file took 114 s in desktop Chrome under the same load, and the saved WAV was exactly 1,800.0 s. The CLI used about 1.5 GB of memory for it.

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
