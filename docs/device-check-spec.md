# Can this device run the model?

A person opens a tool whose model is a 580 MB download. Before any of it moves, the page should know whether their device is likely to run it. If it is, they start for free. If it might not be, they hear why and choose. If it can't, they hear the free fix first, then about Pro.

**This is a preview.** It is wired to Remove Fillers & Pauses and Text to Speech, and only when the address has `?td_device_check=1`. Everyone else gets the tool as it was. Pro does not exist yet, so its button is a placeholder. The [Pro page](../src/worker/pages.js) says Pro is paused, so don't turn the preview on for everyone until that page and this button agree.

## Where the code is

| File | Job |
| --- | --- |
| `src/tools/device-check.js` | `detect()` reads the browser, `probeGpuMemory()` tests the graphics card, `judge()` decides, `checkDevice()` does all three and remembers |
| `data/model-requirements.json` | The [model requirements table](model-requirements.md). Every download size and memory figure comes from here |
| `src/tools/model-needs.generated.js` | The part of the table the check reads, written by `scripts/model-needs.mjs`. The full table is too big to send to visitors |
| `src/tools/model-needs.js` | Adds what only the website knows, such as where a model is saved. Every field is explained there |
| `src/ui/components/device-offer.js` | `deviceOffer()` draws the outcome, `deviceGate()` holds a tool's first screen until the person chooses |
| `src/tools/studio.js` | `lookAtDevice()` for any file tool with an entry. Remove Fillers & Pauses is the only one so far |
| `src/tools/voice.js` | `lookAtDevice()` for Text to Speech, once for each voice model. It is the tool with smaller models to offer |
| `tests/device-check.test.mjs`, `tests/qa/device-check.spec.mjs` | Unit and browser tests |

It builds on what was here: `handheld()` and `slowConnection()` from `device.js`, `softwareGpu()` from `software-gpu.js`, the shared `requestAdapterOnce()` and `gpuVendor()` from `telemetry/capabilities.js`, sizes from `model-storage.js` and `canEditVideo()` from `edit-video/support.js`.

Two older checks stay. `public/flux/device.js` tests the exact math and file writes the image generator needs, inside its own worker. `checkLocalWebGPU()` in `local-model.js` is the last check before a pinned download. This one comes earlier, covers every kind of model and speaks to the person. When the image generator moves here, run its worker test after this check passes.

## What browsers tell, and what they hide

Checked against public browser documentation in December 2026.

| Question | What we can read | What stays hidden |
| --- | --- | --- |
| How much memory? | Chromium: `deviceMemory`, a rounded number. Android stops at 8. Computers stopped at 8 until 2026, and newer versions go up to 32. | Safari and Firefox say nothing. Nobody says how much is free. A top value means "this much or more". |
| How much graphics memory? | Nothing. | No browser gives the size of video memory, or of the memory a Mac shares with its graphics. |
| How big can one graphics buffer be? | `maxBufferSize` and `maxStorageBufferBindingSize` | These are limits on one piece, not on the total. Browsers round them to a few tiers. |
| 16-bit graphics math? | `shader-f16` in the adapter's features | |
| Which graphics card? | A maker, sometimes a family | Usually not the exact model |
| Apple silicon? | Chromium: `userAgentData` says `arm`. Elsewhere, a graphics card made by `apple`. | Safari calls every Mac an Intel Mac. The chip name and memory size are never given. |
| Processor threads? | `hardwareConcurrency` | Browsers may report fewer. Fast and slow cores look the same. |
| Room for the model? | `storage.estimate()` | It is based on the size of the disk, so it can show too little room but never proves the disk has enough. Private windows may get less and lose it on closing. |
| Battery? | Chromium: level and charging | Safari and Firefox say nothing |
| Phone or computer? | The browser's name and touch points. An iPad says it is a Mac, so we also count touch points. | Heat, and other apps' memory |

So this is an informed guess. A pass means "worth trying". Only running the model proves it.

## The quick graphics probe

It fills buffers of 256 MB until it reaches what the model needs, 1 GB, a refusal or 3 seconds. Then it frees them all. It uses its own adapter and device, because an adapter can give out only one device and the page shares its adapter.

- It writes to each buffer, because some systems hand out memory only on first use.
- It runs only for a model that needs WebGPU and names `gpuMB`, and only when nothing else has already failed.
- It never runs on a phone or tablet, or on a computer that reports under 8 GB. There, running out can close the page before any error arrives.
- A refusal is real evidence. Success is weak evidence: systems lend memory they don't have. So it can lower an answer but never raise one.
- A timeout counts as "don't know".

## The decision table

The worst finding wins. When two are equally bad, the higher row speaks.

| Check | Pass | Borderline | Fail |
| --- | --- | --- | --- |
| Something else the tool needs, such as video codecs | Present | | Missing |
| Phone or tablet, model marked `computer` | | | Always |
| WebGPU, only if the model needs it | A real card | The browser didn't answer | None, or software only |
| Largest graphics buffer | At least `bindingMB` | | Smaller |
| 16-bit math | Present, or not needed | | Needed and missing |
| Graphics probe | Reached the target, or timed out | Ran out, but the need is an estimate | Ran out, and the need is measured |
| Memory on a phone or tablet | Up to 600 MB, or an estimate the table marks `try` for a phone, unless this one reports under 8 GB | 600 to 800 MB, or more if the need is an estimate | Over 800 MB, measured |
| Memory, computer reports under 8 GB | Up to half of it | Up to three quarters, or more if the need is an estimate | Over three quarters, measured |
| Memory, computer reports 8 GB or more | Up to half of it | Over half | Never |
| Memory, computer does not report it | Up to 4 GB, half of an 8 GB computer | Over that | Never |
| Room to save the model | 110% of the download, or unknown | Less, but the tool runs without saving | Less, and the model must be saved |
| Threads, one if the page is not isolated | At least `threads` | Fewer: it will be slow | |
| Slow connection or Data Saver | Under 100 MB, or already saved | 100 MB or more | |

