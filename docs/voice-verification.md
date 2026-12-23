# Voice verification

How to check Text to Speech around a release: the local loop, three recipes in signed-in ChatGPT, and reading back what arrived. A local pass covers the code. Only a real ChatGPT run, the saved files and the vendor rows cover the release.

## Before a release

Run `npm run qa:voice:loop` from a clean commit. It runs these five steps in order:

```sh
npm run check
npm run qa:voice -- --quick
npm run qa:voice
npm run qa:voice -- --bench
npm run qa:voice:gate -- dist/qa/voice-{quick,sweep,bench}.json
```

Use the [browser QA setup](browser-qa.md) with Chrome, from the repository root. The optional model cache removes internet transfer from the weight path. Keep the machine idle for the benchmark.

The quick command checks blocked → recovered, both consent orders and draft edits through the real local Worker to a simulated host and in-memory vendor sink, early stream pause and feedback. The sweep covers the Voice browser cases, including storage failure, denied playback, worker fallback, preview voices, sentence reuse, mobile layouts, cancellation and WAV contents. [titles.mjs](../scripts/voice/titles.mjs) lists the ones that must pass. The benchmark is deliberately separate. Chrome runs muted. PCM and clock checks are objective evidence of signal and scheduling. Listen to a controlled output separately.

Each command writes a local receipt under `dist/qa/voice-{quick,sweep,bench}.json` on success. Set a different numeric `QA_PORT` per run to preserve each Playwright trace directory, for example `QA_PORT=9578 npm run qa:voice -- --bench` writes to `dist/qa-9578/`. Then pass the gate the same folder, `dist/qa-9578/voice-{quick,sweep,bench}.json`. Without `QA_PORT` every run uses port 8937 and never reuses a running server, so `qa:voice` fails to start while any other browser QA run holds that port. Pick a free port instead of stopping someone else's run. `qa:voice` turns on `QA_MODEL_CACHE` by itself when `dist/qa-models` exists ([scripts/voice/qa.mjs](../scripts/voice/qa.mjs)). Receipts mark signed-in and vendor checks unchecked. The benchmark also writes `voice-latency.json`. The commands do not deploy or access a signed-in account.

The gate checks all three receipts against the current clean commit and requires fresh results within 24 hours. A missing, stale, skipped or flaky check blocks the local verdict.

## In ChatGPT after an approved publish

