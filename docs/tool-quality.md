# Tool quality checklist

A tool passes only when automation and a person both pass it. Record them separately.

## What a new tool must pass before release

Run these from the repository root on your working branch. Use synthetic or public inputs only. "Pass" means exit code 0 with zero failed and zero flaky tests. The browser config runs with no retries and rejects `test.only` ([playwright.config.mjs](../tests/qa/playwright.config.mjs)). Write down every skipped test and why it skipped. A test skipped for a missing model cache or env flag was not run.

1. `npm run check` exits 0. `STEPS` in [check.mjs](../scripts/check.mjs) lists what it runs. `tests/catalog.test.mjs` fails if the new tool lacks its direct MCP call or catalog entry.
2. `npm run qa -- --grep "@<tool-id>"` passes. Confirm with `--list` first that the tool's tag selects at least one test. If it selects none, add one.
3. The tool runs in its family's end-to-end spec: `e2e-audio`, `e2e-images` or `e2e-video` in [tests/qa](../tests/qa/). These specs list their tools by hand (`TOOLS` in `e2e-images`, per-tool tests in the other two), so a new tool is not covered until you add it. The spec must press every control, reopen the saved file and check the reports. `design/results.spec.mjs` picks up registered tools on its own, and `embedded.spec.mjs` stops until the tool has a row in `calls`. Tag one real run on the website and one in a chat panel `@required`, then run `npm run qa:required` ([the required set](browser-qa.md#the-required-set)). A release refuses without it.
4. `npm run qa -- --grep "@craft"` passes if the tool uses shared controls.
5. `QA_DESIGN=1 npm run qa -- design/results.spec.mjs --grep "@<tool-id> "` passes, and a person looks at the 320, 390 and 1280 px screenshots in `npm run qa:report`.
6. The tool has a row in the [sample and export checklist](sample-checks.md), and a person has reopened the exported file and checked its contents.
7. The [human review](#human-review-for-each-tool) below passes.
8. If the tool adds or changes a model, also meet [Models](#models).
9. If the change touches Text to Speech, run `npm run qa:voice:loop` on a clean commit. It runs the check, quick, sweep and benchmark phases and the receipt gate ([scripts/voice/loop.mjs](../scripts/voice/loop.mjs)).
10. [Agent execution and handoff](#agent-execution-and-handoff) passes for the new tool. Repeat the affected checks when changing an existing contract.

Only one Playwright run can use a port. The default is 8937 and the server is never reused. Give parallel runs their own port, for example `QA_PORT=8941 npm run qa -- ...`. Results then go to `dist/qa-8941/`.

### Agent execution and handoff

Test the [seven product rules](app-design.md#agent-first-product-rules) with synthetic files. Record what ran, which outputs you inspected and what remains unverified.

- **Run without a UI.** Complete the job through both the CLI and local MCP. Verify the saved contents and a clear failure on invalid input. For free tools confirm local execution without credentials or a paid service.
- **Give the agent only the goal.** In an [agent trial](agent-trials.md), omit tool names and the recipe. Verify that the agent chooses a useful sequence and the next tool opens the first tool's output unchanged. Inspect the final result. A correct recommendation alone proves discovery.
- **Check what the agent receives.** Compare a short input with a long one. Both saved-file replies should stay small and identify the result. Check that large text or media comes back only on request. Keep paths and contents out of telemetry.
- **Try 100 inputs under one plan.** Include one unreadable file. Interrupt the run, resume it and reconcile the results. Expect 99 valid outputs, one clear failure and no repeated decisions or overwritten successes. Correct the bad input and retry only that item.

For a repeatable [offline handoff check](../scripts/agent-output-checks/run.mjs), run `npm run loop:slot -- run --owner outputs -- node scripts/agent-output-checks/run.mjs`. It needs the package dependencies, the cached default voice, transcription and upscaling models, and FFmpeg with ffprobe, libx264, AAC and `-display_rotation`. Missing prerequisites fail the check.

Append `--keep DIR` with an existing private directory to inspect the generated files. The check compares each receipt with the bytes on disk and rechecks those bytes after the next tool runs. It composites transparent PNGs over black and white, compares caption pixels from different subtitle encodings, checks both sentences across sample rates and decodes every frame of rotated videos. It uses the FFmpeg video engine. Check browser playback separately.

### Models

- Measure real download size through the app, not with `npm run bench:models`. The benchmark loads models through its own adapters and skips the app's compact and gzip delivery. See the caveat in [model benchmarks](model-benchmarks.md#what-the-benchmark-cannot-measure).
- Judge a lossy model (quantized, pruned or otherwise changed) on held-out inputs that were not used to tune it. Compare it pair by pair with the shipped file on the same inputs. See [model compression](model-compression.md).
- Prove the fallback. If the smaller file is corrupt or missing, the tool must load the original and still produce a correct result. [kokoro-compact.spec.mjs](../tests/qa/kokoro-compact.spec.mjs) is the pattern. It skips unless `QA_MODEL_CACHE=1` and the cached files exist, so run `npm run models -- --cache` first and confirm it ran.

Start with the [ToolDrawer design philosophy](app-design.md) and [component guide](component-guide.md) when designing or changing a tool.

## Shared website controls

The home page, directory, help pages and standalone apps use the styles and interaction helpers in [craft](../src/ui/craft/). [The site build](../scripts/site-assets.mjs) chooses which groups each page gets. The embedded MCP resource has its own size limit and stays separate.

- Change colors, spacing, focus and timing in the shared tokens first. Keep browser controls usable in forced colors and reduced motion.
- Use the studio controls for input, progress, recovery and export. Test busy, empty, interrupted and ready states on a narrow screen.
- Register safe commands in [actions.js](../src/ui/craft/actions.js). Use a fixed label and the existing control. Close the dialog and recheck availability before invoking the command. Keep private content, destructive actions and automatic sharing out of the menu.
- Use one cue per deliberate action. Honor the sound switch. Test recording, playback, cross-tab changes and silent failures. A sound must never be the only feedback.

## Automation

```sh
npm run check
npm run qa -- --grep "@craft"
npm run qa -- voice.spec.mjs podcast-example.spec.mjs botanical-example.spec.mjs demo-links.spec.mjs everyday.spec.mjs
```

Record the revision, browser, device and counts of passed, failed and skipped tests. The speed checks measure warm interactions to a visible frame. Track cold model startup separately. The audio test compares speech and pause levels in exported files. Listen for artifacts too.

## Human review for each tool

Run `npm run dev`. Use light and dark, phone and desktop widths, mouse, keyboard only, and Reduce Motion.

- [ ] Labels and errors are short and plain.
- [ ] Tab order is logical, focus is visible, and Escape closes menus.
- [ ] Nothing jumps or shifts while the result loads.
- [ ] No sound plays on hover. With Reduce Motion on, nothing animates.
- [ ] Switching tools keeps your drafts and history.
- [ ] Reloading leaves no input stored.
- [ ] The download matches what is shown on screen.

## What to check in each tool

- [ ] **/voice** Type two sentences and play them. The speech is clear and complete. Seeking works, including on a touch screen, and the WAV you download plays.
- [ ] **/transcribe** Record or upload a short clip. The words match the audio and the timestamps line up.
- [ ] **/cutout** Upload a photo with a clear subject. The edges are clean and the background in the PNG is transparent.
- [ ] **/clean-audio** Upload noisy speech. The noise goes down, the voice is not muffled, and the file length is unchanged.
- [ ] **/upscale** Upload a small image. It gets larger and sharper with no visible tile seams, and transparency is kept.
- [ ] **/edit-video** Try the sample in desktop Chrome. Press **Remove fillers** and **Shorten pauses**, then play across each cut. No other word is clipped, and the saved video is shorter.
- [ ] **/add-captions** Correct a word and change the style. The saved video shows both, and the last line is still in time.
- [ ] **/reframe-video** The frame follows the person talking. Pick another person in one section. The saved video is vertical and as long as the original.
- [ ] **/find-moments** Find the red sneaker in the sample. Check the saved frame against playback and the ranked time in Save list.
- [ ] **/identify-speakers** Rename one voice. Check the saved labels and turn times against both voices in the recording.
- [ ] **/remove-music** Save both tracks. Listen for clear words in the voice WAV and for speech leaking into the music WAV.

## Record

Run `node scripts/proof/acceptance-ledger.mjs` to print a blank JSON worksheet for every catalog tool. Save it outside Git and fill in the full candidate commit. A successful command means the worksheet was generated. All results start at `not_run`.

- `surfaces` lists the declared routes and calls. Record each reopened export separately. Compare the [parity cases](parity.md) and [audit the saved bytes](output-audit.md). The panel and directory cases simulate hosts. Use [signed-in checks](host-acceptance.md) for actual clients.
- `iphone` describes the [private Safari proof](device-qa.md#private-iphone-proof-before-publication). A false entry means no matching automated check. A null file entry means the tool takes text. Record physical browser results separately, including an actual save and reopen on the device.
- `next` lists candidate handoffs by file extension. `inLocalParity` means a CLI and stdio comparison requests a saved file in a compatible format. For example, Speech to Text parity compares reply text. Test a real TXT save separately. Run the next command with that file and inspect its result before crediting the handoff.
- Keep a separate observation for each target. Include the run ID, date, hardware, OS, browser or client version, backend, check performed, result and remaining gaps. Record failed, skipped, blocked and unavailable checks explicitly. Follow the [audit rules](../AGENTS.md#keep-our-testing-out-of-adoption-metrics) and verify delivery separately.

| Tool | Automated (commit, counts) | Human (who, device, browser, date) | Notes |
|---|---|---|---|
| voice | | | |
| transcribe | | | |
| cutout | | | |
| clean-audio | | | |
| upscale | | | |
| edit-video | | | |
| add-captions | | | |
| reframe-video | | | |
| find-moments | | | |
| identify-speakers | | | |
| remove-music | | | |

Leave cells blank until run. Use synthetic or public samples, and keep recordings, reports and results out of Git.