Three rules sit behind it:

1. **An estimate can warn someone but never turn them away.** The table keeps `estimatedPeakMB` apart from `peakMB`, which is only for a peak measured in a browser. An estimate stops at borderline, and the message says "We estimate". Every figure is an estimate today. The generator refuses a `peakMB` whose evidence doesn't say `measured`. A model with no figure gets no memory warning.
2. **Silence is not a no.** A browser that hides something gets the benefit of the doubt.
3. **If the check breaks, the answer is pass.** A bug here must not take a working tool away.

With today's table:

| | Remove Fillers & Pauses, 3.2 GB | Text to Speech, 950 MB | Its smaller voices, 500 MB |
| --- | --- | --- | --- |
| Computer with 8 GB or more, or that doesn't say | Pass | Pass | Pass |
| Computer that reports 4 GB | Borderline | Pass | Pass |
| iPhone, or an Android phone with 8 GB | Borderline or fail: most phones can't edit video here | Pass | Pass |
| Android phone that reports 4 GB | The same | Borderline, and Luna is offered | Pass |

The 800 MB phone line comes from the [open-model strategy](open-model-strategy.md#operating-rules). The other memory lines are starting points to correct with real results.

## What people see

| Outcome | Message | Keys |
| --- | --- | --- |
| Pass | "Your device can run this for free. The first time, it downloads 580 MB." | The tool's own Choose key, unchanged |
| Borderline | The reason | **Use a smaller voice, Luna (28 MB)** if one fits better, **Check again** if closing apps or freeing space could help, **Try anyway** |
| Fail | The reason, with the free fix in it | The same first two when they apply, then **Use Pro in the cloud** |

In a file tool, Choose, Try a sample and a dropped file all wait for the answer. In a borderline or fail, they step aside, so nothing downloads until the person decides. A sample that comes with the model's answer stays, unless the browser can't do the job at all. Remove Fillers & Pauses has one, marked `sampleReady`. If someone opens it and then adds a video of their own, the message appears above the sample. In Text to Speech, Play stays, because the samples are recordings and need no model. Playing anything else moves to the message until the person decides.

**A smaller model is always the person's choice.** The key names it and its size, and nothing switches by itself. It comes from the table's `fallbacks`, and only when the same tool already ships it and it does better on this device. Text to Speech has two, Luna and Rosie's models. No other live tool has a smaller one, so their warning offers **Try anyway** and no more.

**Files stay on the device.** The check never opens a file. It sends no file, text or result anywhere, whatever the outcome. The Pro key sends nothing either.

**The Pro key is honest.** The line beside it says the work would run on ToolDrawer's server and says Pro isn't open, before anyone presses. Pressing it sends nothing, asks for nothing and links to the Pro page. A low battery only adds a sentence.

## What it remembers

`localStorage["td-device-v1"]` keeps the graphics answer, the probe and which models the person chose to try anyway. It stays on the device and is never reported.

- Good answers last 30 days. A refusal or an unfinished check lasts one day, because memory frees up and settings change.
- A new browser version, or different memory, threads or touch, starts over.
- The verdict itself is not kept. It takes no time to work out, so a corrected number in the table counts on the next visit.
- Room, battery and connection are read fresh each time.

**Check again** reports the usual `studio.retry`. The other keys and the verdict are not reported yet.

## Add it to a tool

1. Put the model in `modelNeeds` in `data/model-requirements.json`, with a smaller one in its `fallbacks`. Run `node scripts/model-needs.mjs`. Every live download is there already.
2. Add its key to `src/tools/model-needs.js` with what the table can't know. A model that is offered as the smaller one needs a `name`.
3. A file tool needs nothing else. Mark its entry `sampleReady` only if opening the sample requests no model file, and prove that in the browser test. A custom panel calls `deviceGate({ key, hold, at, next, control, smaller })` and refuses to download while `holds` is true. `hold` lists the nodes that start a download, and `smaller` switches the panel to the smaller model.
4. Measure the peak on the slowest device you support. Then add `peakMB` to the table with `"peakMB": "measured"` in its evidence.

A model outside the table, such as a preview, can pass `needs` itself. The numbers here are made up.

```js
const small = { key: "draw-small", tool: "draw", name: "a smaller picture model", downloadMB: 900,
  estimatedPeakMB: 1800, gpu: true, bindingMB: 256, gpuMB: 1024, computer: true, mustStore: true };
const large = { ...small, key: "draw-large", name: "the large picture model", downloadMB: 4000, estimatedPeakMB: 6000, bindingMB: 768, f16: true, smaller: [small] };
```

A smaller model comes before Pro even on a fail, because the [playbook](new-tool-playbook.md#5b-pro-too-big-for-a-device) puts a free local result first.

## Before this can go live

- The owner decides on the wording and when Pro is mentioned. The [playbook](new-tool-playbook.md#5b-pro-too-big-for-a-device) requires explicit approval for any hosted work.
- Measure the real peak of both tools on a computer with 8 GB, and of Text to Speech on physical phones. Until then nothing here can fail for memory.
- Report the verdict as a fixed label beside whether the job finished. That shows how often a warning was wrong.
- Try it on real Safari, Firefox, Windows and Android. Unit tests use stand-ins for all of them.
- Notice a crash. A page that closes during a model load is the best evidence there is, and `src/ui/run-marker.js` already records it. Use it to turn the next pass into a warning.
