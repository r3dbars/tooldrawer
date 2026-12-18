# Read Aloud • December 14, 2026 field audit and release checklist

**Decision.** Keep the current production workaround for ChatGPT audio. Test the next build in both a retained conversation and a fresh one before wider promotion. Hold claims about adoption, retention, customer reliability and tail latency. We have evidence that the product can work and that production can report a failure. We cannot yet count how often a new user gets value.

**Scope.** ToolDrawer Voice in signed-in ChatGPT, its MCP server, the public web route and local Chrome. Production tag `live-20261214-372c42f`, SHA `372c42f39e8b321facda2530486ea4bfbb0967e9`. This document distinguishes receipts for that release from changes on dev and proposed work. No Claude acceptance or physical mobile testing in this audit.

## 1. Follow a single request all the way to its outcome

The strongest test is a controlled edit. Ask for one thing in chat, change just one detail inside the panel, play it, export it, then ask the agent about the edit. This catches stale audio, stale text, confused call IDs and optimistic success labels. A server 200 could pass all four bugs.

| Evidence from the signed-in test | What we could independently establish |
|---|---|
| An earlier conversation produced a non-silent take in 752 ms, then playback was blocked | The player field was missing. A cached panel or a suspended audio context could explain the block. PostHog recorded ready and blocked for the same run. Sentry recorded the block at 20:13:52 UTC with the same event ID after removing hyphens. The Worker had already been updated. |
| After refreshing the connector's tools and opening fresh conversations | Nova and George both played. The app used Web Audio for finished takes and streamed longer scripts. The refresh and new conversations changed together. Which one was necessary is unproven. |
| Nova, two sentences, silver bicycle changed to blue | The edited run reused one sentence. The saved file said blue. Its bytes matched the simulated panel fixture made from the edited text. PCM16 mono, 24 kHz, 5.925 seconds, no clipping. |
| George, six sentences | Speed, pause/resume and a jump worked in the panel. The original WAV was 22.225 seconds, 24 kHz mono PCM16, no clipping or apparent tail truncation. Listening at 1.5× did not speed up the export. A second save was declined. |
| George, changed twelve oranges and a paper map to nineteen lemons and a blue compass | Five sentences reused. The host acknowledged the edited context. ChatGPT answered a follow-up with the new objects and number without those details in the question. This independently establishes use of the edit for this turn. |
| Copy in the George panel | Browser refused clipboard access. PostHog recorded one copy failure. The new manual selection fallback on dev still needs a signed-in check. |
| Same conversation after a new message | On returning to the panel we saw the original draft and reporting off. Treat remount as a possible loss of work. Do not persist scripts silently. |
| Bella, cancel during generation, then Play again | First run cancelled at 1,488 ms with no start. A new run reported a cold engine, generated successfully, and the playhead reached the end. After opt-out a further replay advanced with no additional start in the checked window. |

The Nova WAV SHA-256 was `af2996fbe7582d97c39421c38065e1f64245aa30d952bc8ceec9a3c5fd045be8`. Future cross-device checks should compare the scheduled PCM to the export within each test and check the words. Different inference implementations can produce valid, different bytes.

### What arrived in the logs

| UTC window on December 14 | Offers | Run starts | Ready | Runs with playback | Raw playback starts | Other receipts |
|---|---:|---:|---:|---:|---:|---|
| 20:13:00–20:14:30 | 1 | 1 | 1 | 0 | 0 | Block matched to Sentry |
| 20:14:30–20:16:55 | 1 | 2 | 2 | 2 | 5 | Save confirmed |
| 20:16:55–20:19:10 | 1 | 2 | 2 | 2 | 6 | Save confirmed, decline, copy failed, context acknowledged |
| 20:24:00–20:25:58 | 0 | 2 | 1 | 1 | 1 | Cancel and new attempt |
| Total | 3 | 7 | 6 | 5 | 12 | Two files verified |

Cloudflare and PostHog agreed on three OpenAI Voice panel offers in the release test window. **Zero offers could be joined by ID to a live first run.** The panel received the launch before the tester opted in. The library transition clears any earlier binding. Visits and runs still join subsequent panel events. The table aligns controlled UTC windows. It is not a user-level conversion funnel. The local simulated host proves the joined path only when a new call arrives after consent and carries metadata.

Two common dashboards would be wrong here. Counting ready takes would include the blocked session. Counting each playback start as a successful job would report 12 instead of five, a 2.4× inflation. A seven-day check found the same 12 OpenAI panel playback starts across five runs. These controlled tests can account for all of that signal. The real signed-in QA actions entered production analytics without an audit marker. Exclude the QA windows in adoption analysis for this sample and disclose any coincident traffic lost. Do not delete production data.

## 2. How long did it take?

Times in milliseconds. Nearest rank uses observation number ceil(n × percentile / 100) after sorting. A P90 of 149.3 means at least 27 of these 30 page loads finished by 149.3 ms. It says nothing about the slowest three. Show failures beside every latency distribution.

