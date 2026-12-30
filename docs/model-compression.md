# Model compression: shrink, then unshrink

## Summary

1. We ship a smaller lossy copy of a model's weights in a `.tdk` file. A worker turns it back into a normal ONNX file in the browser. That ONNX file has the same graph as the original.
2. The decoded file must match a pinned SHA-256. If anything fails (download, decode, size, hash, memory), the app downloads the original file instead.
3. Kokoro text to speech went from 301 MB to 31.9 MB on the WebGPU path and from 61.5 MB to 34.5 MB on the CPU path (gzip transfer sizes). On 288 held-out clips, both did as well as the shipped Q8 file or better on mean and p95.
4. This pays off for FP32 and FP16 models. It saves much less on int8 models (about 25%), it is risky for models that output text, and it is not worth doing for small files.
5. The encoder and the quality judge are not in this repo yet. They live in a gitignored research folder. See [Gaps](#gaps).

Related: [model delivery](model-delivery.md) covers manifests, R2 uploads and the general download path. This page covers only the compact copy.

## Words used here

- **Original**: the upstream file we pin in [`src/tools/model-files.json`](../src/tools/model-files.json), for example Kokoro `onnx/model.onnx` (FP32, 325,532,232 bytes).
- **Shipped yardstick**: a smaller file that already ships and that people already hear or read. For Kokoro this is the Q8 file `onnx/model_quantized.onnx`. A compact file must be no worse than the yardstick.
- **Compact file**: the `.tdk` file. It is lossy, so its decoded SHA-256 never equals the original's.
- **Decoded file**: what the browser rebuilds from the compact file. It is a normal ONNX file with the original graph and new weight values.

## 1. When to use it

Start with the source format. Most of the savings come from removing precision the model does not need.

| Source | What to expect | Evidence |
|---|---|---|
| FP32 or FP16 weights | Big win. Kokoro FP32 went to about 10% of its gzip size. | `lab/O33` (v5) |
| int8 weights (dynamic quantization) | About 10–30% below gzip. The int8 codes are already close to their entropy. | `lab/O18`, `lab/O05` |
| Lossless only (any format) | About 17% below raw on Kokoro FP32 and about 7% below gzip across all models. No quality question. | `lab/O15`, `lab/O03`, `lab/N04` |
| Model outputs text (speech to text, OCR, translation) | Less forgiving. One changed token is a visible error. Expect smaller safe cuts. | `lab/O18`, `lab/O21` |
| Model outputs audio or images | More forgiving. Small weight noise often can't be heard or seen. | `lab/O33`, `lab/O22` |
| File under about 5 MB | Not worth it. The decoder, the manifest entry, the hashes and the QA cost more than the bytes saved. | judgment call, not measured |

Use it when all of these hold:

- The model is large and its download is a real wait for people.
- There is a shipped yardstick, or you can build a fair quality test against the original.
- You can build test inputs the tuning never saw (see [quality bar](#3-the-quality-bar)).
- The runtime loads a plain ONNX file. The decoder only rebuilds ONNX weight bytes.

Don't use it when:

- The model is already int8 and you need more than about 30% off. Look for a smaller model instead.
- Quality differences would show up as wrong words, numbers or names and you can't test enough inputs to catch them.
- The host has not been proven to survive the decode (see the [iPhone Claude app case](#the-iphone-claude-app-case)).

Always try lossless first. If lossless is enough, stop there. Lossless output has the original hash, so there is no quality question.

## 2. The method, step by step

These steps follow the Kokoro work (`lab/O33/NOTES.md` in the research folder). Paths starting with `lab/` or `kokoro/` are relative to the research folder named in [Gaps](#gaps).

### Step 1. Baseline and yardstick

1. Pin the original and the shipped yardstick by SHA-256.
2. Measure raw size, shipped gzip size, `zstd -19` and `brotli -11` on the same bytes. Report savings against the gzip transfer, because that is what people download today.
3. Measure the yardstick's distance from the original on your quality metrics. That gap is the allowed budget. For Kokoro: Q8 vs FP32 median MCD 1.549 dB, median mel L1 1.952 dB, WER 1.866% (`kokoro/yardstick.json`).
4. Measure the noise floor. Run the original twice with different settings. For Kokoro, FP32 at 1 vs 4 threads differs by 0.107 dB median MCD. Anything inside the noise floor counts as "equal".

### Step 2. Lossless first

Split each tensor into fields and entropy code them. For FP32: sign, exponent and top mantissa bits get coded; the low mantissa bits are stored raw.

- Kokoro FP32: 268.4 MB, 17.55% below raw and 10.9% below gzip (`lab/O15`). The low mantissa bits are close to random, so about 17% is the ceiling (`lab/O03`).
- int8 payloads: about 2–4% below gzip, zstd or brotli (`lab/O05`).
- Across all 77 shipped assets: about 28% below raw and about 7% below gzip (`lab/N04`).

If you need more than that, go lossy.

### Step 3. Sensitivity map

Find out which parts of the model can take coarse weights.

1. Group the tensors by module (for Kokoro: decoder convs, generator, BERT, prosody LSTMs, duration path, pitch path and so on; `lab/O17`).
2. Quantize one group at a time and leave the rest exact. Run the judge on a few inputs. Record the damage per group (`lab/O27/sens.json`).
3. Look for paths where a small error changes the whole output. In Kokoro the **duration path** (BERT, text encoder, duration LSTM and projection) changes timing, and the **pitch path** (F0 branch, shared LSTM, source convs) changes intonation. Both need finer steps. The upsamplers needed finer steps too.

### Step 4. Mixed precision

1. For each tensor, build a rate grid: coded bytes and weight error at step multipliers `c = 2^(-k/4)` (`lab/O33/rates.py`).
2. Pick one step per tensor to minimize predicted damage under a byte budget. Kokoro used a Lagrangian choice with bisection to the budget (`lab/O33/alloc.py`).
3. Cap the sensitive paths from step 3 at finer steps. Pay for them with coarser steps on parts the map says are safe.

Kokoro v5 ended near 2 bits per weight on decoder convs and 4–6 on BERT, prosody LSTMs and embeddings.

### Step 5. Error-compensating rounding (GPTQ-style)

Plain rounding is the weakest step. Rounding with error compensation fixed most of the gap.

1. **Capture calibration activations.** Run the original model in ONNX Runtime with the input of every weight-consuming node exposed as an extra graph output. Accumulate `H = XᵀX` for each weight (im2col rows for convs, per-direction inputs for LSTMs). Sample at most a few thousand rows per layer (`lab/O33/capture5.py`, `lab/O33/o31lib_copy.py`).
2. **Use calibration inputs the judge never sees.** Kokoro v5 used 12 sentences that are not judge sentences, with voices `af_bella` and `am_adam`, which the main judge does not use. Layers that only see the style vector got `H` from voice style tables.
3. **Run GPTQ** on the same per-row grid the file will store: act-order, damping 0.01, one pass per unit at the step chosen in step 4 (`lab/O33/gptq5.py`).

Measured effect: at the same bytes and the same steps, GPTQ cut median mel L1 by 0.45 dB and median MCD by 0.41 dB vs plain rounding (`lab/O33` v4a vs v4a_rtn).

### Step 6. Per-row steps

Each output row `r` of a tensor gets its own step: `step_r = c_t × rms(row r)`.

- The step is stored as an 8-bit minifloat. The decoder reads it as the FP16 value whose bits are `k << 7` (5-bit exponent, 3-bit mantissa, about 9% spacing). This cut metadata from 493 KB to 375 KB.
- The integer index is `q = round(w / step_r)`. The rebuilt weight is `(q − sign(q) × delta) × step_r`. `delta` is one FP16 value per tensor, fitted by least squares. GPTQ tensors use `delta = 0`.
- The row axis depends on the op: Conv, ConvTranspose, Gemm and Gather use axis 0, MatMul uses output columns, LSTM uses gate rows. The decoder uses `step[(k // a) % c]` for all of them.
- Small tensors (1-D or under 4,096 values: biases, norms) are stored as FP16 or kept as exact FP32.

### Step 7. Entropy coding (rANS)

- One static frequency table per tensor, 13-bit precision.
- Blocks of 65,536 symbols. Each block starts fresh, so blocks can be decoded in parallel.
- Four interleaved rANS states per block. Each state stays in `[2^15, 2^31)` so the JavaScript decoder only needs int32 math. Renormalization reads one 16-bit word.
- Measured overhead vs order-0 entropy: +0.06%.

### Step 8. Pack the `.tdk` file

See [the format](#the-tdk-format) below. The reference encoder and Python decoder are `lab/O33/tdk.py`.

### Step 9. Check the decode before judging

1. The Python decoder's output must be bit-identical to the encoder's dequantized arrays (`build_v5.py` checks every tensor).
2. The JavaScript decoder's output SHA-256 must equal the Python decoder's.
3. Pin that SHA-256. It becomes `compact.decoded` in the manifest.

### Step 10. Judge, hold out, listen

See [the quality bar](#3-the-quality-bar). Only then wire it in.

### Variant: keep a quantized graph (Kokoro CPU path)

The CPU path runs the Q8 graph, so its compact file must decode to that exact graph. `q8small_v2` (`lab/O33/q8small.py`) does this:

- MatMulInteger weights get new int8 codes and per-channel scales. ConvInteger and DynamicQuantizeLSTM keep Q8's scales and zero points and use a per-row integer sub-grid. These are record kind 3.
- The duration and pitch paths stay on Q8's own grids, with GPTQ choosing the codes.
- Other FP32 tensors are kept exact.

It is less efficient than the FP32 route (34.5 MB vs 31.9 MB). Q8's activation quantization adds its own noise, so weight error adds on top of an existing floor.

**The package runs the Q8 convolutions in float.** ONNX Runtime quantizes an activation, runs `ConvInteger` and scales the result back for each of the 87 convolutions. On an Apple silicon Mac that operator was 89% of the run time. `floatConvolutions()` in [`kokoro-float.mjs`](../packages/tooldrawer/src/core/kokoro-float.mjs) edits the verified file in memory, so each chain becomes `DequantizeLinear > Conv` with the same 8-bit weights. The result must match a SHA-256 pinned in `speak.mjs` for each source file. If it does not match, or the session cannot start, the verified Q8 graph runs instead. Linux and Windows still run the Q8 graph: nobody has compared the two there yet (`FLOAT_IS_FASTER` in `speak.mjs`). No new download is needed. A new Kokoro file needs a new pin, which `test/kokoro-float.test.mjs` checks.

### The `.tdk` format

All integers are little-endian. The decoder is [`src/tools/kokoro-compact.js`](../src/tools/kokoro-compact.js) (`decodeKokoroCompact`).

```
file  = "TDK1" | u32 meta_len | meta (raw deflate, meta_len bytes) | rANS words (u16) to end of file
meta  = u32 json_len | JSON header | ONNX skeleton (header.skel bytes) | side arrays (header.side bytes)
```

- **Magic**: bytes `TDK1` (`0x314b4454` read as a little-endian u32).
- **Metadata** is raw deflate, so the browser's built-in `DecompressionStream("deflate-raw")` opens it. No extra library is needed.
- **JSON header**: `skel` (skeleton length), `side` (side-array length), `onnx` (decoded file length) and `t` (the record list).
- **Skeleton**: the original ONNX bytes with the weight payloads cut out. The graph, names, attributes, int64 constants and tiny tensors stay byte-identical.
- **Side arrays**: frequency tables, steps, block lists and small tensors. Offsets in records are byte offsets into the side area. Each array is 4-byte aligned.
- **Records** are sorted by skeleton offset `off`. The decoder copies skeleton bytes up to `off`, writes the tensor, then continues. At the end the output length must equal `header.onnx`.

| kind | layout | output |
|---|---|---|
| 0 | `[0, off, n, side]` | `n` raw FP32 values copied from the side area |
| 1 | `[1, off, n, side]` | `n` FP16 values widened to FP32 |
| 2 | `[2, off, n, a, c, base, A, steps, freq, blocks, nblk, word_off, delta_f16, step_fmt]` | ECSQ: rANS indices × per-row steps, written as FP32. `step_fmt` 1 means u8 minifloat steps, otherwise FP16 steps |
| 3 | `[3, off, n, a, c, base, A, k, freq, blocks, nblk, word_off, zero, signed]` | Quantized codes: `byte = zero[r] + k[r] × (symbol + base)`, with u8 `k` and u8 or int8 `zero` per row. Writes `n` bytes |
| 4 | `[4, off, n, side]` | `n` u8 minifloats (FP16 bits `k << 7`) widened to FP32 |
| 5 | `[5, off, n, a, c, base, A, steps, freq, blocks, nblk, word_off]` | BF16 weights: rANS indices × per-row u8 minifloat steps, rounded to BF16. Writes `2n` bytes |
| 6 | `[6, off, nblocks, step, base, A, scales, freq, blocks, nblk, word_off]` | GGUF Q8_0 blocks: a 2-byte FP16 scale copied from the side area, then 32 int8 codes, each `(symbol + base) × step`. Writes `34 × nblocks` bytes |

**Lane layout** (kinds 2, 3, 5 and 6): the tensor's symbols are split into blocks of 65,536. Each block begins at `word_off` (for the first block) or right after the previous block. It starts with 4 states, each made of two u16 words (high word first). Symbol `k` of a block uses lane `k mod 4`. When a state drops below `2^15`, the decoder shifts in the next u16 word. The `blocks` array holds one u32 per block (its word count), so a future decoder can jump to any block. The current decoder runs the blocks in order. `A` is the alphabet size, `base` the smallest index, and `a` and `c` set the row rule `step[(k // a) % c]`. Kind 6 has one `step` for all rows.

Measured decode: about 0.27–0.36 s for the whole Kokoro model in Node on one thread (`lab/O33`). The research decoder is about 1.1 KB after brotli. Phone decode times are not measured yet, but telemetry records them as `decode_ms`.

## 3. The quality bar

### What to compare

- **Reference**: the original model (Kokoro FP32), never the yardstick.
- **Yardstick**: the shipped smaller file (Kokoro Q8), scored against the same reference on the same inputs.
- **Pass**: the candidate is no worse than the yardstick. Using the original as reference keeps the yardstick from becoming the target.

### Metrics for speech output

The judge is `kokoro/eval/judge.py`. Each candidate clip is compared with the FP32 clip for the same sentence and voice:

- Spectral: mel L1 (dB) and mel cepstral distortion (MCD, dB), after DTW alignment.
- Pitch: F0 RMSE (cents), gross pitch error (%), voiced/unvoiced error (%).
- Timing: duration deviation (%).
- Words: a Whisper tiny.en round trip, giving WER and CER against the sentence text.

The Whisper round trip is a **gross-failure guard**, not a fine ruler. It did not rank 8-bit, Q8, 4-bit and 3-bit rounding in the right order (`kokoro/eval/README.md`). Use it to catch broken speech, not to choose between close candidates.

Speech-to-text models use WER against the shipped model on the same audio, plus token agreement (the bar in `lab/O18`: no more than 0.5 points worse).

### Held-out sets

Tune on one set and decide on another. Several Kokoro candidates passed the main judge and then failed held-out checks:

| candidate | bytes | worse than Q8 on held-out |
|---|---:|---|
| v5 (shipped) | 31,868,965 | nothing |
| B31c | 31,944,389 | F0 worst, V/UV worst, WER, CER |
| O32_Y2 | 30,342,217 | MCD median and worst, pitch worst clips, WER, CER |
| O32_Y1 | 30,803,979 | the same as O32_Y2 |
| N11_30.25 | 30,253,538 | F0 worst, WER, CER |

Source: `kokoro/VERIFIED.md`. The held-out sets were 24 new sentences each (`kokoro/holdout/`, `kokoro/holdout2/`), times 6 voices, so 144 clips per set and 288 in total.

Be honest about what "held out" means. The sentences were new. Two of the six held-out voices (`af_bella`, `am_adam`) were v5's calibration voices, used with different sentences. For the next model, keep calibration, tuning and held-out inputs fully apart.

### Compare per clip, use mean and p95

Single worst clips are noisy. In the `q8small` sweep, pass or fail did not even follow file size: a 35.4 MB build failed where a 34.5 MB build passed, on one worst clip (`lab/O33/NOTES.md`). So the deciding test is paired and per clip:

1. Score the candidate and the yardstick on the same held-out clips.
2. For each metric, take the per-clip difference. Report the mean, a 95% interval for the mean difference, p95 and how many clips got better or worse.
3. Pass if the mean and p95 are no worse than the yardstick, or the interval includes zero (a tie).
4. Report worst clips too, but don't decide on them alone. Listen to them.

Kokoro results over the 288 held-out clips (`kokoro/perclip_summary.json`; lower is better):

| metric | Q8 mean / p95 | v5 (WebGPU) mean / p95 | q8small_v2 (CPU) mean / p95 |
|---|---|---|---|
| mel L1 dB | 1.853 / 2.21 | 1.459 / 1.83 | 1.668 / 1.99 |
| MCD dB | 1.473 / 1.72 | 1.332 / 1.60 | 1.479 / 1.74 (tie: interval −0.013 to +0.021) |
| F0 RMSE cents | 94.9 / 209.0 | 63.9 / 185.1 | 70.5 / 176.0 |
| V/UV error % | 3.71 / 7.67 | 3.12 / 6.40 | 3.55 / 7.45 |
| gross pitch error % | 0.70 / 2.90 | 0.48 / 2.30 | 0.54 / 2.18 |
| duration deviation % | 0.73 / 1.96 | 0.54 / 1.43 | 0.64 / 1.80 |
| word errors (3,192 words) | 64 | 62 | 60 |

Both files still lose some single worst clips. For example, v5 has a worse F0 and V/UV worst clip on the second held-out set, and q8small_v2 loses V/UV worst on both sets (`kokoro/holdout*/result_PC_*.json`). That is why worst clips are reported but don't decide.

Note: the earlier rule was "no worse on every stat, worst clips included" (`kokoro/README.md`). It was replaced by the paired mean/p95 rule above because worst clips flipped on noise. The script that turned `per_PC_*.json` into `perclip_summary.json` was not saved (see [Gaps](#gaps)).

### Listen

Render the same few clips for the original, the yardstick and the candidate, and listen side by side (`kokoro/eval/listen/render.py`, `kokoro/holdout/listen/`). Metrics miss things like clicks or a robotic timbre on one voice.

### Also note what people actually hear

WebGPU users heard FP32 before. With v5 they hear something between FP32 and Q8. That is a small step down for them, accepted because Q8 already ships to everyone else.

## 4. Wiring a compact file into delivery

Each item below was checked against code at commit 990220b on `dev`.

### Manifest

Add a `compact` object to the file's entry in [`src/tools/model-files.json`](../src/tools/model-files.json):

```json
"onnx/model.onnx": {
  "bytes": 325532232, "parts": ["…"], "sha256": "8fbea5…", "gzip": 301263805,
  "compact": { "bytes": 31868965, "parts": ["…"], "sha256": "d080e1…", "decoded": "3c1902…" }
}
```

- `bytes`, `parts` and `sha256` describe the `.tdk` file itself. `parts` holds one base64 SHA-256 per 4 MiB block, the same as for originals.
- `decoded` is the hex SHA-256 of the decoded ONNX file. Its length must equal the original's `bytes`.
- Use exactly these four keys. No `gzip` key: compact objects have no gzip copy. The test `tests/kokoro-compact.test.mjs` enforces this, and `scripts/build-html.mjs` packs exactly these four fields into the built manifest.
- Only the two Kokoro loader files and IS-Net (Background Remover's second opinion) have compact entries today. `tests/kokoro-compact.test.mjs` and `tests/cutout-second-opinion.test.mjs` assert them, so update those when you add one.
- A modified file needs a notice that says what changed. Add it to [`public/licenses/compact.txt`](../public/licenses/compact.txt). Apache-2.0 requires one for every changed file.

### Upload

The compact file is served from `https://models.tooldrawer.app/v1/<compact.sha256>.bin`. There is no Hugging Face backup for it, because the original file is the backup. Follow the upload rules in [model delivery](model-delivery.md): ask the owner first, never overwrite a key, use immutable cache headers and CORS `*`. There is no upload script in the repo. Then run `node scripts/models.mjs --verify` (headers) and `npm run models` (full hash check). [`scripts/models.mjs`](../scripts/models.mjs) checks compact objects as separate files. It checks their own hashes, not the decoded hash.

### Download, decode, verify

[`src/tools/delivery.js`](../src/tools/delivery.js) (`installDelivery`, `download` and `expand`):

1. A request for a file with a `compact` entry first tries `expand`.
2. `expand` downloads the compact object from R2 and checks every 4 MiB part hash as it arrives.
3. It calls the decoder, then checks the decoded length against the original `bytes` and the decoded SHA-256 against `compact.decoded`.
4. On success it returns the bytes with the header `x-tooldrawer-decoded: <decoded sha>`. The model loader saves them in Cache Storage (`transformers-cache`) under the usual Hugging Face key, so the next visit doesn't download anything.
5. On any failure it records why and falls through to the normal path: `.bin.gz`, then the original `.bin`, then Hugging Face.

The reason goes in `stats.compact`. It is one of `used`, `cached` (the model came from browser storage, either an earlier decoded compact file or a saved original, so nothing downloaded), `guard`, `off`, `download`, `hash`, `decode`, `size`, `memory` or `patch_stalled` (rebuilding the Q8 voice from a cached FP32 file stopped because the patch download or a cache read made no progress for 12 seconds). The allowed list is `COMPACT_OUTCOMES` in [`src/telemetry/vocab.js`](../src/telemetry/vocab.js), shared by the page and the collector, so add any new reason there. Reports carry it on the `model_load` `ready` event (including the one a chat card's voice frame relays), on `voice_load` `ready`, and on a Kokoro `run_finished`, including a warm run. `decode_ms` is recorded on success.

Rules that live only in code comments or tests:

- **The decoder must be self-contained.** [`src/tools/engine-runtime.js`](../src/tools/engine-runtime.js) (`makeWorker`) turns `decodeKokoroCompact` into a string and puts it in a blob worker. That means no imports and no outside variables. `directRuntime` passes the same function for hosts that block blob workers. A test checks that the built chat and speech-frame bundles keep the decoder source intact (`scripts/compact-chat.mjs`).
- **Other code must not mistake decoded bytes for the original.** [`src/tools/kokoro-patch.js`](../src/tools/kokoro-patch.js) (`cachedKokoroQ8`) rebuilds Q8 from a cached original FP32 file. It skips cache entries that carry `x-tooldrawer-decoded`. Any new code that reads cached weights and expects original bytes must do the same.
- **Memory.** The compact bytes and the full decoded file are in memory together during decode (about 32 + 326 MB for FP32). A `RangeError` or allocation error is reported as `memory` and falls back. A worker that the operating system kills outright cannot fall back.
- **Shared decoder copy.** The CLI uses a copy at `packages/tooldrawer/src/shared/kokoro-compact.js`, kept in sync by `node scripts/sync-cli-shared.mjs`. The CLI prefers compact files, caches the decoded file as `<decoded>.bin`, and has a `--no-compact` option (`packages/tooldrawer/src/core/assets.mjs`).
- **Visible sizes.** The voice menu shows the compact sizes (`Graphics chip, 32 MB`, `Processor, 35 MB` in [`src/tools/voice.js`](../src/tools/voice.js)), and the tool catalog shows `32–35 MB`. A test fails if these don't match the manifest.
- **Not every path uses compact files.** The workerless pure-JS Kokoro engine ([`src/tools/kokoro-js/runtime.js`](../src/tools/kokoro-js/runtime.js)) defaults to the original Q8 file (gzip first). The signed `td_probe=audit&td_early=1` connector opts an opaque workerless iPhone voice card into [progressive Q8](../scripts/iphone-voice/README.md#progressive-q8-trial). Each chunk is verified before its weights can be used, and the reconstructed model must match its own pin before playback. A failed transfer or decode falls back to the original. Cancellation stops the job. The lossy model stays in the card's retry map under its separate decoded digest.

### Guards for hosts that are not proven

Claude on iPhone and iPad first shipped behind a guard that kept the original files, because one early test build failed there with "Could not download the local model". The guard was removed on 2026-12-18 after telemetry went live: a compact failure falls back to the original file and reports why in `compact`. To guard a host again, pass the string `"guard"` instead of the decoder to `installDelivery` in [`src/tools/engine-runtime.js`](../src/tools/engine-runtime.js); delivery then records `compact: "guard"`.

For a new model, add a guard like this for any host where the compact path is not proven on a real device. Remove it once the host is proven. The file's header comment says how.

### Tests to copy

- [`tests/kokoro-compact.test.mjs`](../tests/kokoro-compact.test.mjs): manifest shape, visible sizes, a real decode to the pinned hash (needs the `.tdk` files locally; set `KOKORO_COMPACT_DIR` or run `npm run models -- --cache`; without them these checks skip with a reason, and `REQUIRE_COMPACT=1` makes them fail instead), fallback after a corrupted part, missing object, truncated object, decoder error, out of memory, wrong decoded size or hash, and the guard. It also checks that files without a compact entry never touch the compact path.
- [`tests/qa/kokoro-compact.spec.mjs`](../tests/qa/kokoro-compact.spec.mjs): in a real browser, the CPU voice downloads the compact object, decodes it and speaks, and exports a WAV. A corrupt compact object falls back to the original and still speaks. Needs `QA_MODEL_CACHE=1` and the compact file in `dist/qa-models`.

## 5. Results

| model | path | original transfer (gzip) | compact | vs gzip | quality evidence | status |
|---|---|---:|---:|---:|---|---|
| Kokoro 82M | WebGPU (FP32 graph) | 301,263,805 B | 31,868,965 B (v5) | −89.4% | 288 held-out clips, paired, vs Q8 yardstick; listening | shipped on the website and in chat panels |
| Kokoro 82M | CPU (Q8 graph) | 61,534,734 B | 34,536,397 B (q8small_v2) | −43.9% | same 288 clips; MCD a tie, all other means better | shipped on the website, in chat panels and in the CLI |
| Whisper tiny.en | encoder + decoder (int8) | 24,216,287 B | 17,717,729 B | −26.8% | 80 synthetic utterances, WER +0.40 pt vs shipped | research only (`lab/O18`) |
| Moonshine tiny | encoder + decoder (int8) | 20,418,755 B | 15,676,869 B | −23.2% | 80 synthetic utterances, WER −0.13 pt vs shipped | research only (`lab/O18`) |
| Kokoro FP32, lossless | WebGPU | 301,263,805 B | 268,398,097 B | −10.9% | byte-exact | research only (`lab/O15`) |
| IS-Net general-use | Background Remover second opinion (FP32 graph) | 163,757,298 B | 38,615,315 B (8-bit row steps) | −76.4% | 38 photos paired against FP32: all 156 hole decisions the same, cutout IoU change 0 | this change; [model benchmarks](model-benchmarks.md#background-remover-second-opinion) |

About the speech-to-text rows:

- They are already int8. The token embedding of Whisper carries only about 4 bits per weight, so "4-bit" saves nothing there. Only entropy-coded steps below 4 bits help.
- Text is unforgiving. One Moonshine setting produced empty transcripts on 28 of 80 clips (the model emitted end-of-text first). Some steps got worse as they got finer.
- They were not tested on held-out audio. Screening used the first 40 utterances and the verdict used all 80, including those 40. Treat them as promising, not proven.

Other research results, for scale: vision models (`lab/O22`) reached 57% below gzip at a mean-quality bar. Handwriting OCR (`lab/O21`) broke at 4 bits (CER 3.7% → 63%), so no lossy variant passed.

### The iPhone Claude app case

This is still unsolved. On iPhone and iPad, inside a Claude panel, one report ended with "Could not download the local model" after the compact path was enabled. The cause is unknown, and that was a research test build, not the shipped delivery code. With the guard removed (2026-12-18), the shipped build falls back to the original on any compact failure and reports the reason in `compact`. Check those reports from a real iPhone run before calling it solved.

Possible causes (none verified): the operating system killing the worker during the about 360 MB decode peak, which skips the fallback; or the panel's sandbox treating the compact request or `DecompressionStream` differently. Next step: reproduce on a real device in the Claude app with metrics on, read `compact` and `decode_ms` from the `run_finished` ready event, and `errorStage` from any error report.

## 6. What did not help

These were measured, so don't retry them without a new idea (sources in `lab/*/NOTES.md`):

- Dead-zone rounding: lost 0.05–1.5 dB weight SNR at the same bytes (`O33`).
- Lloyd (k-means) level grids: no gain over uniform steps at the same rate (`O32`).
- Bias correction after GPTQ: no gain (`O32`).
- Low-rank factors, unstructured pruning, structured pruning: all lost to plain quantization at equal bytes (`O26`).
- Sparse FP16 outliers: helped fixed-range 4-bit, but not entropy-coded steps (`O26`).
- Cross-layer deltas and shared bases: made files bigger or broke quality (`N05`).
- Context models for lossless FP32: at most about 0.2% more (`O03`, `O15`).
- Vector and lattice quantization: no quality proof (`O25`).
- Tuning on the main judge set only: overfit (see the held-out table above).

## Gaps

### The encoder is not in the repo

The encoder, judge and data are in a gitignored research folder on one machine: `dist/tensor/` of the `research/lossless-model-codec-1217` worktree. Only the browser decoder and delivery code are in the repo.

**Decision: not in the repo yet.** The plan is a new `scripts/compress/` folder. It holds only the simple encoder so far: [`tdk-rows.mjs`](../scripts/compress/tdk-rows.mjs) writes kind 2 records with one 8-bit step per output row and no GPTQ, and reproduces IS-Net's compact file byte for byte. The Kokoro encoder below is still outside the repo. The core is about 2,350 lines, which is close to the size limit, but it is not clean enough to move as is:

- It reads data from six other lab folders: `O08/q8map.json`, `O16/harness/` (judge base and inputs), `O17/inputs.json` (calibration sentences), `O27/sens.json` (sensitivity), `O31` (GPTQ core) and the `kokoro/` folder.
- It has hard-coded absolute paths and temporary scratch folders (`O31_SCRATCH`, `/private/tmp/...`) for the captured activations and the GPTQ cache.
- There are several versioned scripts (`build.py`, `build_v4.py`, `build_v5.py`, `capture5.py`, `gptq5.py`) and settings passed in environment variables.
- GPTQ processes crashed now and then inside numba or LAPACK, so the build retries until it completes (`build_q8s.sh`).
- `common/td.py` loads models from a machine-specific asset list. It could point at `dist/qa-models/<sha256>.bin`, which `npm run models -- --cache` fills.
- The judge needs the shipped Whisper tiny.en files and an FP32 reference cache (39 MB, can be rebuilt).
- The script that made `perclip_summary.json` (paired differences, intervals, p95) was not saved.

What should move, as one Python package with a `requirements.txt` (Python 3.12, numpy, scipy, numba, onnx, onnxruntime, constriction, soundfile; Node 24 for the JS decode check):

| piece | research source | lines |
|---|---|---:|
| ONNX span parser (`onnx_tensors`) | `common/td.py` | 125 |
| `.tdk` encoder and Python decoder | `lab/O33/tdk.py` | 303 |
| rate grid, allocation, groups | `lab/O33/rates.py`, `alloc.py`, `groups33.py` | 106 |
| activation capture and GPTQ core | `lab/O33/o31lib_copy.py`, `capture5.py`, `gptq5.py` | 448 |
| FP32-graph build | `lab/O33/build_v5.py` | 46 |
| Q8-graph build | `lab/O33/q8small.py`, `build_q8s.sh` | 323 |
| JS decode check | `lab/O33/tdk_decode.mjs` (same logic as `src/tools/kokoro-compact.js`) | 136 |
| judge | `kokoro/eval/judge.py`, `lab/O16/harness/ttseval.py` | 740 |
| held-out runner | `kokoro/holdout/holdout.py`, `make_inputs.mjs` | 104 |
| small data | recipes `v5.json`, `dur_path.json`, `pitch_path.json`, sentence and input JSON files, `yardstick.json`, `sens.json`, `q8map.json` | data |

Never commit model weights, `.tdk` files, captured activations or audio. The research folder holds `lab/O33/out/` (63 MB of `.tdk` files) and judge caches. They stay out of Git.

### Other gaps

- **Phone decode time and memory** have not been measured. Watch `decode_ms` and the `memory` fallback rate in telemetry.
- **The iPhone Claude app case** is open (see above).
- **Speech-to-text** results lack a held-out set.
- **The decoder is Kokoro-named** (`decodeKokoroCompact`) but the format is general: the Phonon voices use it too. A guard for one model only would need a per-model setting.
- **Phone-sized "medium" files** are untested: the CPU file still decodes to the full 92 MB Q8 graph, so it saves download time but not memory.

## Checklist for a new model

1. Pin the original and the yardstick. Measure gzip, zstd and brotli sizes, the yardstick gap and the noise floor.
2. Try lossless. Stop if it is enough.
3. Write the judge. Freeze three separate input sets: calibration, tuning and held-out.
4. Build the sensitivity map and the per-tensor rate grid.
5. Allocate bytes, capping the sensitive paths.
6. Capture calibration activations and run GPTQ on the stored grid.
7. Pack the `.tdk` file. Check that the Python and JS decodes are bit-identical and pin the decoded SHA-256.
8. Judge on the tuning set, then decide on the held-out set: paired per clip, mean and p95, plus listening (or reading, for text).
9. With the owner's OK, upload the compact object. Add the `compact` entry, then update the tests, the visible sizes and the telemetry reasons.
10. Test fallback (a corrupt object) and success in a real browser. Add a guard for any host you have not tried on a real device.
