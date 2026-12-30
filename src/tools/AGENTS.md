# src/tools: the eight tools

Their panels, model code, limits and names. Nearly all of it is browser code, shipped in the website and in the chat card. The [tool table](../../AGENTS.md#where-things-are) gives each tool's panel file.

It may import `src/ui`, `src/telemetry` and the files directly in `src`. It may not import `src/worker`, `scripts` or `tests` ([why](../../docs/architecture.md#which-folder-may-import-which)).

## Where things are

- `studio.js` is the shell of the six tools that take a file: choosing, progress, Cancel, Retry and errors. Its `needs` table names each tool's panel file, worker and checks. `voice.js` and `transcribe.js` draw their whole panel. Both kinds return the members listed above `def.mount` in `../ui/app.js`.
- `drawers.js` declares those six. `drawer({…})` drops any field it does not name, so add others beside it: `{ ...drawer({…}), multiple: true }`. The two speech tools are declared in `registry.js`. `DOWNLOAD_SIZE` in `drawers.js` holds the download size of all eight, and `limits.js` holds the limits.
- Model code: speech is in `engine.js`, `engine-runtime.js`, `kokoro-js/`, `kitten.js` and `phonon.js`. Transcripts use `engine.js`, `transcribe-chunks.js` and `moonshine-js/`. The two photo tools run in `inference.js`. `last-steps.js` holds what they do to a finished picture; a chat panel downloads it with the model. Clean Up Audio uses `sound.js`, `denoise-simd.js` and, for long files, `long-clean.js`. The video tools have `edit-video/`, which also draws captions, and `reframe-video/`.
- Image Upscaler runs Real-ESRGAN general v3 at 4× on the website, in chat and in the CLI. GPU is website-only.
- `device.js` says whether this is a phone or a slow connection. Ask it instead of reading the browser's name again.
- `device-check.js` decides, before a download, whether this device can run a model listed in `model-needs.js`. It is a [preview](../../docs/device-check-spec.md) on Remove Fillers & Pauses and Text to Speech, behind `?td_device_check=1`.
- `controls.js` makes elements and saves files. The shared keys and players are in `../ui/components/`. `examples.js` opens sample files; the example prompts are in `../examples.js`.
- `next-steps.js` is the row that opens a finished result in another compatible tool, without a download.
- `search-model.js` is for the Worker only. Never import it in browser code.
- `typeof __SITE_BUILD__ !== "undefined"` is true in website code only. That build also swaps `registry-mounts.js` for `registry-mounts-lazy.js`, so keep their exports the same.

## Model files

- `npm run add-model` pins Kokoro, Moonshine, Background Remover and RNNoise in `model-files.json`. The other pins sit beside the code that loads them: `upscale-model.json` (Real-ESRGAN 4×, shared with the CLI), `kitten.js`, `phonon.js`, `phonon-voices.js`, `edit-video/origins.json`, `edit-video/clarity-origin.json` and `reframe-video/origins.json`. After you change one of those, run `node scripts/model-labels.mjs` and `node scripts/sync-cli-shared.mjs`.
- A smaller model file ships only with a pinned decoded SHA-256, a tested fallback to the original, and a guard for any host not yet tried on a real device. Judge lossy files on held-out inputs, paired per clip against the shipped file.
- Measure download savings through the app, not `bench:models`; the benchmark bypasses the app's delivery layer.

## Generated and copied files

- `search-model.generated.js`: run `node scripts/build-search-model.mjs` after a change to `search-terms.js` or a training set.
- `model-needs.generated.js`: run `node scripts/model-needs.mjs` after a change to `data/model-requirements.json`.
- `denoise-simd.js` holds compiled code. Edit `denoise-simd.wat`, then run `node scripts/denoise-simd.mjs`.
- `kokoro-js/early-pins.js`, `edit-video/clarity-graph.json` and `reframe-video/lr-asd-graph.json` are written by `scripts/iphone-voice/pin-early.mjs`, `scripts/pack-clarity.mjs` and `scripts/pack-lr-asd.mjs`.
- `scripts/sync-cli-shared.mjs` lists the files the npm package gets a copy of. Edit them here, then run it.

## Tests

`npm run check:fast -- --direct` runs the tests that load your change. `tests/tool-facts.test.mjs` fails when a name, size or limit differs between places, and `tests/size-budget.test.mjs` when a built page grows too much. Unit tests run a panel on a stand-in page, with no layout and no real model, so also run the [matching browser test](../../docs/browser-qa.md#pick-the-smallest-matching-test).

The collector refuses a whole report over one event, action or label it does not know. Add a new one to `../worker/event-schema.js`, or to `src/telemetry/`, in the same change. A test that drives a panel calls `checkReports()` from `tests/reports.mjs`, which fails on such a report.
