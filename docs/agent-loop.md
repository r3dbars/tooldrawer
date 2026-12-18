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

## Triage loop

`npm run loop:triage` takes production data to a fix plan in one command. It runs the other loop commands as subprocesses, in order:

1. **Pull**: `npm run telemetry:pull -- agent-current` and `agent-baseline` into `dist/telemetry/`, plus `diagnostics-current` and `diagnostics-baseline` when the pull script offers them.
2. **Find**: `npm run analytics:report -- dist/telemetry/agent-current.json dist/telemetry/agent-baseline.json --findings-out dist/loop/findings.json`. Every finding must pass `validateFinding()`.
3. **Repro**: `node scripts/loop/repro.mjs dist/loop/findings.json --json` maps findings to QA flows.
4. **Brief**: each regressed finding at or above `--min-severity` (default `high`) gets `dist/loop/briefs/<finding-id>.md`. A brief holds the cohort, current and baseline values with bounds, n, window, the repro plan, the guides to read, the verification bar (`npm run score -- compare <base> <head>`: the repro passes, nothing regresses) and the privacy rules. It holds labels and numbers only, never event rows.
5. **Remember**: `~/.local/share/tooldrawer-loop/ledger.jsonl` (or `$TOOLDRAWER_LOOP_HOME/ledger.jsonl`) keeps each finding's first and last sighting and status, so a finding is briefed once.

If a step's command is not in the checkout, the runner reports it as `step unavailable`. When pull is missing, it uses exports already in `dist/telemetry/`. When repro is missing, the brief uses the finding's own repro hint. When find is missing, nothing can be judged and the run stops.

| Exit | Meaning |
| --- | --- |
| 0 | No new regressions to brief. Known ones may still be open. |
| 1 | It wrote at least one new, escalated or reopened brief. |
| 2 | A required step was unavailable, failed or wrote invalid findings. |

The runner writes local files only. It never opens issues, pushes, starts agents or schedules anything. It prints the next commands instead.

### Statuses

| Status | Set by | Meaning |
| --- | --- | --- |
| `open` | runner | Regressed, below the severity bar |
| `brief_written` | runner | Briefed. Not briefed again unless severity rises |
| `fixed_pending_release` | `--mark <id> fixed --commit <sha>` | Fix is on `dev`, waiting for the field |
| `verified_in_field` | runner | A `live-*` release containing the fix went out before the current window began, and the cohort no longer regressed |
| `wont_fix` | `--mark <id> wont_fix` | Tracked, never briefed |

If a fixed or verified finding regresses again in a window that ran the fix, the runner reopens it and writes a new brief that says the fix did not hold. A release inside the current window does not count yet, because that window mixes old and new code.

### Run it by hand

```sh
npm run loop:triage -- --demo                # synthetic data, no network, own ledger under dist/loop/demo
npm run loop:triage                           # real data (needs the pull credentials of telemetry:pull)
npm run loop:triage -- --min-severity medium --json
npm run loop:triage -- --mark <finding-id> fixed --commit <sha>
npm run loop:triage -- --mark <finding-id> wont_fix
```

For each new brief, start a fixer agent in a fresh worktree off `dev` and give it the brief. After the fix lands on `dev`, mark it fixed. Release it the usual way, with Justin's OK. Later runs move it to verified.

### Scheduling it

Today the loop runs only when someone starts it. A schedule would be new infrastructure, so it needs Justin's approval first:

- **Cloud scheduled task**: a daily agent runs `npm run loop:triage` in a fresh checkout. It needs read-only telemetry credentials in that environment and a place to keep the ledger between runs, because a fresh checkout has no home folder state. When the run exits 1, it could start a fixer agent per brief.
- **Worker cron**: a Cloudflare cron trigger runs only steps 1 and 2 and stores labels and counts. It cannot run Git, QA or agents, so a person or agent still runs the rest locally. It adds a hosted job and its storage.

Either way the runner stays the same, and outward actions (issues, pushes, releases) stay with a person.

## Rules

- Records hold fixed labels and numbers only. No user text, file names, URLs with queries, error messages or names.
- A missing measurement is `skip` or `fail`, never `pass`.
- Scores and pulled telemetry stay out of Git (`dist/` is ignored).
