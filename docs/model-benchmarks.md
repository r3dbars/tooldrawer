# Local model scorecard

This scorecard includes historical model trials. The current runner covers the seven jobs on the [website](https://tooldrawer.app/tools). Older tables document experiments, including tasks and source files retired from this checkout.

See the [offline audit](model-benchmark-audit.md) for reproducible scoring failures and limits on interpreting these results.

## Reproduce

Use Node 24, npm and installed Google Chrome. From the repository root run these commands on an idle machine.

```sh
npm ci
npm ci --prefix packages/tooldrawer
npm run check
QA_PORT=8978 npm run bench:models -- --run all
QA_PORT=8978 node scripts/bench/scorecard.mjs
```

The default run includes six jobs. For one of them, replace `all` with `voice`, `transcribe`, `cutout`, `cleanup`, `upscale` or `reframe-video`. See the [active groups](../scripts/bench/run.mjs). Each benchmark uses synthetic input and downloads public model and runtime files.

Allow about 300 MB of network traffic for all pairs. Candidates run serially, each in a disposable Chrome instance with a 180 s deadline. Avoid other benchmarks during the run. Inspect `dist/bench-8978/results.json` for raw trials, input hashes, transcripts, scores and environment. Each run replaces that port's report. Errors cause a nonzero exit. `scorecard.mjs` also exits nonzero on a report with missing or nonfinite scores. The offline suite tests metrics and inventory only.

### Remove Fillers & Pauses

Run `QA_PORT=8979 npm run bench:models -- --run edit-video --repeat 5 --shipped` separately after building the UI. Each repeat starts a fresh Chrome profile and downloads about 580 MB. This lets the later analyses in that repeat reuse the large model in normal browser storage. The video task has a 30-minute deadline per repeat.

The [three synthetic cases](../scripts/bench/references/edit-video.json) cover a single voice, a noisy conversation and speech that should stay intact. The first noisy fixture pronounced the isolated fillers like “dumb” and “luh”. We switched the respondent to a voice checked by ear. It also speaks in the clean case, so the two cases share a speaker. The noisy conversation is informational. The clean and leave-alone cases have pass criteria. We tuned the pause guards using the quiet reply in the third case and a false start in an interview. Use these cases to catch regressions. They cannot establish accuracy on new speakers.

[Cut scoring](../scripts/bench/tasks/edit-video-refs.mjs) checks how much of each known filler and pause remains, how much wanted speech was cut and whether a selected sentence was removed. The browser QA and parity tests separately decode the exports and check the picture and sound.

### Reframe Video

`QA_PORT=8979 npm run bench:models -- --run reframe-video --repeat 5 --shipped` measures the framing decisions only. It loads no model and downloads nothing. For the speed of the models see [Reframe Video on the GPU](#reframe-video-on-the-gpu).

The [three made-up talks](../scripts/bench/references/reframe-video.json) draw who speaks when, where each face sits and how sure the speaker scores are from a seed. The [task](../scripts/bench/tasks/reframe-video-refs.mjs) gives those boxes and scores to the panel's own [planner](../src/tools/reframe-video/planner.js). It then checks how much of the time a crop holds the speaker's whole face, how late each cut to a new speaker is and how many cuts go to someone without the floor. `clean` has two people and clear scores. `hard` has three people, short turns, remarks, hidden faces and weak scores. `walk` has one person walking across the picture.

**These numbers do not show how well the models find faces or speakers.** The repository holds no footage of real faces, so finding a face, following it through a scene and telling who speaks still need a check on real videos. Do not quote these scores as accuracy on real footage.

The stored noise came from a private snapshot of the unfinished branch, so its commit id is not in this history. Measure it again after any planner change and once the branch is committed.

### What the benchmark cannot measure

`bench:models` serves a blank page, not the app ([run.mjs](../scripts/bench/run.mjs)). Shipped adapters run the app's own worker programs where it can load them. Text to Speech and Transcribe run the engine worker the panels start (`engineScript` in [engine-runtime.js](../src/tools/engine-runtime.js)), with its verified delivery and compact Kokoro decoder. So `bench.voice` cold bytes show the compact download (about 38.9 MB, against 65.9 MB through the earlier page loader). What still differs from a visit: every run starts with an empty Cache Storage and IndexedDB, the engine runs on the CPU (`gpu: false`) in one thread except for Remove Fillers & Pauses, which can use multiple threads, and Extract Text reads without writing Tesseract's language file to IndexedDB. Candidates (Kitten, Tesseract Fast, Whisper, MODNet) and RNNoise keep their own page loaders, which call `installDelivery` without the compact decoder.

So **for candidates, cold bytes cannot show savings from compact or gzip delivery**. Treat their column as upstream bytes for the adapter, not what a user downloads. To measure delivery, test through the app: [kokoro-compact.spec.mjs](../tests/qa/kokoro-compact.spec.mjs) checks the compact download and its fallback, and the [gzip delivery benchmark](#gzip-delivery-benchmark) times transfers. Use `bench:models` for quality and compute time only.

A lossy model (quantized, pruned or re-encoded) also needs more than this small fixture set. Judge it on held-out inputs that were not used to tune it, compared pair by pair with the shipped file. See [model compression](model-compression.md).

### What a person waits for on the website

[`web-latency.mjs`](../scripts/bench/web-latency.mjs) times the real app in installed desktop Chrome with its real GPU. For each tool it records when the page is ready, the first result on a later visit, repeats in the same tab, how long the page was blocked and a hash of the transcript or picture. It does not hash audio.

```sh
npm run dev -- --port 8961            # in another terminal
node scripts/bench/web-latency.mjs --base http://127.0.0.1:8961 --label new
node scripts/bench/web-latency.mjs --tools cutout --input cutout=photo.jpg --cold --choose 4000 --label choose
node scripts/bench/web-latency.mjs --tools voice --pause 1000 --label pause
```

Results go to `dist/web-latency/<label>.json`. Each tool gets a new browser profile, and its first visit fills the caches. Use synthetic files.

- **`--cold`** also reports that first visit. It includes every model download over the real network.
- **`--choose <ms>`** presses Choose, takes that long to pick the file, and times the wait from the pick. With `--cold` it shows how much of the download the picker hides. The image tools and Audio Enhancer need an `--input` file for it. Without one they open the sample and ignore the option. Speech to Text uses its bundled clip. Text to Speech has no Choose.
- **`--pause <ms>`** is for Text to Speech: the time between writing a script and pressing Play. The default is 0, which presses Play before any early speech exists. Rendering starts after a 400 ms pause, so allow about 1000.
- **`--off webgpu`** hides the GPU, to time the CPU path of the same build.

**Compare timings only from the same machine and the same hour.** They move with whatever else the machine and network are doing. On December 22, 2026 one unchanged build, measured twice six minutes apart on the shared M5 Max, gave Audio Enhancer repeat medians of 287 and 503 ms. Serve the old and new builds on two ports and alternate them for at least three rounds. Report the medians and the spread. Do not compare a new run with a number on this page. Output hashes, bytes and request counts do not depend on load, so prefer them where they answer the question.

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

The first five tasks have continuous metrics, but on fixtures the shipped models already ace (0% WER, IoU 0.999). Most other tools only had pass/fail sample checks. These tasks add a metric to four more tools, a fifth that shares the OCR adapter, and a harder held-out tier for Transcribe and Cutout so a score has room to move. Five more cover the most-used tools that still lacked one: Image Upscaler, Trace My Toy, Who Said What, Clean Contacts and Find a Screenshot. Seven cover the image tools: Erase, Dumpling, Product Photos, Attention, Grab, Whiteboard and Takes. Every run appends [score records](agent-loop.md#score-records) to `dist/scores/<commit>.jsonl`: check `bench.<task>` for the shipped adapter, with the thresholds in [tool-metrics.mjs](../scripts/bench/tool-metrics.mjs), and `bench.<task>.<adapter>` for a candidate, without them. A failed row records `completed` as fail and each gate as skip. A row that finished but left a gated metric without a value (a case it did not produce, or not a number) records that gate as fail.

Each tool's test (`tests/tool-quality-<family>.test.mjs`, with helpers in `tests/shared-code.mjs`) checks that every panel step and its bench copy call the shared functions with the same inputs, write no threshold inline and keep no local copy of a shared name, and pins the shared constants the gates were measured with. Text tools are also run with the model taken away (zero vectors, no names): every gated tier must fail a gate.

| Task | Tool (also covers) | Input, built at run time | Metric ([quality.mjs](../scripts/bench/quality.mjs)) |
| --- | --- | --- | --- |
| `caption` | Caption | 30 words, each synthesized alone by Kokoro in four voices, trimmed to its sound and placed after a seeded gap; clean and 10 dB | Word timing: words aligned by text, then mean and p95 absolute start and end offset in ms, and the share of words found |
| `spreadsheet` | Spreadsheet | A typed purchase table with fictional merchants; clean, and dense (12 rows, 15 px, stripes, grain) | Cell precision, recall and F1 after aligning rows in order, and exact-row rate |
| `missing-receipts` | Missing Receipts | Four receipts each, clean and small and grainy | The same cell scores on the merchant, date and total the tool extracts |
| `blur-faces` | Blur Faces | The Blur Faces sample's cartoon face drawn at seeded places, sizes, skin and hair tones: one face, a group of four, six small tilted faces | Faces covered (95% of the skin oval under a mask) and mask IoU |
| `translate-subtitles` | Translate Subtitles | An SRT file of Spanish cues with English references: the 24 committed cues in [translate-es-en.json](../scripts/bench/references/translate-es-en.json) (everyday, and hard: numbers, idioms, two-line cues), and 20 seeded held-out cues from templates in [references-legacy.mjs](../scripts/bench/references-legacy.mjs) (everyday, and hard: subjunctives, idioms, two-line cues) | Corpus chrF (sacreBLEU's default definition, 0–100) and empty cues, on the English SRT the panel saves |
| `transcribe-hard` | Transcribe | The shipped voice samples joined into 27–55 s clips: two voices at 5 dB white noise, four voices under 3 dB babble, two small-model voices at 0 dB. Cut near pauses with the app's `speechCuts` | WER per clip and pooled |
| `cutout-hard` | Cutout | A subject with 160–220 hair-like strokes 1–3 px wide, on plain and busy ground, and a flat cartoon dog with dark eyes and nose | IoU, alpha MAE, boundary F-score (2 px tolerance) and false holes: holes cut through the subject, gated at 0 on the dog |
| `upscale` | Image Upscaler | Shapes and lines of text drawn at 720 × 540, then shrunk to 240 × 180 by averaging each 3 × 3 block; text-heavy and shape-heavy | PSNR on luminance against the drawing, and its gain in dB over the smooth 3× enlargement the panel starts from (3 px border left out) |
| `trace` | Trace My Toy | A toy of flat ellipses on plain paper, and faded into a grainy gradient with a soft shadow, slightly out of focus | Line precision, recall and F-score (3 px tolerance) of the ink at the panel's default Detail against the borders between colours |
| `speaker-turns` | Who Said What | 12 turns of phrases cut at pauses from the shipped voice samples: a male and a female voice, and two similar female voices at 10 dB white noise | Speaker accuracy: the share of speech, in 10 ms frames, whose A/B label in the panel is right (0.25 s collar at turn edges, A and B may swap) |
| `clean-contacts` | Clean Contacts | Fictional contact CSVs: easy (same email, extra spaces), and messy (also swapped letters, reversed names and three one-letter look-alikes who are other people) | Pair precision of the suggestions, merge recall and their F1 |
| `find-screenshot` | Find a Screenshot | Ten phone screenshots, each with one line to find; light at 17 px, and crowded and dark at 12 px with a same-topic look-alike before each | Top-1 rate and mean reciprocal rank for remembered words and for related wording |
| `compare` | Compare | Three pairs of garden-handbook drafts per tier: easy (two lines reworded, one moved to another section, one added, one deleted), rewording only (four lines), and hard (three lines in other words, one line and one whole section moved, one added, one deleted) | Change precision, recall and F1 of the change cards against the planted edits: a card is right when its kind and lines match one edit. Untouched lines reported as moved count as false changes. The gates sit above what the exact-match rules score with no model |
| `client-check` | Client Check | Three proposals per tier for a fictional client with other clients' names left in: easy (plain names, one short-name and one everyday-word decoy), hard (the other name lowercase, possessive, split over two lines, or an everyday word like Summit) | Name recall (an other client caught when any line it is on is flagged), flag precision (recipient lines are flagged by design and left out) and false flags |
| `private-copy` | Private Copy | Two batches of three notes and emails per tier naming three fictional people with their email, phone and street: same forms each time, and mixed forms (uppercase, lowercase, possessive, nicknames, three phone formats, abbreviated streets) | Mentions fully replaced, private strings leaked into the copy (names, nicknames, emails, phone line numbers, street names), entities whose every mention got the same alias, and the share of replaced words that were private. The copy is aligned to the original word by word |
| `fit-thread` | Fit Thread | A group chat with planted answers among filler: 4 questions over a 34-line thread, and 5 questions in other words over a 145-line thread with same-topic chatter and a late correction for each | At the panel's default 500-character budget: planted lines kept, precision of the kept lines, the share of characters kept, and late corrections kept |
| `cluster` | Note Sorter | 24 short notes from four distinct topics, and 31 longer notes from seven topics that share money words, sized 9 down to 1. The short notes are the harder tier: the panel's similarity cut splits them | Adjusted Rand index and V-measure of the automatic groups against the topics, and the group count error; the gates sit above every note alone and all in one group |
| `feedback` | Feedback Themes | A survey CSV export: 20 replies from four themes, and 32 that add short and mixed replies, commas, doubled quotes and line breaks inside replies, empty replies and a blank line | Replies quoted exactly once, word for word with their spreadsheet row; invented quotes; and the same agreement scores as Note Sorter, all read from the report text |
| `find-source` | Find the Source | A handbook PDF built at run time, its text layer read by the app's pdf.js build: 8 pages with one known policy per page, and 12 pages with a same-topic look-alike on another page for each and narrow line wrapping | Top-1 page and mean reciprocal rank for remembered words and for a question in other words |
| `erase` | Erase | A seeded scene with one object, brushed over as a person would: a ball or mug on a smooth scene, a larger sign or mug on brick | PSNR on luminance inside the brush marks against the scene without the object and its gain over leaving the object (both gated), and pixels changed outside the marks (a guard on the panel's compositing, which the model cannot change) |
| `dumpling` | Dumpling | Eight drawn faces with known eyes (each open or shut), smile and open mouth, large and front on; and twelve held-out faces from their own seed, two in three winking and half with an open mouth, small, dim and tilted | Share of fields the dumpling copies right: each eye at the panel's 0.5 cut, smile from 0.5, mouth open from 0.2 |
| `product-photos` | Product Photos | A bottle, box or jar off centre in a room photo with a soft shadow; coloured, and pale on near-white ground | Whether a product is found, cutout IoU and boundary F against the drawn product, its distance from the square's centre, fill error and the share of background that is pure white |
| `attention` | Attention | Six page layouts of grey text bars with one saturated focal element placed off centre; alone, and among four duller rivals | Share of layouts whose strongest cell is on the target, whether the panel names the right ninth, NSS and AUC of the map against the target |
| `grab` | Grab | Four drawn objects with known visible masks, each tapped at its most interior point; separate, and touching with thin stems and tines on a busy table | Mean IoU and boundary F (2 px) of the panel's mask per tap, and the share over 0.75 |
| `whiteboard` | Whiteboard | Marker writing on a framed board warped into a photo by a known homography, with a shadow gradient; mild, and steep with a shelf, door frame and sticky notes near the edges | Mean and largest corner error in px; ink F (2 px) and paper luminance spread of Soften shadows against the plain board straightened through the same corners |
| `takes` | Takes | Seeded Thumb_Up scores at the panel's frame times: clean holds, and holds with missed frames, edges near the cut-off and one stray frame | Take precision, recall and F1 (both ends within 0.5 s) and mean boundary error |
| `takes-camera` | Takes | The same recordings as drawn frames: a hand shaded on the recognizer's own landmark layout held up in front of a wall; and with fists between takes and more tilt | Thumbs-up frames found, frames wrongly marked, and take F1, through the app's Gesture Recognizer |
| `searchable-pdf` | Searchable PDF | Two scanned pages of paragraphs at 22 px, and two at 13 px, skewed 1.4° and grainy | CER of the saved PDF's text layer, page count, and the share of drawn words whose text-layer box has the same text at IoU ≥ 0.5 |
| `support-ticket` | Support Ticket | Screenshots of a fictional billing app with a highlighted button, sometimes an error banner and a signed-in email or phone number; light at 18 px, and 13 px alternating light and dark with lines the error rule wrongly matches | Field F1 over each button in its own numbered step and each error in Observed, error precision and recall, and the share of planted emails and phone numbers masked: gone from the report with a `[redacted]` for each in its screen's step, so a misread that slips past the mask does not count |
| `compare-estimates` | Compare Estimates | Three bids with six items priced, included, excluded or left out; and four small, grainy bids with eight items, some written in other words | F1 of the suggested items, and precision and recall of the items the comparison leaves without a listed line, comparing the list the panel suggests from the OCR'd text as the person would accept it. A suggested name counts as an item when it starts that item's wording ("site clean"); a flag on a name that is no item is a false flag |
| `handwriting` | Handwriting | Eight short notes in a handwriting font, each letter jittered and the baseline wobbling: neat at 52 px in dark ink on white; smaller (36 px) and slanted on lined cream paper; and the neat lines in blue ink on cream. Each line cropped as the panel's two handles crop it. The fonts come with macOS; the task stops with a reason where they are missing | CER and WER over the lines |
| `fill-forms` | Fill Forms | Three fillable PDFs made with pdf-lib that ask for the same answers under names that differ in case and punctuation; and under other names, reordered, with "Name" meaning a different person on one form. Each has a read-only number, a PIN, a signature line, an office box and a checkbox | Fields right after one typed answer per card, values read back byte for byte, pairs of fields that share a card, and fields that are not the person's left unchanged (the simulated person has answers for them, so a locked field offered as a card gets typed into) |
| `charts` | Charts | US Letter pages at the panel's 2× render with bar, line and pie charts and tables among paragraphs; one column, and three columns with small figures and a bordered note box per column | Box precision, recall and F1 at IoU ≥ 0.5 of the panel's padded crops, mean IoU, and the share of figures wholly inside one crop |
| `redact` | Redact | A clinic letter with a labeled name, email, phone and account number at 20 px; and at 13 px, grainy, with a name and a member number inside sentences and a phone and card number split across lines | Sensitive spans fully under a mask, the share of masked words that are sensitive, spans still legible when the flattened export is read again, and stray pixels under the masks |
| `youtube` | YouTube | Seeded caption cues written as json3 (manual, and automatic with word segments), VTT, SRT and a copied "Show transcript"; the hard tier crosses an hour, overlaps cues, adds symbols, rolling duplicate lines, timing tags, italics, entities and chapter titles. Runs in Node, no network | Cues found (the right words starting within 0.5 s of the true start) and exact, start error in ms, WER of the transcript text, and its [mm:ss] stamps against the true start |
| `clip` | Clip | Four sentences synthesized a word at a time as for Caption, with exact word spans; clean with four plain quotes, and 10 dB with a quote holding a fictional name and one with a spoken number. The recording runs past 24 s, so Whisper hears it in the app's overlapping windows, joined as the app joins them | Quotes found, quotes kept whole, clips holding the panel's 0.12 s and 0.16 s padding, and mean edge error in ms against that ideal clip, with each end of a missed quote counted as 1000 ms |
| `clip-proof` | Prove a Quote | The same recording and searches | The same scores against the quote with two seconds of context on each side |
| `bleep` | Bleep | Four sentences with two fictional names and a spoken four-digit code; clean and 10 dB | Planted words hidden (95% of each word's samples replaced), coverage of their samples, and collateral: the share of neighbouring words replaced |
| `edit-audio` | Edit Audio | Three sentences with a repeated phrase, a filler and a chosen word to remove; clean and 10 dB | Share of the planted words' samples cut, share of other words cut, Moonshine word error rate of the cut recording against the kept words, planted words still heard, join error (the silence left at each planted cut against what a cut of exactly those words leaves; 1000 ms for a missed cut) and the largest sample jump at a join |
| `find-sound` | Find a Sound | Six generated sounds (siren, telephone bell, music, applause, rain, a ticking clock), each checked alone to carry its search word in the app's labels at seeded times: 2–3 s between speech, and 0.6–1.2 s at −10 dB under continuous speech | Per search word: event recall, frame precision, recall and F1 over the panel's one-second labels, false frames and onset error in ms (1000 ms for a sound never found) |
| `audiobook` | Audiobook | Seeded articles: three short chapters with plain headings, and a hard article with numbers, abbreviations, a Markdown heading, an unpunctuated list and a chapter over 2,400 characters | Chapters matched one to one, chapter-start F1, sentences narrated as one, dropped and extra words, and Moonshine round-trip word error rate of each narrated chapter. Only the error rate hears audio, narrated by kokoro-js (Q8) loaded directly rather than through the app's voice engine; the chapter and sentence scores are text only |
| `listening-queue` | Listening Queue | Three sections of two sentences, and nine short sections, some without end punctuation or starting with a number or the word "chapter" | The Audiobook scores for the sections in order, plus the silence at each join of the saved book (1000 ms for a join the book lacks) |

The newer tasks run the app's own worker programs, built as `infer()` builds them (`compactScript` for ESPCN, TEED and BGE Micro, `workflowModels` for Pyannote), and score the panel's own post-processing from small shared modules: the luminance merge and trace threshold in [photo-detail.js](../src/tools/photo-detail.js), the duplicate rule in `src/tools/contact-match.js` (retired), the search in `src/tools/passage-search.js` (retired) and the A/B labels in `src/tools/speaker-labels.js` (retired). Clean Contacts has no model: it lists every pair the rule would suggest if the person kept each pair separate. Find the Source uses the same search and model, so `find-screenshot` covers it. The Caption adapter uses the app's own `alignTokenTimes` and `trimPauses` and its padding of Whisper's word ends. Spreadsheet and Missing Receipts score the app's `tableRows` and `receipt` on the OCR output. Blur Faces uses the app's detector file, threshold and box padding; a test checks that they still match `src/tools/workflow-images.js` (retired). The Moonshine adapter now stops at six tokens per second of audio, like the app's runtime; that left the earlier Transcribe scores unchanged.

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

The seven audio tool tasks were measured December 18, 2026 on the same machine with Chrome 159, at `62f18722`, `QA_PORT=9331`, in a heavy-job slot, under load from other work. Clip, Prove a Quote, Edit Audio, Find a Sound and Listening Queue were measured again December 19 after their time errors began counting misses, five runs in a heavy-job slot at `QA_PORT=9411` (see the note under the document tools). Five separate runs gave the same quality numbers every time (spread 0 on every quality metric, same fixture hashes); the cost columns are medians of the five. Each first tier is the easier one.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality |
| --- | --- | ---: | ---: | ---: | --- |
| clip | whisper-words | 30549050 | 5804 | 2540 | Quotes found 2/4 clean, 1/4 at 10 dB; kept whole 2/4 / 0/4; edge error 562 / 792 ms with each end of a missed quote counted 1000 ms (124 ms over the two found clean) |
| clip-proof | whisper-words | 30553132 | 5531 | 2482 | Quotes found 2/4 clean, 1/4 at 10 dB; kept whole 2/4 / 1/4; edge error 549 / 891 ms with misses counted (99 ms over the two found clean) |
| bleep | whisper-words | 29703711 | 5378 | 1356 | Planted words hidden 5/8 clean, 4/8 at 10 dB; sample coverage 69% / 59%; collateral 0% / 1.6% |
| edit-audio | whisper-words | 29705859 | 4230 | 1283 | Planted samples cut 76% clean, 18% at 10 dB; kept words cut 0.3% / 0.2%; round-trip WER of kept words 22% / 22%; join error 91 / 680 ms against a cut of exactly the planted words; no sample jump at a join |
| find-sound | yamnet | 5524892 | 979 | 220 | Sounds found 6/6 between speech, 2/6 under speech; frame F1 0.90 / 0.40; onset error 371 / 709 ms with each missed sound counted 1000 ms |
| audiobook | kokoro | 65906012 | 47516 | 41932 | Plain article exact (chapter-start F1 1.00, WER 2.4%); hard article 0 of 4 chapters one to one, chapter-start F1 0.40, 87% of sentences whole, WER 3.3% |
| listening-queue | kokoro | 65906349 | 38362 | 31923 | Plain queue exact (WER 1.5%); nine short sections 2/9 chapters one to one, chapter-start F1 0.62, 56% of sentences whole; about 1 s of silence at each join (995 / 974 ms, joins the book lacks counted 1000 ms) |

What this shows:

- **Caption timing is coarse.** Whisper's word spans run edge to edge, so each word absorbs the 60–240 ms pause next to it. `trimPauses` only trims pauses of 150 ms or more. The largest errors come after a misheard word: "wait for me. The quiet owl" became "wait for the quiet snow", and "quiet" took over the missing word's time.
- **Blur Faces misses small faces.** The short-range detector found the 300 px face but only two of four faces 110–190 px tall, and none of six 50–90 px tilted faces. A missed face is a privacy miss, so this is the first place to look for a better detector or a second pass.
- **Receipt fields need Fast.** On small, grainy receipts the shipped English model got 52% of merchant, date and total fields right and Fast 96%. On the dense table, the shipped model was slightly ahead (0.83 vs 0.78).
- **Noise and many voices break both recognizers.** Under babble or 0 dB noise, Moonshine and Whisper repeat a phrase until the token limit, so WER passes 100%. Moonshine's six-tokens-per-second cap does not stop a loop inside a 25 s chunk.
- **Thin strokes on a busy background are hard for OR-MBG.** It kept every stroke on plain ground (boundary F 1.00) but lost half of the boundary on a checkered one.
- **Similar voices get mixed up.** Who Said What labels a male and a female voice perfectly, but with two similar voices under noise 31% of speech gets the wrong label. Pyannote's class 0 is silence and the speakers came out as ids 2 and 3. The worker's cross-window flip only swaps ids 0 and 1, so it never realigns these speakers between its 10 s windows. That is the first place to look.
- **Clean Contacts misses common typos.** Its rule allows one changed letter, so swapped letters ("Jrodan") and reversed names ("Brennan Blair") are not suggested, while a different person one letter away is.
- **Related wording cannot tell look-alikes apart.** Exact words found every screenshot, even next to a same-topic look-alike. Related wording found 4 of 10 first there, though it found all ten when each topic appeared once.
- **Clip and Prove a Quote fail on misheard words, even clean.** Whisper heard "signed the old harbor map" as "signed the old Tabithmapped" and "our first show sold out in nine minutes" as "our first show sold. Note then it's 9 minutes", so 2 of 4 quotes are found on clean audio. The recording runs past 24 s, so it is heard in two windows joined as the app joins them.
- **Bleep misses a name Whisper misspells.** Whisper wrote "Nadia Brennick" as "Nadia, Brenick", so Mark all never matched it. "Marco Ellis" and the spoken code ("4729") were marked and hidden: 5 of 8 planted words clean, 4 of 8 at 10 dB.
- **Edit Audio's suggestions depend on what Whisper hears.** Clean, Mark repeats, Suggest fillers and Mark all marked four words and cut 76% of the planted samples. At 10 dB only the chosen word was marked, so 18% was cut and the repeated phrase and the filler stayed.
- **Find a Sound finds clear sounds but not sounds under speech.** Six generated sounds between speech were all found. Under continuous speech at −10 dB, YAMNet labelled most seconds "Speech" and found only 2 of 6. The generated siren, telephone, music, applause, rain and clock were each checked alone first; a slow siren sweep, door knocks and laughter-like syllables were not recognized and are not used.
- **Audiobook's chapter split breaks on ordinary formatting.** A Markdown `## Chapter 2` heading does not start a chapter, an unpunctuated list swallows the next heading, a chapter over 2,400 characters is split, and "approx." and "etc." end sentences early.
- **Listening Queue merges short sections.** A section with no end punctuation pulls the next "Chapter N." into it, and a section starting with "Chapter notes" adds a chapter.

The text tasks run the app's own worker programs for MiniLM, Ettin, Granite and BGE Micro (`compactScript`) and the panels' own steps from small shared modules: the line split, change pairing, name flags and excerpt budget in `src/tools/review-rules.js` (retired), grouping, reply reading and the theme report in `src/tools/note-groups.js` (retired) with `src/tools/csv-rows.js` (retired), the replacement in `src/tools/private-names.js` (retired), and the PDF page text and search in `src/tools/passage-search.js` (retired). Fixtures and scorers are in [text-references.mjs](../scripts/bench/text-references.mjs) and [text-quality.mjs](../scripts/bench/text-quality.mjs). Every name, company, address and number is fictional; emails use example domains and phones the 555-01xx range.

The text tasks were measured December 18, 2026 on the same machine with Chrome 159, `QA_PORT` 9321–9329, each run inside a heavy-job slot. Five separate `bench:models` runs at one commit gave the same quality numbers (spread 0). Times are from one run under load from other work.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality (easy / hard) |
| --- | --- | ---: | ---: | ---: | --- |
| compare | minilm | 25197712 | 3986 | 884 | Change F1 0.52 easy (15/15 edits, 28 false), 1.00 rewording only, 0.49 hard (29/36 edits, 53 false) |
| client-check | ettin | 67252627 | 8637 | 448 | Names caught 9/9, precision 0.90 easy; 4/12, precision 0.44 hard |
| private-copy | ettin | 67252897 | 7969 | 323 | 32/32 mentions replaced, 0 leaked, 16/16 consistent easy; 42/44, 2 leaked, 4/16 consistent hard |
| fit-thread | granite | 33129651 | 4927 | 747 | Planted lines kept 4/4 short (precision 0.27); 5/10 long, 3/5 late corrections |
| cluster | bge-micro | 19634031 | 2914 | 80 | ARI 0.16, 16 groups for 4 topics distinct; 0.92, 11 for 7 overlapping |
| feedback | bge-micro | 19633929 | 2758 | 68 | Quotes verbatim 100% both, none invented; ARI 0.70 / 0.67, 6 themes for 4 |
| find-source | bge-micro | 19974338 | 2813 | 323 | Page top 1: 100% words, 88% related plain; 100% words, 62% related with look-alikes (MRR 0.70) |

What this shows:

- **Compare reports untouched lines as moved.** A line counts as moved when its line number changes, so one added or deleted line makes every later line a change card. Every planted edit was found on the easy drafts, but 28 of 43 cards were renumbered lines. Comparing positions within a section, or after removing added and deleted lines, is the first fix. Heavy rewording loses 7 of 36 edits to unpaired removals and additions.
- **Client Check misses names written the hard way.** Plain names of other clients were all caught. Lowercase names, possessives, names split over two lines and an everyday-word name were caught 4 times in 12. The intended client's own name with "'s" or in short form ("We will train Saltmarsh staff") is flagged as another company.
- **Private Copy gives each form of a name its own alias.** A full name, the same name in capitals, the first name alone and a possessive each become a different `[Private n]`, so a rewritten reply loses who is who (4 of 16 entities consistent). On mixed forms a nickname survived in both batches, and a detected fragment was replaced inside an ordinary word ("deliv[Private 12]"), because names are replaced wherever the letters appear.
- **Fit Thread misses late corrections when the question uses other words.** On the short thread every answer was kept. On the long one only half the planted lines and 3 of 5 corrections made the 500-character selection.
- **Note Sorter splits short notes into too many groups.** With the 0.58 cut, four clear topics became 16 groups, 8 of them single notes. Seven overlapping topics scored better (ARI 0.92) because their notes are longer and share words within a topic.
- **Feedback Themes never changes a quote.** Every reply, including ones with commas, quotes and line breaks, appeared once with its spreadsheet row. Grouping is the weak part: six themes for four, and a reply that starts with the same words lands with others that do.
- **Find the Source finds remembered words but not always the reworded question.** Words found the right page every time, even when a line break fell inside the phrase. Related wording found 5 of 8 first when a same-topic look-alike was on another page.

The seven image tasks run each panel's own model and post-processing. Erase runs MI-GAN through the app's delivered worker program (`compactScript("erase", models)`), and Product Photos runs OR-MBG through the app's cutout worker (`pipelineScript`), both as `infer()` builds them. Attention, Grab, Whiteboard and Takes run the app's visual worker (`src/tools/visual-model.js` (retired)) with its pinned files, and Dumpling loads the pinned Face Landmarker with the panel's options. The panel logic they score moved, unchanged, into small modules both import: the brush marks, keep mask and composite in `src/tools/erase-mask.js` (retired), the product box and square in `src/tools/product-layout.js` (retired), the corner picker and Straighten in `src/tools/board-geometry.js` (retired), the focus peak, Grab cut and take markers in `src/tools/visual-post.js` (retired), and the landmarker and expression mapping in `src/tools/sticker-face.js` (retired). `tests/tool-quality-images.test.mjs` (retired) fails if a panel or the bench stops importing them.

`takes` scores the part of Takes the app decides: its 0.55 cut, its 0.75 s marker merge and its cut into takes, on Thumb_Up scores seeded the way a real held thumbs-up scores. `takes-camera` runs the recognizer itself on drawn frames. Flat and boxy hands were never found; a hand shaded on the recognizer's own landmark layout (each bone a lit, tapered limb over a filled palm) is. Of 288 trial frames (two styles, four sizes, three backgrounds, two skin tones, three tilts), 121 were found as a hand and 12 read as Thumb_Up over 0.55, best when large on a plain wall (0.71). That layout is the fixture, and its tiers are gated. Attention has no eye-tracking ground truth; a single saturated element among grey bars is the standard pop-out target, so the planted element is where the first look goes, and the rivals tier asks the map to rank it above duller ones.

Measured December 18, 2026 on the shared Apple M5 Max, macOS 27, Chrome 159, at `620e4081` (clean), `QA_PORT=9301`, in heavy-job slot 2, five separate `bench:models` runs. Every quality number was identical in all five; the times are medians.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality (easy / hard) |
| --- | --- | ---: | ---: | ---: | --- |
| erase | migan | 13952486 | 2558 | 821 | PSNR in the marks 36.2 / 20.6 dB, +14.9 / +2.6 over the object; 0 pixels changed outside the marks |
| dumpling | face-landmarker | 5878699 | 1169 | 106 | Fields right 87.5% front (eyes 87.5%, mouth 87.5%); 83.3% on twelve held-out faces (eyes 70.8%: winks read as open, mouth 95.8%); every face found |
| product-photos | ormbg-square | 33084171 | 11043 | 7121 | IoU 0.869 / 0.769; 2.3 / 314 px off centre; background pure white 99.9% / 54.2% |
| attention | unisal | 9075267 | 2009 | 405 | Peak on target 6/6 / 3/6; right ninth 6/6 / 2/6; NSS 1.72 / 1.32; AUC 0.999 / 0.984 |
| grab | edgetam | 16724100 | 3667 | 1495 | IoU 0.976 / 0.939 (worst 0.925 / 0.852); boundary F 0.97 / 0.97 |
| whiteboard | mlsd | 3929596 | 994 | 137 | Corner error 11.9 / 45.9 px (largest 13.7 / 61.3); ink F 1.00 / 0.90; paper spread 2.1 / 11.7 (17.4 / 27.6 without Soften shadows) |
| takes | take-rules | 0 | 0 | 0 | Take F1 1.00 / 0.73 (4/4 and 4 of 5 found, 2 extra); boundary error 0.13 / 0.35 s |
| takes-camera | gesture | 12293864 | 2939 | 1261 | Thumbs-up frames found 100% / 78% (no fist marked); take F1 1.00 / 1.00; boundary error 0.14 / 0.21 s |

What the image tasks show:

- **Erase leaves busy backgrounds smeared.** On a smooth scene the fill is close to the true background (36 dB); on brick it gains only 2.6 dB over leaving the object there. No pixel outside the marks ever changes.
- **Winks are drawn with both eyes open.** The landmarker reads one shut eye at 0.40 to 0.45, under the panel's 0.5 cut, so a wink (the Dumpling sample itself) is lost. Both eyes shut read 0.64 to 0.74. The small, dim, tilted faces scored higher than the large ones; size and light are not what this fixture finds hard.
- **A pale product on a pale table loses its square.** OR-MBG keeps part of the table, so the box takes in the table, the product lands 314 px off centre and half the background is not white.
- **Attention loses the target among rivals.** Alone, the planted element is always the peak. Among four duller rivals, the peak lands on it in half the layouts, and the panel names the right ninth in two of six.
- **Whiteboard corners take the frame's outer edge.** On a mild board each corner is about 12 px out, the width of the frame. A shelf and door frame near the edges pull corners 46 px off on average. Soften shadows evens the paper well when the corners are right (spread 2.1).
- **One stray thumbs-up frame splits a take.** The panel's rule turns any single frame over 0.55 into a marker, so a passing hand cuts a take in two; a missed frame inside a hold does not.

The tool tasks download about 300 MB, plus about 100 MB of Kokoro to synthesize the caption words; fixture building is outside the cold-byte count. Synthetic inputs are a screen, not a field result. The caption words are synthesized one at a time, so they are cleaner than running speech. The faces are cartoons. Treat the thresholds as regression floors measured on these fixtures, not quality targets. The same limits apply as above: models load on a blank page, not through the app's worker, delivery or compact files.

### Document, OCR and data tools

Eight tasks cover Searchable PDF, Support Ticket, Compare Estimates, Handwriting, Fill Forms, Charts, Redact and YouTube. Redact had shared the OCR task, which measures reading only; it now has its own. Each adapter runs the panel's own code, moved into small modules the panel imports: the PDF assembly in `src/tools/searchable-pdf.js` (retired), the report in `src/tools/ticket-report.js` (retired), the suggested items and matching in `src/tools/estimate-compare.js` (retired), the field matching and filling in `src/tools/form-fill.js` (retired), the crops in `src/tools/figure-crops.js` (retired), the masks and flattened export in `src/tools/redact-masks.js` (retired) and the transcript text in `src/tools/caption-transcript.js` (retired). OCR uses the app's Tesseract file and settings, with word boxes where `scanFiles` asks for them. Handwriting runs the app's worker program as `infer()` builds it (`workflowScript`), and Charts the app's layout worker (`visualWorker`, PP-DocLayout-S). The PDF tasks use the panels' pinned pdf-lib and pdf.js. Fill Forms has no model, and YouTube runs in Node with no network, through the server's and the CLI's json3 parsers and the panel's paste parser. Fixtures, scorers and adapters are in [tasks/docs.mjs](../scripts/bench/tasks/docs.mjs), [tasks/youtube.mjs](../scripts/bench/tasks/youtube.mjs), [references-docs.mjs](../scripts/bench/references-docs.mjs) and [quality-docs.mjs](../scripts/bench/quality-docs.mjs); gates and their measured numbers are in [tool-metrics.mjs](../scripts/bench/tool-metrics.mjs).

Measured December 18, 2026 on the shared Apple M5 Max, macOS 27, Chrome 159, from this change, `QA_PORT=9311`, inside a heavy-job slot. Five separate `bench:models` runs gave the same quality numbers every time (spread 0 on all 126 quality metrics); times are medians. Easy tier first, then the hard tier.

Measured again December 19, 2026 on the same machine with Chrome 159 after the metric fixes (PR #89), at `ad6d0c5` (Fill Forms at `0bb9f94`, after its fixture stopped carrying the save time), `QA_PORT=9411`, inside a heavy-job slot: five repeats of all 30 text, image, document and audio tasks with `--repeat 5 --shipped`. Every quality metric gave the same value in all five runs. The rows above for these tasks carry those numbers and the medians of their costs; the quality numbers that did not change are as first measured.

| Task | Adapter | Cold bytes | First ms | Repeat ms | Quality (easy / hard) |
| --- | --- | ---: | ---: | ---: | --- |
| searchable-pdf | tesseract-pdf | 4625951 | 1906 | 1007 | CER 0% / 1.1%; word boxes hit 97% / 92% (mean IoU 0.77 / 0.77); page count right in both |
| support-ticket | tesseract-ticket | 4120441 | 1753 | 468 | Field F1 0.89 / 0.18; buttons in their step 3 of 4 / 0 of 5; errors found 1 of 1 / 1 of 2, error precision 1.00 / 0.25; every planted email and phone masked |
| compare-estimates | tesseract-bids | 4120435 | 1076 | 322 | Over the list the panel suggests: left-out F1 1.00 / 0.75 (recall 1.00 / 1.00, precision 1.00 / 0.60); suggested items F1 0.86 / 0.88 |
| handwriting | trocr | 50834827 | 11194 | 5814 | CER 12% / 64% (ruled, slanted) / 355% (blue ink); WER 33% / 93% / 576% |
| fill-forms | pdf-lib | 0 | 9 | 5 | Fields right 100% / 95%; shared answers on one card 100% / 27%; values exact and locked fields unchanged in both |
| charts | doclayout | 6916532 | 1361 | 143 | Box F1 1.00 / 0.74 (precision 1.00 / 0.77, recall 1.00 / 0.71); mean IoU 0.81 / 0.55; figures wholly in a crop 75% / 92% |
| redact | tesseract-redact | 4120435 | 1188 | 424 | Spans hidden 4 of 4 / 5 of 10; masked words that are sensitive 64% / 42%; spans legible in the export 0 / 4 |
| youtube | parsers (Node) | 0 | 0 | 0 | Every easy track exact in all five paths; hard json3 exact on the server and CLI parsers; hard VTT 0 cues at the right start (92% by words alone, all rolling copies 2.2 s late), 48 extra, WER 719%; hard SRT 67% exact, WER 10%; hard copied transcript 83%, WER 9% |

What this shows:

- **Redact misses details without a label.** It hid every labeled name, email, phone and account number, and a member number inside a sentence, but a name inside a sentence and a phone and card number split across two lines stayed legible in the flattened export. A missed detail is a privacy miss, so this is the first place to improve. Masks cover whole lines, so labels such as "Email:" are covered too.
- **Support Ticket cannot read buttons.** Tesseract skipped the white label on a blue button on one of four screens at 18 px and on all five at 13 px, so the action a person took is missing from its step. The error rule also picks up settings lines with "timeout" or "failed" in them.
- **Compare Estimates flags items written in other words as left out.** "Site clean-up" does not match "cleanup", so the comparison shows it as missing. The suggested items also include the estimate number and the phone line.
- **Fill Forms shares an answer only between names that differ in case or punctuation.** "Zip" and "ZIP code" or "DOB" and "Date of birth" get separate cards, and a form that calls the emergency contact "Name" gets the applicant's name.
- **Pasted YouTube subtitles keep their markup.** An automatic VTT keeps each repeated line and its word timing tags, SRT keeps entities and italics, and a copied transcript joins chapter titles to the cue before them. The json3 tracks the lookup reads came back exact on both the server and the CLI.
- **Charts finds big figures but not all small ones.** On a three-column page with small figures and a note box per column it matched 17 of 24 figures, and 5 of its 22 crops matched none. Its padding of 1.6% of the page width lowers IoU, and one crop on the easy page cut off part of a figure.
- **Handwriting reads only dark ink.** The model read the neat lines in dark ink with 12% CER, but blue ballpoint on cream paper came back as unrelated text, with or without the jitter; dark ink on cream paper and smaller slanted lines on ruled paper also lose most words. Long lines fare worse than short ones, so the fixture uses two to four words a line. Converting the crop to dark-on-white grayscale before reading is the first thing to try.

The fixtures are drawn in the browser, so text rendering, and the Handwriting fonts in particular, depend on the machine; the fixture hashes in `results.json` change with them. Charts draws each page at the size the panel renders a PDF page, rather than rendering a PDF. Searchable PDF and Redact start from a canvas, where the panel starts from a photo or PDF. Support Ticket and Compare Estimates keep every section and use the reference item list, as if the person made no edits.

### The first five tools through the app's code

Text to Speech, Transcribe, Background Remover, Extract Text and Translate Subtitles had metrics before the others, but their bench loaded its own copies of the models. Their shipped adapters ([tasks/legacy.mjs](../scripts/bench/tasks/legacy.mjs)) now run the app's code:

- **Text to Speech:** the panel's `splitSentences`, then one request per sentence, in the chosen voice, to the engine worker program that `engine.js` starts (`engineScript` in [engine-runtime.js](../src/tools/engine-runtime.js)). The program carries the verified and compact Kokoro delivery, so the bench hears the compact model people download. Moonshine grades the audio through the same engine and the Transcribe panel's cuts. Seeded passages from [references-legacy.mjs](../scripts/bench/references-legacy.mjs) are scored on the words a listener hears (`speakable`: "$42.50" and "forty two dollars fifty cents" match).
- **Transcribe:** the panel's `speechCuts`, then each chunk through the engine worker, trimmed.
- **Background Remover:** the cutout worker (`pipelineScript`) on the photo as PNG, scored on the alpha of the PNG it returns. That PNG snaps faint alpha to 0 and 255, so `alpha_mae` fell from 0.0025 to 0.0012 with no change to the model. IoU did not change.
- **Extract Text:** the Tesseract library, language file, parameters and page text in `src/tools/ocr-setup.js` (retired), which the panel imports too.
- **Translate Subtitles:** an SRT file through the panel's `parseCues` (`src/tools/subtitle-cues.js` (retired)), the translation worker (`workflowScript`), then `exportCues`, read back.

Old keys keep their meaning: `roundtrip_wer` pools the three fixed sentences, `cer` the fixed invoice at two scales, `empty_cues` the committed cues. Each seeded case has its own key, with its seed. [tool-quality-legacy.test.mjs](../tests/tool-quality-legacy.test.mjs) fails if a panel and the bench stop sharing a call site or a setting. Changing the engine's CPU weights, the panel's sentence requests, chunk trimming, the cutout alpha snap, the panel's Tesseract parameters, the translation token cap or the cue parsing each failed it.

Measured December 19, 2026 (UTC) on the shared Apple M5 Max, macOS 27, Chrome 159, at `f6752da`, `QA_PORT=9431`, in a heavy-job slot: five separate repeats with `--repeat 5 --shipped`. Every quality value was the same in all five, so none needs a budget. Before is the earlier page loader on the same fixtures (December 18 noise table).

| Task | Case (seed) | Before | Now, median of 5 | Gate |
| --- | --- | --- | --- | --- |
| voice | three fixed sentences | WER 0 | WER 0 | ≤ 0.05 |
| voice | everyday passage (611) | — | WER 0 | ≤ 0.05 |
| voice | hard passage, default voice (612) | — | WER 5.6% (6 of 107 words) | ≤ 0.10 |
| voice | hard passage, George (612) | — | WER 4.7% (5 of 107) | ≤ 0.10 |
| voice | cost | 65.9 MB cold, first 10.7 s | 38.9 MB cold, first 8.4 s (compact Kokoro) | — |
| transcribe | clean / 10 dB / 0 dB | WER 0 / 0 / 50% | WER 0 / 0 / 50% | clean ≤ 0.05 |
| transcribe-hard | two voices / babble / small voices | WER 13.9% / 72.2% / 141.7% | the same | unchanged |
| ocr (extract) | fixed invoice, pooled | CER 1.2% | CER 1.2% | ≤ 0.05 |
| ocr (extract) | notice, 20 px (711) | — | CER 0.4% | ≤ 0.02 |
| ocr (extract) | small, turned 2°, soft, grainy (712) | — | CER 7.4% | ≤ 0.10 |
| ocr (extract) | two columns, 13 px (713) | — | CER 40.4% | ≤ 0.45 |
| cutout | mugs | IoU 0.9993, alpha MAE 0.0025 | IoU 0.9993, alpha MAE 0.0012 | IoU ≥ 0.95 |
| cutout-hard | hair / busy hair / flat dog | IoU 0.989 / 0.840 / 0.999 | the same | unchanged |
| translate-subtitles | committed everyday / hard | chrF 83.9 / 75.5 | chrF 83.9 / 75.5 | ≥ 80 / ≥ 70 |
| translate-subtitles | seeded everyday (811) / hard (812) | — | chrF 91.5 / 68.9 | ≥ 88 / ≥ 65 |

What the hard tiers show. The panel's sentence split ends a piece after "Ave." and "Rd.", so Kokoro gets "…913 Briarwood Ave." and "had moved to…" as two requests. In what Moonshine hears back, "Rd." comes back as "R.D.", "Lindqvist" as "Lindfisk", and "14th" as "14". Which model made each slip is not separated here; listen to the clips before changing either. Tesseract reads two columns line by line across both, which is most of the 40%. Marian loses idioms and the subjunctive in the seeded hard cues.

### The metric bar

Every tool's metric must meet the same bar, checked from code and the committed noise table by [metric-bar.mjs](../scripts/bench/metric-bar.mjs) and [tests/metric-bar.test.mjs](../tests/metric-bar.test.mjs):

1. **Listed:** a `TOOL_METRICS` entry with a task of its own. `PENDING` and a bare `same:` pointer do not count.
2. **Seeded:** its `reference` exists and names a seed, either a generator whose cases carry one or JSON with seeds.
3. **Tiers:** at least two measured tiers (case names, or a `-hard` task), and the tool scores worse on one of them, so a score has room to move. Tiers are read from `scripts/loop/noise.json`, so a tier counts only once it has been measured 5 times.
4. **Gated:** each task has its `SHIPPED` adapter in `run.mjs` groups, and the entry has a numeric threshold, or an `info` reason listed in `INFO_REASONS`.
5. **Shared:** the bench imports the module the panel imports, and a test names it (`SHARED` in metric-bar.mjs collects these from the metric tests). This checks imports only: it does not prove that the panel and the bench call the module with the same arguments.
6. **Noise:** every gated key has at least 5 measured repeats.
7. **Mapped:** `scores.mjs` produces every threshold's metric, in the direction the threshold reads.

Nothing binary may sit under `scripts/bench`. A tool that misses a point is listed in `KNOWN_GAPS` with exactly the points it misses and why; the test fails when a listed point is met or an unlisted one is missed. That list should only shrink. After changing a metric, the noise table or the gaps, run `node scripts/bench/metric-bar.mjs --write` to regenerate the table below.

<!-- metric-bar:start (generated by node scripts/bench/metric-bar.mjs --write) -->

7 of 8 tools meet the bar.

| Tool | Task(s) | Tiers measured (hard in bold) | Gates | Shipped adapter | Shared module (import check only) | Noise n | Status |
| --- | --- | --- | ---: | --- | --- | ---: | --- |
| voice | voice | voice, voice:everyday, **voice:hard**, voice:hard-second-voice | 4 | kokoro | engine-runtime.js, voice-sentences.js | 5 | Meets the bar |
| transcribe | transcribe, transcribe-hard | transcribe-hard, transcribe-hard:four-voices-babble-3db, **transcribe-hard:small-voices-0db**, transcribe-hard:two-voices-5db, transcribe:0db, transcribe:10db, transcribe:clean | 3 | moonshine, moonshine | engine-runtime.js, transcribe-chunks.js | 5 | Meets the bar |
| clean-audio | cleanup | cleanup:0db, **cleanup:10db** | 1 | rnnoise | voice-mix.js | 5 | Meets the bar |
| cutout | cutout, cutout-hard | cutout, cutout-hard:hair, **cutout-hard:hair-busy**, cutout-hard:pet-flat | 5 | ormbg, ormbg | inference.js | 1 of 5 missing | Gap: noise |
| edit-video | edit-video | edit-video:clean, edit-video:leave-alone, **edit-video:noisy-pair** | 7 | cohere-nano | analyze.js, cuts.js, edits.js | 5 | Meets the bar |
| add-captions | add-captions | add-captions:clean, **add-captions:noisy** | 2 | cohere-words | analyze.js | 5 | Meets the bar |
| reframe-video | reframe-video | reframe-video:clean, **reframe-video:hard**, **reframe-video:walk** | 7 | framing-planner | planner.js | 5 | Meets the bar |
| upscale | upscale | upscale:shapes, **upscale:text** | 2 | espcn | photo-detail.js | 5 | Meets the bar |

Why each gap is open:

- **cutout:** not listed in KNOWN_GAPS.

<!-- metric-bar:end -->

### Adding a metric to a tool

`npm run new-tool` adds a `todo` entry to `TOOL_METRICS` and a stub at `scripts/bench/references/<id>.json`. [tests/tool-quality.test.mjs](../tests/tool-quality.test.mjs) fails until the entry has:

1. A reference built from a seed. Commit only generators, text or small JSON. Draw images and synthesize audio at run time. No evaluation audio, images or weights in Git. Use fictional names and example domains.
2. A task in `groups` in [run.mjs](../scripts/bench/run.mjs), an adapter in [models.mjs](../scripts/bench/models.mjs), cases in [tool-fixtures.mjs](../scripts/bench/tool-fixtures.mjs), a scorer in `toolScore` in [browser.mjs](../scripts/bench/browser.mjs) and the metric names in [scores.mjs](../scripts/bench/scores.mjs). A family of tools can keep its cases, adapters and scorer in one file of its own, as the image tools do in [image-tasks.mjs](../scripts/bench/image-tasks.mjs), with one registration line in each shared file.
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

The original comparison found that RNNoise preserved words well on steady noise. In echo and chatter it removed parts of the words. Where RNNoise reports a voice, the [voice mix](../src/tools/voice-mix.js) originally kept a tenth of the original (−20 dB) under the cleaned track and fades it out over about 200 ms. A frame RNNoise cleared below about −54 dBFS gets no mix, so pauses stay 37–57 dB quieter than the input on steady noise and Shorten pauses still finds them. Without that rule the mix leaked into pauses and Shorten pauses found none on the fan, pink-noise and noisy speech fixtures. Speech level and the 4–8 kHz band stay within 1 dB of the clean reference on steady noise, and every output keeps the input's exact sample count. Chatter is still beyond this model: neither option cleans it.

On December 20 we filtered just the added signal at 350 Hz to keep low hum out of the voice mix. The filter fades in as the lag-one correlation of the removed signal rises from 0.5 to 0.8. Uncorrelated hiss keeps the previous mix. The cleaned signal keeps its bass. On three 48 kHz mono review clips decoded from MP3, RMS over the first and last second combined fell from −54.61 to −57.66 dBFS for fan hum and from −28.57 to −29.12 for chatter. Echo stayed at −83.94. The local speech recognizer returned identical words before and after for fan and echo. Chatter still masked part of the request for a seed catalog. Simply halving the mix lost words in the echo recording. Browser and CLI WAV exports each had 1,048,800 samples per clip with waveform correlation above 0.99998.

A 30-minute file took 114 s in desktop Chrome under the same load, and the saved WAV was exactly 1,800.0 s. The CLI used about 1.5 GB of memory for it.

That time predates the denoiser's [SIMD layer](local-runtime-plan.md#the-denoisers-simd-layer-exists), added December 22, 2026: about 2.7 times faster in the browser, with the same output bits. The CLI and local MCP use it too. In five alternating rounds on a busy Mac, `clean_audio` on 45-second, 5-minute and 12-minute files took about 2.4 times less time, with matching WAV hashes.

## Photo Upscaler and Note Sorter

These tools use pinned, unmodified publisher files in the [compact worker](../src/tools/compact-worker.js). The [public notices](../public/licenses/compact.txt) include the MIT notice and a reference to the Apache license. No new model binaries are distributed in the app. The first run also downloads ONNX Runtime Web and, for notes, the tokenizer library. Model sizes below exclude runtime code.

- [ESPCN from ONNX Model Zoo](https://huggingface.co/onnxmodelzoo/super-resolution-10/tree/395472c4b6b92f788357237983d83fd913cfe7e3) is Apache-2.0. The 240,078-byte graph takes a fixed 224 × 224 luminance tile and produces 672 × 672 pixels. One worker processes a tile at a time and discards an eight-pixel input halo. A change on December 22, 2026 lets it use up to four threads on an isolated page, about 3 to 5 times sooner with the same pixels. The 600,000-pixel input cap bounds output to 5.4 MP. At the limit each RGBA buffer takes 21.6 MB and multiple buffers coexist during comparison and export.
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
