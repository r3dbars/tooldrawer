# Image Generator runner experiment

A desktop user describes an image, optionally supplies a reference, inspects the preview and saves the same PNG. This offline Node 24 experiment exercises the job boundary with a solid orange test picture. It performs no inference, network requests, billing, logging or persistent writes.

Run `node --test prototypes/flux-pro-runner/runner.test.mjs` from the repository root.

## Panel contract

- Use `imageWorker({ local: () => existingWorker })` for ordinary generation and all model operations. It returns the existing worker unchanged. Local failure ends there. The prototype has no account dependency.
- Only a separate explicit choice selects `route: "pro-simulation"`. Use a fresh worker per attempt. Install `onmessage` before calling `postMessage` with the panel's generate payload. Local flags, remembered choices and payload consent cannot authorize dispatch.
- The trusted caller displays the supplied notice beside the locked draft, reference and dimensions. Its `requestConsent({ notice, width, height, signal, decide })` calls `decide(true)` only on fresh confirmation, or `decide(false)` on dismissal. Close the dialog on abort. Terminate the worker on replacement, cancellation or disposal. A caller that never decides must terminate to release the pending draft.
- Handle `{ data: { status } }`, `{ data: { error, code } }` and `{ data: { blob, width, height, origin } }` like the current panel. Keep the last good preview on failure. The panel owns the delivered blob for preview, Save PNG and optional Image Upscaler handoff. Label simulated results explicitly. The existing panel hardcodes local origin and needs that change before integration.
- The adapter schedules only dimensions. Terminal paths drop the runner's job, timer and handlers. The test probes expose only active and dispatched booleans. This checks reference lifetime in the simulation. It cannot prove memory erasure or a future server's deletion policy.

## Remaining gates

No panel wiring or release changes. The panel still owns reference decoding and validation. Verify actual consent display, cancellation, saved files and audit telemetry during integration. A real Pro proposal first needs measured local limitations, explicit approval, model pins, account limits, pricing and cost evidence, cold and warm timings, scale to zero and independent checks of cancellation and deletion across the service.
