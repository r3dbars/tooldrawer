# Image Generator hardware pilot

Can someone using regular Chrome on a Mac or Windows PC describe a picture,
check it, and keep a working PNG after removing the model? On phones, test
only whether the desktop restriction catches the device before model work.

For the private Standard model on a physical 16, 24 or 32 GiB Mac, use the
[direct Q4 pilot](../prototypes/flux-q4-device-pilot/README.md). It checks
two local renders and saved PNGs. Keep those receipts separate from the
browser reports below. Use the browser pilot on both Mac and Windows
to check the website, transfer, visual quality and Save PNG.

## Prepare one candidate

Use an authorized private checkout with Node 24 or 26. Keep each candidate's
sheets and reports together outside Git. Record the candidate commit once
for the batch. Never include a participant list or per-device identifiers.
Run these commands from the root in a Mac terminal or Windows Command Prompt
(use a fresh destination outside the checkout).

```sh
node --test scripts/flux-pilot.test.mjs
node scripts/flux-pilot.mjs --kit > ../check.html
node scripts/flux-pilot.mjs --sheet > ../pilot.html
```

Both files embed the candidate's device checks. Keep them private. Only use approved devices and distribution
channels. Never give out repository credentials, open the relay to the LAN
or expose a tunnel. Only the maintainer needs the checkout to prepare the files.
The full beta needs a checkout and development dependencies.

Cover Apple silicon Macs with 16, 24 and 32 GB unified memory and Windows
PCs using integrated, dedicated NVIDIA and dedicated AMD graphics. Keep
a higher-memory Mac as a separate control. The Original worksheet also
covers iPhone Safari and Android Chrome. Use normal settings, no spoofing,
emulators or forced GPU flags.
Keep one final report per method, device and candidate, including failures.
A retry belongs in the same observation. Counts cannot detect duplicates.

Use known system memory, never video memory or a browser hint. Choose 16
only for exactly 16 GB. On hybrid PCs check locally which GPU Chrome uses
during the exercise. An integrated AMD GPU goes under integrated. If the
active GPU changes or is unclear, choose unknown. Keep exact details private.

### Standard on either desktop

The default commands check Original. To test the smaller Standard model,
use a separate folder and include `--standard` throughout. The two offline
pages and the loopback probe need no installed weights.

```sh
node scripts/flux-pilot.mjs --standard --kit > ../standard-check.html
node scripts/flux-pilot.mjs --standard --sheet > ../standard-pilot.html
node scripts/qa/flux-device.mjs --standard
```

Use the printed loopback check for the worksheet. Confirm the report shows
`"model": "q4"` before copying the code. The probe assumes a fresh 4.04 GB
text model. Allow at least 4.5 GB browser space plus free disk headroom.
Get separate agreement before copying any weights into the browser.

