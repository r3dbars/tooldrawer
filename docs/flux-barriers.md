# Where does local image generation stop?

Run `node scripts/flux-barriers.mjs` with one aggregate JSON object on stdin.
It prints counts and fractions locally. A zero denominator gives `null`.
Keep the two examples below separate. Both use invented counts.

## Which desktop check stopped first?

Use one candidate and one desktop group from the [pilot summary](flux-pilot.md#review-the-batch).
Copy only `reports` and the `probe.*` totals. Missing probe labels count as zero.
Keep worksheet targets (`mac_chrome`, `windows_chrome`) separate from portable
targets (`mac_chromium`, `windows_chromium`). For approved pilot totals use
`scope` of `pilot`. Never supply individual reports.

```sh
node scripts/flux-barriers.mjs <<'JSON'
{
  "scope": "synthetic", "target": "mac_chrome",
  "probes": {
    "reports": 11, "probe.not_run": 1, "probe.ok": 4, "probe.low_memory": 1,
    "probe.webgpu": 1, "probe.gpu_limit": 1, "probe.quota": 2, "probe.timeout": 1
  }
}
JSON
```

Ten checks ran. Four passed preflight, one reported a low memory hint, two
stopped at graphics, two at storage and one was inconclusive. A storage stop
leaves graphics untested. Browser settings can block WebGPU. Even a pass
leaves actual render memory, preview quality and a reopened PNG unverified.
Use the [device check](flux-device.md) to investigate a recurring blocker.

## Did the download reach generation? Did someone choose the Pro link?

The private preview supplies no adoption baseline. These examples need no
telemetry access. The calculator cannot verify how counts were collected.
For any future authorized aggregate, use the [existing funnel](flux-economics.md#adoption-after-an-approved-rollout)
and mark its scope `unattributed`. Prepare the counts inside the analytics
system. Keep only aggregate numbers and fixed labels outside it.

1. Take one complete UTC week, release and device class at a time. Use
   `unknown` for a missing class. Apply [ADOPTION_SQL](../scripts/posthog-scope.mjs)
   at every stage to exclude local, audit, debug and known QA traffic.
   Keep only detailed opt-in web events for `generate-image`. Exclude basic
   shell events. Keep QA evidence separate. Reject partial windows.
2. Anchor on `td_tool_opened`. Count distinct visits once per reached stage.
   For each [allowed action](../src/telemetry/controls/image.js) on `td_control`,
   require all preceding steps in order within the same visit and consent
   period. Use `seq` within a view. It resets on a new view. Never infer
   a sequence across views from batch arrival. Set aside visits without an
   open as `unmatchedVisits` and visits with uncertain ordering as
   `ambiguousVisits`. Exclude both from every stage, including opens.
3. Supply zero for an observed empty stage. If a count is unavailable, skip the report.
   Raw click totals and independent event counts cannot establish the paths.

Each line starts at an open. Each rate uses the immediately preceding step
as its denominator.

- Open → `image.unsupported` → `image.pro_interest`
- Open → `image.download_started` → `image.download_completed`
- Open → `image.generate_started` → `image.generate_completed` → `image.saved`
- Open → `image.generate_failed`

```sh
node scripts/flux-barriers.mjs <<'JSON'
{
  "scope": "synthetic", "device_class": "computer", "complete": true,
  "unmatchedVisits": 3, "ambiguousVisits": 2,
  "visits": {
    "td_tool_opened": 100, "image.unsupported": 20, "image.pro_interest": 5,
    "image.download_started": 40, "image.download_completed": 30,
    "image.generate_started": 60, "image.generate_completed": 48,
    "image.saved": 24, "image.generate_failed": 18
  }
}
JSON
```

- **20 of 100 opens showed a block.** A worker or browser
  check can trigger it. The control gives no hardware diagnosis.
- **5 of those 20 visits included a later Pro link click.** This is the only
  voluntary interest signal here. It grants no upload permission and says
  nothing about willingness to pay.
- **10 of 40 downloads had no observed completion.** Completion
  fires as generation begins. Cached runs can skip transfer. Missing events
  could reflect a cancellation, lost delivery, a consent change or a window
  boundary. Check resume and repair before blaming download size.
- **24 of 100 opens reached Save after a preview.** A retry can
  succeed in a visit that also reported failure. Never add the branches as
  lost users. A Save signal cannot prove a particular PNG reached disk.

Run `node --test tests/flux-barriers.test.mjs` for the offline examples.
