# Agent loops

An agent loop notices a metric move, finds who it affects, reproduces it, scores a fix against a baseline, keeps or reverts, and remembers the result. This page holds the shared contracts. Each piece of the loop reads and writes these shapes, so a loop never needs to know which script produced a number.

## Score records

`scripts/loop/contracts.mjs` defines one score per measured value. Build them with `score({...})`, which fills in the commit, dirty flag, environment and verdict. `appendScores()` writes them to `dist/scores/<commit>.jsonl`.

| Field | Meaning |
| --- | --- |
| `check` | The gate or benchmark, such as `discovery`, `bench.transcribe`, `voice-gate` |
| `tool` | Tool id, or null for app-wide values |
| `metric` | What was measured, such as `top1_rate`, `wer_clean`, `p95_ms`, `passed` |
| `value`, `unit` | A finite number, or null when the check could not measure |
| `better` | `higher`, `lower` or `none` |
| `threshold`, `verdict` | `{op, value}` and `pass`, `fail`, `info` (no threshold) or `skip` |
| `commit`, `dirty`, `source`, `env`, `at` | Where and when the value came from |
| `n`, `seed`, `run_id` | Sample count, seed and QA run, when known |

Two scores measure the same thing when `scoreKey()` matches: check, tool, metric and host (or OS).

## Findings

A finding is one field cohort whose metric moved. `validateFinding()` checks it. Cohort keys come from `COHORT_KEYS` and every value is a telemetry label. `repro` names a QA flow, device profile, site path or host app so the next step can reproduce it.

## Reproduce a finding

`node scripts/loop/repro.mjs <findings.json> [--json] [--port 9116]` turns each finding into a ranked plan. It matches the cohort (tool, surface, host_app, backend, device_class, browser, platform) and the `repro` hint against the QA flow listing from `npm run qa -- --list --json`. Name a flow in `repro.qa_flow` by its listing label, such as `embedded` or `stress:roundtrip`, or by a tag.

Each plan gives up to three local commands, each with what it covers and what it does not. A cohort on Linux or with a hardware GPU also gets a fleet command (`npm run qa:fleet -- <suite> <host>`). Some cohorts need hardware or clients the harness lacks: iOS or Safari, a real Android phone, a signed-in chat client, Windows, or a host with no simulated version. For those the plan says `not reproducible locally` and names the check in [device QA](device-qa.md) or [host acceptance](host-acceptance.md). `status` is `local` only when a flow covers the whole cohort with no manual step. Otherwise it is `partial`, `manual` or `none`. The harness is desktop Chrome with emulated viewports and simulated hosts, so a pass there is not a pass on the device.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