Make a run id with `node scripts/loop/qa-run.mjs`. Connect ChatGPT to `https://tooldrawer.app/mcp?td_probe=audit&td_qa_run=<id>`, so the test never counts as [real use](telemetry.md#keep-internal-testing-separate).

1. Record UTC time, deployed SHA, current UI resource URI and prior version. Keep one old conversation open. Test the retained panel first and a newly opened panel second. Then refresh the connector's tools and open a fresh conversation. Change only one thing at a time. Use synthetic scripts. Never send real customer material.
2. Observe basic diagnostics on and detailed reporting off on first open. Enable detailed reporting in ToolDrawer home → Device & privacy for this panel. Return to Text to Speech. Save the window boundaries for each recipe separately. A remounted panel needs a new opt-in. Before editing or changing voice, start the prefilled draft. Require the random ID on the initial server offer to match the panel’s first start and finish. An opted-in host result or a post-consent `linked` event must identify the same request. Keep the edit or retry separate. A remount or missing metadata leaves the link unverified.
3. **Nova.** Invoke read_aloud with af_nova and “The red kite sailed over the dunes. It landed beside a silver bicycle.” Play, pause, resume, let it end, replay, change speed, return to 1×. Change only silver to blue, Play, jump to sentence two and confirm a WAV export. Listen for blue. Require two distinct ready takes, a timed start on each and one reused sentence on the edit.
4. **George.** Use bm_george with “At seven in the morning, the harbor was quiet. A little green boat slipped past the lighthouse. On board, Emma counted twelve oranges and a paper map. At the first bend, the wind picked up. The captain checked the time and called for tea. By noon, everyone was safely back on shore.” Play, pause, resume, choose 1.25× and 1.5×, jump to sentence five, save once and decline a second save. Try Copy. Change the third sentence to “On board, Emma counted nineteen lemons and a blue compass.” Play, send to chat, then ask what Emma counted without supplying the answer. Verify both objects and quantity. This recipe tests the observed denied-clipboard and streaming path. A client that now allows Copy or uses a different player needs a separately labelled expected path.
5. **Retry.** In a fresh ChatGPT panel ask for af_bella with the six-sentence script from George. Before sending, replace “the harbor was quiet” with “the harbor was quiet and a group of twelve young sailors walked slowly across the old wooden bridge to watch the first fishing boats return from the bay before breakfast” to leave time for cancellation. Opt in, press Play, cancel before playback, then press Play again. Only the cancelled attempt should carry the request ID. Require one cancellation without a start and one non-silent six-part result. Disable reporting, replay and pause. Confirm no new panel events for that interaction after the ingestion grace period.
6. Check actual saved files for RIFF lengths, PCM format, nonzero samples, clipping, expected duration, first and last phrase and the edit. A host confirmation alone cannot pass this step. Check one controlled failure against Sentry only where policy expects it. Use an audit environment for deliberately injected faults.

An old conversation keeps its old panel, and a new conversation alone can too. To get the current one, open the connector in ChatGPT → Settings → Plugins, choose **Refresh tools** and start a new conversation.

The first cancellation in the retry recipe can land after audio starts. Keep it as evidence of cancellation during playback. For a separate pre-playback test, make the first sentence longer still. Only count a cancellation before playback when the full window contains no start for that attempt.

## Read back what arrived

`node scripts/loop/qa-run.mjs --query <id>` prints the query for everything one run sent. `scripts/analytics/voice.mjs` can score a recipe, but it reads only rows without an audit mark. So it can't score an audit run yet, and neither can `qa:voice:live`, which needs those scores. Don't run a recipe through an unmarked connector to satisfy them.

The scorer takes the full Worker SHA and half-open UTC bounds of at most one hour.

```sh
SHA=<full Worker commit>
FROM=2026-12-14T20:14:30Z
TO=2026-12-14T20:16:55Z
node scripts/analytics/voice.mjs --query "$SHA" "$FROM" "$TO"
```

Run that read-only HogQL in the ToolDrawer PostHog connector for project 817129. Keep the exact response with its pipe-delimited results or a flat JSON array of the projected objects in private temporary storage. Pipe it to the checker. The checker emits local visit ordinals and timing, never raw IDs. Use `inspect` for an unscored timeline.

```sh
node scripts/analytics/voice.mjs inspect "$SHA" "$FROM" "$TO" < dist/voice-rows.json
node scripts/analytics/voice.mjs nova "$SHA" "$FROM" "$TO" < dist/voice-rows.json
```

Use `george` or `retry` with their own windows. Append `--controls` for Nova and George. It requires a single start per run and the expected control events on the correct take. The local checker validates a scenario shape, not the speaker identity or spoken words. Inspect the UI and artifact independently. One call in the time window cannot prove the offer caused a run. Pass `--build "$APP_BUILD" --require-link` when scoring all three recipes, with the panel build that `/health` reports. This rejects a stale panel and a plausible timeline without a matching first call. If overlapping traffic makes the window ambiguous, report it as such. Do not keep narrowing the data until a failure disappears.

PostHog sometimes showed an ending before its start arrived. Use the **same bounds** at 1, 3, 5 and 10 minutes until the complete set arrives. A partial or missing result stays unknown. Verify source row count, project and window. Duplicate UUIDs, explicit pagination and more than 500 rows fail the checker. A connector that silently truncates needs an independent count query. Correlate qualifying Sentry events by exact event ID and environment. Record local UI, artifact, collector, PostHog, Sentry and call link independently as passed, failed, unknown or inapplicable. Remove raw exports after review. For wider trends use the [weekly report](telemetry.md#run-an-agent-review) and inspect its coverage before ranking failures.

In a local evidence folder put the scored nova.json, george.json and retry.json, the vendor-proof.json from the probe below, and both Nova.wav and George.wav downloads. Run `npm run qa:voice:live -- DIRECTORY RELEASE_SHA APP_BUILD --require-link`. This checks release, version, non-overlap, playback and save receipts, WAV signal and duration, and the independent vendor control. Review spoken content, the follow-up answer and the post-opt-out window separately. Never infer abandonment from an unlinked offer.

For twelve real local synthesis and export checks use `QA_PORT=9601 QA_MODEL_CACHE=1 npm run qa -- --grep @corpus` with the model cache available. Inspect the hash and signal measurements under dist. A clean waveform does not verify pronunciation.

## Check that PostHog and Sentry agree

Run `npm run qa:voice:probe -- --send-audit <live-40-character-SHA>` once. It checks the public release, sends six labelled events through the collector, saves a private manifest under dist and prints a query. Run that query in the ToolDrawer PostHog project. Read the complete matching time window in Sentry with `environment:audit tool:voice release:<SHA>`. Check both vendors again after ingestion settles. Pass an object containing `posthog: {results: connectorString}` and `sentry: [{event_id, release, environment}]` on stdin to `npm run qa:voice:probe -- --verify <manifest>`. Only a successful exit with six matches and the one expected block verifies the control. Preserve the aggregate result. Discard the temporary IDs and vendor rows. Keep the signed-in recipe separate.

To read the same six rows again without another send, use `npm run qa:voice:probe -- --query <manifest> 1` and increase the last number each time. The verifier also accepts a complete Sentry search response in the sentry field with results[].values containing id, timestamp, environment and release. Use a limit of 25, no pagination, and a window that includes every control. A single error lookup cannot check the negative controls.

For any other failure, run `node scripts/analytics/sentry-receipts.mjs` with a JSON object on stdin. Supply `expected` from an independent source count, a complete `events` array with uuid, event and properties (action, release, audit_release), and matching-window `rows` with event_id, release and environment. Use `environment` equal to production or audit. Check actual event identities against the originating test before reconciliation. A window without an expected failure proves nothing about Sentry. Output is counts only. Keep raw exports local and out of Git.

## Count runs and percentiles

In a group of 20 or 30 observations P99 is just the maximum. Even 100 leave only one above it. For field decisions display n, denominator, unknowns, cold/warm, engine, input-length band, cache reuse and date range. Flag P90 under 100, P95 under 200 and P99 under 1,000 observations as exploratory. Those floors give about ten observations beyond each threshold. Require replication across devices and days, and uncertainty intervals clustered by visit for product claims. Never average percentiles across cohorts. Retain timeouts, cancellations and missing endings in the outcome table.

Use visit + run + tool + release for matched attempts. A workflow may include several attempts. One cached take can be used many times. Deduplicate delivery UUIDs first. Repeated starts or contradictory endings for the same run go to a data-quality bucket. Allow streaming to start before generation ends. One user cancellation is neither a crash nor a completed playback. Keep unmatched starts open until a defined grace period, then show them as unresolved and recompute after late arrivals. `voiceOutcomes` and `voiceLatency` take `{ graceMs, now }`: a start with no ending is `pending` while less than `graceMs` (default 10 minutes) has passed since it, then `unresolved`. `now` is epoch milliseconds or an ISO time. Without a valid `now`, the latest accepted voice event is the reference. An invalid or negative `graceMs` uses the default. Latency rows also keep `incomplete`, the total of both. Treat session IDs as temporary observations. There is no reliable cross-device person count in this design.
