# From one useful job to a tested tool

## Daily checklist

Read [AGENTS.md](../AGENTS.md) first. Copy this checklist into private notes outside Git. Work on one outcome at a time. Use the numbered stages below as references. For an existing tool, skip scaffolding and repeat the checks affected by the change. Skip model intake if the model stays the same.

- [ ] **Choose the job (stage 2).** Write who needs the result and why. Complete “I have … I want … I can check it by … I leave with …” Preserve the original request and corrections. Give each requirement an observable check.
- [ ] **Try the current tools first.** Give an agent the goal alone. Where does it get stuck? Check the [catalog](../README.md#tool-reference), retired names and history. If the pieces exist, fix the failing step or capture the useful sequence in a skill. Add a tool only for a missing capability.
- [ ] **Check the model before building (stages 1–5).** For an explicitly requested model search, use [discover-models](../.agents/skills/discover-models/SKILL.md) for metadata only. Give the chosen model and outcome to [new-tool](../.agents/skills/new-tool/SKILL.md). Resolve rights for code, weights, training data and dependencies before downloading weights or generating files. Freeze expected results for a realistic synthetic input and a hard negative. Inspect both raw CPU results before making corrections.
- [ ] **Build one complete path (stages 6–7).** For a new tool, preview the new-tool skill’s combined scaffold. Reuse the [Kit](component-guide.md#kit). Make the same result available on the website, in chat, through the CLI and via local MCP. Keep the job free and local without credentials.
- [ ] **Prove the agent can finish.** Run the [handoff checks](tool-quality.md#agent-execution-and-handoff). Test valid and invalid inputs through both headless interfaces. Check short receipts and opt-in content retrieval. Give an agent the goal alone again. Verify the next tool accepts the saved file unchanged and inspect the final output.
- [ ] **Prove recovery.** Interrupt and resume one plan for 100 synthetic files including one unreadable file. Account for 99 good outputs and one clear failure. Repair and retry only that file. Verify all 100 results and confirm the first 99 survived unchanged.
- [ ] **Check the person’s result (stages 8–9).** Follow the full [quality checklist](tool-quality.md). Reopen the export and compare it with the original request. Record automated checks and human review separately. Verify [audit telemetry](../AGENTS.md#keep-our-testing-out-of-adoption-metrics) independently of output quality.
- [ ] **Record the decision.** Use the [acceptance ledger](tool-quality.md#record) and [skill evidence](../.agents/skills/new-tool/evidence.md). Keep the exact commit, commands, environment, counts, inspected outputs and remaining gaps together outside Git. Separate simulated panels, signed-in hosts and physical devices. Mark each missed check failed, blocked or untested as appropriate. A required gap keeps the candidate open. Passing the checklist ends at review (stage 10).

**Example.** “Give me subtitles that match the interview after you shorten the pauses.” Try the existing video editor and transcription command first. Pass the edited MP4 directly to transcription. Replay the last spoken line after several cuts and check its SRT timing against the edited video. If the timestamps drift, keep that clip as a regression case and fix the handoff.

### If the job stalls

| What happened | What to do next |
| --- | --- |
| Rights or access remain unclear | Stop that trial. Save the evidence and the specific decision needed to resume. Try a cleared alternative against the same cases. |
| The model misses the hard case or exceeds device limits | Record the failure. Compare a smaller local candidate on the same inputs. If compression alone fails, retain a proven viable baseline and mark compression pending or failed. |
| A required check fails or cannot run | Keep the failing input and expected result private. Fix and repeat the check or record what would unblock it. Never count a skipped check as a pass. |
| No candidate can finish the job | Leave it blocked. Pick a separate, already screened job or improve a broken handoff in an existing tool. Give that work its own evidence and describe it as an improvement when applicable. |

## The stages

### 1. Try it

- [ ] After intake and rights review, run the synthetic example and hard negative on CPU in a browser. Compare both with the frozen expectations.

The [browser benchmark](../scripts/bench/run.mjs) has a group for each kind of job, such as `voice` or `cutout`. Start with a synthetic [fixture](../scripts/bench/fixtures.mjs). Keep throwaway trials outside Git. [Model benchmarks](model-benchmarks.md) explains the scores and [what they cannot measure](model-benchmarks.md#what-the-benchmark-cannot-measure).

**Files to touch.** Add an adapter to `scripts/bench/models.mjs`. If the model does a new kind of job, it also needs a [group, a fixture and a scorer](model-benchmarks.md#adding-a-metric-to-a-tool).

**How to check it.** Choose a free port and use a [heavy job slot](agent-loop.md#heavy-job-slots). For example, replace GROUP in `QA_PORT=8978 npm run loop:slot -- run --owner "model trial" -- npm run bench:models -- --run GROUP`. Use `npm run bench:models` alone to list groups. Read `dist/bench-8978/results.json`. Then listen to, look at or read the output yourself.

To compare any ONNX file with its original on the processor and the graphics card, use [match-model](../.agents/skills/match-model/SKILL.md). A model without an ONNX file goes through [convert-model](../.agents/skills/convert-model/SKILL.md) first.

**Missing.** No quick "try any model" page for a person.

### 2. Decide the job

- [ ] Answer the [seven product questions](app-design.md#agent-first-product-rules) in the proposal. Give one request that combines this tool with an existing tool. Write it as the person would ask, without naming the tools. Explain what file passes between them and how one plan would handle a folder of inputs.
- [ ] Write the person's sentence: "I have … I want … I can check it by … I leave with …"

**What exists.** [docs/app-design.md](app-design.md) ("Before building another app") and the [tools you can already use](../README.md#tool-reference). The guide entry for each tool states input, output and limit in [src/guides.js](../src/guides.js).

**Files to touch.** None yet. Write the sentence in the change description. It becomes the tagline, the guide entry and the example prompt later.

**How to check it.** Name the moment a text reply in chat is not enough. Name the file the person keeps. If you cannot, stop here.

### 3. Get the model files

- [ ] Pin exact files by revision and SHA-256.

Start with [which path a new tool takes](model-delivery.md#which-path-a-new-tool-takes). A new tool pins its files in its own `src/tools/<id>/origins.json` and loads them in a bundled worker. The shared manifest is for the tools already on it. The [tools folder guide](../src/tools/AGENTS.md) lists where each model is pinned.

The [model check](../scripts/models.mjs) confirms every mirrored object. `npm run models -- --verify` checks sizes and headers. `npm run models` downloads and checks every hash. Add `--cache` to keep copies in `dist/qa-models` for QA.

**Files to touch.** `src/tools/<id>/origins.json`, or `src/tools/model-files.json` for a tool already on the shared manifest. Add the model family to `MODEL_IDS` in [src/telemetry/vocab.js](../src/telemetry/vocab.js) if none fits. Run `node scripts/sync-cli-shared.mjs` so the CLI copy matches.

**How to check it.** `npm run models -- --verify` passes. `node scripts/sync-cli-shared.mjs --check` passes. [tests/delivery.test.mjs](../tests/delivery.test.mjs) and [tests/cached-model.test.mjs](../tests/cached-model.test.mjs) pass.

**Command.** `npm run add-model -- <owner/repo> --revision <commit> --files <a,b>` downloads, hashes, decides gzip, writes the lock entry, syncs the CLI copy and prints the upload list. For a tool's own pins add `--manifest src/tools/<id>/origins.json`. That skips the CLI copy and the model labels, so then run `node scripts/sync-cli-shared.mjs` and `node scripts/model-labels.mjs` (the new-tool skill adds the file to both). `npm run add-model -- --check` validates every entry offline. Details in [docs/model-delivery.md](model-delivery.md#adding-a-model).

For a file we converted or shrank use `--converted --from <dir> --files <a> --key <key> --manifest src/tools/<id>/origins.json`. It has no upstream copy, so the tool works for nobody until the upload.

**Mirror approval.** The command prints upload instructions. Get owner approval and upload new objects before pointing the manifest at them. Never replace or delete a mirror object.

### 4. Shrink

- [ ] Use [shrink-model](../.agents/skills/shrink-model/SKILL.md) to verify identical decoded bytes. Changing weights requires separate explicit approval and its own quality checks.

**What exists.** See [docs/model-compression.md](model-compression.md) and [docs/model-delivery.md](model-delivery.md). In short: shrink the model to a compact file offline, unshrink it in the browser, check the decoded hash, and fall back to the original file on any failure. [delivery.js](../src/tools/delivery.js) does the fallback and records why in `stats.compact`. [scripts/pack-voice.mjs](../scripts/pack-voice.mjs) prepares a gzip copy locally. The gzip study is `scripts/bench/gzip.mjs` and the inventory is `scripts/bench/gzip-assets.mjs`. The rule from [docs/local-runtime-plan.md](local-runtime-plan.md): call it lossless only after reproducing the original digest. Test any lossy compact file on its own for quality, memory and first-result time.

**Files to touch.** Add `gzip` or `compact` fields to the lock entry. A new compact format needs its own decoder, like [kokoro-compact.js](../src/tools/kokoro-compact.js).

**How to check it.** [tests/model-gzip.test.mjs](../tests/model-gzip.test.mjs), [tests/kokoro-compact.test.mjs](../tests/kokoro-compact.test.mjs) and [tests/delivery.test.mjs](../tests/delivery.test.mjs). Then a browser run with a cold cache and a run with the compact file blocked. Both must give the same result.

For any other model the [shrink-model skill](../.agents/skills/shrink-model/SKILL.md#any-converted-model) makes 16-bit, 8-bit and 4-bit copies and keeps the smallest one that still does the job. That changes weights and needs approval.

**Missing.** The compact decoder reads plain 32-bit weight files packed by `scripts/compress/tdk-rows.mjs` and the Kokoro files. No tool outside speech and Background Remover is wired to it.

### 5. Run on GPU and CPU

Start with CPU. Keep work off the main thread. Put the session in a bundled `worker.js`, as [Find Video Moments](../src/tools/find-moments/worker.js) does. Do not send new code to a worker as text: such a function must carry everything it uses with it ([why](model-delivery.md#which-path-a-new-tool-takes)).

Measure first run, repeat run, memory and output quality on the same input. Add a GPU path only after a benchmark, and only for computers until a [physical phone test](device-qa.md) passes. Some drivers return wrong numbers without an error, so check the GPU on a known input before the person's own ([how Background Remover does it](local-runtime-plan.md#how-background-remover-picks-gpu-or-cpu-exists)). Exercise CPU fallback and open the exported file. Record which device, browser and backend produced it.

### 5b. Pro: too big for a device

- [ ] Use this stage only when the model cannot run on a phone or laptop, even after [shrinking](model-compression.md). Otherwise skip it.

ToolDrawer Pro is an unbuilt proposal. Stop at the feasibility evidence unless the owner explicitly approves hosted work. Never switch a local job to a hosted runner automatically.

**Decide.** Write down why the model can't run locally: download size, memory, or speed on a mid-range phone, measured, not guessed. If a smaller local model gets a result the person would accept, ship that instead.

**Build.** Keep one tool: the same panel, MCP tool and CLI command. Only the runner changes. Every model is still pinned by revision and SHA-256. Shrunk weights still help here: smaller files mean cheaper GPUs and faster cold starts.

**Show it.** The panel says plainly that the job runs on ToolDrawer's server, before the person sends anything. It also says what happens to the file afterwards.

**Protect it.** Never log or keep inputs or results past the job. Telemetry for hosted jobs follows the same label-only rules as on-device tools ([telemetry](telemetry.md)). Accounts and billing apply to Pro only, and the free path keeps working with no account. GPUs scale to zero when idle. Every hosted call has a per-account limit.

**What exists.** Nothing yet. There are no accounts, billing, hosted runner, GPU host or server-side model cache. The first Pro tool must build them, with Justin's approval for each new service, any GPU spend and the pricing.

**How to check it.** The same QA as a local tool, plus: the label shows before upload; a job leaves no stored input or output; a signed-out person sees the free path still working; a cold start and a warm run are timed; and the cost per run is written in the change description.

### 6. Build the panel from shared components

Read the [component guide](component-guide.md) and [design philosophy](app-design.md). Start on a clean branch. Use the combined scaffold in the new-tool skill for model trials. It calls the base generator below and adds local wiring. Skip the separate generator run if you used the skill.

#### Rehearse a file tool offline

Keep one `brief.json` outside Git. Copy `model`, `revision` and the original `outcome` from the reviewed intake. Write the public copy yourself. For example, a tool for sorting notes could use these additional fields.

```json
{
  "id": "tag-note",
  "title": "Tag Note",
  "accepts": "text",
  "input": "txt,md",
  "output": "json",
  "sentence": "Tag a note by topic and save the label as JSON.",
  "check": "Compare the suggested topic with the main idea in the note.",
  "limit": "Choose one short English note."
}
```

Use a short action for `sentence`. Name the formats the adapter will read and the file people will keep. The picker, CLI, MCP, tests and guide share these fields. For an early preview replace `revision` with the saved model API object in `metadata` and omit `--trial`. This produces a test plan only.

For a rehearsal, prepare the [trial evidence](../.agents/skills/new-tool/evidence.md) and a local `origins.json` with the graph and all sidecars. Use an absolute trial path and a fresh workspace outside Git.

```sh
node scripts/new-tool/day.mjs --brief "$trial/brief.json" --trial "$trial" --workspace "$trial/rehearsal" --run
```

Omit `--run` to validate and print the plan without writing. Exit 2 requests review. Read `status.json` first. A completed rehearsal keeps `scaffold.patch`, the contract results in `tests.json`, `preflight.json` and a private `seo.json` draft. The runner discards the disposable copy. It never registers a real tool, executes a trial script or publishes anything.

After an interruption replace `--run` with `--resume`. The runner checks the evidence and local pins again, then rebuilds from the first missing or damaged stage. Start a fresh workspace if the brief, trial evidence or checkout changed. A rights hold stops both modes. A contract pass still leaves the adapter, sample, real exports, device checks and human review open.

Once the adapter works in the disposable copy, set `TD_TRIAL_INPUT` and `TD_TRIAL_EXPECTED` to absolute paths for a synthetic input and its independent reference. The generated stdio test reopens the saved file offline and checks the bytes and SHA-256 against the receipt. Run it with a prepared local model cache. The browser spec checks the download against the same reference. For a scored case, set `TD_TRIAL_SCORER` and `TD_TRIAL_MODEL_OFF` too, and give the browser spec a fresh `TD_TRIAL_EXPORT` path. The CLI telemetry check also uses `TD_TRIAL_INPUT`. Replace the trial paths with repeatable fixtures before handoff.

#### Rehearse a tool without a model

Set `modelFree` to `true`, list `dependencies` by name and omit `model` and `revision`. Run your command on synthetic files first and keep the results in one folder outside Git. The runner never starts your command. It reopens the saved files and compares them itself.

For each case save `<case>.input.<ext>`, `<case>.expected.<ext>`, `<case>.output.<ext>` and the JSON receipt as `<case>.receipt.json`. Write the expected file from what a person sees in the input, before you run the command. Then describe every case in `proof.json`.

```json
{
  "candidate": "0123456789abcdef0123456789abcdef01234567",
  "synthetic": true,
  "cases": {
    "receipt": "exact",
    "part-scan": { "gap": "Words inside a scanned page are missing." },
    "scan-only": { "refused": "A file with only scanned pages saves nothing." }
  }
}
```

```sh
node scripts/new-tool/day.mjs --brief "$proof/brief.json" --proof "$proof" --workspace "$private" --run
```

An `exact` case must match every byte. A `gap` must differ, so a disclosure goes stale as soon as the gap is fixed. A `refused` case must have no saved file. Include at least one exact and one refused case. The workspace keeps the comparison in `exports.json`, the current `preflight.json` and a private `launch.md` with the measured gaps. It calls out any gap where the receipt says `ok`. Rewrite that draft yourself before anyone reads it. Exit 2 means it is waiting for that review. To repeat after changing an export, start a fresh workspace.

#### Preview the base generator alone

```sh
npm run new-tool -- demo-tool --title "Demo Tool" --does "Read a sample file." --accepts audio --dry-run
```

Replace the example with your tool and remove `--dry-run` when ready. Review the diff. Fill in the placeholders and replace the generated search phrases with realistic requests.

Trace [the declaration](../src/tools/drawers.js), [shared panel](../src/tools/studio.js), [samples](../src/tools/examples.js) and [guide](../src/guides.js). Give people one obvious way to start, a way to check the result and a file or text to keep. Preserve the result if saving fails.

### 7. Wire web, MCP tool, chat panel and CLI

Check [website placement](../src/website.js), the [registry](../src/tools/registry.js) and the [hosted contract](mcp-tools.md). Verify what a client gets when it cannot display the panel. For local files, follow the [package instructions](agent-cli.md#maintaining-the-package). Add the command, local MCP schema and examples together. Update the [tool table](../README.md#tool-reference).

Some guides say how many tools and calls there are, and no test counts them. This lists the lines to read:

```sh
git grep -niwE "(seven|eight|ten) ([a-z-]+ ){0,2}(tools|calls|panels)" -- "*.md"
```

Describe input types, output formats and failure cases so an agent can choose the tool and use its result without opening a panel. For saved files, keep the default response small and make content retrieval explicit. Preserve existing callers when migrating older responses. Prove [agent execution and handoff](tool-quality.md#agent-execution-and-handoff) separately from the panel checks.

#### The local CLI and MCP contract

`defineTool()`, `inspectRegisteredTools()`, `runDeclaredTool()`, `cliOptionsFromSchema()`, `mcpInputFromSchema()`, `validateToolArgs()`, `declaredReceipt()` and `verifyToolOutput()` live in [packages/tooldrawer/src/core/tool-contract.mjs](../packages/tooldrawer/src/core/tool-contract.mjs). They declare a catalog-shaped first-party tool, map CLI flags and an all-optional MCP input from JSON Schema, and apply the same validation, cancellation, short receipt and saved-file checks as the shipped commands. `withoutBytes` is in [packages/tooldrawer/src/core/receipt.mjs](../packages/tooldrawer/src/core/receipt.mjs).

`inspectRegisteredTools()` checks every `LOCAL_TOOLS` row. A second independently authored workflow is [packages/tooldrawer/test/fixtures/count-lines-tool.mjs](../packages/tooldrawer/test/fixtures/count-lines-tool.mjs); the first is [packages/tooldrawer/test/fixtures/echo-bytes-tool.mjs](../packages/tooldrawer/test/fixtures/echo-bytes-tool.mjs). Neither is registered. Third-party plugins stay out: do not add a loader.

Shipped commands still add a catalog row, a CLI `case` and an MCP `registerTool` by hand so public CLI and MCP behavior does not change. Copy the `defineTool` fields into `LOCAL_TOOLS`. [packages/tooldrawer/test/tool-contract.test.mjs](../packages/tooldrawer/test/tool-contract.test.mjs) fails until the row matches.

### 8. Telemetry

Read the [rules](telemetry.md#rules). Use fixed labels for the tool and action, and counts or timings for results. Keep filenames, URLs, prompts and results out of reports. Check both successful runs and failures with synthetic input.

### 9. QA and benchmark

Use the [quality checklist](tool-quality.md). Add a [sample and export check](sample-checks.md) and a browser test. Confirm the tool appears in `npm run qa -- --list` and passes `npm run qa:required`, which every release needs. Test narrow and wide screens, keyboard use, cancellation and replacement input. Reopen the export and check the contents. Compare the [surfaces](parity.md) and keep simulated chat evidence separate from [signed-in tests](host-acceptance.md).

### 10. Release

- [ ] **Stop at review while the [publishing hold](distribution.md#publishing-hold) applies.** Its one exception is for npm 0.12.0, once the owner asks. For a new tool: no publishing workflows, manual releases or rehearsals. Keep research, previews and reports private. A development push is public. Review the full diff and commit messages before any authorized push.
- [ ] **After the owner lifts the hold**, follow the [release order](distribution.md#order-for-a-combined-release) and [repository rules](../AGENTS.md#development-and-releases). Get explicit owner approval for the exact commit and each destination. A merge into `dev` grants no release approval. If the commit changes, recheck the candidate and approval.
- [ ] **After an authorized release**, verify each approved destination. Use audit traffic for live checks. Run the sample, reopen the saved result and report the released revision, tag where applicable and outstanding [signed-in host checks](host-acceptance.md).
