# Offline model benchmark audit

**Keep the defaults.** The [scorecard](model-benchmarks.md) measures promising candidates on a small synthetic sample. The checks below show why a model can score well while a user still gets a bad result.

All 50 assigned reviews completed on December 11, 2026. They examined the same benchmark from different angles. The review ran no new inference, browser or device sessions. The integration checkout changed during review. At verification its HEAD was `6369050` with local edits. The benchmark scripts and tests matched `7c85769`. All seven targeted offline tests passed. Replaying the previous synthetic report reproduced all ten published rows. The QA cache contained 20 of 31 verified manifest entries. Neither English OCR payload was available there.

## Reproduce offline

From the repository root with Node 24, run these commands. They require no downloads or browser. The [audit script](../scripts/bench/audit.mjs) prints observations so future fixes can change the results.

```sh
node --test tests/model-bench.test.mjs
node scripts/bench/audit.mjs
```

Both commands exit 0. The audit prints a stack trace for the malformed report. That trace is the expected rejection, not a failure. The other rows below still reproduce as written.

If you retained the **original** full report, pass its path as the first argument to verify the historical table. Optionally pass a local model cache directory as the second argument to verify present files against the delivery manifest. A fresh run will have different timings. Reports, malformed test inputs and model files stay out of Git.

## What the checks exposed

| Check | Observed outcome | What to measure next |
| --- | --- | --- |
| Email redaction | The baseline read the small invoice address as `rileydexample.con`. The mask matcher skipped that reconstructed line and flagged Fast’s `riley@example.com`. | Test actual OCR blocks and box coverage. Reconstructed lines cannot establish what appeared in the browser. |
| Receipts | Moving `$11.75` below `Total` kept character error rate at 0% while the parsed amount went blank. | Compare exact parsed amounts and dates. |
| Tables | Shrinking a gap from 13 to 12 px merged `Pens` and `12` in a synthetic row. | Score cell positions and missing columns using OCR boxes. |
| Report integrity | A one-row report with a null final word error rate (WER) printed 0.0% for that case. Fixed since: on December 17, 2026 the audit script printed `Malformed report exited 1` with the scorecard's `Invalid rate` error. | Still open: reject incomplete adapter sets and missing named cases. Checkpoint atomically and validate every timed repeat outside the timer. |
| Speech scoring | “three” vs “3” scored 0% WER and “four” vs “4” scored 100%. Omitting 李 from “李 can’t go” scored 0%. | Use consistent Unicode and numeric normalization. Report raw and normalized scores separately. |
| Audio | A synthetic float signal at 0.00002 passed the peak check but converted to entirely silent PCM16. | Verify exported samples and measure generated duration per repeat. |
| Cutout | With 29 perfect masks and one blank prediction, mean IoU was 0.967 and mean alpha error was 0.0167. Both passed the proposed group thresholds. | Reject blank predictions on nonempty references and measure edge errors. Separate objects and portraits. |

## Follow-up experiments

1. **OCR transfer.** Only best-int used gzip. Fetch both pinned English artifacts from the same origin with identical gzip settings, timestamps and headers. Verify compressed and decoded digests. Separate language bytes from runtime traffic. Alternate order using fresh workers and repeat scans. The matched transfer difference remains unknown.
2. **Voice endings.** Moonshine omitted “noon” and returned “play” for “plates” on Kitten. The adapter trims 5,000 leading and 10,000 trailing samples at 24 kHz. Compare the same raw audio with 0, 5,000 and 10,000 trailing samples removed and a matched silence-padding control. Grade with both Moonshine and Whisper and blind-listen to disagreements. Truncation remains a hypothesis.
3. **Transcribe.** One edit on the single 12-word utterance changes WER by 8.33 percentage points. Use independent speakers and paired noise seeds, silence, right-channel-only speech and annotated words spanning Whisper’s 24-second and Moonshine’s 25-second boundaries. Count insertions during silence. Estimate uncertainty by utterance.
4. **Cleanup.** Preserve raw gain, aligned gain and lag together. Test a terminal impulse for the previously observed 480-sample residual delay, then compare WER after sending original and cleaned WAVs through Transcribe.
5. **Repeatability.** Pin input and reference hashes along with model and runtime identities. Repeat trials in both orders. Treat sampled renderer memory as a lower bound. Physical phones, battery use and listener preference still require separate evidence.

## Review coverage by assignment number

- 01–10. OCR packaging, artifact provenance, worker parity, raster identity, redaction recall, receipt parsing, table geometry, preprocessing, page economics and adaptive state.
- 11–20. Voice trimming, token coverage, tensor shape, grader bias, resampling, pace, PCM16 signal, audiobook seams, playback latency and blind listening.
- 21–30. Transcription chunks, word timing, numeric normalization, silence, noise independence, decoding, statistical power, edit recurrence, Unicode and inference parity.
- 31–40. Cleanup tail, alignment, handoff, cutout domain, edges, transfer accounting, memory sampling, offline replay, incomplete reports and trial order.
- 41–50. Source identity, phone support, resource limits, repeat validation, CLI opt-in, score schema, runtime drift, candidate integrity, synthetic data and quality gates.
