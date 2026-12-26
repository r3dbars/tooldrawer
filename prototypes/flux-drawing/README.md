# Check framing while an image renders

A person can check a prompt's rough composition during drawing, cancel a
misframed picture and keep the finished PNG for Image Upscaler. The preview
canvas is temporary. Only the worker's final PNG goes to Save or the next tool.

Run the offline CPU checks from the repository root.

```sh
node --test prototypes/flux-drawing/*.test.mjs
```

## Private harness

Use unbundled modules in a local audit harness with an already inspected,
verified browser cache. Supply the exact trusted local classic worker source
(original, Q4 or Q8) and inspected revision. Use a new instance per model.
There is no app import, route, download consent, storage of calibration data
or telemetry here. The adapter uses a dedicated worker for each run so
cancellation can stop it immediately. It does not exercise warm reuse or edits.

```js
import { createDrawing } from "./drawing.mjs";

const drawing = createDrawing({ source, revision });
// Optional once per instance. Runs one extra image with a fixed synthetic
// prompt. Skip this call to use the untouched engine without previews.
await drawing.calibrate(signal);

// Supply a separate hidden canvas beside progress, labelled "Rough preview".
// Omit canvas for a final-only run. Keep the existing result in its own view.
const png = await drawing.generate({ prompt, width, height, canvas, signal, onStatus });
// Only png is a finished result.
```

Wire Cancel and disposal to `drawing.cancel()` or abort the supplied signal.
A replacement cancels the old promise with AbortError. Handle that error
without changing the new job's display. If calibration fails, skip previews
and continue with the original engine. The worker transform checks exact
source anchors and relies on function text, so do not minify these modules.

## What a frame means

Step 1 supplies the previous finite latent read. At steps 2 and 3 the worker
estimates the clean state from two consecutive Euler updates and projects
the packed channels to RGB. The fit uses 8 × 8 means from the synthetic
calibration image. These estimates can have noisy colors and miss details.
A status message never produces a frame. There is no extra GPU readback or
decoder pass during generation. The fourth step and final PNG stay untouched.

Keep at most one extra 2 MiB read between steps and transfer at most two
64 KiB frames, at least 250 ms apart. A cooperative 12 ms cutoff can overshoot
under load. Hidden tabs, reduced motion, a failed paint or a missed budget
can suppress frames. The CPU checks use synthetic arithmetic in place of the
model. Check real timing, composition, cancellation and fixed-noise PNG parity
on each target model before considering integration.