| Public /voice, one desktop browser, 30 navigations | P50 | P90 | P95 | P99 | Max |
|---|---:|---:|---:|---:|---:|
| First byte from navigation start | 84.8 | 128.7 | 143.9 | 149.7 | 149.7 |
| DOMContentLoaded | 103.5 | 148.1 | 163.2 | 391.3 | 391.3 |
| Window load | 105.3 | 149.3 | 164.8 | 437.5 | 437.5 |

All 30 navigations completed. The slowest was the first. The Play button was enabled at inspection. First paint was unavailable in the background browser. Load does not measure hydration, interaction, model readiness or sound. Capture a visible foreground load and a first successful interaction separately. Compare cold to repeat loads only after deliberately controlling caches.

| Local Chrome on release code, 100 navigations | P50 | P90 | P95 | P99 | Max |
|---|---:|---:|---:|---:|---:|
| First byte | 3.8 | 5.0 | 5.7 | 8.6 | 8.6 |
| DOMContentLoaded | 34.5 | 37.9 | 42.0 | 48.7 | 87.6 |
| Window load | 37.4 | 40.8 | 43.6 | 52.2 | 91.9 |
| First contentful paint | 28.0 | 48.4 | 48.8 | 68.0 | 97.7 |
| Play visible and enabled in DOM | 34.2 | 37.6 | 41.7 | 48.5 | 86.5 |

| Local small CPU model, 20 warm scripts | P50 | P90 | P95 | P99 | Max |
|---|---:|---:|---:|---:|---:|
| Click to advancing media clock | 2346.8 | 2447.7 | 2480.2 | 2496.4 | 2496.4 |
| Generation | 2338 | 2435 | 2464 | 2486 | 2486 |
| Compute | 2335 | 2432 | 2462 | 2484 | 2484 |

The local benchmark reused a browser context with a 390 × 844 viewport and a local model cache. The first non-warm play took 3,511 ms. All 21 different gate-number sentences started, with no reused sentence or silent result. The last exported WAV was checked. Weight acquisition over the public internet was outside this benchmark. Compute dominates this warm CPU case. Test a faster model or earlier streaming against word accuracy before spending significant effort shaving milliseconds off page JS.

| Signed-in ChatGPT, real WebGPU, one observation each | Generation | First reported start | Reused |
|---|---:|---:|---:|
| Earlier blocked panel | 752 | Blocked | 0/2 |
| Nova | 842 | 918 | 0/2 |
| Nova edit | 252 | 303 | 1/2 |
| George | 4023 | 1730 | 0/6 |
| George edit | 433 | 395 | 5/6 |
| Bella retry | 5049 | 1907 | 0/6 |

On this release Nova's time is clock advance. Streaming times are scheduling delays reported later, which can miss a pause or cancellation. The edited cases support testing sentence reuse, with no causal estimate from two pairs. The CPU and GPU tests used different scripts, hosts and caches. Do not rank engines from this comparison.

**Tail policy to adopt.** P99 is the maximum for the 20 and 30 observation groups. Even 100 observations leave only one above P99. For field decisions display n, denominator, unknowns, cold/warm, engine, input-length band, cache reuse and date range. Flag P90 under 100, P95 under 200 and P99 under 1,000 observations as exploratory. Those floors give about ten observations beyond each threshold. Require replication across devices and days, and uncertainty intervals clustered by visit for product claims. Never average percentiles across cohorts. Retain timeouts, cancellations and missing endings in the outcome table.

Dev repeat under the same local recipe completed 100 loads and 21 plays. Window load P50/P90/P95/P99 was 37.4/39.9/43.0/57.8 ms. Warm click to advancing clock was 2,330.1/2,512.7/2,544.6/2,547.6 ms. First non-warm play was 3,346.1 ms. The median moved slightly down and the warm tail moved up. There is no defensible speedup claim. Alternate builds on the same machine with fixed scripts, run order, cache state and independent repeats before optimizing.

## 3. What the 50 reviews found

The 50 Opus assignments were independent questions. They included static inspection, mocked browser APIs, offline Node checks and direct inspection of two real files. They do not represent 50 devices, accounts or live sessions. The parent test drove the real client and queried production systems. Each row below maps five assignments to evidence and follow-up.

