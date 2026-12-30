# Audit saved parity evidence

Use this when deciding whether a candidate has a verified output on each surface. The audit reads one existing [parity run](parity.md) and prints JSON. It never starts a tool, downloads a model, calls a service or writes a score.

Use the checkout whose catalog and tolerances you want to enforce. Supply the full candidate SHA and the QA run ID recorded by the job that started parity. Taking both from the file under review defeats the stale-run check.

```sh
node scripts/proof/output-audit.mjs \
  --report "$RUN_DIR/report.json" --commit "$CANDIDATE_SHA" --run-id "$QA_RUN_ID"
```

| Exit | Meaning |
| --- | --- |
| 0 | The full clean run covers the catalog, all checks pass and every case replays from saved files. |
| 1 | Evidence is missing, stale, inconsistent, skipped or outside a limit. Inspect `issues`. |
| 2 | Bad arguments or the report could not be read as JSON. |

Keep the original `plan.json`, `report.json` and `out/` together from a run made with `--keep`. Preserve modification times. A detached report still gives diagnostics but cannot pass. The replay uses the project's installed dependencies, including sharp in the local package. Video checks need local ffmpeg and ffprobe. They decode saved media using temporary space. Use a [heavy-job slot](agent-loop.md#heavy-job-slots) for a run with video.

## Reading the result

- `tools` and `surfaces` count tools and tool/surface combinations from the [offline inventory](../scripts/parity/inventory.mjs). The audit uses catalog and registration data. It does not contact a hosted client.
- `cases`, `expectedOutputs` and `expectedPairs` count the required [variants](../scripts/parity/cases.mjs), primary saves and comparisons. Extra default exports and encoder records are checked separately. For Image Upscaler, the CLI and local MCP must each have a [record of the route that finished](parity.md#checking-the-photo-tools) (`cli.backend.json` and `local-mcp.backend.json`), and each picture must match that route's exact reference. A justified exclusion in one variant leaves a coverage gap if no other variant exercises that surface. For example, the website upscaler still needs its own checked result even when the other surfaces pass.
- `replayedCases` counts cases whose saved comparisons reproduced. A skipped, partial or dirty run can reproduce files and still fail. Only `pass: true` with exit 0 qualifies here.

The audit requires each case, surface, completed output and pair exactly once. It checks each metric against the existing [parity limits](../scripts/parity/compare.mjs), even when the report claims a match. It checks the plan against the report and hosted names, rejects linked, duplicate, missing and empty saves, and checks timestamps against the recorded start and the report's modification time. No check depends on today's date.

Replay reopens the expected files, validates text, WAV and structured results, decodes pictures and video, and compares measured fields, photo fingerprints and default exports with the report. Identical saves across surfaces are allowed. Reusing the short transcript for the long recording fails.

## Limits

Parity records relative comparisons and only some absolute fingerprints. The audit cannot authenticate file provenance, detect every coordinated replacement or prove that matching results satisfy the person's request. It checks recorded word error rates without rerunning recognition. Keep [human review and the original end-to-end checks](tool-quality.md) separate. This command leaves the [proof runner](proofs.md) and release gate unchanged.

## Adding a tool

Import `outputRequirements()` from [the audit module](../scripts/proof/output-audit.mjs) to inspect catalog gaps during scaffolding. Register every supported surface and add cases for each result. Add a file validator for a new structured payload or file type before treating it as verified. Use `auditManifest(report, { commit, runId })` for diagnostics and `await auditRun(reportPath, { commit, runId })` for the full verdict. Run `node --test tests/output-audit.test.mjs` after building the UI. The tests deliberately damage evidence and check the specific reason each change fails.

## Reopen a failed comparison

A fresh parity run logs the private directory for each failed case. Use the checkout at the recorded commit and a [heavy-job slot](agent-loop.md#heavy-job-slots) for video. To check the exact saved files offline, run

```sh
node scripts/proof/output-audit.mjs --failure "$CASE_DIR"
```

Exit 0 and `intact: true` mean the artifacts reopened and the measurements replayed. **The original failure still stands.** This mode always reports `pass: false` and writes no scores. Exit 1 includes missing, damaged, undecodable or incomplete evidence. Input decoding requires local ffmpeg. Replay skips speech recognition and cannot reproduce a browser process failure. Checksums detect accidental damage and do not authenticate the source.

Read `failure.json` for the original pair measurements, input or script, selected surfaces, run ID, commit, dirty flag, Node version, omitted files and a fresh-run command. For a fresh comparison, reserve a new QA_PORT and a heavy-job slot and use the recorded filters. This rebuilds the fixtures. Local edits from a dirty run are not archived. Keep the directory private.
