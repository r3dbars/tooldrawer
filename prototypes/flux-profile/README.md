# Private FLUX worker timing

Use a disposable local QA context with synthetic inputs and an already prepared
model. The transform only handles JavaScript strings. It never starts a worker,
opens storage, downloads weights or changes the shipping file. Keep the transformed
source in memory. Do not serve it from a shared preview or capture other console output.

For a Playwright runner launched from the repository root, install this before
opening the local audit page. Use the runner's existing loopback origin and a fresh
page so the panel has no cached worker URL. Routing disables the browser HTTP cache.

```js
import { readFileSync } from "node:fs";
import { profileWorker } from "./prototypes/flux-profile/profile.mjs";

const source = readFileSync("public/flux/engine.js", "utf8");
const body = profileWorker(source, { enabled: true });
const profiles = [];
const prefix = "flux-profile-v1 ";
page.on("console", message => {
  if (message.type() === "debug" && message.text().startsWith(prefix))
    profiles.push(JSON.parse(message.text().slice(prefix.length)));
});
await page.route(new URL("/flux/engine.js", origin).href, route =>
  route.fulfill({ contentType: "text/javascript", body }));
```

Run the normal generation flow. Require one record per successful image and
check the saved PNG independently. Close the isolated context after the run.
Omitting `enabled: true` leaves the source untouched. Run offline tests with
`node --test prototypes/flux-profile/profile.test.mjs`.

All durations are worker wall time in milliseconds, including stage weight loads
and queue waits. Compare cold and reused sessions separately.

- `textMs` spans tokenization through the text encoder flush.
- `transformerMs` includes noise setup, loading, all four steps and validation.
  `stepsMs` measures each step through its flush. `checksMs` measures each latent
  read. Both arrays are already included in the transformer total.
- `decoderMs` includes an extra flush to finish the final convolution before
  `readbackMs` measures the RGB copy, mapping and CPU slice. This synchronization
  changes scheduling. Measure normal end-to-end latency with profiling disabled.
- `totalMs` runs from tokenization through PNG creation, including any reference
  picture processing. It excludes model preparation, session opening and saving.
  `reused` indicates an existing worker session.

## Replay archived compact site benchmarks

Use Node 24 or 26 with the private compact site QA archive. This reads the
existing receipts and PNGs directly. It needs no installation or GPU.

```sh
node --test prototypes/flux-profile/*.test.mjs
node prototypes/flux-profile/receipts.mjs --root ~/tooldrawer-lab/flux/runs/compact26/gpu
```

Each immediate `run-*` directory needs its original `report.jsonl` and the
generated PNGs. Keep the matching `passed.json` when present. The command
checks each timed PNG's hash, byte count, dimensions and decoding. An invalid
archive exits nonzero. Output is JSON in sorted directory order, with paths,
prompts, status text and hardware details omitted. Save reports outside Git.

Count every run for failures, incomplete runs, cancellations and transfers.
Only a matching pass marker qualifies a run for timing. A status row from
the harness error handler counts as a failed run. Without either marker a
run is incomplete. These are harness outcomes. A failed check may follow a
successful render. Inspect the original run for the cause.

| Phase | What the clock covers |
| --- | --- |
| cold | First Larger download and render from the local relay |
| resumed | Standard after clicking Resume. The deliberate interruption and earlier blocks are excluded |
| saved | Text generation with saved files and a fresh worker session. Use the offline group for a browser restart |
| warm | Text generation with confirmed worker reuse |
| edited | A reference image, including any new base or editing blocks. A reused edit stays here |

Compare matching models, dimensions, revisions and contexts within each run.
The pair groups isolate the alternating build comparison. Other groups include
shape changes and returns to text. `clickMs` runs from the harness click to
Save becoming available (resume and restart) or a new result (repeat and
Larger). `workerMs` runs from dispatch to the PNG message. Both exclude saving
to disk. A missing clock is null. Do not add the clocks together.

`transferParts` counts distinct model block requests. In a timing group it
counts new blocks per image. At the top level it sums final cumulative
counts across runs, including interrupted transfers. `pausedParts` gives the
blocks fetched before each deliberate pause. Cached edits reuse the earlier
encoder blocks. A combined edit includes both packages. These counters
cannot measure home internet speeds or distinguish download time from
generation time. A resumed Standard run leaves uninterrupted cold time unknown.