| Assignments | What held up | Remaining risk and next test |
|---|---|---|
| 01–05 · WAV, stream, attribution, consent, start | Both real files valid. Old callbacks stayed silent across opt-out and new consent in mocks. | First call before opt-in is unlinked. A resumed context can lag PCM readiness. Dev waits up to one second on finished playback. Test suspended, interrupted, muted and never-resuming contexts on physical devices. |
| 06–10 · timing, reuse, splitting, long input, voices | Cached sentences survived reordering. Decimals stayed intact. Eight advertised standard voices matched direct MCP. | Late chunks could overlap. Dev moves the queue clock forward. Sub-80 ms fragments may ignore tempo. Initials and titles split awkwardly. Duplicate sentences within a new script can repeat compute. Large payloads passed offline. Establish a supported input envelope with a recoverable error and Unicode fixtures. |
| 11–15 · validation, stale UI, samples, copy, legacy | The server serves current HTML for old full-edition URIs. Sample metadata includes 48 combinations. Real copy denial was observable. | Serving current HTML cannot invalidate a host's cached copy. Test old conversations separately. Empty text and null voice handling differ. Legacy globals can prefill without call metadata. The browser suite played all 48. Add independent checks of spoken words and duration per clip. |
| 16–20 · stale input, context, cancel, large save, failures | Chunked encoding matched reference bytes near 3 MiB boundaries. Mock declines, late replies and timeouts had distinct outcomes. A real context change was read. | Race a user's draft against a delayed host result. Add a real-browser timeout, late completion, duplicate Save and memory-pressure suite. Never retry an ambiguous save automatically. Verify which host capability actually exists. |
| 21–25 · samples, restoration, edit, batches, vendor faults | A→B→A restored the correct original run. Mixed invalid batches kept valid events. Simulated vendor failures left the tool usable. | Editing before regeneration could keep the old run on Copy and Send. Dev clears it and the feedback row. Exercise edit → copy → undo → vote. Count rejected items and downstream losses independently. |
| 26–30 · origins, canaries, sessions, direct launch, discovery | Exact allowed origin worked. Canary strings stayed out of mocked sinks. Direct and generic opens both prefilled. | Continuation depends on a client echoing the session. Keep stateless calls separate. “Text to speech” can rank Voice first while intent says unknown. “Turn my notes into audio” ranked a different tool first. Add a Voice-specific intent and ranking fixture across all entry paths. |
| 31–35 · routing, GPU retry, direct engine, downloads, quota | Simulated GPU loss retried on CPU. Corrupt blocks and storage errors were exercised. | Loading stalls can bypass fallback. A cancelled direct call may occupy the main thread until it finishes. Measure cancel-to-next-start and classify download versus initialization stalls before changing the retry policy. |
| 36–40 · timing, silence, underrun, PCM, audition | Invalid timings and non-finite PCM rejected. No stale-buffer write found on inspection. | After full queue drain, playback can wait for the entire take. The late-block fix covers overlap, not every underrun. Track stall count and total wait. Test preview interruption and long-script peak memory while saving. |
| 41–45 · IME, layout, accessible failure, teardown, timing | Keyboard, touch and retry paths have browser coverage. The teardown concern required rechecking. Deactivate already calls cancelSynthesis → stopStream. Dev additionally stops on disposal. | Validate keyboard and screen reader focus inside a real host. Exercise inset controls, background/resume, interruptions and a panel destroyed mid-play. Split latency by host. |
| 46–50 · scoring, duplicates, dashboards, early pause, transport | The live test reproduced the false success and duplicate-start problems. Dev tests check audio clock evidence before generation completes and a single start per take in the Nova flow. | Report blocked, recovered, missing and cancelled separately. Do not chart timed starts as all attempts. Confirm the new control labels in live PostHog and update hosted dashboards after release. |

## 4. Define value before counting it

**Primary outcome to build toward.** Of distinct observed attempts where someone explicitly pressed Play on their own script, how many produced advancing audio and then either reached the end without seeking or received a host WAV acknowledgement? Text copy, context acknowledgement and browser download initiation stay separate. Keep export-only requests, samples, developer tests and automatic previews separate. Report the underlying outcomes next to the combined number. A high export rate is not required for a successful listening session.

| Stage | Count once at this boundary | Question to act on |
|---|---|---|
| Discovery | Continued MCP sessions with a search and an observable next tool. Also report all stateless searches and misses separately. | Can an agent find Voice? Break out unknown intent, top-ranked pick, other pick and no observable follow-up. |
| Invocation | Unique server call with a validated outcome, including rejected arguments | Can it invoke the tool correctly? Split direct read_aloud, open_tool, wrong keys and corrected next attempts. |
| Panel | Host result accepted by that tool after opt-in, joined by call ID when available | Did we see it open? Expose linked, unlinked and unknown separately. No ratio using all offers as consenting opportunities. |
| Intent | One explicit Play, save-only, demo, replay or audition. Record before load or validation. | What was the user trying to do? Today's run start misses some preflight failures and cache-only interactions. |
| Production | First attempt ready, empty, failed, blocked, cancelled, timed out or unresolved. Separate automatic fallback, retry and restored takes. | Did we generate a structurally usable output? What did recovery cost? |
| Playback | Distinct attempts with clock advance. Also show blocks before and after a start and eventual recovery. | Was playback usable? Capture startup latency and stalls. A clock cannot establish sound pressure or a listener's attention. |
| Consumption | Proposed local summary of actual advancing time excluding pauses and seek jumps. Trial threshold is min(10 seconds, 80% of the take). Keep a separate percent-completed band. | Did it play long enough to be useful? Validate this proxy against feedback. A jump to the end alone must never pass. |
| Delivery | Requested, approved, declined, initiated, host confirmed, timed out, failed, unconfirmed. Copy and context each have their own acknowledgments. | Did a result leave the tool by choice? Verify actual bytes or a novel answer in controlled tests. |
| Value | Report qualified listening, confirmed export and context acknowledgment separately, their overlap, helpful votes and vote coverage. | Do people return and accomplish work? Regeneration can be refinement or frustration. Ask an optional fixed-choice reason. |

