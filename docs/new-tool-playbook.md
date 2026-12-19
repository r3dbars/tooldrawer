# New model to shipped tool

You see a new local model, try it in an afternoon and want a working tool soon after. This playbook takes an agent from "here is a model" to a released tool on the website, as an MCP tool with a chat panel and, where it fits, in the `tooldrawer` CLI. Most of the stack already exists. Each stage below says what exists, which files to touch and how to check the result. Where the work is still manual, the stage says so. Read [AGENTS.md](../AGENTS.md) first. Its rules on branches, checks and releases apply throughout.

## The stages

### 1. Try it

- [ ] Run the model on one synthetic input in a browser and get a real result.

**What exists.** The browser benchmark loads public models in a fresh Chrome and grades them on synthetic fixtures. The groups are `voice`, `transcribe`, `ocr`, `cutout` and `cleanup`, plus the [tool quality tasks](model-benchmarks.md#tool-quality-metrics) (`caption`, `spreadsheet`, `missing-receipts`, `blur-faces`, `translate-subtitles` and the harder `transcribe-hard` and `cutout-hard` tiers), defined in [scripts/bench/run.mjs](../scripts/bench/run.mjs). Each candidate is a small adapter in [scripts/bench/models.mjs](../scripts/bench/models.mjs). Fixtures live in [scripts/bench/fixtures.mjs](../scripts/bench/fixtures.mjs). Keep throwaway trials in a local folder outside Git. See [docs/model-benchmarks.md](model-benchmarks.md) and [docs/model-benchmark-audit.md](model-benchmark-audit.md).

**Files to touch.** Add an adapter to `scripts/bench/models.mjs`. If the model does a new kind of job, add a group to `groups` in `scripts/bench/run.mjs` and a fixture.

**How to check it.** `QA_PORT=8978 npm run bench:models -- --run <group>`. Without `--run` it only prints usage. Read `dist/bench-8978/results.json`. Then listen to, look at or read the output yourself.

**Missing.** No quick "try any model" page. A new job type needs a new group, fixture and scorer.

### 2. Decide the job

- [ ] Write the person's sentence: "I have … I want … I can check it by … I leave with …"

**What exists.** [docs/app-design.md](app-design.md) ("Before building another app") and [docs/first-ten.md](first-ten.md). The guide entry for each tool states input, output and limit in [src/guides.js](../src/guides.js) and [src/workflow-guides.js](../src/workflow-guides.js).

**Files to touch.** None yet. Write the sentence in the change description. It becomes the tagline, the guide entry and the example prompt later.

**How to check it.** Name the moment a text reply in chat is not enough. Name the file the person keeps. If you cannot, stop here.

### 3. Get the model files

- [ ] Pin exact files by revision and SHA-256.

**What exists.** There are four ways a model is pinned today:

| Pattern | Where | Used by | Delivery |
| --- | --- | --- | --- |
| Lock file with 4 MiB part hashes | [src/tools/model-files.json](../src/tools/model-files.json), loaded through [model-manifest.js](../src/tools/model-manifest.js) | Kokoro, Moonshine, OR-MBG, Whisper, Tesseract | [delivery.js](../src/tools/delivery.js): gzip copy, then the `models.tooldrawer.app` mirror, then the pinned Hugging Face revision. Hashes are checked as bytes arrive. |
| URL plus SHA-256 | `sources` in [src/tools/visual-model.js](../src/tools/visual-model.js) | Attention, Charts, Whiteboard, Grab, Takes | Whole-file fetch, hash check, cached by [the visual worker](../src/tools/visual-model.js) |
| Hugging Face revision only | [src/tools/workflow-models.js](../src/tools/workflow-models.js) | Handwriting, Translate Subtitles and other workflow models | Library download. No hash in the repo. |
| Own asset list | [src/tools/kitten.js](../src/tools/kitten.js) | Kitten voice trial | Its own list |

Prefer the lock file for any model over a few MB. Each entry needs `revision`, an optional `repo`, and per file `bytes`, `sha256` and `parts` (base64 SHA-256 of each 4 MiB block). Optional `gzip` holds the gzip wire size. Optional `compact` points at a smaller file.

The [model check](../scripts/models.mjs) confirms every mirrored object. `npm run models -- --verify` checks sizes and headers. `npm run models` downloads and checks every hash. Add `--cache` to keep copies in `dist/qa-models` for QA.

**Files to touch.** `src/tools/model-files.json`. Add the model family to `MODEL_IDS` in [src/telemetry/vocab.js](../src/telemetry/vocab.js) if none fits. A comment there says to keep it in step with the lock file. Run `node scripts/sync-cli-shared.mjs` so the CLI copy matches.

**How to check it.** `npm run models -- --verify` passes. `node scripts/sync-cli-shared.mjs --check` passes. [tests/delivery.test.mjs](../tests/delivery.test.mjs) and [tests/cached-model.test.mjs](../tests/cached-model.test.mjs) pass.

**Command.** `npm run add-model -- <owner/repo> --revision <commit> --files <a,b>` downloads, hashes, decides gzip, writes the lock entry, syncs the CLI copy and prints the upload list. `npm run add-model -- --check` validates every entry offline. Details in [docs/model-delivery.md](model-delivery.md#adding-a-model).

**Missing.** Nothing uploads to the mirror. The command prints the upload commands; the upload is a manual owner step.

### 4. Shrink

- [ ] Ship a smaller file only if it decodes back exactly or passes its own quality gate.

**What exists.** See [docs/model-compression.md](model-compression.md) and [docs/model-delivery.md](model-delivery.md). In short: shrink the model to a compact file offline, unshrink it in the browser, check the decoded hash, and fall back to the original file on any failure. [delivery.js](../src/tools/delivery.js) does the fallback and records why in `stats.compact`. [scripts/pack-voice.mjs](../scripts/pack-voice.mjs) prepares a gzip copy locally. The gzip study is `scripts/bench/gzip.mjs` and the inventory is `scripts/bench/gzip-assets.mjs`. The rule from [docs/local-runtime-plan.md](local-runtime-plan.md): call it lossless only after reproducing the original digest. Test any lossy compact file on its own for quality, memory and first-result time.

**Files to touch.** Add `gzip` or `compact` fields to the lock entry. A new compact format needs its own decoder, like [kokoro-compact.js](../src/tools/kokoro-compact.js).

**How to check it.** [tests/model-gzip.test.mjs](../tests/model-gzip.test.mjs) and [tests/compact.test.mjs](../tests/compact.test.mjs). Then a browser run with a cold cache and a run with the compact file blocked. Both must give the same result.

**Missing.** The compact decoder is specific to Kokoro. Gzip is the only general method.

### 5. Run on GPU and CPU

- [ ] Get a result on desktop and on a phone, cold and warm.

**What exists.**

- **CPU (WASM) is the default.** [inference.js](../src/tools/inference.js), [workflow-models.js](../src/tools/workflow-models.js) and [visual-model.js](../src/tools/visual-model.js) all run with `device: "wasm"` or the WASM execution provider. Quantized `q8` weights are the norm.
- **WebGPU is only wired for Text to Speech.** `supportsFastVoice` in [engine.js](../src/tools/engine.js) keeps phones, low-memory devices, slow connections and software adapters on CPU. It allows the iPhone voice player. It reports why WebGPU was skipped. [engine-runtime.js](../src/tools/engine-runtime.js) runs the voice model inside a worker.
- **Guards.** [capabilities.js](../src/tools/capabilities.js) checks that WebAssembly can compile, since some chat frames block it. `helperCount` in engine.js adds extra workers on desktop only. [warm.js](../src/tools/warm.js) keeps one idle worker built from cached weights while a tool is open. [cached-model.js](../src/tools/cached-model.js) stores verified bytes in Cache Storage.
- **CLI.** [packages/tooldrawer](../packages/tooldrawer) uses `onnxruntime-node` with the CPU provider.

`src/tools/transport.js` is the media scrubber, not network code.

**Single-file runtimes.** Load a self-contained module from jsDelivr with `verifiedImport(url, sha256)` from `src/tools/verified-import.js`, which runs it only if its bytes match the pinned hash. Compute the hash from the exact versioned URL. A module that loads relative files keeps a plain `import()`.

**Files to touch.** For an image model with one ONNX or LiteRT file, add a branch to the visual worker. For a transformers.js pipeline, add a case to `workflowModels()` in workflow-models.js. Add a GPU path only after the CPU path works. Copy the adapter check from `supportsFastVoice`.

**How to check it.** [tests/qa/visual.spec.mjs](../tests/qa/visual.spec.mjs) or [tests/qa/workflows.spec.mjs](../tests/qa/workflows.spec.mjs) on desktop and mobile widths. Then a physical phone per [docs/device-qa.md](device-qa.md). Time cold start and second run separately.

**Missing.** No shared "pick GPU or CPU" helper outside voice. Runtime libraries load from jsDelivr at several pinned versions: transformers.js 3.5.1, 3.8.1 and 4.3.1, onnxruntime-web 1.22.0 and 1.23.2, MediaPipe tasks-vision 0.10.21 and 1.4.0. Each new version is a fresh download.

### 5b. Pro: too big for a device

- [ ] Use this stage only when the model cannot run on a phone or laptop, even after [shrinking](model-compression.md). Otherwise skip it.

ToolDrawer Pro runs large open-weight models on GPUs we rent and host ourselves. The free tier stays on the device. See the Pro rules in [AGENTS.md](../AGENTS.md#pro-hosted-large-models).

**Decide.** Write down why the model can't run locally: download size, memory, or speed on a mid-range phone, measured, not guessed. If a smaller local model gets a result the person would accept, ship that instead.

**Build.** Keep one tool: the same panel, MCP tool and CLI command. Only the runner changes. Every model is still pinned by revision and SHA-256. Shrunk weights still help here: smaller files mean cheaper GPUs and faster cold starts.

**Show it.** The panel says plainly that the job runs on ToolDrawer's server, before the person sends anything. It also says what happens to the file afterwards.

**Protect it.** Never log or keep inputs or results past the job. Telemetry for hosted jobs follows the same label-only rules as on-device tools ([telemetry](telemetry.md)). GPUs scale to zero when idle. Every hosted call has a per-account limit.

**What exists.** Nothing yet. There are no accounts, billing, hosted runner, GPU host or server-side model cache. The first Pro tool must build them, with Justin's approval for each new service and any spend.

**How to check it.** The same QA as a local tool, plus: the label shows before upload; a job leaves no stored input or output; a signed-out person sees the free path still working; a cold start and a warm run are timed; and the cost per run is written in the change description.

### 6. Build the panel from shared components

- [ ] One obvious first action, a result the person can check, and a save button.

**Start with the generator.**

```bash
npm run new-tool -- <id> --kind drawer --title "<Title>" --does "<input> → <result>" [--accepts audio] [--text] [--wasm] [--dry-run]
npm run new-tool -- <id> --kind workflow --title "<Title>" --does "<input> → <result>"
npm run new-tool -- <id> --remove
```

It writes the declaration, run route, a working placeholder run (reads the file, shows text, saves TXT), sample, guide, example prompt, icon stub, QA spec, discovery phrases and every test contract list (catalog, MCP smoke and client, embedded calls, bench inventory, quality check names) and a [quality metric slot](#9-qa-and-benchmark) that fails tests until filled. `--text` and `--wasm` also update the text-capable lists and `canOpen`. Every spot left for you is marked `TODO(new-tool <id>)` and listed at the end. `--remove` undoes it; afterwards run `git checkout -- tests/fixtures/mcp-responses.json` if you refreshed the snapshot. It leaves `directoryIds`, `intentFor`, `websiteApps`, the warm table and the CLI alone. The file list below is what it touches, for reference.

**What exists.** A file-in, file-out tool gets a full panel by being declared. `mountDrawer` in [studio.js](../src/tools/studio.js) builds the picker, sample button, progress, recovery and save, and calls the tool's run code. Reusable keys and templates live in [src/ui/components](../src/ui/components) and [src/tools/controls.js](../src/tools/controls.js). The step runner is in [workflow-kit.js](../src/tools/workflow-kit.js). `npm run components` opens the gallery at `/components.html`. Read [docs/component-guide.md](component-guide.md) and [docs/app-design.md](app-design.md) before adding a control.

**Files to touch.**

- Declare the tool. Use `drawer(...)` in [src/tools/drawers.js](../src/tools/drawers.js) for a standalone drawer, or `workflow(...)` in [src/tools/workflow-list.js](../src/tools/workflow-list.js) for a multi-step workflow. Set `visual: true` and `size` for a visual model. [registry.js](../src/tools/registry.js) picks up both lists.
- Route the run. Add a case to the switch in `mountDrawer` (studio.js), an entry to `RUNNERS` in [workflows.js](../src/tools/workflows.js), or a case to `runVisual` in [visual.js](../src/tools/visual.js).
- Add a sample. Built-in samples are in [src/tools/examples.js](../src/tools/examples.js) and in `SAMPLES` in workflows.js. Sample files go in `public/examples/`.
- Add copy: the guide entry in `src/guides.js` or `src/workflow-guides.js`, and the example prompt in [src/examples.js](../src/examples.js).
- Add art: source in `art/tools/<id>.svgfrag`, rendered by `node scripts/render-tool-icons.mjs <id>` into `public/art/`.

**How to check it.** `npm run dev`. Use the [quality checklist](tool-quality.md) on phone and desktop widths, light and dark, keyboard only. Reopen the saved file.

### 7. Wire web, MCP tool, chat panel and CLI

- [ ] The same tool opens from the website, from a chat host and, if useful, from a terminal.

**What exists.**

| Surface | How a tool appears | Manual edits |
| --- | --- | --- |
| Web route `/<id>` | Automatic from `path` in the declaration | Add the id to `websiteApps` in [src/website.js](../src/website.js) only to feature it on the home page |
| MCP tool | Workflows: a lead in `WORKFLOW_LEADS` (falls back to the tagline), then the inputs from `workflow-list.js` and the guide `limit`. Drawers: a hand-written `drawerTool(...)` in `DRAWER_TOOLS` in [src/worker/index.js](../src/worker/index.js) | Drawer description. Add the id to `TEXT_CAPABLE_TOOL_IDS` if chat may pass text |
| Chat panel | One shared UI resource, built by [scripts/build-html.mjs](../scripts/build-html.mjs) from [src/ui/embedded.js](../src/ui/embedded.js) | Watch the embedded size budget |
| Catalog and search | [src/worker/catalog.js](../src/worker/catalog.js) spreads `DRAWERS` in. [src/tools/intent.js](../src/tools/intent.js) routes plain-language requests | Optional `SEARCH_ALIASES`. An `intentFor` rule if search picks the wrong tool |
| Directory build | `directoryIds` in [src/edition.js](../src/edition.js) | Add the id only if it belongs in the public directory listing |
| CLI and stdio MCP | [packages/tooldrawer](../packages/tooldrawer): [catalog.mjs](../packages/tooldrawer/src/catalog.mjs), [cli.mjs](../packages/tooldrawer/src/cli.mjs), [mcp-server.mjs](../packages/tooldrawer/src/mcp-server.mjs), one file in `src/tools/` | All of it. Also `LOCAL_CLI_EXAMPLES` in [src/connectors.js](../src/connectors.js) and [docs/agent-cli.md](agent-cli.md) |

Host setup and connector checks are in [docs/host-acceptance.md](host-acceptance.md) and [docs/connector-submission.md](connector-submission.md). [server.json](../server.json) describes the server, not single tools.

**How to check it.** `npm test` includes [tests/catalog.test.mjs](../tests/catalog.test.mjs). It fails until you add the new MCP name to its `calls` map. Every example prompt must find its own tool first. `npm run qa -- --grep "@mcp|@embedded"` checks the panel. For the CLI, `npm --prefix packages/tooldrawer test`.

**Missing.** The CLI has its own catalog and its own model code on `onnxruntime-node`. Nothing is shared with the browser tool except the files in [scripts/sync-cli-shared.mjs](../scripts/sync-cli-shared.mjs). There is no npm publish script.

### 8. Telemetry

- [ ] Loads, errors and the first result are measured. No content leaves the device.

**What exists.** `mountDrawer` already reports panel open, input given, first result and errors through [src/ui/metrics.js](../src/ui/metrics.js). `timeModel` in workflow-models.js and `watchLoad` in visual.js time model loads. The allowed values are fixed lists in [src/telemetry/vocab.js](../src/telemetry/vocab.js). The collector in [src/worker/observability.js](../src/worker/observability.js) enforces them. Read the [telemetry rules](telemetry.md#rules) and [scrubbing and limits](telemetry-reference.md#scrubbing-and-limits).

**Files to touch.** `MODEL_IDS`, plus `MODEL_OF` in visual.js or `WORKFLOW_MODEL_IDS` in workflow-models.js. Use fixed `workflow.*` control IDs for new buttons.

**How to check it.** `npm run qa -- telemetry.spec.mjs telemetry-basic.spec.mjs`. Never put file names, text or URLs in an error message. The CLI package sends no analytics.

### 9. QA and benchmark

- [ ] Automation passes, a person passes it, and the exported file is right.

**What exists.** [tests/qa/workflows.spec.mjs](../tests/qa/workflows.spec.mjs) runs every entry in `workflow-list.js` with its sample. Other tools need their own spec. See [docs/browser-qa.md](browser-qa.md), [docs/tool-quality.md](tool-quality.md), [docs/sample-checks.md](sample-checks.md) and [docs/qa-fleet.md](qa-fleet.md). `npm run models -- --cache` fills `dist/qa-models` so repeat runs download less.

**Files to touch.** A spec in `tests/qa/` tagged `@<id>` that opens `/<id>`, runs the sample, downloads the result and checks its contents. Add discovery phrases to [tests/fixtures/search-phrases.json](../tests/fixtures/search-phrases.json) if search needs them.

**Quality metric.** Sample checks pass or fail; a metric shows how close the result is, so a model swap or a fix can be scored against the shipped model. `npm run new-tool` leaves a slot: a `TOOL_METRICS` entry in [scripts/bench/tool-metrics.mjs](../scripts/bench/tool-metrics.mjs) marked `todo` and a reference stub at `scripts/bench/references/<id>.json`. [tests/tool-quality.test.mjs](../tests/tool-quality.test.mjs) fails until you fill it: a seeded reference (text or JSON only; draw or synthesize the inputs at run time), a bench task with an adapter in `scripts/bench/run.mjs` and `models.mjs`, a scorer from [scripts/bench/quality.mjs](../scripts/bench/quality.mjs), then `tasks` and a threshold measured on the shipped model. If no gate makes sense yet, set `info` to the reason instead of a threshold. Include a harder tier the shipped model does not ace, so the score has room to move. See [Tool quality metrics](model-benchmarks.md#tool-quality-metrics).

**How to check it.** `npm run check`, then `npm run qa -- --grep "@<id>"`, then `QA_PORT=8978 npm run bench:models -- --run <task>`. Record the device, browser and revision.

### 10. Release

- [ ] Only on the owner's explicit request (see AGENTS.md).

**What exists.** [scripts/release.mjs](../scripts/release.mjs). `npm run release` on a clean, pushed `dev` checks that npm has the `tooldrawer` package version, runs `scripts/models.mjs --verify` and `npm run check`, refuses when the candidate's stored scores are worse than the last release's or a required check is missing ([release gate](agent-loop.md#release-gate)), then prints the exact publish command. The publish step deploys, checks `/health` for the commit, runs [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) against the live site, and only then pushes `main` and tags `live-*`. If the deploy or a check fails, `main` and the tags stay put, the script prints the `wrangler rollback` command, and the same publish command can be retried. Signed-in host checks stay manual: `npm run verify:connectors -- --status`.

**Files to touch.** None. Upload new mirror objects before the release, or `--verify` fails.

**How to check it.** Open the public `/<id>` page. Run the sample. Reopen the saved file. Report the tag and the untested gaps.

## Time to first tool

Rough times for an agent once the model works in a browser. "Copy-paste" means you copy an existing entry and change values.

| Step | Today | Kind |
| --- | --- | --- |
| Try the model in the benchmark | 1–3 hours for a known job; longer for a new group and scorer | Mostly copy-paste |
| Pin files in `model-files.json` | 5 minutes plus download | `npm run add-model` |
| Upload to the mirror | Owner step | Manual, outside the repo |
| Gzip copy | 15 minutes plus upload | Script prepares, upload is manual |
| Compact format | Days | New decoder per model |
| CPU worker | 1–4 hours for a known library; longer for a new one | Copy-paste from a similar tool |
| GPU path | Days | Manual. Only voice has one |
| Declare tool, sample, guide, example, test lists | 1 minute, then fill the TODOs | `npm run new-tool` |
| Run code and result view | 2 hours to 2 days | Manual. Depends on the result |
| Icon | 30 minutes | Script renders, art is manual |
| MCP tool | Free for workflows. 10 minutes for drawers | Automatic or copy-paste |
| Chat panel | Free | Automatic |
| CLI command | 1–2 days | Manual, separate runtime |
| Telemetry | 15 minutes | Copy-paste vocabulary |
| QA spec | 1–2 hours; free for workflows | Copy-paste |
| Release | 30 minutes plus approval | Scripted |

A file-in, file-out tool on a library the repo already uses takes one to two days to a reviewed `dev` build. A new library, a GPU path or a CLI command each add days.

## Scaffolding gaps

Ranked by time saved on the next tool.

1. ~~One model-onboarding command.~~ Done: `npm run add-model` (stage 3).
2. ~~A tool generator.~~ Done: `npm run new-tool` (stage 6). Still manual: the real run code, copy, icon art, discovery phrases and the quality metric it leaves a slot for (stage 9).
3. **One way to pin and deliver models.** Move visual and workflow models onto the lock file and `delivery.js`. They would gain hash checks, the mirror and gzip. Workflow models currently have no hash in the repo.
4. **A shared GPU/CPU chooser.** Lift the adapter, memory and mobile checks from `supportsFastVoice` into a helper any worker can call. Record the backend in telemetry.
5. **Fewer runtime versions.** Settle on one transformers.js, one onnxruntime-web and one tasks-vision version. People who use two tools then download the runtime once.
6. **Shared CLI adapters.** Let a declared tool expose a Node entry that the CLI catalog and stdio MCP server register from one list, instead of a hand-written command in `cli.mjs`.
7. **A generic QA spec for drawers.** Like `workflows.spec.mjs`, run every drawer's sample and check the download, so a new drawer gets coverage for free.
8. **A scripted mirror upload and npm publish**, both behind the owner's approval.
9. **A Pro runner.** One switch per tool between "this device" and "hosted GPU", plus accounts, billing and per-account limits for the hosted side. Needed before the first [Pro tool](#5b-pro-too-big-for-a-device).
