# FLUX warm reuse experiment

Someone trying another description can check the new image and save its PNG while the same visible tab reuses verified weights. Only the idle session policy is prototyped here. No production imports or UI changes.

Run `node --test prototypes/flux-warm-next/warm.test.mjs` from the repository root. The tests use the checked-in manifest and engine geometry validator with synthetic handles, devices and time. Five independent metadata reads start in one round instead of five sequential waits. This proves concurrency only. Measure actual OPFS latency and the cost of serializing pins in a browser before adopting it.

## Integration contract

- Keep the existing exclusive, nonqueued generation lock. Within it, call `await slot.claim(request, manifest, signal)` with trusted local pins and an immutable request. Pass the engine's `imageGrid`. A session transfers to the job. A null result uses normal preparation with unchanged consent. An abort or other exception ends the attempt. Check cancellation again before starting work and retain active worker teardown on explicit Cancel.
- After a successful PNG, call `slot.park(session, request, manifest, entries, files)` with the complete inventory from verified preparation. For a repeat, carry forward only handles and verified size/timestamp metadata in the session so it can park again. Supply a destructor for that specific device and its weight buffers. Keep prompts, references, output and pipeline closures out of the session.
- Supply current visibility from the panel, forwarding hidden events to `slot.invalidate()` even if the tab becomes visible again. Also invalidate on shape change, disposal, memory pressure or idle device loss. Keep the existing panel check at PNG completion. The slot never owns an active transfer or render. Preserve current staged fallback and worker error handling.
- The 60-second deadline includes the metadata check. Expiry or invalidation releases the idle device even if a read stalls. Outstanding read-only promises may settle later. No file is written, removed or downloaded here.
- Matching sizes and timestamps cannot detect a same-size rewrite with an unchanged timestamp. This check only reuses already verified device buffers. It never certifies disk contents for a cold load. Retain normal verification and revision-bound repair consent.