Use visit + run + tool + release for matched attempts. A workflow may include several attempts. One cached take can be used many times. Deduplicate delivery UUIDs first. Repeated starts or contradictory endings for the same run go to a data-quality bucket. Allow streaming to start before generation ends. One user cancellation is neither a crash nor a completed playback. Keep unmatched starts open until a defined grace period, then show them as unresolved and recompute after late arrivals. `voiceOutcomes` and `voiceLatency` take `{ graceMs, now }`: a start with no ending is `pending` while less than `graceMs` (default 10 minutes) has passed since it, then `unresolved`. `now` is epoch milliseconds or an ISO time. Without a valid `now`, the latest accepted voice event is the reference. An invalid or negative `graceMs` uses the default. Latency rows also keep `incomplete`, the total of both. Treat session IDs as temporary observations. There is no reliable cross-device person count in this design.

**Minimum additional signals, in order**

1. **Which client code executed.** Stamp a build-time panel version, Worker version, event schema and routing policy separately. Send the panel version after consent with host and bridge family. Preserve unknown for old panels. Alert when blocked playback concentrates on an older panel. Never infer the loaded bundle from receipt time.
2. **What action started the work.** Add a short-lived interaction ID for explicit Play or Save with a reason, attempt index, intended tool, script/sample and length band. Cache hits and save-only flows should have an outcome even when no model runs. A post-consent action can carry its own ID. Do not reconstruct a pre-consent journey from time or device fingerprints.
3. **Where the wait went.** Navigation → app listeners ready → host input applied → Play → worker or frame boot → bytes available → runtime ready → first PCM → clock advanced → finished → save confirmed. Measure durations with a monotonic clock. Split waiting for human confirmation from encoding and transfer. Concurrent network waits can sum above wall time. Do not infer compile time by subtraction.
4. **Why performance varies.** Record actual execution context and configured backend separately from requested route, model revision, CPU thread band, cross-origin isolation, fallback cause, warm engine, weight cache, transfer size, reused fraction, input and output duration bands. Sample foreground long-task time and visibility changes. Missing memory data means unknown. Never label WebGPU availability as utilization. Use controlled local profiling for GPU busy time, memory peaks, thermal effects and power.
5. **Did the output hold up?** Keep local checks for silence, clipping, duration, truncation, underrun count and stall duration. Add a fixed golden corpus with names, initials, numbers, URLs, Unicode, edits, punctuation and long paragraphs. Check held-out words, perceived pauses, naturalness and timing with human review. A valid WAV can still say the wrong thing.
6. **Did the signal itself arrive?** Count submitted, schema-rejected by category, accepted, rate-limited, forwarded, failed, retried and query-visible. Send one bounded session or run summary where possible. No keystrokes, playback ticks, full URLs, clipboard values, scripts, transcript or audio in the monitoring systems.

## 5. Who owns each signal?

| Owner | Production responsibility | Evidence to retain in a release check |
|---|---|---|
| Cloudflare edge and Worker | Count discovery requests, MCP methods, edition, normalized client, validation and processing time. Add independent aggregate counts of collector and vendor failures. | Exact deployed SHA, resource URI, scoped counts, HTTP result and accepted-item count. A 202 can cover part of a batch. |
| PostHog project 817129 | Reconstruct consented steps, distinct attempts, outcomes, controls, feedback and timing. Keep raw credentials and analysis queries out of the panel. | Narrow query, scope, row count, join coverage and locally sanitized receipt. Report missing measurements. Do not use a broad dashboard screenshot as proof. |
| Sentry project tooldrawer | Group actionable failures. Match a qualifying event using PostHog UUID with hyphens removed. Current events have coarse categories. Normal controls, declines and most successful actions should not appear. | Project, environment, release, stage, reason, event match and recovery. Add stable fault codes and a bounded causal sequence. Source maps help only if safe stack frames are introduced. Test redaction before adding them. |
| Local QA | Verify PCM bytes, output wording, listening quality, UI state, browser permissions, remounts, CPU/GPU routing, interruptions and timing distributions. | Synthetic fixture, exact contract, browser/device, cache, model revision, start time, artifact digest and measured result. Keep test media, traces and temporary rows out of Git. |
| Actual ChatGPT | Check registration, actual iframe security policy, consent, tools refresh, host save prompts and context consumption. | One tester controls the signed-in session. Record the UTC window, app version where visible, exact action order, expected evidence and independent output check. |

### Separate product health from reporting health

- **UI works, no event.** Check opt-in, panel remount, origin, CORS, CSP, validation, client queue and rate limiting, in that order. Check accepted count and vendor warnings. Record telemetry loss separately from product failure.
- **PostHog ready, no sound.** Split save-only from play intent. Check clock start, player path, old resource, audio context, background suspension and stall. A blocked event with no matching Sentry item is a second incident in reporting.
- **Panel offer, no panel run.** Check call evidence and consent first. Pairs inferred from timestamps are unsuitable for per-agent attribution. Count call-level metrics even when user behavior is unavailable.
- **Audio starts, user regenerates.** Compare clipping, silence, stall, voice changes, edits and export outcomes. Ask a low-frequency optional reason such as pronunciation, wrong voice, too slow, cut off or other. Do not infer sentiment from editing alone.
- **Everything goes quiet.** Run an explicitly labelled synthetic canary through each sink. Check spending limits, ingestion lag and project selection before interpreting a traffic drop. Distinguish an empty interval from a failed query.

