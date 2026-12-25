# scripts: builds, checks, reports and releases

Programs that people and agents start with `npm run` or `node`. Nothing in `src` or in the npm package may import from here ([why](../docs/architecture.md#which-folder-may-import-which)). `--help` on any script prints what it does and its options, and does nothing else.

## What a command can touch

| It | Commands |
| --- | --- |
| Changes production. Only when Justin asks | `release -- --publish <sha>` (`deploy` is the same command) and `scripts/posthog-publish.mjs --apply` |
| Pushes to GitHub | `loop:fix`, and `loop:auto` through it. Each fix they keep becomes a branch and a pull request, unless you pass `--no-pr` |
| Sends requests to the live site | `agents:trial`, `agents:isolation`, `qa:voice:probe`, `verify:connectors`, `tools:grade -- --url`, `host:visibility -- --simulate`, `loop:audit-traffic` with `--i-have-owner-ok`, the `scripts/qa-iphone-*.mjs` runs, `scripts/verify-client-configs.mjs`, which also installs the published npm package, and the proofs that `npm run proof -- --list` marks `production` |
| Reads production data with the owner's keys | `telemetry:pull`, `loop:triage`, `report:channels`, `host:visibility`, `scripts/posthog-publish.mjs --check`, `scripts/qa/verify-delivery.mjs` and the proof marked `keychain` |
| Can start paid agents | `agents:trial`, `agents:organic`, `agents:isolation`, `installed-100.mjs` and `spontaneous.mjs` in `scripts/agent-trials/`, `loop:fix`, `loop:auto`, `tools:grade -- --judge` and `scripts/write-discovery-set.mjs` |
| Downloads hundreds of MB | `models`, `bench:models`, `verify:local-package`, `ci:local -- --run` with a package job, `qa:coverage` and the first `npm run check`. `qa:required`, and `score:candidate` through it, fetch about 2.3 GB on every run. While you work, run `npm run models -- --cache` once and set `QA_MODEL_CACHE=1` to use the saved files. `score:candidate` never does, because the run before a release has to show that the downloads work |
| Reaches other computers | `qa:fleet` and `npm run proof -- --host <name>` copy the project to the computers you name and run there, over SSH. `scripts/iphone-voice/article.mjs --share` opens a public link to this computer for two hours, so only when Justin asks for one |
| Writes outside this checkout | `npm run check` and the `loop:` and `score:` commands keep scores, slots and the ledger in `~/.local/share/tooldrawer-loop`, and `proof` its receipts. Set `TOOLDRAWER_LOOP_HOME` to use another folder. The package tests keep models in `~/.cache/tooldrawer`, which `TOOLDRAWER_CACHE_DIR` moves |

Heavy ones also need [a slot](../docs/agent-loop.md#heavy-job-slots).

## Folders

- `loop/`: scores, the release gate, slots and the fixer ([agent loops](../docs/agent-loop.md)).
- `qa/`, `voice/` and `fleet/` run browser tests ([browser QA](../docs/browser-qa.md)). `parity/` [compares one tool across surfaces](../docs/parity.md). `proof/` holds [proofs of whole flows](../docs/proofs.md).
- `bench/`: [model benchmarks](../docs/model-benchmarks.md). `iphone-voice/`: speech checks and pins for iPhone.
- `agent-trials/`: [do agents pick ToolDrawer?](../docs/agent-trials.md) `tool-grade/`: [grades for tool descriptions](../docs/tool-grading.md). `discovery/`: public listings and the model index.
- `analytics/`: reports from pulled events. `faults/` plants failures and checks that the reports name them. `repro/`: single failures to run again.
- `new-tool/`: the files and edits `npm run new-tool` makes.

## Tests

A new script opens with a comment that says what it does and how to run it. It passes that comment to `readArgs()` from `args.mjs` before any work, as `scripts/build-search-model.mjs` does, so `--help` and a typo are safe. A script that reads its own arguments calls `guardArgs()` first. Give both the npm command's name: npm keeps a flag typed without `--`, and the command must refuse rather than run without it. `tests/command-help.test.mjs` checks every script for this and for `--help`. What should run only when the file itself is started goes inside `if (isMain(import.meta))`, from the same file.

`npm run check:fast -- --direct` finds the tests for a script. `check.mjs` and `check-fast.mjs` each keep their own list of steps, so change both.
