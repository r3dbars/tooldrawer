# Image Generator hardware pilot

Can someone using regular Chrome on a Mac or Windows PC describe a picture,
check it, and keep a working PNG after removing the model? On phones, test
only whether the desktop restriction catches the device before model work.

## Prepare one candidate

Use an authorized private checkout with Node 24 or 26. Keep each candidate's
sheets and reports together outside Git. Record the candidate commit once
for the batch. Never include a participant list or per-device identifiers.
Run these commands from the root in a Mac terminal or Windows Command Prompt
(use a fresh destination outside the checkout).

```sh
node --test scripts/flux-pilot.test.mjs
node scripts/flux-pilot.mjs --sheet > ../pilot.html
```

The sheet embeds the candidate's device checks. It needs no server, packages,
model or network. Keep it private. Only use approved devices and distribution
channels. Never give out repository credentials, open the relay to the LAN
or expose a tunnel. Desktop preflight needs the checkout. The full beta also
needs the normal development dependencies prepared by the maintainer.

Cover physical Macs with 24 and 32 GB unified memory, a higher-memory control,
Windows PCs with dedicated and integrated graphics, iPhone Safari and Android
Chrome. Use normal settings, no spoofing, emulators or forced GPU flags.
Keep a single final report per device per candidate, including failures.
A retry belongs in the same observation. Counts cannot detect duplicates.

## Choose what to test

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
Run `node scripts/qa/flux-device.mjs` and follow the [browser check](flux-device.md)
in Chrome. Copy only the code into the probe field. Stop on anything except
`ok`. A successful preflight still leaves actual rendering untested.

## Optional desktop run

Get separate agreement before the [beta](flux-beta.md) download. Allow 16 GB
plus disk headroom and possible retry traffic. Hugging Face sees connection
metadata. Rendering stays local. Declining leaves remaining checks unrun.
There is no paid fallback. A future Pro trial would require separate explicit
consent for remote processing, what leaves the device and any cost.

1. Use a fresh regular test profile. Run `npm run dev:flux:beta` and open the
   printed loopback image link with `?td_probe=audit`. Keep this port and profile.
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

Unknown fields or labels invalidate the batch. Empty groups have no evidence.
Missing counts mean zero observations of that outcome. Review failures and
blocked steps alongside totals. Desktop core requires preflight, consent,
resume, render, quality, PNG, cancellation, reuse and removal on the same run.
All checks also require edit, upscale and repair. Timing and hardware bands
are descriptive. A single pass cannot establish a supported hardware tier.
Keep small groups private. Report missing configurations and repeat failures
before widening access.

The sheet records human observations. Run [release QA](tool-quality.md) and
[audit delivery checks](telemetry.md) separately. Worksheet results cannot
prove event delivery or zero adoption matches.