### Protect the budget and the user experience

Keep server counts, voluntary panel reports and local synthetic evidence separate. Basic diagnostics are on by default in the browser and in panels with a reporting ticket. Detailed reports need a separate opt-in in each. Disable reporting during a run, then re-enable and prove late callbacks cannot rejoin. Test canary script text, names, URLs, arbitrary keys and error strings against all sink payloads, console and traces. Keep the existing bounded events. Avoid full-session replay, blanket autocapture and collecting actual scripts or voice recordings. For a difficult failure, offer a user-reviewed diagnostics export with structured device and timing data.

Before increasing volume, recheck actual organization quotas and the requested $0 limits for each billed product. Billing was not revalidated by this test. Forecast monthly events as daily calls × events per call plus daily opted-in attempts × events per attempt plus other projects, multiplied by days in the month. Keep sampled success detail sticky for an entire run and record sampling probability. Retain eligible failures within a hard cap. Keep independent denominators so sampling or budget exhaustion cannot improve the displayed success rate. Control events in the candidate can increase volume. Measure that before wider rollout.

## 6. Repeat the loop on any candidate

### Before a release

Use the [browser QA setup](browser-qa.md) with Chrome. The optional model cache removes internet transfer from the weight path. Run from the repository root on dev. Keep the machine idle for the benchmark.

```sh
npm run check
npm run qa:voice -- --quick
npm run qa:voice
npm run qa:voice -- --bench
npm run qa:voice:gate -- dist/qa/voice-{quick,sweep,bench}.json
```

The quick command checks blocked → recovered, both consent orders and draft edits through the real local Worker to a simulated host and in-memory vendor sink, early stream pause and feedback. The sweep covers the Voice browser cases, including storage failure, denied playback, worker fallback, all twelve preview voices, 48 sample combinations, IME, sentence reuse, A→B→A, rapid switches, mobile layouts, cancellation and WAV contents. The benchmark is deliberately separate. Chrome runs muted. PCM and clock checks are objective evidence of signal and scheduling. Listen to a controlled output separately.

Each command writes a local receipt under `dist/qa/voice-{quick,sweep,bench}.json` on success. Set a different numeric `QA_PORT` per run to preserve each Playwright trace directory, for example `QA_PORT=9578 npm run qa:voice -- --bench` writes to `dist/qa-9578/`. Then pass the gate the same folder, `dist/qa-9578/voice-{quick,sweep,bench}.json`. Without `QA_PORT` every run uses port 8937 and never reuses a running server, so `qa:voice` fails to start while any other browser QA run holds that port. Pick a free port instead of stopping someone else's run. `qa:voice` turns on `QA_MODEL_CACHE` by itself when `dist/qa-models` exists ([voice-qa.mjs](../scripts/voice-qa.mjs)). A missing required test, skip or flaky result fails verification. Check the commit, clean-tree flag, start time and exact recipe. Receipts mark signed-in and vendor checks unchecked. The benchmark also writes `voice-latency.json`. The commands do not deploy or access a signed-in account.

### In the actual client after an approved publish

1. Record UTC time, deployed SHA, current UI resource URI and prior version. Keep one old conversation open. Test the retained panel first and a newly opened panel second. Then refresh the connector's tools and open a fresh conversation. Change only one thing at a time. Use synthetic scripts. Never send real customer material.
2. Observe basic diagnostics on and detailed reporting off on first open. Enable detailed reporting in ToolDrawer home → Device & privacy for this panel. Return to Read Aloud. Save the window boundaries for each recipe separately. A remounted panel needs a new opt-in. Before editing or changing voice, start the prefilled draft. Require the random ID on the initial server offer to match the panel’s first start and finish. An opted-in host result or a post-consent `linked` event must identify the same request. Keep the edit or retry separate. A remount or missing metadata leaves the link unverified.
3. **Nova.** Invoke read_aloud with af_nova and “The red kite sailed over the dunes. It landed beside a silver bicycle.” Play, pause, resume, let it end, replay, change speed, return to 1×. Change only silver to blue, Play, jump to sentence two and confirm a WAV export. Listen for blue. Require two distinct ready takes, a timed start on each and one reused sentence on the edit.
4. **George.** Use bm_george with “At seven in the morning, the harbor was quiet. A little green boat slipped past the lighthouse. On board, Emma counted twelve oranges and a paper map. At the first bend, the wind picked up. The captain checked the time and called for tea. By noon, everyone was safely back on shore.” Play, pause, resume, choose 1.25× and 1.5×, jump to sentence five, save once and decline a second save. Try Copy. Change the third sentence to “On board, Emma counted nineteen lemons and a blue compass.” Play, send to chat, then ask what Emma counted without supplying the answer. Verify both objects and quantity. This recipe tests the observed denied-clipboard and streaming path. A client that now allows Copy or uses a different player needs a separately labelled expected path.
5. **Retry.** In a fresh ChatGPT panel ask for af_bella with the six-sentence script from George. Before sending, replace “the harbor was quiet” with “the harbor was quiet and a group of twelve young sailors walked slowly across the old wooden bridge to watch the first fishing boats return from the bay before breakfast” to leave time for cancellation. Opt in, press Play, cancel before playback, then press Play again. Only the cancelled attempt should carry the request ID. Require one cancellation without a start and one non-silent six-part result. Disable reporting, replay and pause. Confirm no new panel events for that interaction after the ingestion grace period.
6. Check actual saved files for RIFF lengths, PCM format, nonzero samples, clipping, expected duration, first and last phrase and the edit. A host confirmation alone cannot pass this step. Check one controlled failure against Sentry only where policy expects it. Use an audit environment for deliberately injected faults.

