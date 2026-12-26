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
