# Surface parity

A tool can run in five places: the website, the chat panel (the hosted MCP resource inside a chat app), the directory edition's panel, the `tooldrawer` CLI and the local stdio MCP server. Given the same input, each should give the same result. `npm run parity` checks that by running every tool on every surface it has and comparing the saved results. If two surfaces drift apart, a `parity.<tool>` score goes red.

## Run it

It starts a local Worker and Chrome, so run it in a heavy-job slot with your own `QA_PORT`:

```sh
npm run parity -- --port 9371                          # every case on every surface
npm run parity -- --port 9371 --tools cutout,redact    # some tools
npm run parity -- --port 9371 --surfaces cli,local-mcp # no browser
npm run parity -- --port 9371 --variants seeded        # only the seeded second cases
```

It exits 0 when every pair matches, 1 when a pair differs or a surface saved nothing, and 2 on bad arguments. The report is `dist/parity-<port>/report.json`. Inputs and saved results are deleted at the end unless you pass `--keep`; `--compare-only` then compares a kept run again without running the surfaces, for example after changing a tolerance. `--no-scores` compares without writing records.

The CLI and local MCP use the package's model cache with `--offline`, so a missing model fails instead of downloading. Fill it with `npx tooldrawer cache prepare <tool>`, or `npm run models -- --cache` for `dist/qa-models`, which the browser also uses (`QA_MODEL_CACHE=1` is set when that folder exists).

## Which tools, on which surfaces

`scripts/parity/inventory.mjs` builds the tool × surface matrix from the code that defines each surface. Nothing in it is typed by hand:

| Surface | Comes from |
| --- | --- |
| `web` | a live tool with a page in `TOOLS_CATALOG` (`src/worker/catalog.js`) |
| `panel` | a tool the hosted `/mcp` lists (`tools/list` from the real Worker), opened in the chat panel |
| `directory` | a tool the directory endpoint lists, opened in that edition's own focused build |
| `cli` | `LOCAL_TOOLS` in `packages/tooldrawer/src/catalog.mjs` |
| `local-mcp` | each `server.registerTool` in `packages/tooldrawer/src/mcp-server.mjs` |

The hosted editions are the Worker's own list (`mcp_editions` in `/api/status`), and each maps to a surface in `EDITION_SURFACES`. The test fails when the Worker serves an edition that is no surface, so a new hosted edition needs one before `npm run check` passes. Hosts that differ only in metadata share one surface.

A package tool sits on the web tool whose `LOCAL_CLI_EXAMPLES` command runs it (`src/connectors.js`), so `extract` is `tooldrawer ocr` and `voice` is `tooldrawer speak`. `convert-image` and `image-info` have no web page and keep their own ids.

Every tool on two or more surfaces needs a case in `PARITY_CASES` (`scripts/parity/cases.mjs`) that covers exactly its surfaces. `tests/parity.test.mjs` fails when one does not, so a tool that gains a surface (a new CLI command, a new hosted tool) needs a case before `npm run check` passes.

There are three kinds of case:

- **Deep cases**, for tools with a CLI command. Each surface gets the same input file or text. On the website it is chosen or typed; in the chat panel the text a chat would pass goes with the tool call (`read_aloud` text, `redact` text) and files are chosen in the panel; the CLI runs as a subprocess; the local MCP server gets a real `tools/call` over stdio. Image and audio inputs come from the model benchmark's seeded builders (`scripts/bench/fixtures.mjs`), drawn at run time in Chrome. Nothing binary is committed.
- **Sample cases**, for the tools on the website and the chat panel (13 of them also in the directory edition). Each surface runs the tool's built-in sample and saves its main result, following the export recipe in `tests/qa/embedded.spec.mjs`.
- **Seeded cases**, a second case for each sample tool (`scripts/parity/seeded.mjs`). Each surface chooses the same seeded files with the panel's own file button (Compare's second version with "Choose a revision"), then runs the same steps and saves. Text files are generated from a seed in Node. Pictures, audio, PDFs and the Takes video are drawn in Chrome by `scripts/parity/seeded-page.mjs`, from the model benchmark's builders (tables, receipts, faces, toys, screenshots, the two-voice dialogue) where one exists. Their scores sit beside the sample's under `seeded.<a>:<b>.<field>`.

## What is compared

Every pair of a case's surfaces is compared. `hash_equal` says whether the saved bytes are identical. The fields compared depend on the result:

| Result | Fields |
| --- | --- |
| WAV | `rate_equal`, `duration_diff_ms`, `pcm_mae` (mean absolute sample difference over full scale); for speech, `heard_wer` (word error rate between what the package's Speech to Text hears in each file) |
| PNG and other images | `size_equal`, `pixel_mae` (mean absolute RGBA difference over 255), `alpha_iou` and `alpha_mae` when a result has transparency |
| Text (TXT, SRT, CSV) | `text_equal` after trimming line ends, `wer`, `cer` |
| PDF | `text_equal` with the save date and document ID removed |
| ZIP batches | Compare each member by name and content, normalizing PDF metadata |
| Other binary files | Require identical bytes |
| JSON fields | `fields_equal`, `field_diff` (count of differing fields) |

`match` is 1 when every field is within its limit. Pairs on the same runtime (`web`, `panel` and `directory` with each other; `cli:local-mcp`) run the same code and must agree exactly. Pairs that cross from the browser to Node get the tool's measured tolerance in `TOLERANCES` (`scripts/parity/compare.mjs`).

## Score records

The run writes its records through the shared gate writer (`writeGateScores("parity", …)`, gate `parity` in `scripts/loop/gate-scores.mjs`):

| `check` | `tool` | Metrics | Threshold |
| --- | --- | --- | --- |
| `parity.<tool>` | the tool id | `<a>:<b>.match` (bool) for each surface pair; `<a>:<b>.<field>` for each field above; `surfaces_ran` (count); the same under `seeded.` for the seeded case | `match == 1`; each field's limit; `surfaces_ran >= surfaces` |
| `parity` | null | `pairs_matched`, `pairs_mismatched`, `pairs_failed` (count) | none mismatched or failed |

A surface that saved nothing makes each of its pairs `fail` with no value, never `skip`. Compare two commits with `npm run score -- compare <base> <head>`.

## Measured

On December 18, 2026, on an M5 Mac (macOS, Node 24, Chrome), `QA_PORT` 9373, in a heavy-job slot: 5 separate runs at one commit. Every surface is deterministic: the 5 runs gave the same value for every field, so each limit is the measured value rounded up in its second significant digit.

| Tool | Surfaces | Same runtime (`web:panel`, `cli:local-mcp`) | Browser vs Node (4 pairs) |
| --- | --- | --- | --- |
| `transcribe` | all four | exact | exact text |
| `extract` | all four | exact | exact text |
| `redact` | all four | exact | exact text |
| `youtube` | web, CLI, local MCP | exact | exact text |
| `voice` | all four | exact bytes | same words (`heard_wer` 0); 125 ms longer in Node (limit 130) |
| `clean-audio` | all four | exact bytes | `pcm_mae` 1.82e-5, at most 24 of 32768 (limit 1.9e-5) |
| `cutout` | all four | exact bytes | `pixel_mae` 0.00298, `alpha_iou` 0.99823, `alpha_mae` 0.00130 (limits 0.0031, 0.998, 0.0014) |
| `upscale` | all four | exact bytes | `pixel_mae` 0.00136, at most 14 of 255 (limit 0.0014) |
| `convert-image`, `image-info` | CLI, local MCP | exact bytes and fields | none |
| the 36 other tools | website, chat panel | exact (PDFs without their save date) | none |

Why the four browser-to-Node gaps are not exact:

- **Text to Speech.** The website's CPU voice runs Kokoro in the app's own graph engine (`src/tools/kokoro-js`); the package runs the same Q8 model in onnxruntime-node. The tokens and style vector are the same, but the duration predictor rounds a few phonemes differently, so the take is 125 ms longer and the samples after the first shifted word no longer line up. The words heard and the length are compared instead.
- **Audio Enhancer.** The same RNNoise build (same SHA-256) gets the same samples in Chrome and in Node and still returns slightly different output, 64.7 dB SNR. Our code around it matches: the CLI now rounds samples the way the website does.
- **Background Remover.** The website resizes the photo to the model's 1024 square, and the mask back, with canvas; the package uses sharp. Only edge pixels differ.
- **Image Upscaler.** The model's tiles are shared code and agree. The smooth 3x base the detail is added to is canvas in the browser and a bicubic sharp affine in Node.

## Release gate

Parity is one of the release's required checks (`requiredChecks()` in `scripts/loop/release-scores.mjs`). The candidate needs all three totals from one clean, full run. `npm run score:candidate` runs parity when those totals are missing. Filtered runs and `--compare-only` store totals under `parity.partial` for diagnosis. The run totals (`pairs_matched`, `pairs_mismatched`, `pairs_failed`) are gated, so a pair that stops matching fails the release; the per-tool `parity.<tool>` records stay in history for `npm run score -- compare`.

`npm run score:seed` has a `parity` part that runs the commit's own `npm run parity -- --port <port>`. A commit from before parity (the release before this gate) has no `scripts/parity/run.mjs`: the seed leaves the part out without failing, and the gate then shows the candidate's parity keys as new, not missing. `tests/release-candidate.test.mjs` covers seeding. `tests/release-scores.test.mjs` verifies that a mismatch in the candidate's first parity run still fails.
