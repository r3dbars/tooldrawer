# Local model scorecard

How good and how fast the models in ToolDrawer are, and how to measure them again. Every tool on the [website](https://tooldrawer.app/tools) has at least one benchmark task.

## Reproduce

Use Node 24, npm and installed Google Chrome. From the repository root run these commands on an idle machine.

```sh
npm ci
QA_PORT=8978 npm run bench:models -- --run all
QA_PORT=8978 node scripts/bench/scorecard.mjs
```

`all` runs `voice`, `transcribe`, `transcribe-hard`, `cutout`, `cutout-hard`, `cleanup`, `upscale` and `reframe-video`. Allow about 300 MB of downloads. To run one task, name it instead. `add-captions` and `edit-video` run only by name, because each repeat downloads about 547 MB or 580 MB. [tool-metrics.mjs](../scripts/bench/tool-metrics.mjs) lists every task and the models it compares. The inputs are synthetic. Models and runtimes come from public hosts.

The models run one after another, each in a disposable Chrome with a deadline of 3 minutes (8 for `voice`, 30 for `edit-video`). Avoid other benchmarks during the run. Inspect `dist/bench-8978/results.json` for raw trials, input hashes, transcripts, scores and environment. Each run replaces that port's report. Errors cause a nonzero exit. `scorecard.mjs` also exits nonzero on a report with missing or nonfinite scores. The unit tests cover the scoring code and the task list, not the models.

### Remove Fillers & Pauses

Run `npm run build:ui`, then `QA_PORT=8979 npm run bench:models -- --run edit-video --repeat 5 --shipped`. Each repeat starts with an empty Chrome profile and downloads about 580 MB. The profile is on disk, so the later analyses in that repeat reuse the saved model.

The [three synthetic cases](../scripts/bench/references/edit-video.json) cover a single voice, a noisy conversation and speech that should stay intact. The first noisy fixture pronounced the isolated fillers like “dumb” and “luh”. We switched the respondent to a voice checked by ear. It also speaks in the clean case, so the two cases share a speaker. The noisy conversation is informational. The clean and leave-alone cases have pass criteria. We tuned the pause guards using the quiet reply in the third case and a false start in an interview. Use these cases to catch regressions. They cannot establish accuracy on new speakers.

[Cut scoring](../scripts/bench/tasks/edit-video-refs.mjs) checks how much of each known filler and pause remains, how much wanted speech was cut and whether a selected sentence was removed. The browser QA and parity tests separately decode the exports and check the picture and sound.

### Add Captions

Run `npm run build:ui`, then `QA_PORT=8979 npm run bench:models -- --run add-captions --repeat 5 --shipped`. It uses the same speech model as Remove Fillers & Pauses.

The task hears 12 words of a [synthetic podcast sample](../public/examples/podcast.mp3), once almost clean (noise 45 dB below the speech) and once in loud noise (3 dB). It scores the words, and how many milliseconds the start and end of each word are off. The [reference times](../scripts/bench/references/add-captions.json) are approximate.

### Reframe Video

`QA_PORT=8979 npm run bench:models -- --run reframe-video --repeat 5 --shipped` measures the framing decisions only. It loads no model and downloads nothing. For the speed of the models see [Reframe Video on the GPU](#reframe-video-on-the-gpu).

The [three made-up talks](../scripts/bench/references/reframe-video.json) draw who speaks when, where each face sits and how sure the speaker scores are from a seed. The [task](../scripts/bench/tasks/reframe-video-refs.mjs) gives those boxes and scores to the panel's own [planner](../src/tools/reframe-video/planner.js). It then checks how much of the time a crop holds the speaker's whole face, how late each cut to a new speaker is and how many cuts go to someone without the floor. `clean` has two people and clear scores. `hard` has three people, short turns, remarks, hidden faces and weak scores. `walk` has one person walking across the picture.

**These numbers do not show how well the models find faces or speakers.** The repository holds no footage of real faces, so finding a face, following it through a scene and telling who speaks still need a check on real videos. Do not quote these scores as accuracy on real footage.

The stored noise was measured before the tool was merged, so its commit id is not in this history. Measure it again after any planner change.

### Saved media for Find Video Moments and Remove Background Music

Set `TOOLDRAWER_BENCH_MEDIA_DIR` to the directory containing the cleared fixtures. Separate multiple directories with the platform path delimiter (`:` on macOS). The [loader](../scripts/bench/local-media.mjs) checks SHA-256 for every file and byte counts for audio. A missing or changed file blocks its case.

For [Find Video Moments](../scripts/bench/references/find-moments.json), the interview uses eight MP4 clips. The synthetic case still uses repository images.

For [Remove Background Music](../scripts/bench/references/remove-music.json), use the audio directory from fixture suite v1.0.0. Keep the mix, voice and music WAVs for both `music-voice-0db-standard` and `music-voice-neg3db-difficult` together. The reference windows come from the suite manifest. The pauses case places two excerpts of the pinned repository recording `af_heart-draft.mp3` over the saved standard music stem. Keep results separate from earlier runs that used generated beds.

Check availability offline without running inference or writing scores. Expect three ready cases and seven verified files including the repository recording.

```sh
export TOOLDRAWER_BENCH_MEDIA_DIR="$HOME/tooldrawer-media/audio"
node --input-type=module <<'JS'
import { resolveLocalBenchMedia } from "./scripts/bench/local-media.mjs";
const { statusByCase, verifiedFiles } = resolveLocalBenchMedia("remove-music");
console.log(statusByCase, verifiedFiles.size);
if (verifiedFiles.size !== 7 || !["0db", "neg3db", "pauses"].every(k => statusByCase[k]?.ready)) process.exitCode = 1;
JS
```

### What the benchmark cannot measure

`bench:models` serves a blank page, not the app ([run.mjs](../scripts/bench/run.mjs)). Shipped adapters run the app's own worker programs where it can load them. Text to Speech and Speech to Text run the engine worker the panels start (`engineScript` in [engine-runtime.js](../src/tools/engine-runtime.js)), with its verified delivery and compact Kokoro decoder. So `bench.voice` cold bytes show the compact download, about 38.9 MB. What still differs from a visit: every run starts with an empty Cache Storage and IndexedDB, and the models run on the CPU. They use one thread, except for Remove Fillers & Pauses and Add Captions, which can use several. Candidates (Kitten, Whisper, MODNet, Jitsi) and RNNoise keep their own page loaders, without the compact decoder.

So **for candidates, cold bytes cannot show savings from compact or gzip delivery**. Treat their column as upstream bytes for the adapter, not what a user downloads. To measure delivery, test through the app: [kokoro-compact.spec.mjs](../tests/qa/kokoro-compact.spec.mjs) checks the compact download and its fallback, and the [gzip delivery benchmark](#gzip-delivery-benchmark) times transfers. Use `bench:models` for quality and compute time only.

`upscale` scores Real-ESRGAN general v3, the same model the website, chat panels and the command line share. The website can also run it on the GPU; the bench stays on the CPU.

A lossy model (quantized, pruned or re-encoded) also needs more than this small fixture set. Judge it on held-out inputs that were not used to tune it, compared pair by pair with the shipped file. See [model compression](model-compression.md).

### Local CLI and stdio speech reuse

[`local-speech.mjs`](../scripts/bench/local-speech.mjs) times Kokoro on this computer in four buckets: a cold cache, a new process with files already on disk, a different script in a warm process, and a replay of the same script. It records time to the first playable sentence and to the complete WAV. Replay is not fresh generation.

```sh
npm run bench:local-speech
npm run bench:local-speech -- --repeats 5 --json
npm run bench:local-speech -- --cold
```

`--cold` downloads into a throwaway cache once. Default repeats are 3, which is exploratory. Targets in [the runtime plan](local-runtime-plan.md#decision-rules): five seconds for cold speech, one second for a different script on a warm model.

### What a person waits for on the website

[`web-latency.mjs`](../scripts/bench/web-latency.mjs) times the real app in installed desktop Chrome with its real GPU. It covers Text to Speech, Speech to Text, Background Remover, Clean Up Audio and Image Upscaler. It records when the page is ready, the first result on a later visit, repeats in the same tab, how long the page was blocked and a hash of the transcript or picture. It does not hash audio.

```sh
npm run dev -- --port 8961            # in another terminal
node scripts/bench/web-latency.mjs --base http://127.0.0.1:8961 --label new
node scripts/bench/web-latency.mjs --tools cutout --input cutout=photo.jpg --cold --choose 4000 --label choose
node scripts/bench/web-latency.mjs --tools voice --pause 1000 --label pause
npm run loop:slot -- run --owner "website benchmark" -- node scripts/bench/web-latency.mjs --tools upscale --off webgpu --cold --resources --visits 3 --repeats 3 --label app
```

Results go to `dist/web-latency/<label>.json`. Each tool gets a new browser profile, and its first visit fills the caches. Use synthetic files.

- **`--cold`** includes the first visit in the report. The tool can download models even without this flag. Each invocation gives one cold observation per tool. Use a new label for each independent run.
- **`--resources`** adds raw visits and jobs on a loopback HTTP site. Use it on both builds when comparing them because polling adds work. Keep the served build revision with each report. `resources.runner` identifies the checkout running the benchmark, which can differ from the server.
- **`--choose <ms>`** presses Choose, takes that long to pick the file, and times the wait from the pick. With `--cold` it shows how much of the download the picker hides. The image tools and Clean Up Audio need an `--input` file for it. Without one they open the sample and ignore the option. Speech to Text uses its bundled clip. Text to Speech has no Choose.
- **`--pause <ms>`** is for Text to Speech: the time between writing a script and pressing Play. The default is 0, which presses Play before any early speech exists. Rendering starts after a 400 ms pause, so allow about 1000.
- **`--off webgpu`** hides the GPU, to time the CPU path of the same build.

Read `resources.visits` in order. `ready` is the elapsed time from navigation until the input control appears. Each visit has a first job in a fresh tab, either `cold` in an empty profile or `return` in the same profile. Later jobs in that tab are `warm`. These labels describe the procedure. Check for repeated transfers before concluding that a cache worked.

- `ms` runs from Play, sample click or file selection until speech playback starts in the browser, the transcript can be copied, or the result's Save button is available. `export_ms` waits for Copy or Save, including Save WAV after streaming speech. `navigation_to_result_ms` on the first job includes the configured pauses and automation time. Playback scheduling cannot establish audible onset. Check audio and exported files separately.
- `download.bodyBytes` sums HTTPS response bodies across the browser context, including workers, runtime and fallback requests. The first job starts tracking before navigation, repeats before resetting the tool. Tracking ends when the job returns with export available, before hashing the output. The local HTTP page is excluded. `page_kb` is an earlier page snapshot. Keep it separate. `spanMs` spans the first request through the last finish, including gaps. A request-free repeat records zero observed bytes and no span. Failed, unfinished or unmeasurable requests and a cold visit with no requests leave the total and span null. `gaps.measuredBytes` is a lower bound. Inspect `byHost` for unexpected traffic.
- `renderer` samples Chrome renderer RSS before and after the same job and about every 125 ms. Compare `baseMiB`, `peakMiB`, `deltaMiB` and `endMiB` alongside `samples` and `missed`. This can miss brief peaks and count shared pages twice. It excludes the GPU process. Unsupported measurements are null. A prior output may still occupy memory when the next job starts.
- Compare timings only with matching inputs and successful outputs. The upscaler now hashes the enhanced canvas. Earlier reports hashed the original. Text to Speech rotates through six scripts, so long runs may replay one.

**Compare timings only from the same machine and the same hour.** They move with whatever else the machine and network are doing. On December 22, 2026 one unchanged build, measured twice six minutes apart on the shared M5 Max, gave Clean Up Audio repeat medians of 287 and 503 ms. Serve the old and new builds on two ports and alternate them for at least three rounds. Report the medians and the spread. Do not compare a new run with a number on this page. Output hashes, bytes and request counts do not depend on load, so prefer them where they answer the question.

[`soak.mjs`](../scripts/bench/soak.mjs) runs many jobs in one tab for about an hour, to see whether the tools stay fast and give their memory back. It needs a Mac and a folder of synthetic files. `--help` lists the options.

## Measurements

Measured December 11, 2026 (Chicago) on a shared Apple M5 Max, macOS 27, Chrome 159.0.8154.58, Node 24.21.0, application base `ce601d4`. Shipped option first in each pair. Speech recognition scores follow clean / 10 dB / 0 dB and cleanup follows 10 dB / 0 dB. The small sample screens candidates for follow-up. The app has compressed its model files since, so most downloads are smaller now. The newest medians of five repeats are in [noise.json](../scripts/loop/noise.json).

| Task | Adapter | Cold bytes | First ms | Repeat ms | RSS Δ MiB | Quality |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| voice | kokoro | 96891677 | 20841 | 3872 | 810 | Round-trip WER 0.0% (0/25) |
| voice | kitten | 26376026 | 5601 | 1191 | 425 | Round-trip WER 8.0% (2/25) |
| transcribe | moonshine | 37831983 | 4395 | 177 | 823 | WER 0.0 / 0.0 / 50.0% |
| transcribe | whisper | 48750222 | 6098 | 1168 | 1609 | WER 0.0 / 0.0 / 41.7% |
| cutout | ormbg | 50080012 | 13753 | 7395 | 1403 | IoU 0.999, MAE 0.0025 |
| cutout | modnet | 12355152 | 5269 | 794 | 625 | IoU 0.101, MAE 0.2857 |
| cleanup | rnnoise | 3163438 | 597 | 203 | 45 | Aligned gain 5.7 / 12.0 dB |
| cleanup | jitsi | 101435 | 127 | 41 | 13 | Aligned gain 5.1 / 9.6 dB |

### What won on these fixtures

- **Voice: Kokoro for intelligibility, Kitten for cost.** Kitten transferred 73% fewer bytes and generated the first prompt in about a third of the repeat time. Moonshine dropped “noon” and read “plates” as “play” on Kitten. Both produced non-silent PCM with zero clipped samples. Listen for lost endings before considering the smaller model.
- **Transcribe: Moonshine.** Both were exact on clean and moderate noise. Whisper made one fewer error at 0 dB (5 vs 6), at over six times the repeat latency and nearly twice the measured memory increase.
- **Cutout: OR-MBG.** MODNet's lower cost came with poor mask overlap on this mug. This test says nothing about portrait quality.
- **Cleanup: shipped RNNoise for aligned gain.** Raw gains were −12.1 / −2.0 dB vs Jitsi +5.1 / +9.7 dB. Both shipped outputs still lagged by 480 samples (10 ms), Jitsi by zero. The follow-up below covers the fix in [sound.js](../src/tools/sound.js). Jitsi is smaller and faster but loses over 2 dB of aligned gain at 0 dB.
  - The two-frame flush in the app and benchmark compensates the 960-sample delay of the pinned Shiguredo build. A local Chrome rerun on 2026-12-17 measured zero lag, no clipping and raw gains of +5.7 dB and +12.0 dB on the same two noise levels. Four browser exports (street, podcast, story and JFK) each kept the decoded sample count. Their strongest correlation with the original moved from 480 samples to zero. The [export check](../tests/qa/craft-clean.spec.mjs) compares zero lag against a one-frame slip with a noisy speech fixture.

### How to read the numbers

- **Scope.** Model calls in desktop Chrome with touch and a 390 × 844 mobile viewport, WebGPU hidden and no cross-origin isolation, so WASM runs on one thread. The pages for Remove Fillers & Pauses and Add Captions are isolated and can use several. The app's own page, playback, export, chat hosts, WebGPU and physical phones remain untested here. No battery estimate without reliable per-workload instrumentation.
- **First** starts just before library import and ends at the first whole sentence of PCM, transcript, alpha plane or cleaned clip. Fixture construction and decoding are excluded. **Repeat** is the median of three more inferences on that input with the loaded model. It excludes UI take caches and page reloads. **Cold** sums Playwright HTTPS response body bytes through first output, including runtime, weights and voice. Origins, compression and network conditions vary. One cold trial per candidate is directional.
- **Memory** is the increase over pre-load renderer RSS, summed across this Chrome instance's renderers via CDP and `ps`, sampled about every 125 ms through the extra quality cases. Sampling can miss short peaks, counts shared pages and excludes other processes. Do not interpret desktop RSS as a phone memory limit.
- **Quality** uses the [synthetic fixtures](../scripts/bench/fixtures.mjs). Each pair must match input SHA-256s. Voice uses three prompts, 24 kHz mono at default speed, resampled to 16 kHz for a separate Moonshine pass after timing. Word error rate (WER) pools edits over 25 words, ignoring case, punctuation and digit formatting for three and twelve. It cannot judge naturalness or separate synthesis errors from recognizer errors. Transcribe uses the same 12 words of [Kokoro narration](../public/examples/story.mp4) clean and with seeded white noise at 10 and 0 dB signal-to-noise ratio (SNR). No word timestamps requested.
- Cutout averages foreground intersection over union (IoU at alpha ≥128) and absolute alpha error (0–1) for a drawn mug against plain and striped backgrounds. Cleanup uses the narration at 48 kHz and the two noise levels. SNR gain compares to the clean waveform, without fitting gain. After the app's one-frame flush, also test 0, 10 and 20 ms residual delays over a common window excluding the final 20 ms.
- **What the scores miss.** Word error rate treats only 3 and 12 as words, so "four" against "4" counts as a wrong word. (The seeded Voice passages, Remove Fillers & Pauses and Add Captions spell numbers out first.) It drops every letter outside a to z, so a lost 李 costs nothing. One wrong word in the 12-word Transcribe clip is 8.3 points. A mean hides one bad picture: 29 perfect masks and one blank one still average IoU 0.967, above the 0.95 gate. The check for silent audio runs before export, so a clip that peaks at 0.00002 passes and saves as silence.

## Tool quality metrics

The shipped models already do so well on the fixtures above (WER 0 on clean speech, cutout IoU 0.999) that a better model could hardly show it. So Speech to Text and Background Remover also have a harder task, and Text to Speech has [harder passages](#three-tools-through-the-apps-code).

| Task | Tool | Input, built at run time | Metric ([quality.mjs](../scripts/bench/quality.mjs)) |
| --- | --- | --- | --- |
| `transcribe-hard` | Speech to Text | The shipped voice samples joined into 27–55 s clips: two voices at 5 dB white noise, four voices under 3 dB babble, two small-model voices at 0 dB. Cut near pauses with the app's `speechCuts` | WER per clip and pooled |
| `cutout-hard` | Background Remover | A subject with 160–220 hair-like strokes 1–3 px wide, on plain and busy ground, and a flat cartoon dog with dark eyes and nose | IoU, alpha MAE, boundary F-score (2 px tolerance) and false holes: holes cut through the subject, gated at 0 on the dog |
| `upscale` | Image Upscaler in chat panels and the command line | Shapes and lines of text drawn at 960 × 720, then shrunk to 240 × 180 by averaging each 4 × 4 block; text-heavy and shape-heavy | PSNR on luminance against the drawing, and its gain in dB over the smooth 4× enlargement the panel starts from (3 px border left out) |

`upscale` runs the app's own worker program (`compactScript`) and the panel's default RGB blend at Detail 100 in [photos.js](../src/tools/photos.js). Rows saved before December 28, 2026 used Detail 50.

Every run appends [score records](agent-loop.md#score-records) to `dist/scores/<commit>.jsonl`: check `bench.<task>` for the shipped adapter, with the thresholds in [tool-metrics.mjs](../scripts/bench/tool-metrics.mjs), and `bench.<task>.<adapter>` for a candidate, without them. A failed row records `completed` as fail and each gate as skip. A row that finished but left a gated metric without a value (a case it did not produce, or not a number) records that gate as fail.

Measured December 18, 2026 on the shared Apple M5 Max, macOS 27, Chrome 159, under load from other work. The first four rows are from application base `8b97679`. Shipped adapter first. Every task ran at least twice and gave the same quality numbers.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality |
| --- | --- | ---: | ---: | ---: | --- |
| transcribe-hard | moonshine | 25850668 | 4260 | 1200 | WER 13.9% / 72.2% / 141.7%, 75.0% pooled |
| transcribe-hard | whisper | 29703478 | 5773 | 2627 | WER 1.4% / 282.6% / 72.2% |
| cutout-hard | ormbg | 35102705 | 12110 | 7935 | IoU 0.989 / 0.840, boundary F 1.00 / 0.70, MAE 0.010 / 0.049 (plain / busy) |
| cutout-hard | modnet | 11508138 | 4515 | 918 | IoU 0.063 / 0.271, boundary F 0.22 / 0.35 |
| upscale | espcn | 2235473 | 6110 | 559 | +1.16 dB text, +1.18 dB shapes over the smooth enlargement (PSNR 25.4 / 31.3 dB) |

What this shows:

- **Noise and many voices break both recognizers.** Under babble or 0 dB noise, Moonshine and Whisper repeat a phrase until the token limit, so WER passes 100%. Moonshine's six-tokens-per-second cap does not stop a loop inside a 25 s chunk.
- **Thin strokes on a busy background are hard for OR-MBG.** It kept every stroke on plain ground (boundary F 1.00) but lost half of the boundary on a checkered one.

Synthetic inputs are a screen, not a field result. Treat the thresholds as regression floors measured on these fixtures, not quality targets.

### Three tools through the app's code

Text to Speech, Speech to Text and Background Remover are scored on the app's own code ([tasks/legacy.mjs](../scripts/bench/tasks/legacy.mjs)):

- **Text to Speech:** the panel's `splitSentences`, then one request per sentence, in the chosen voice, to the engine worker program that `engine.js` starts (`engineScript` in [engine-runtime.js](../src/tools/engine-runtime.js)). The program carries the verified and compact Kokoro delivery, so the bench hears the compact model people download. Moonshine grades the audio through the same engine and the Speech to Text panel's cuts. Seeded passages from [references-legacy.mjs](../scripts/bench/references-legacy.mjs) are scored on the words a listener hears (`speakable`: "$42.50" and "forty two dollars fifty cents" match).
- **Speech to Text:** the panel's `speechCuts`, then each chunk through the engine worker, trimmed.
- **Background Remover:** the cutout worker (`pipelineScript`) on the photo as PNG, scored on the alpha of the PNG it returns. That PNG snaps faint alpha to 0 and 255, so `alpha_mae` is 0.0012 here and 0.0025 in the December 11 table, with the same model.

`roundtrip_wer` pools the three fixed sentences. Each seeded case has its own key, with its seed. [tool-quality-legacy.test.mjs](../tests/tool-quality-legacy.test.mjs) fails if a panel and the bench stop sharing a call site or a setting, such as the engine's CPU weights, the panel's sentence requests, chunk trimming or the cutout alpha snap.

Measured December 19, 2026 (UTC) on the shared Apple M5 Max, macOS 27, Chrome 159, at `f6752da`, in a heavy-job slot: five separate repeats with `--repeat 5 --shipped`. Every quality value was the same in all five.

| Task | Case (seed) | Median of 5 | Gate |
| --- | --- | --- | --- |
| voice | three fixed sentences | WER 0 | ≤ 0.05 |
| voice | everyday passage (611) | WER 0 | ≤ 0.05 |
| voice | hard passage, default voice (612) | WER 5.6% (6 of 107 words) | ≤ 0.10 |
| voice | hard passage, George (612) | WER 4.7% (5 of 107) | ≤ 0.10 |
| voice | cost | 38.9 MB cold, first 8.4 s | none |
| transcribe | clean / 10 dB / 0 dB | WER 0 / 0 / 50% | clean ≤ 0.05 |
| transcribe-hard | two voices / babble / small voices | WER 13.9% / 72.2% / 141.7% | two voices ≤ 0.20, pooled ≤ 0.85 |
| cutout | mugs | IoU 0.9993, alpha MAE 0.0012 | IoU ≥ 0.95 |
| cutout-hard | hair / busy hair / flat dog | IoU 0.989 / 0.840 / 0.999 | hair boundary F ≥ 0.95, busy hair IoU ≥ 0.80, dog false holes 0 |

In the hard passage, the panel's sentence split ends a piece after "Ave." and "Rd.", so Kokoro gets "…913 Briarwood Ave." and "had moved to…" as two requests. In what Moonshine hears back, "Rd." comes back as "R.D.", "Lindqvist" as "Lindfisk", and "14th" as "14". Which model made each slip is not separated here. Listen to the clips before changing either.

### The metric bar

Every tool's metric must meet the same bar, checked from code and the committed noise table by [metric-bar.mjs](../scripts/bench/metric-bar.mjs) and [tests/metric-bar.test.mjs](../tests/metric-bar.test.mjs):

1. **Listed:** a `TOOL_METRICS` entry with a task. `PENDING` does not count.
2. **Seeded:** its `reference` exists and names a seed, either a generator whose cases carry one or JSON with seeds.
3. **Tiers:** at least two measured tiers (case names, or a `-hard` task), and the tool scores worse on one of them, so a score has room to move. Tiers are read from `scripts/loop/noise.json`, so a tier counts only once it has been measured 5 times.
4. **Gated:** each task lists its shipped adapter first in `GROUPS` ([tool-metrics.mjs](../scripts/bench/tool-metrics.mjs)), and the entry has a numeric threshold, or an `info` reason listed in `INFO_REASONS`.
5. **Shared:** the bench imports the module the panel imports, and a test names it (listed in `SHARED` in metric-bar.mjs). This checks imports only: it does not prove that the panel and the bench call the module with the same arguments.
6. **Noise:** every gated key has at least 5 measured repeats.
7. **Mapped:** `scores.mjs` produces every threshold's metric, in the direction the threshold reads.

Nothing binary may sit under `scripts/bench`. A tool that misses a point is listed in `KNOWN_GAPS` with exactly the points it misses and why; the test fails when a listed point is met or an unlisted one is missed. That list should only shrink. After changing a metric, the noise table or the gaps, run `node scripts/bench/metric-bar.mjs --write` to regenerate the table below.

<!-- metric-bar:start (generated by node scripts/bench/metric-bar.mjs --write) -->

11 of 11 tools meet the bar.

| Tool | Task(s) | Tiers measured (hard in bold) | Gates | Shipped adapter | Shared module (import check only) | Noise n | Status |
| --- | --- | --- | ---: | --- | --- | ---: | --- |
| voice | voice | voice, voice:everyday, **voice:hard**, voice:hard-second-voice | 4 | kokoro | engine-runtime.js, voice-sentences.js | 5 | Meets the bar |
| transcribe | transcribe, transcribe-hard | transcribe-hard, transcribe-hard:four-voices-babble-3db, **transcribe-hard:small-voices-0db**, transcribe-hard:two-voices-5db, transcribe:0db, transcribe:10db, transcribe:clean | 3 | moonshine, moonshine | engine-runtime.js, transcribe-chunks.js | 5 | Meets the bar |
| clean-audio | cleanup | cleanup:0db, **cleanup:10db** | 1 | rnnoise | voice-mix.js | 5 | Meets the bar |
| cutout | cutout, cutout-hard | cutout, cutout-hard:hair, **cutout-hard:hair-busy**, cutout-hard:pet-dark, cutout-hard:pet-flat | 5 | ormbg, ormbg | inference.js | 5 | Meets the bar |
| edit-video | edit-video | edit-video:clean, edit-video:leave-alone, **edit-video:noisy-pair** | 7 | cohere-nano | analyze.js, cuts.js, edits.js | 5 | Meets the bar |
| add-captions | add-captions | add-captions:clean, **add-captions:noisy** | 2 | cohere-words | analyze.js | 5 | Meets the bar |
| reframe-video | reframe-video | reframe-video:clean, **reframe-video:hard**, **reframe-video:walk** | 7 | framing-planner | planner.js | 5 | Meets the bar |
| find-moments | find-moments | **find-moments:interview**, find-moments:synthetic | 2 | tinyclip-40m-32 | core.js | 5 | Meets the bar |
| identify-speakers | identify-speakers | **identify-speakers:three_speaker**, identify-speakers:two_speaker | 2 | nemotron-3-diarization | core.js | 5 | Meets the bar |
| remove-music | remove-music | remove-music:0db, **remove-music:neg3db**, remove-music:pauses | 2 | scnet | core.js | 5 | Meets the bar |
| upscale | upscale | upscale:shapes, **upscale:text** | 2 | espcn | photo-detail.js | 5 | Meets the bar |

<!-- metric-bar:end -->

### Adding a metric to a tool

`npm run new-tool` adds a `todo` entry to `TOOL_METRICS` and a stub at `scripts/bench/references/<id>.json`. [tests/tool-quality.test.mjs](../tests/tool-quality.test.mjs) fails until the entry has:

1. A reference built from a seed. Commit only generators, text or small JSON. Draw images and synthesize audio at run time. No evaluation audio, images or weights in Git. Use fictional names and example domains.
2. A task in `GROUPS` in [tool-metrics.mjs](../scripts/bench/tool-metrics.mjs) with the shipped adapter first, each adapter in [models.mjs](../scripts/bench/models.mjs), cases in [fixtures.mjs](../scripts/bench/fixtures.mjs), a scorer in `toolScore` in [browser.mjs](../scripts/bench/browser.mjs) and the metric names in [scores.mjs](../scripts/bench/scores.mjs). A tool can keep its cases, adapter and scorer in files of its own, as Reframe Video does in [tasks/reframe-video.mjs](../scripts/bench/tasks/reframe-video.mjs), with one registration line in each shared file.
3. `tasks`, `reference` and a threshold measured on the shipped model. If there is no sensible gate yet, set `info` to the reason instead.
4. A harder tier the shipped model does not ace.

Tools without a metric are listed in `PENDING`. That list should only shrink.

## Inventory and source checks

These are the models `all` compares. Weight revisions and digests for shipped ONNX files are in the [delivery manifest](../src/tools/model-files.json). Candidate versions are pinned in the [adapters](../scripts/bench/models.mjs) and [kitten.js](../src/tools/kitten.js). For the upscaler see [Image Upscaler](#image-upscaler). The video tools list their models and licenses in [Remove Fillers & Pauses](edit-video.md#model-files), whose speech model Add Captions shares, and [Reframe Video](reframe-video.md#model-files).

| Tools | Shipped path | Comparison and upstream license evidence |
| --- | --- | --- |
| Voice | [Kokoro 82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231) q8, af_heart. Optional FP32 GPU excluded | [KittenTTS Nano 0.2](https://huggingface.co/KittenML/kitten-tts-nano-0.2/tree/9c81564aa56c6fb79f83780e87099357b88d6617), expr-voice-2-f, [reference tokenizer and trim](https://github.com/KittenML/KittenTTS/blob/0.1/kittentts/onnx_model.py). Both model cards declare Apache-2.0. Also [Nano 0.8](https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8/tree/84781d74e29ee25217551556398b42f80593a813). |
| Transcribe | [Moonshine Tiny](https://huggingface.co/onnx-community/moonshine-tiny-ONNX) q8, MIT | [Whisper Tiny English](https://huggingface.co/Xenova/whisper-tiny.en/tree/79fb389fc764e7c395bd330e9531d9d32ada7049) q8 on identical PCM. ONNX card Apache-2.0, [OpenAI project MIT](https://github.com/openai/whisper/blob/main/LICENSE). |
| Cutout | [OR-MBG](https://huggingface.co/onnx-community/ormbg-ONNX) q8 | [MODNet](https://huggingface.co/Xenova/modnet/tree/fa2fa546052fba4c08921230a26cc69a333fca12) q8 is a [portrait specialist](https://github.com/ZHKKKe/MODNet#license). Both Apache-2.0. |
| Clean Audio | [Shiguredo RNNoise WASM 2025.1.5](https://www.npmjs.com/package/@shiguredo/rnnoise-wasm/v/2025.1.5) | [Jitsi 0.2.1 async](https://cdn.jsdelivr.net/npm/@jitsi/rnnoise-wasm@0.2.1/README.md) uses older RNNoise 0.1. Both wrappers Apache-2.0, [Xiph code BSD-3-Clause](https://github.com/xiph/rnnoise/blob/main/COPYING). |

These are upstream declarations. Before redistribution, verify notices and transitive dependencies, especially the [Apache-licensed phonemizer wrapper](https://cdn.jsdelivr.net/npm/phonemizer@1.2.1/package.json) around [GPL-3.0 eSpeak NG](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING). No weights or third-party runtimes are vendored by this benchmark.

## Proposed swap gates

The numeric gates below live in [`scripts/loop/budgets.mjs`](../scripts/loop/budgets.mjs). Change them there, not here. `node scripts/bench/scorecard.mjs <results.json> --budgets` checks every adapter against the shipped one for its task and exits 1 when any fails. A score with no line in the table below fails on any worse move. The results must hold the shipped model too, so run the task without `--candidates`. Every run of a task must cover the same cases. With `--repeat`, medians count. `npm run score -- compare` judges score records with the same file, but holds costs to measured noise instead of 10% ([agent loops](agent-loop.md#comparing-two-commits)). Listening votes, device flows and license review still need a person.

Treat missing evidence as a hold. Re-run paired trials in alternating order on iPhone Safari and Android Chrome, at least five cold and five repeat runs per model per device. Verify the [device flows](device-qa.md), including export and handoff, with no crashes, failed loads or extra network destinations for user data. Require redistribution review, at least 20% lower median first time, repeat time or cold bytes, and no more than 10% regression on the other costs or peak memory. Use at least 30 distinct synthetic or openly licensed inputs per task, including long, noisy or difficult cases.

| Task | Additional pass criteria |
| --- | --- |
| Voice | Round-trip WER within 1 percentage point of Kokoro, no missing endings, silent or nonfinite clips, <0.1% clipped samples in every clip, and at least half of blinded listening votes across voices. |
| Transcribe | Within 1 WER point per noise band, hard clip and accent group. Retest long chunk boundaries. |
| Cutout | Mean IoU ≥0.95 and alpha MAE ≤0.03 per subject group, including portraits, objects and fine edges. |
| Cleanup | Positive aligned gain per noise band, at most 1 dB behind baseline, no residual frame offset or audible truncation and no worse downstream WER. |

## Cutout execution options

Measured December 17, 2026 in desktop Chrome 159 on the shared M5 Max under heavy load. Compare the ratios, not the absolute times. Each figure is one 1024 × 1024 OR-MBG session run on the cutout sample and four synthetic images. Masks are compared with the shipped q8 WASM output.

- **Shipped q8 WASM, one thread.** The session run takes 10.0–10.9 s here and about 5 s on a quieter machine. That is over 95% of a Cutout. Decoding, resizing, preprocessing, the mask and both PNG encodes take about 160 ms together.
- **FP32 or FP16 on WASM.** 9.6–10.6 s, so no faster. Both downloads are larger.
- **q8 WASM with cross-origin isolation.** Two threads take 5.4 s and four take 2.9 s, with byte-identical masks. The website sends the COOP and COEP headers this needs, and uses up to 4 threads on computers since December 21, 2026. In the page, a 1200 × 900 photo went from 4.4 s to 2.4 s (medians of 6, same PNG bytes). Chat hosts may not isolate the embedded panel, which then runs one thread.
- **WebGPU.** q8 takes 10.7 s because `ConvInteger` falls back to the CPU. FP32 takes 62–82 ms and FP16 51–57 ms after a first run of about 470 ms. Mask IoU against q8 is 0.998–0.9999, with a maximum alpha difference of 12–22 and 108 on one ambiguous synthetic image.
- **A float graph rebuilt from the shipped q8 weights.** Replacing each `DynamicQuantizeLinear`, `ConvInteger`, `Cast` and `Mul` chain with a `Conv` on dequantized weights keeps the 44 MB download. It takes 63–93 ms on WebGPU, unchanged on WASM, and uses about 176 MB of weights in memory. IoU against q8 is 0.9984–0.99999, with a maximum alpha difference of 5–9 and 104 on the same ambiguous image. WASM produces the same mask, so the difference comes from dropping activation quantization, not from the GPU. Background Remover does this on website computers, added December 22, 2026 ([how it chooses](local-runtime-plan.md#how-background-remover-picks-gpu-or-cpu-exists)).

**What a desktop GPU path saves over 4 threads.** Measured before it was built, on December 21, 2026 in desktop Chrome 159 on the shared M5 Max, medians of 5 fresh workers per path in alternating order, with a synthetic 1200 × 900 photo and files already saved. The GPU path ran the rebuilt float graph as a prepared file. The app rebuilds it in the worker instead and checks the GPU with a drawn figure first, so its own times differ.

| Step | CPU, 4 threads | WebGPU |
| --- | ---: | ---: |
| Session | 177 ms (162–232) | 480 ms (425–523) |
| First photo, PNG included | 2,348 ms (2,203–2,524) | 176 ms (170–193) |
| Worker start to first PNG | 2,534 ms (2,372–2,741) | 668 ms (604–728) |
| Next photo | 2,314 ms (2,215–2,468) | 158 ms (152–174) |
| Compressed runtime download | 2.70 MB | 5.56 MB |

That is about 1.9 s less on the first photo and 2.2 s less on each one after it. The first session in a new browser profile took 1.4 s on the GPU and 0.9 s on the CPU (one run each). Rebuilding the graph in the worker adds about 0.1 s (scaling 44 million weights and checking the result's hash, timed in Node). On this one photo the mask IoU was 0.99997 with a maximum alpha difference of 6. No run on the held-out photos or a physical phone is recorded here. Phones and chat panels stay on the CPU. Chat panels, which usually run one thread, would gain the most where the host allows WebGPU.

## Reframe Video on the GPU

Measured December 23, 2026 through the real local command in headless Chrome 159 on the shared M5 Max. "Before" is the last version with one worker and every model on the CPU. Each number is one run, so trust the ratios more than the seconds. The two clips are private and not in the repo: a 5 min 10 s interview at 640 × 360, and 16 s of two people taking turns at 1080p. No script in the repo repeats this. [How the tool chooses](local-runtime-plan.md#how-reframe-video-picks-gpu-or-cpu-exists)

| | Before | GPU, 2 workers | CPU, 2 workers | CPU, 1 worker |
| --- | ---: | ---: | ---: | ---: |
| Interview, analysis | 104 and 115 s | 18, 19 and 20 s | 38 s | 54 s |
| Interview, save | 28 s | 28 s | | |
| Interview, new file | 63.1 MB | 29.4 MB | | |
| Two people, analysis | 6.4 and 6.9 s | 2.2, 2.4 and 2.6 s | | |
| Two people, save | 1.2 s | 1.7 to 1.8 s | | |
| Most memory, all of Chrome | 1.0 GB | 1.9 GB | 1.5 GB | 1.1 GB |

- **Analysis is about 5 to 6 times faster on the GPU and 2 to 3 times faster on the CPU.** Phones, tablets and small computers get the last column's one worker, but not this computer's speed.
- **The GPU takes twice the memory.** Most of it is LR-ASD's reader, which holds about 0.7 GB of GPU memory while it runs.
- **Saving is now the longest step of a long video.** It writes at an even quality instead of a fixed rate, which halves the file and can take up to a third longer. While the computer was busier, the same interview took 24 s before and 30 s after.

Only two models moved. These are averages over the interview, counted inside the runtime on December 22, 2026 while the computer was busy.

| Model | CPU | GPU | Runs on |
| --- | ---: | ---: | --- |
| D-FINE Nano, one picture | 96 ms | 16 ms | GPU |
| LR-ASD `front`, one piece of a face | 240 ms | 13 ms | GPU |
| YuNet, one picture | 7.6 ms | | CPU |
| LeanScene features, one batch | 1.8 ms | | CPU |
| LR-ASD `back`, one look | 1.2 ms | | CPU |
| Silero VAD, one 32 ms step | 0.17 ms | | CPU |

GPU and CPU answers differ by less than 0.001 for the two models that moved. Silero VAD does not survive the move: 232 of 500 voice decisions came out wrong, with no error.

## GPU and runtime checks that changed nothing

Checked again in December 2026. The raw runs are not in the repo, so treat the times as approximate.

- **Speech to Text stays on the CPU.** A 25 s chunk took about 500 ms with q8 on WASM and about 620 ms with FP32 on WebGPU.
- **Kokoro stays on its pinned runtime.** A newer ONNX Runtime did not make it faster.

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

Measured December 17, 2026 in desktop Chrome 159 on the shared M5 Max under heavy load (load average 50–180), with `tests/qa/perf/tool-latency.spec.mjs`.

- **Keeping the loaded model helps Background Remover little.** A repeat after Start over went from 8776–8980 ms to 7429–8510 ms (medians of three), with the same output hash. Over 95% is the session run ([see above](#cutout-execution-options)).
- **First downloads on the real network:** Background Remover 33.1 MB, Clean Up Audio 3.1 MB and Image Upscaler about 8 MB (Real-ESRGAN general v3 plus the ONNX runtime).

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

- **Soft patches (December 27, 2026).** On the GPU, the retriever's half-clear nose dipped under alpha 128 in one spot. Filling only that spot left a hard dark blotch. The fill now goes on through the soft subject around a filled hole and stops 3 px short of the background and open gaps. Checked by eye on 12 CC0 photos in the CLI and 8 of them in Chrome on an Apple GPU: in Chrome the nose is solid, and photos with no filled hole are unchanged. In the CLI that nose never dips under 128, so it stays half clear as before. The table above was not measured again.
- **Gaps between strands stay a known limit (December 27, 2026).** A rule that left long, thin gaps open helped 21 of 89 drawn images and hurt none. On 31 CC0 photos it changed seven: six scored lower and a white mug got a new hole. It was not kept.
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

The original comparison found that RNNoise preserved words well on steady noise. In echo and chatter it removed parts of the words. Where RNNoise reports a voice, the [voice mix](../src/tools/voice-mix.js) originally kept a tenth of the original (−20 dB) under the cleaned track and fades it out over about 200 ms. A frame RNNoise cleared below about −54 dBFS gets no mix, so pauses stay 37–57 dB quieter than the input on steady noise and Shorten pauses still finds them. Without that rule the mix leaked into pauses and Shorten pauses found none on the fan, pink-noise and noisy speech fixtures. Speech level and the 4–8 kHz band stay within 1 dB of the clean reference on steady noise, and every output keeps the input's exact sample count. Chatter is still beyond this model: neither option cleans it.

On December 20 we filtered just the added signal at 350 Hz to keep low hum out of the voice mix. The filter fades in as the lag-one correlation of the removed signal rises from 0.5 to 0.8. Uncorrelated hiss keeps the previous mix. The cleaned signal keeps its bass. On three 48 kHz mono review clips decoded from MP3, RMS over the first and last second combined fell from −54.61 to −57.66 dBFS for fan hum and from −28.57 to −29.12 for chatter. Echo stayed at −83.94. The local speech recognizer returned identical words before and after for fan and echo. Chatter still masked part of the request for a seed catalog. Simply halving the mix lost words in the echo recording. Browser and CLI WAV exports each had 1,048,800 samples per clip with waveform correlation above 0.99998.

A 30-minute file took 114 s in desktop Chrome under the same load, and the saved WAV was exactly 1,800.0 s. The CLI used about 1.5 GB of memory for it.

That time predates the denoiser's [SIMD layer](local-runtime-plan.md#the-denoisers-simd-layer-exists), added December 22, 2026: about 2.7 times faster in the browser, with the same output bits. The CLI and local MCP use it too. In five alternating rounds on a busy Mac, `clean_audio` on 45-second, 5-minute and 12-minute files took about 2.4 times less time, with matching WAV hashes.

## Image Upscaler

The website, chat panels and the command line share Real-ESRGAN General x4v3 in an [ONNX conversion](https://huggingface.co/CoderViking/realesr-general-x4v3-onnx/tree/c6a971706797c7502945a2b4c4274fce4900d4ab), BSD-3-Clause, 4.9 MB, 4×. The pin and tiling live in [real-upscale.js](../src/tools/real-upscale.js). [The website picks GPU or CPU](local-runtime-plan.md#how-image-upscaler-picks-gpu-or-cpu-exists) for each visit. Chat panels and the CLI stay on the CPU. On an isolated page a computer can use up to four threads.

On a computer, the website and chat accept up to 1,024 × 1,024 pixels. Phones, tablets and the command line stop at 600,000. At those limits each RGBA buffer of the result takes 67.1 MB and 38.4 MB at 4×, and several exist at once during comparison and export. Speed, memory and battery use on a physical phone are unmeasured.

After the model, `keepColor` in the same file matches the picture to the photo. Shrunk back down, the enlargement should be the photo again. A soft, wide correction fixes tinted paper. A second one works only near strong edges, where the model draws ink too dark with pale halos beside it. Flat areas are left alone there, so cleaned-off grain and JPEG marks stay off. It darkens the strokes already drawn, not the paper beside them. Darkening both scored 0.06 to 0.41 dB closer to the original on six test photos, most on a heavy JPEG, but left gray smudges beside small letters. All six photos are still closer to the original than without the correction. Small letters the model misread stay misread.

The [browser tests](browser-qa.md#photo-upscaler) cover downloaded results and host consent. Check halos and text manually.

## Gzip delivery benchmark

Run these commands from the repository root with Node 24, Chrome and Playwright WebKit installed. Allow roughly 1 GB of public downloads and 2 GB of local disk space for a fresh run. An existing model cache in `dist/qa-models` or `QA_MODEL_DIR` reduces the download. The study never uploads models or changes app delivery.

```sh
node scripts/bench/gzip.mjs --prepare
node scripts/bench/gzip.mjs --measure
```

- **Prepare** inventories shipped browser model files, including shared assets, alternative voices and the embedded RNNoise bundle. It checks pinned hashes where available, compresses each file with gzip level 9 and checks the SHA-256 after decompression. It records the original HTTP content encoding when available. Remove the study cache before comparing new encodings from the same source URLs.
- **Measure** times one raw and one gzip transfer per group in each desktop browser, alternating order. The loopback server limits each independent lane to 80 Mbps. Each lane fetches a group's files serially. Timing includes reading the local files, browser decompression and integrity checks. The raw baseline intentionally shows uncompressed size even for assets already served compressed. Use `additionalBytesSaved` once per group to estimate incremental savings. It excludes files already served encoded, unknown encodings, existing .gz files and size increases.

Results are local to `dist/gzip-lab/` in `assets.json` and `results.json`. These controlled comparisons omit real mobile network behavior, signed-in chat hosts and physical devices. Report transfer times separately from time to first result, which [web-latency.mjs](#what-a-person-waits-for-on-the-website) measures. A cached model can skip the transfer entirely.