### Read back exactly what arrived

Use the full Worker SHA and half-open UTC bounds of at most one hour. These example times refer to the old Nova recipe. Substitute the new window for a retest.

```sh
SHA=372c42f39e8b321facda2530486ea4bfbb0967e9
FROM=2026-12-14T20:14:30Z
TO=2026-12-14T20:16:55Z
node scripts/analytics/voice.mjs --query "$SHA" "$FROM" "$TO"
```

Run that read-only HogQL in the ToolDrawer PostHog connector for project 817129. Keep the exact response with its pipe-delimited results or a flat JSON array of the projected objects in private temporary storage. Pipe it to the checker. The checker emits local visit ordinals and timing, never raw IDs. Use `inspect` for an unscored timeline.

```sh
node scripts/analytics/voice.mjs inspect "$SHA" "$FROM" "$TO" < dist/voice-rows.json
node scripts/analytics/voice.mjs nova "$SHA" "$FROM" "$TO" < dist/voice-rows.json
```

Use `george` or `retry` with their own windows. On the new build append `--controls` for Nova and George. It requires a single start per run and the expected control events on the correct take. Without this flag the historical recipes tolerate the old repeated-start behavior. The local checker validates a scenario shape, not the speaker identity or spoken words. Inspect the UI and artifact independently. One call in the time window cannot prove the offer caused a run. For a new release, pass `--build "$APP_BUILD" --require-link` when scoring all three recipes. This rejects a plausible timeline without a matching first call. Historical receipts can still be inspected without the link requirement. If overlapping traffic makes the window ambiguous, report it as such. Do not keep narrowing the data until a failure disappears.