For the optional run below substitute [the compact preview](flux-dev.md#try-the-smaller-models)
for the beta. It requires both private packages already on that computer.
If missing, stop after preflight. Reserve two unused ports, for example
`npm run dev:flux:compact -- --port 63280 --site-port 63281`. Use the
printed audit link. Stay on Standard and check the selection after each
reload. The copy comes from the local relay. Reference edits need a separate
69 MB encoder and permission. Leave edit unrun if unavailable.

## No-install desktop check

Give the tester just `check.html`. On a Mac or Windows PC, open the file in a
regular desktop Chrome window. No terminal, install, server or network is
needed. Leave browser protections on. Choose memory and graphics bands only
if known, then press **Check this browser**. Allow 20 seconds. Review the
single JSON line. Copy it only if you agree to share it. Closing the page
discards the report. No need to run the worksheet or download a model.

The local check uses browser hints to identify Windows or macOS and a
Chromium-family browser. These are estimates. The worker assumes zero saved
bytes against the selected model's pinned inventory. It doesn't inspect model
files, change transfers or measure download savings. It stops at the first blocker.

| Result | What you can conclude |
| --- | --- |
| `low_memory` | The browser reported a low memory band. Exact RAM is unknown. |
| `quota`, `quota_unknown`, `opfs` | Browser storage prevented the check. GPU capability remains unknown. |
| `webgpu`, `gpu_limit`, `gpu_size`, `gpu_test`, `gpu_memory` | The browser couldn't complete the graphics check. This doesn't measure available VRAM. |
| `worker`, `timeout`, `unavailable` or another blocker | Inconclusive. Local file restrictions may prevent the check. |
| `ok` | The worker wrote, read and removed four temporary bytes, encoded a one-pixel PNG, checked limits for 512 × 512 and read back a tiny GPU calculation. |

Even on success Chrome can mask disk space. Check free space separately.
A local file and the beta use different storage origins. If needed, a
maintainer can repeat the [loopback check](flux-device.md) separately.
Never disable security or promote a local result to a beta pass.

## Worksheet for physical tests

Participation and sharing are optional. Open the sheet locally, choose the
actual device and keep the tab open. Changing device or reloading clears
answers. The sheet reads browser hints locally for the phone check. Review
the fixed labels before choosing whether to share. Never send screenshots,
prompts, images, logs, filenames, addresses, exact hardware or browser details.
Use only the synthetic example below. Stop at any point.

**Phones.** Open the sheet in the actual browser. If local HTML only opens in
a file viewer, use an already approved private test origin with JavaScript
enabled or mark the check blocked in the batch notes. Do not create hosting.
Selecting the phone runs the same handheld detector and, if detected, the
model probe's early exit. Expect `desktop`. A miss or error needs investigation.
Stop there. This tests the guard alone. It proves neither full panel behavior
nor phone inference. Keep those checks unverified until separately exercised
on an approved physical build. Never bypass the block.

**Desktop preflight.** Choose the RAM band in GB and graphics type if known.
Run `node scripts/qa/flux-device.mjs` (add `--standard` for Standard) and follow
the [browser check](flux-device.md) in Chrome. Copy only the code into the
probe field. Stop on anything except `ok`. A successful preflight still leaves
actual rendering untested.

## Optional desktop run

For Original, get separate agreement before the [beta](flux-beta.md) download.
Allow 16 GB plus disk headroom and possible retry traffic. Hugging Face sees
connection metadata. Rendering stays local. Declining leaves remaining checks unrun.
There is no paid fallback. A future Pro trial would require separate explicit
consent for remote processing, what leaves the device and any cost.

1. Use a fresh regular test profile. Run the compact preview above for Standard
   or `npm run dev:flux:beta` for Original. Open the printed loopback image
   link with `?td_probe=audit`. Keep this port and profile.
   Watch Network locally for model requests before approval. If any start,
   stop and mark consent failed. Never export the network log.
2. Enter “A blue tool chest on a wooden bench.” Choose 512 × 512. Approve the
   download, cancel after several blocks, reload and resume. Check that saved
   progress remains and transfer resumes without restarting from zero.
3. Time from the start of generation after download to the visible picture.
   Choose the firstRender band in seconds or unknown if unclear. Check color,
   object, surface and obvious corruption. Save PNG, reopen from Downloads in
   a separate viewer, compare with the preview and check 512 × 512 dimensions.
4. Start another render, cancel while working, check the original still saves
   and retry. Restart Chrome and generate again. Verify no new model transfer.
   Add the saved PNG as reference and ask “Make the chest red.” Compare the
   scene. Try Upscale PNG and check the input there. Stop before any additional
   download unless separately agreed.
5. If the browser detects damage, approve repair only with permission and
   check that only affected blocks transfer and rendering works. Otherwise
   leave repair unrun. Never tamper with someone's cache. Confirm Remove model
   in the test profile, reload to check the download offer and reopen the saved
   PNG again. Clean up partial downloads even after failure. Stop the terminal
   with Ctrl+C.

Mark observed successes pass, incorrect results fail, prevented attempts
blocked and skipped steps not_run. Review the report again after edits.
Only with permission, copy the single JSON line into a private batch file.
Keep no sender metadata. Discard individual lines after verification.

## Review the batch

```sh
node scripts/flux-pilot.mjs --summary < ../reports.jsonl
```

Version 2 lines from `check.html` count as portable probes, grouped by
platform, probe result and optional memory and graphics bands. Download,
generation and saved PNG must all be `not_run`. Keep one final line per
device for each method. Do not add portable and worksheet totals together.
The version 1 worksheet counts below cover human observations. For Standard
use `node scripts/flux-pilot.mjs --standard --summary < ../standard.jsonl`.
Mixing marked Standard and unmarked Original reports rejects the batch.

Read `desktop` first. Each of the six groups starts at zero. `other` includes
controls, ambiguous hardware and legacy groups such as `under_24` on Mac or
unspecified `dedicated` on Windows. `portableOk` counts local file checks.
`probeOk` counts worksheet preflights. `firstPng` requires an OK preflight,
consent, render, visual quality and a reopened, matching PNG in one worksheet.
Look under each platform's `first.<ram>.<graphics>.*` counts for blockers and
timings. Time bands include visible renders even if saving later failed.
Keep fresh installs and cached runs in separate batches. The operator must
verify the candidate and physical hardware before counting reports.

Unknown fields or labels invalidate the batch. Empty groups have no evidence.
Missing counts mean zero observations of that outcome. Review failures and
blocked steps alongside totals. Desktop core requires preflight, consent,
resume, render, quality, PNG, cancellation, reuse and removal on the same run.
All checks also require edit, upscale and repair. Timing and hardware bands
are descriptive. A single pass cannot establish a supported hardware tier.
Keep small groups private. Report missing configurations and repeat failures
before widening access.

Use the [offline barrier calculator](flux-barriers.md) to compare first blockers
within a desktop group. Keep these counts separate from website visits.

The sheet records human observations. Run [release QA](tool-quality.md) and
[audit delivery checks](telemetry.md) separately. Worksheet results cannot
prove event delivery or zero adoption matches.
