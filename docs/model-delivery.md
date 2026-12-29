# Model delivery

How ToolDrawer gets model files to the browser, checks them and keeps them. For making files smaller, see [model compression](model-compression.md).

## Remove Fillers & Pauses

The [video models](edit-video.md#model-files) come from pinned Hugging Face and PyPI revisions. The local agent command uses the same pins, copied by `node scripts/sync-cli-shared.mjs`. Its model cache is separate from the website. `npm run build:video-cli` packages only the browser runtime and notices. Preparing the models downloads about 580 MB. Run `npm run verify:local-package` with ffmpeg and desktop Chrome to test a fresh install, an offline edit and its saved MP4.

## Reframe Video

The [reframing models](reframe-video.md#model-files) come from pinned Hugging Face revisions, about 23 MB in six files. The browser keeps them in the `td-reframe-video-v1` cache and rebuilds LR-ASD as ONNX on the device from its checked original. The local agent command uses the same pins and keeps the files in its own subfolder of the CLI cache.

## Our own copies for the video and sound tools

Six tools pin their models in `origins.json` files. An empty copy list leaves all downloads on the publishers’ hosts. On the website, a file whose SHA-256 is in [`our-copies.json`](../src/tools/our-copies.json) comes from `models.tooldrawer.app` first (compressed, then original) and from its publisher second. A file that is not listed comes from its publisher only.

- **Never edit the list by hand.** [`upload-copies.mjs`](../scripts/upload-copies.mjs) adds a hash after it has downloaded the public copy and checked it. Without `--upload` it only shows what it would do. Get the repository owner's explicit approval before uploading. `npm run models -- --verify`, which every release runs, checks each listed file.
- **Saved models stay.** Every file is saved under its publisher's address, whichever host sent it, so changing the list downloads nothing again.
- **A host in trouble goes last.** No answer in 12 seconds, a lost connection before the first byte, a 5xx or a 429 moves that host to the end for five minutes, for every file in the job. Verified blocks carry over to the next host.
- **A slow host is compared, not dropped.** Below 1 MB/s over 10 seconds, the worker times a piece of the file from the other host. It moves only if that is three times faster, so a slow home connection stays where it is.
- **After one try each, both hosts take turns,** with four waits in between, before the person sees an error.
- **LR-ASD is not copied.** The reason is in `NOT_COPIED` in the script. When it cannot be downloaded, Reframe Video goes on without it.
- The list is for the website. The npm package reads only `origins.json`, where `"mirror": true` does the same job.

`tests/our-copies.test.mjs` runs each of these against two local servers.

## Downloading a pinned file in a bundled worker

For an `origins.json` file, use [fetchOriginAsset](../src/tools/origin-assets.js). By default it reads only a verified local copy. After the tool has approved the job, pass the decision with the job's signal. Never store the decision in the pin.

```js
const bytes = await fetchOriginAsset(origins, key, file, cacheName, {
  allowDownload: approved, offline, signal, progress, note,
});
```

On a missing or damaged copy, `offline: true` always stops with `offline`. Otherwise only `allowDownload: true` permits a request. A refused download returns a `cancelled` error. Aborting the signal also stops retries and host changes. Each address gets one try. Then they take turns, up to four more tries between newly verified blocks. Replaying an old block never restores those tries.

## Summary

- [`src/tools/model-files.json`](../src/tools/model-files.json) is the manifest. It pins each file's source revision, byte size, SHA-256 and one SHA-256 per 4 MiB block.
- Files are served from the public R2 bucket `tooldrawer-models` at `https://models.tooldrawer.app/v1/<sha256>.bin`. The key is the lowercase hex SHA-256 of the original file. Objects never change.
- A file with a `gzip` size is first requested as `<sha256>.bin.gz`. The browser decodes it, and the decoded bytes are checked against the original hashes.
- A file with a `compact` entry (the two Kokoro weight files and Background Remover's IS-Net file) is first downloaded in a smaller lossy format, decoded in the worker and checked against a pinned decoded hash.
- If the preferred copy fails, the next one is tried: compact, then gzip, then the original R2 object, then the pinned Hugging Face revision. The CLI and local MCP server use the same order, in [`assets.mjs`](../packages/tooldrawer/src/core/assets.mjs). They also keep the start of an interrupted download and ask the original R2 object for the rest with `Range`, since R2 ignores `Range` on a gzip object.
- [`src/tools/delivery.js`](../src/tools/delivery.js) (`installDelivery`) does all of this by replacing `fetch` inside model workers. The model libraries still save files in Cache Storage under their usual `.../resolve/main/<file>` keys.
- A runtime module pinned by npm version (`"npm": "<package>@<version>"`, today only RNNoise for Clean Up Audio) goes through the same delivery on the page: gzip mirror copy, original mirror copy, then the pinned jsDelivr URL. See [Runtime modules](#runtime-modules).

Image Upscaler has its own loaders. The same 4.9 MB Real-ESRGAN general v3 file is pinned in [`upscale-model.json`](../src/tools/upscale-model.json) for the website, chat panels and the CLI. It is checked against a pinned SHA-256 on download and again on every read from the cache, and a damaged copy is deleted and downloaded again.

The [CPU](../src/tools/compact-worker.js) and [GPU](../src/tools/upscale-gpu.js) workers share [`downloadPinned`](../src/tools/pinned-download.js), which uses the order above: gzip copy, original copy, then the pinned Hugging Face revision. A 404, a 5xx, a lost connection, 12 seconds without data or wrong bytes moves on to the next. The saved copy is keyed by the Hugging Face URL in `tooldrawer-compact-v1`, whichever host it came from. A switch is reported as `mirror_fallback` and `fallback_reason` on the load's `ready` mark. The CLI uses the same pin through `scripts/sync-cli-shared.mjs` and the mirrored download in [`assets.mjs`](../packages/tooldrawer/src/core/assets.mjs). GPU inference is website-only.

The [CPU upscaler worker](../src/tools/compact-worker.js) uses the same pinned ONNX Runtime version on the website and in chat. After 12 seconds without progress loading the runtime it can switch once from jsDelivr to its Fastly endpoint, taking the module and WASM together. Each new chunk restarts the WASM timer. The worker stops timing once it has all the bytes, so slow compilation does not count as a stalled download.

Background Remover's workers (`cutoutScript` in [`inference.js`](../src/tools/inference.js) and [`cutout-gpu.js`](../src/tools/cutout-gpu.js)) pass the compact decoder to `installDelivery` for their second model, IS-Net, which loads only for a cutout with holes inside the subject.

## Which path a new tool takes

Start with a **bundled module worker and its own pin file**. Remove Fillers & Pauses, Reframe Video, Find Video Moments, Identify Speakers and Remove Background Music work this way, and the [new-tool skill](../.agents/skills/new-tool/SKILL.md) writes it with `--origins`. It needs four files in `src/tools/<id>/`:

| File | What it holds |
| --- | --- |
| `origins.json` | The tool's pins, written by `npm run add-model -- <repo> --revision <commit> --files <a,b> --manifest src/tools/<id>/origins.json` |
| `assets.js` | `listOriginAssets` and `fetchOriginAsset` from [`origin-assets.js`](../src/tools/origin-assets.js), with a cache name of its own |
| `core.js` | Preparing the input and reading the output, shared with the CLI |
| `worker.js` | The session and its messages. It imports the other files as usual, and the build bundles it. |

It downloads from the pinned source, checks every block and the whole file, keeps one copy and checks that copy on each read. The generated `fetchAsset` reads only a saved copy until the job passes [`allowDownload: true`](#downloading-a-pinned-file-in-a-bundled-worker). Nothing needs an upload unless you set `"mirror": true`, or the file is one we converted. `npm run add-model -- --converted` pins that one with the mirror as its only address and its hash as its name. `tests/worker-reuse.test.mjs` bundles these files for a made-up tool, runs them in a worker and lists exactly what the bundle contains.

The other two paths belong to the tools that already use them. Extend them only for those tools:

| Path | Used by | What to watch |
| --- | --- | --- |
| Worker text from `name.toString()`, with `installDelivery` replacing `fetch` | Text to Speech, Speech to Text, Background Remover | Each function is sent alone. It cannot use an import, a name outside itself, a page object or a relative path. The library must ask for the `resolve/main` address, or its request is not checked. |
| Worker text with `downloadPinned` | Image Upscaler | The same limits. It loads one whole file. |

`tests/source-rules.test.mjs` checks every function sent as text, including the image previews in `scripts/`. It also fails if a tool's `worker.js` reaches panel code.

The rest of this guide covers the shared manifest path.

## Adding a model

Uploading to R2 changes hosted infrastructure. Ask Justin before any upload. Agents do not run Wrangler.

1. **Pin the source.** Choose a Hugging Face repo and a 40-character commit, not `main`. Confirm the license allows redistribution. Add the license and a link to the source under `public/licenses/`.
2. **Run the add-model command.** It downloads the exact files, hashes them, decides gzip, writes the manifest entry and syncs the CLI copy:

   ```bash
   npm run add-model -- <owner/repo> --revision <40-char commit> --files onnx/model_quantized.onnx,config.json --dry-run
   npm run add-model -- <owner/repo> --revision <40-char commit> --files onnx/model_quantized.onnx,config.json
   ```

   - It refuses branch names like `main`, and refuses to replace an existing key unless you pass `--update`.
   - Files land in `dist/model-onboard/<key>/` (gitignored). Use `--from <dir>` for files you already have.
   - It adds a gzip copy (level 9) only if it saves at least 32 KiB, and checks the copy decodes back to the original.
   - It writes `bytes`, `sha256`, 4 MiB `parts` and `gzip` into `model-files.json` in the existing format. It omits `repo` when it is `onnx-community/<key>`.
   - It ends with a "Next steps" list: each mirror object to upload, with its headers and upload command marked as needing approval. It never uploads.
3. **Check every entry offline:** `npm run add-model -- --check`. It validates hash formats, part counts, gzip sizes, compact keys and revisions in every pin file under `src/tools`, and the CLI copy of the shared manifest. `npm run check` runs it.
4. **Upload (with approval).** Upload new objects before the manifest change reaches any user. Never overwrite or delete an existing key: open tabs still use it.
   - `v1/<sha256>.bin`: the original bytes. `Cache-Control: public, max-age=31536000, immutable`.
   - `v1/<sha256>.bin.gz`: the gzip copy, keyed by the **original** hash. Add `Content-Encoding: gzip` and `Cache-Control: public, max-age=31536000, immutable, no-transform`.
   - The bucket must answer anonymous cross-origin GET and HEAD with `Access-Control-Allow-Origin: *`. Use multipart upload for files above the Wrangler CLI limit. Keep the r2.dev URL disabled.
5. **Wire the worker.** Pass the model's manifest entry to `installDelivery` before the library loads (see `workerScript` in [`inference.js`](../src/tools/inference.js) and `makeWorker` in [`engine-runtime.js`](../src/tools/engine-runtime.js)). The library must request `https://huggingface.co/<repo>/resolve/main/<file>`; only those URLs are intercepted.
6. **Verify:**

   ```bash
   node scripts/models.mjs --verify   # sizes, CORS and cache headers of every object (HEAD)
   npm run models                     # downloads the preferred copies, checks every block and file hash
   npm run models -- --cache          # same, and keeps the files in dist/qa-models/, with Remove Fillers & Pauses’
   npm run check
   ```

   Then load the tool in a browser and check its output with a realistic sample ([browser QA](browser-qa.md)). For inference changes also run the [browser benchmark](model-benchmarks.md#reproduce).

## Runtime modules

Clean Up Audio's RNNoise is one self-contained JavaScript file with its weights compiled in. The manifest pins it as `"rnnoise": { "npm": "@shiguredo/rnnoise-wasm@2025.1.5", "files": { "dist/rnnoise.js": ... } }`, and the CLI bundles the same file from npm.

- Pin one with `npm run add-model -- --npm <package>@<exact version> --files <path> --key <key>`. It downloads from jsDelivr, refuses tags and ranges, and prints `Content-Type: text/javascript` for both mirror objects.
- `deliveredImport` in [`verified-import.js`](../src/tools/verified-import.js) installs delivery on a private `fetch` (the page's `fetch` stays untouched), reads the verified bytes and runs them from a blob URL. Its source URL is `https://cdn.jsdelivr.net/npm/<npm>/<file>`.
- A host whose policy refuses blob: modules imports the URL that served the checked bytes, then the jsDelivr URL. That is why the mirror copy needs a script type: `node scripts/models.mjs --verify` checks it for `.js` files.
- On the website the checked file stays in Cache Storage (`tooldrawer-compact-v1`, key `/models/rnnoise/<sha256>`) and is checked again on every read, so a warm load downloads nothing. A chat panel keeps no copy, so its first mirror attempt may use the HTTP cache.
- Multi-block runtime modules verify every 4 MiB block as it streams and can recover mid-stream from the next host on Load #1; if every mirror host fails, `deliveredImport` falls back to the jsDelivr copy with its own integrity check and records the reason. Nothing from a bad copy runs.
- Telemetry keeps the package labels (`rnnoise-weights-<version>`, `rnnoise-<version>`). An `npm` entry gets no `MODEL_REVS` label of its own. A host switch adds `mirror_fallback` and `fallback_reason` to the load's `ready` mark.

## Rules

| Rule | Where it is enforced |
| --- | --- |
| Every manifest file has `bytes`, `sha256` (64 lowercase hex) and `parts`. | `scripts/models.mjs` (`assert.match(sha256, ...)`); `delivery.js` at load time |
| `parts.length` must equal `ceil(bytes / 4 MiB)`. Each part is base64 SHA-256 of one 4 MiB block. | `checkedBody` in `delivery.js` throws `truncated` otherwise; `scripts/models.mjs`; `tests/delivery.test.mjs` |
| Mirror keys are `v1/<sha256>.bin` and `v1/<sha256>.bin.gz`. | `delivery.js`, `scripts/models.mjs` |
| An `npm` pin is an exact version. Each entry has exactly one of `revision`, `base` (a fixed folder URL) or `npm`. `delivery.js` cannot fetch a `base` pin, so only the video tools' own `origins.json` files may use one. JavaScript mirror objects are served as `text/javascript`. | `checkManifest` in `scripts/add-model.mjs`; `scripts/models.mjs --verify`; `tests/add-model.test.mjs`; `tests/pinned-models.test.mjs` |
| A runtime module runs only after its blocks and SHA-256 match, from any host. Mirror 404s, 5xx and bad bytes fall back to jsDelivr. | `deliveredImport`; `tests/delivered-import.test.mjs` |
| Every block is hashed as it arrives. A bad block, short body, extra bytes or missing EOF fails the download. | `checkedBody`; `tests/delivery.test.mjs` ("reject incomplete, altered or oversized streams") |
| A stalled network read fails after 12 s of no data. Hashing time does not count. | `inactivityMs` in `delivery.js`; `tests/stalled-read.test.mjs` |
| The gzip object must decode to the original bytes. Hashes and sizes stay those of the original. | `checkedBody` with `compressed`; `tests/delivery.test.mjs` ("gzip delivery preserves decoded length") |
| Gzip objects need `Content-Encoding: gzip` and `no-transform`. All objects need `immutable` and `Access-Control-Allow-Origin: *`. | `scripts/models.mjs --verify`, run by `scripts/release.mjs` |
| Only `onnx/model.onnx` and `onnx/model_quantized.onnx` (Kokoro) and IS-Net's `onnx/model.onnx` (Background Remover's second opinion) have `compact` entries. Compact entries have exactly `bytes`, `parts`, `sha256`, `decoded`, no `gzip`, and `decoded` never equals the original hash. | `tests/kokoro-compact.test.mjs` ("manifest pins both compact Kokoro objects"); `tests/cutout-second-opinion.test.mjs` ("manifest pins IS-Net") |
| Decoded compact bytes must match `bytes` and the `decoded` SHA-256 before any loader sees them. | `expand` in `delivery.js`; `tests/kokoro-compact.test.mjs` |
| Decoded compact responses carry `x-tooldrawer-decoded: <decoded sha256>`. That header follows them into Cache Storage. Readers that expect the original file must skip entries with it. | `respond` in `delivery.js`; `kokoro-patch.js`; `tests/kokoro-compact.test.mjs` ("the Q8 rebuild skips a decoded FP32 entry") |
| Displayed Kokoro sizes match the compact byte counts. | `tests/kokoro-compact.test.mjs` ("visible Kokoro sizes") |
| A function sent to a worker as text (`name.toString()`), such as `installDelivery`, `decodeKokoroCompact` or `cachedKokoroQ8`, must not use an import or an outside variable. The worker gets only its text. | `tests/source-rules.test.mjs`; `tests/kokoro-compact.test.mjs` checks the decoder's text in the built bundles |
| Probes (`Range: bytes=0-0` or `HEAD`) and warm-ups never download weights. No request for a manifest URL reaches the network unverified: other headers are ignored, a signal cancels only that caller's transfer, and other methods or ranges fail with `not_supported`. | `tests/delivery.test.mjs` ("no request for a manifest URL reaches the network unverified") |
| Without Web Crypto, manifest files fail with `not_supported` instead of loading unverified. The direct (no-worker) runtime installs delivery regardless. | `scope.fetch` in `delivery.js`; `directRuntime` in `engine-runtime.js`; `tests/runtime-timing.test.mjs` |
| Concurrent callers share a small file's verified bytes, never a stream. Each gets its own body. | `scope.fetch`/`respond` in `delivery.js`; `tests/coalesce.test.mjs` |
| An early transfer starts only on an explicit load of a multi-block file that is not cached. | `startTransfer`; `tests/delivery.test.mjs` ("no speculative transfer...") |
| Only the first mirror attempt may use the HTTP cache, and only when Cache Storage is blocked. Retries use `no-store`. | `download`/`transfer` in `delivery.js`; `tests/delivery.test.mjs` ("denied storage...") |
| Failure messages carry a fixed `code`, contain the word "download", and never include URLs or file names. | comment in `delivery.js`; `tests/telemetry-delivery.test.mjs` |
| The manifest and its CLI copy must be byte-identical. | `node scripts/sync-cli-shared.mjs --check`, run by `npm run check` |
| `cachedModel` stores only complete, size-checked bytes and rechecks the SHA-256 on every cache read. | `cached-model.js`; `tests/cached-model.test.mjs` |
| CLI and local MCP cache files are written to a temp file, fsynced, SHA-256 checked, then renamed. A truncated or hash-mismatched cached file in the writable cache is deleted on the next load and fetched again. Abandoned `.tmp` and `.part` files are removed. A lock whose process is gone is freed after two missed heartbeats, or after 30 seconds if nobody can vouch for it. | `atomicWriteFile` / `saveModel`; `withModelLock`; `readVerifiedCacheFile`; `packages/tooldrawer/test/model-cache-integrity.test.mjs`, `cache.test.mjs`, `resume.test.mjs` |
| When a CPU model fails to start, `dropDamaged` deletes saved files that fail their integrity checks. Background Remover downloads replacements and continues. Speech to Text retries once online after removing a damaged model or runtime. Offline, it keeps the recording so the person can reconnect and press Retry. Text to Speech asks the person to try again. | `cached-model.js`, `inference.js`, `engine-runtime.js`, `engine.js`; `tests/perf-tool-warm.test.mjs`, `tests/engine.test.mjs`, `tests/qa/model-recovery.spec.mjs` |
| Transformers.js also saves the ONNX Runtime files it runs on the processor. `dropDamaged` checks those against hashes in `cached-model.js`. Update the version and both hashes there with the library. | `tests/cached-model.test.mjs`, `tests/qa/model-recovery.spec.mjs` |
| A video worker opened by its versioned address asks for its libraries by their own version, so the browser keeps them and the next file works without a connection. The version changes only with a library. | `video-libraries.js`, `src/worker/video-runtime.js`; `tests/mcp-video.test.mjs`, `tests/edit-video-runtime.test.mjs`, `tests/qa/offline-second-file.spec.mjs` |
| After a failed session, the next load in that worker imports a fresh copy of the library, because Transformers.js keeps the failed one. | `load` in `inference.js` and `engine-runtime.js`; `tests/perf-tool-warm.test.mjs` |

## Failure and fallback

Order for one file, in `download()` in `delivery.js`:

1. **Local rebuild.** For Kokoro Q8 only, `cachedKokoroQ8` tries to rebuild the file from a cached original FP32 file and a small pinned patch. Any problem returns nothing and moves on.
2. **Compact.** If the file has `compact` and the page passes the decoder, download `v1/<compact sha256>.bin`, check its blocks, decode, check size and decoded hash. On any failure, `stats.compact` records why (`download`, `hash`, `decode`, `size`, `memory`) and delivery moves on. A page that passes `"guard"` instead of a decoder skips the compact file and records `guard`. Nothing passes it today; it is kept for a future host that needs the original files.
3. **Gzip mirror**, if `gzip` is set: `v1/<sha256>.bin.gz`.
4. **Original mirror:** `v1/<sha256>.bin`.
5. **Pinned source:** `https://huggingface.co/<repo>/resolve/<revision>/<file>`, or `https://cdn.jsdelivr.net/npm/<package>@<version>/<file>` for an `npm` entry. Its bytes go through the same block checks.

The last host for the original file is tried once more, after 500 ms, when it answers 5xx or the request fails or times out before its headers. A 404, bad bytes or the compact file is not retried. Each attempt has 12 s for its headers, so four attempts stay inside the engine's 60 s stall limit. When every host fails, the error reported is the most severe one (`hash_mismatch`, then `size_mismatch`, then `truncated`, then the latest network or HTTP error). A header timeout reports `timeout`. A caller's signal cancels the transfer without trying another host.

Multi-block streams (`checkedBody`) verify each 4 MiB block before releasing it to the loader and keep memory bounded to one block. If block 0 or a later block fails verification, truncates, stalls or fails decompression on a mirror copy, delivery switches to the next host in the same load (requesting the remaining bytes via validated `Range`, or skipping verified blocks if a host replies `200`). If every host fails, the load fails and no unverified block is released.

For Background Remover, Voice and Speech to Text, the page remembers interrupted downloads in [host-choice.js](../src/tools/host-choice.js) after the worker closes. After two interrupted loads, the next attempt requests the original file from its pinned source first, then tries the compressed and original mirror copies. A compact file still goes first where available. The same pins and checks apply. This can download more data because the source file may be larger. Each try starts at the beginning.

The count resets after a successful load, a page reload or an interrupted attempt on the backup route. Cancelling a download does not count. Restricted chat panels that run Voice in a separate frame lose the count when the frame closes.

`stats.dropped` holds the reason for an interruption. The page passes that reason back in `stats.backup` when it changes the order. Only the existing `stats.mirror_fallback` and `stats.fallback_reason` go on the worker's `ready` mark. The reason for the first switch comes from the status, code and error name alone. See [Fallback reasons](telemetry-reference.md#fallback-reasons) for the fixed labels.

Other limits: the engine stops after 60 s without progress and each inference step has 90 s (`createEngine` in [`engine.js`](../src/tools/engine.js)). `cachedModel` waits at most 30 s for another tab's download lock, then loads on its own. `npm run models` runs three downloads at once. Its metadata HEADs time out after 10 s and retry up to 3 times. Full downloads time out after 300 s and never retry. A failed hash is never retried.

### Kept blocks

Remove Fillers & Pauses, Add Captions, Reframe Video, Find Video Moments, Identify Speakers and Remove Background Music download with [`origin-assets.js`](../src/tools/origin-assets.js). While a file of more than one block arrives, [`kept-parts.js`](../src/tools/kept-parts.js) saves each checked 4 MiB block in the tool's own bucket, as `<file address>?td-block=<number>`. Retry after a lost connection, and a new start after Cancel, ask only for the rest.

- Each kept block is checked against its pinned hash again before use. The first missing or damaged one is where the download goes on. The whole file still has to match its own hash.
- The file's own address stays empty until the whole file is checked, so nothing reads as saved or ready before that. The bin shows, because there is something to delete.
- The blocks go when the file is complete, before it is saved, so the two never need room at once. The bin and **Clear cache** remove them. `tidyBlocks` removes those of a file the tool no longer uses, the next time the tool loads a model.
- Blocks are kept only when the browser reports more free room than twice the file. If saving one fails, all go and the download carries on without them.
- If the rest does not fit the kept blocks, or the server refuses the range, the file starts over without them.
- A second tab writes the same checked bytes. When one tab finishes or clears the blocks, the other stops keeping them and finishes from memory.

`tests/kept-parts.test.mjs` covers these, and `tests/model-note.test.mjs` the bin. **Repair** in the list of saved models does not use kept blocks.

## Without a connection

**A tab that is already open and warm works with no connection at all:**

- A tool that finished one file can do another, and save it.
- A tool whose download stopped halfway says so. Verified small files stay saved. In a video or sound tool with its own store, a large file goes on from its last checked block ([kept blocks](#kept-blocks)). In Text to Speech, Speech to Text, Background Remover and Clean Up Audio a large file starts over on the next try.
- A damaged saved model needs a connection once, to replace it.

**A website tool page also opens with no connection, after a reload or after the browser was closed,** once that tool has been ready on the device. The website's service worker, [`offline-worker.js`](../src/ui/offline-worker.js), answers when the network cannot. [`offline.js`](../src/ui/offline.js) decides when to keep something, and `scripts/build-offline-worker.mjs` lists what a build needs.

- Nothing is kept until the open tool's model is saved. Then the worker keeps the website's own code (2.6 MB, about 0.8 MB to download), every tool's page, and the libraries the tool really loaded (up to about 24 MB). It never downloads a model.
- The network always comes first. A saved copy answers only when the request fails, or when the site no longer has the file an older open page asks for.
- Each build has a store of its own, which counts only when it is complete. An interrupted update leaves the last complete one in use. The store before it stays for tabs still open.
- Every saved file has its SHA-256 and is checked when it is used. A damaged one is deleted and fetched again on the next visit with a connection. Our own files are checked against the build's hashes. For a library from a public host the hash is the one it had when it was saved.
- Pages are saved by path alone, without the query or the hash. Files, text, results and usage events are never in these stores. **Clear cache** removes them with the models.
- A new version of a library needs one visit with a connection. So does a video tool whose first job has not finished.
- If a release is taken back to one without `/sw.js`, browsers keep the worker they have. Online visits still get the older site.
- The homepage and the task pages do not open without a connection. Chat cards have no service worker.
- Code a worker loads must match the list in [`offline-code.js`](../src/tools/offline-code.js), or it is not kept. After you add or update a library, run the test below.

`tests/offline.test.mjs` runs the built worker against a stand-in network. `tests/qa/offline-restart.spec.mjs` closes a real browser and opens it again with no connection.

## What not to do

- Do not change bytes behind an existing key. Content changes get a new hash and a new key.
- Do not delete old R2 objects when a model changes. Open tabs and caches still point at them.
- Do not point the manifest at `main` or any moving revision.
- Do not change the Cache Storage keys (`.../resolve/main/<file>` in `transformers-cache` and `kokoro-voices`, `tooldrawer-compact-v1`). Changing them throws away every user's cached models.
- Do not add a gzip copy keyed by the gzip file's own hash. It is keyed by the original hash plus `.gz`.
- Do not release any unverified block to the loader. Only verified blocks may cross the stream boundary.
- Do not put user data, URLs or file names in the bucket, in error messages or in telemetry.
- Do not upload, deploy or run Wrangler without Justin's request.