PostHog sometimes showed an ending before its start arrived. Use the **same bounds** at 1, 3, 5 and 10 minutes until the complete set arrives. A partial or missing result stays unknown. Verify source row count, project and window. Duplicate UUIDs, explicit pagination and more than 500 rows fail the checker. A connector that silently truncates needs an independent count query. Correlate qualifying Sentry events by exact event ID and environment. Record local UI, artifact, collector, PostHog, Sentry and call link independently as passed, failed, unknown or inapplicable. Remove raw exports after review. For wider trends use the [weekly report](telemetry.md#run-an-agent-review) and inspect its coverage before ranking failures.

## 7. Make 50 agents useful

Give every test a single owner, a unique failure hypothesis, a fixture, an expected event sequence, a negative assertion, a pass condition and an evidence class. Share only synthetic fixtures and sanitized receipts. Use one coordinator for the real signed-in browser, one query owner per vendor, isolated development branches for edits and one idle device per benchmark. Fifty people contending for the same browser or GPU undermine the measurements.

| Parallel assignments | Deliverable |
|---|---|
| 1–8 · agent discovery, contracts, user input | Valid, malformed, repeated, delayed and cross-edition cases with expected response, offer, client and rejection category |
| 9–16 · audio correctness | Golden scripts, PCM validation, speech content, cadence, seams, speed, cancellation, reuse |
| 17–24 · interaction and access | Touch, keyboard, IME, rotation, small frames, interrupted actions, stale UI and recovery |
| 25–32 · performance and host behavior | Separate device, CPU, GPU, low-memory, background, network, cache and cold-load recipes. Execute timed work serially per device. |
| 33–40 · delivery and reporting | Opt-out, allowed origins, invalid batches, rate limits, delayed events, raw-content canaries, duplicate suppression and billing forecast |
| 41–46 · actual outcome verification | Coordinate one live driver. Independently validate the resulting audio, context, Cloudflare, PostHog and Sentry evidence. |
| 47–50 · adversarial review | Challenge denominators, stale artifacts, sample mix, absent evidence and proposed release decision. Collapse duplicate findings under one regression test. |

**Agent handoff template**

```text
Candidate + panel version / scenario / device / cache / synthetic or field
User action order / expected result / expected events / forbidden events
Observed UI / saved artifact check / collector / PostHog / Sentry / link
Observation counts / unknown counts / P50 P90 P95 P99 and sample sizes
Failure mechanism / confidence / smallest reproduction / regression test
Owner / next action / re-test on same conditions / rollback signal
```

Score a swarm by reproducible unique defects, share of high-risk paths with independent evidence, elapsed time to diagnosis, time to verify a fix and escaped regressions. Track engineer minutes and event spend per verified outcome. Measure those baselines on the next three releases before claiming a multiplier.

## 8. Decisions and order of work

| Priority | Decision | Done when |
|---|---|---|
| P0 before promoting the next candidate | Require quick browser QA and exact candidate receipts alongside the existing check. Keep a hold for content leakage, wrong script, silent or corrupt audio, duplicate export, or failure to recover on the supported primary path. | Both a retained and fresh real panel play the intended text or show a recoverable refresh path. New control events arrive, two files validate and a novel edit reaches the agent. |
| P0 before relying on adoption data | Separate QA from customer traffic, including real-host tests. Add a short-lived first-party test designation with explicit operator activation and no customer content. Version the UI independently. | A known QA run is present in the QA view and absent from the product view. Unknown and stale UI versions are visible. Ordinary users cannot enable privileged access through a probe label. |
| P0 for on-call visibility | Separate telemetry health from app health. Expose observed versus unresolved runs, fallback and recovery, accepted versus delivered and ingestion delay. | A dropped batch, absent vendor event and blocked output each lead to a different actionable diagnosis. |
| P1 next | Capture action intent, sustained playback, visible readiness and stall summaries. Measure time from Play through cancellation to a usable retry. | Save-only and seek-to-end cannot count as listening. Failed and unresolved attempts stay visible. Report costs stay inside independently verified caps. |
| P1 next | Reproduce lost drafts and stalled playback. Test a bounded resume strategy and investigate cancellation that discards a warm engine. | User edits survive supported host transitions or receive a clear warning. Stalled audio recovers without overlap or repeated words. |
| P2 after baseline | Run matched device and script experiments for CPU startup and sentence reuse. Use intent-to-treat analysis with quality guardrails. | Repeatable improvement across days and representative devices, with no worse quality, stall, failure or fallback rates. |

**Operating rhythm to adopt.** Run the quick suite per change, the full sweep and idle benchmark per candidate, and the real host + vendor check after each approved release. Review emerging failures daily and compare comparable completed weeks. Keep a separate data-quality alert if a known probe is missing after ten minutes. For an initial performance warning use a repeatable P95 increase above both 15% and 150 ms on matched scripts, then rerun in alternating order. For user-impact triage use affected attempts, share of failed first tries, extra wait and verified severity. Escalate a reproducible wrong-output or content leak immediately regardless of frequency. Thresholds here are proposed starting points. No scheduler, billing change, vendor alert, automatic rollback or new release was enabled by writing this runbook.

The highest leverage change is to require the same failing scenario to pass again at the same evidence level. A unit fix closes a unit failure. A ChatGPT failure closes only after a real ChatGPT retest and the expected receipts.

## 9. Second verification pass and implementation

**Signed-in retest on the published build.** The December 14 window 20:48:10–20:51:30 UTC added one ChatGPT offer and two warm GPU script generations. PostHog showed generation in 565 and 304 ms, then playback in 615 and 357 ms from the start of the respective attempts. The edit reused one of two sentences. Six raw playback starts describe two played takes. The confirmed 284,444-byte Nova WAV matched the first saved file byte for byte. The 49,495 ms save interval includes the host confirmation dialog and automation delay. It does not measure encoding time. One direct MCP invocation was also visible with client family unknown. It is excluded from ChatGPT counts.

Combining the five controlled ChatGPT windows gives four offers, nine generations attempted, eight ready, seven with playback, one block, one cancellation and 18 raw starts. The identifiers still join zero initial offers to panel runs. This is a measurement boundary when consent comes after launch. Never backfill prior activity. Treat it as unknown coverage. The first query during the repeat returned only six records. A subsequent read of the same window yielded 13, including both completions and the save confirmation.

**Independent collector control.** At 20:51:59 UTC the public collector accepted six labelled synthetic events. All six event IDs, names, actions and audit releases matched in PostHog. Only the playback block matched in Sentry under audit. A separate production reconciliation matched the earlier genuine playback block. These are two independent positive checks. Keep the other five audit records as negative controls for Sentry routing. The collector test started with a synthetic request and never exercised a ChatGPT iframe.

**PostHog.** The [Voice dashboard](https://us.posthog.com/project/817129/dashboard/2506327) holds ten trends and one recovery query. The queries returned no eligible data after removing the controlled windows, so use it to check future coverage. These windows can exclude coincident real activity. The weekly export applies the same exclusions to Voice. The compact release checker still uses inclusive QA data for explicit windows. The content fingerprint in the new UI identifies built sources independently from the deployed Worker release. It does not prove the version of every cached model or nested engine.

**Reproducible candidate checks.** Run `npm run qa:voice:loop` from a clean development commit. This runs the project check, quick suite, full sweep, serial measurements and receipt gate. The gate checks all three receipts against the current clean commit, requires fresh results within 24 hours and reports signed-in and delivery evidence separately. A missing, stale, skipped or flaky check blocks the local verdict. This is a local command. It does not publish. Chrome checks the first Edit interaction that actually focused the editor. Real opt-in web sessions provide navigation response and tool mount timing where available. Mounting does not prove that a person could interact at that instant.

**How to verify a vendor delivery.** Run `node scripts/analytics/sentry-receipts.mjs` with a JSON object on stdin. Supply `expected` from an independent source count, a complete `events` array with uuid, event and properties (action, release, audit_release), and matching-window `rows` with event_id, release and environment. Use `environment` equal to production or audit. Check actual event identities against the originating test before reconciliation. A window without an expected failure proves nothing about Sentry. Output is counts only. Keep raw exports local and out of Git.

**What the second 50 assignments changed.** The app now distinguishes advancing clocks, transport changes, save-only runs, full stream drains, local reuse and same-visit feedback. Drained audio can restart before synthesis finishes. A consent version prevents a suspended tab from inheriting an earlier visit. An explicit 429 or 503 can retry once in the same visit. Other transport errors remain ambiguous. A later event can carry the number of unconfirmed deliveries. This is a lower bound because a closed page cannot report its own final loss. The report now separates observed starts from unobserved endings, ambiguous startup times, missing build data, silent output, text handoffs and confirmed audio exports. Compare failures using all eligible attempts before looking at warm or reuse breakdowns. Generation, speed, waveform and clipping tests cannot verify every word or pronunciation. The synthetic speech corpus is a repeatable listening checklist.

**Repeat the controlled probe.** Run `node scripts/voice-probe.mjs --send-audit <live-40-character-SHA>` once. It checks the public release, sends six labelled events through the collector, saves a private manifest under dist and prints a query. Run that query in the ToolDrawer PostHog project. Read the complete matching time window in Sentry with `environment:audit tool:voice release:<SHA>`. Check both vendors again after ingestion settles. Pass an object containing `posthog: {results: connectorString}` and `sentry: [{event_id, release, environment}]` on stdin to `node scripts/voice-probe.mjs --verify <manifest>`. Only a successful exit with six matches and the one expected block verifies the control. Preserve the aggregate result. Discard the temporary IDs and vendor rows. Keep the signed-in recipe separate.

## 10. Check what actually reached ChatGPT

On December 14, 2026, the Worker ran `7a337c0` and the expected panel build was `38b01c9bd0dc`. A new conversation before refreshing tools still sent six starts for two takes and no build. In ChatGPT → Settings → Plugins → ToolDrawer Web, Refresh tools followed by a new conversation restored the expected version. Keep the old conversation as a control. A new conversation by itself does not guarantee the current panel.

* Re-run section 6 with `--build 38b01c9bd0dc` on the scoring command, substituting the current fingerprint from health on future releases. Keep `--controls` for Nova and George. The query keeps all versions so a stale run remains visible. For the weekly agent report also pass `--build <fingerprint>` to separate matching ChatGPT runs from unknown and stale ones. Other aggregate totals still include all versions.
* Preserve each whole UTC window, including misses. We saw late events for several minutes. Re-read the same window before deciding that a start, cancellation or export is missing. Use `node scripts/voice-probe.mjs --query MANIFEST 1` to refresh the six-ID audit without another POST. Increment the last number on subsequent reads. The verifier also accepts a complete Sentry search response in the sentry field with results[].values containing id, timestamp, environment and release. Use a limit of 25, no pagination, and a window that includes every control. A single error lookup cannot check the negative controls.
* The refreshed Nova panel reported two starts plus pause, resume, replay, speed, seek and end events. The edit reused one of two sentences. George streamed, reused five of six sentences after editing, and reported the first save, second decline, denied copy and successful context update. ChatGPT correctly answered the follow-up with nineteen lemons and a blue compass.
* The first two Bella cancellations landed after audio started. Keep them as evidence of cancellation during playback. For a separate pre-playback test, extend sentence one of the six-sentence draft so the first chunk takes longer to produce. One restore from the previous script now counts separately from new synthesis. Only count a cancellation before playback when the full window contains no start for that attempt.
* In a local evidence folder put the scored nova.json, george.json, retry.json, vendor-proof.json and both Nova.wav and George.wav downloads. Run `node scripts/voice-live.mjs DIRECTORY RELEASE_SHA APP_BUILD --require-link`. This checks release, version, non-overlap, playback and save receipts, WAV signal and duration, and the independent vendor control. Review spoken content, the follow-up answer and the post-opt-out window separately. A timeline match does not establish a call ID join. Never infer abandonment from an unlinked offer.
* For twelve real local synthesis and export checks use `QA_PORT=9601 QA_MODEL_CACHE=1 npm run qa -- --grep @corpus` with the model cache available. Inspect the hash and signal measurements under dist. Only synthetic scripts belong in this test. A clean waveform does not verify pronunciation.
* The George test window runs from 21:42:16 UTC up to 21:43:47 UTC. The edited recording's final playback event arrived at 21:43:41 UTC, after the initial cutoff. We matched its run ID to the chat handoff. All 11 dashboard queries now exclude that event. These time filters can hide unrelated usage in the same seconds, so prefer a dedicated test label for future runs.
