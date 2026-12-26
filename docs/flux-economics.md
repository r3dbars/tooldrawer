# What does a kept PNG cost?

A desktop user describes a scene or supplies a reference, inspects the preview
and saves a PNG. The [beta](flux-beta.md) stays free and local without an
account. Measure the cost to ToolDrawer separately from the person's download,
disk space, wait and electricity.

## Offline calculator

These are invented arithmetic fixtures. Neither represents a quote, price,
forecast or measured run. Run from the repository root with Node 24.

```sh
echo '{"mode":"local","attempts":10,"completed":8,"saved":4,"transferGB":32,"usdPerGB":0.01,"otherUsd":0}' | node scripts/flux-economics.mjs
echo '{"mode":"pro","attempts":10,"completed":8,"saved":4,"transferGB":1,"usdPerGB":0.01,"otherUsd":0.03,"warmSeconds":10,"coldSeconds":30,"wastedSeconds":10,"usdPerGpuHour":3.6}' | node scripts/flux-economics.mjs
node --test scripts/flux-economics.test.mjs
```

Use one window and one runner per scenario. Count each one-image attempt,
including retries, each completed preview and each distinct generated result
kept at most once. For measured QA, reopen the downloaded PNG, check it
against the preview and count only verified results. For projections, vary
the assumed number kept. Never substitute raw Save clicks or opted-in visits
for distinct images, or divide fleet costs by an opt-in sample.

* Transfer cost is total operator-billed decimal GB × USD/GB. Include retries,
  partial transfers and repairs. Cache hits incur no model transfer. The local
  example models hypothetical paid distribution. For direct third-party
  downloads with no ToolDrawer bandwidth charge use zero billed GB, even
  when the device fetches the full model.
* Local rented GPU cost is zero. For a hypothetical Pro runner multiply
  completions by mean warm GPU seconds per completion. Add total extra
  startup seconds across cold starts and total other billed seconds
  (failed or cancelled work, idle time and rounding). Use disjoint GPU
  seconds across workers, accounting for batching. Multiply by USD per
  GPU hour and divide by 3,600.
* Add other allocated USD for the same window once, including any applicable
  storage and request costs. Divide total USD by attempts, completions and
  saves separately. A zero denominator gives `null`. Keep full precision for
  comparisons.

The local fixture costs $0.32 in total and $0.08 per kept result. The Pro
fixture uses 120 GPU seconds and costs $0.16 in total, $0.016 per attempt
and $0.04 per kept result. Halving its saves doubles cost per kept result.
Before comparing options, hold output quality and workload constant and
vary cache reuse, failure time, cold starts and retention independently.

## Adoption after an approved rollout

The private relay drops POSTs. No adoption baseline exists from this exercise.
Use the existing [web controls](../src/tools/image-events.js) and
[reporting rules](telemetry.md) only. Compare consecutive complete UTC weeks
by release, reporting the counts behind every ratio and leaving empty rates
unknown. Keep desktop and unknown device classes separate. Use only existing
coarse labels. Do not infer hardware from an unsupported event.

1. Apply [ADOPTION_SQL](../scripts/posthog-scope.mjs) to every stage.
   Restrict to web, tool `generate-image`, detailed opt-in only. Anchor on
   distinct anonymous visits with `td_tool_opened` in the week. Exclude basic
   shell events. Never join across consent changes, visits or surfaces.
   Show unmatched controls separately for late opt-in or missing opens.
2. Within those visits use `td_control` with the following exact actions.
   Count each visit once per stage, requiring preceding stages in order
   within the same window for each row. Report ambiguous ordering and
   incomplete windows separately. Keep only aggregate counts outside the
   analytics system.

| Question | Numerator | Denominator |
| --- | --- | --- |
| Did someone reach Save? | Start → completion → `image.saved` | Opens |
| Did a transfer reach generation? | `image.download_started` → `image.download_completed` | Download starts |
| Did generation start? | `image.generate_started` | Opens |
| Did a preview arrive? | Start → `image.generate_completed` | Generation starts |
| Did they try to keep it? | Start → completion → `image.saved` | Starts with completion |
| Did a generation report an error? | `image.generate_failed` | Opens |
| Was the device blocked? | `image.unsupported` | Opens |
| Did blocked visitors explore Pro? | Unsupported → `image.pro_interest` | Unsupported visits |

Download completion fires as generation begins. Cached paths can skip transfer.
Failures may precede a start, and a retry may succeed in the same visit.
A save can refer to an earlier preview. These controls have no per-image
binding. They cannot prove disk persistence, individual attempt reliability,
unique people or willingness to pay. Missing events can reflect cancellation,
consent, offline use or delivery loss. Treat unmarked traffic as unattributed.
Investigate drops with synthetic reproductions before changing the product.

For an authorized audit, use a fresh QA run with `?td_probe=audit`. Exercise
a fresh transfer, cached generation, failure and retry, repeated Save, and
a blocked visit with a Pro click. Check the PNG separately. Confirm detailed
events by UUID, action, tool, surface and QA run in PostHog with zero adoption
matches. Verify basic and disabled reporting send no image controls.
Missing delivery is inconclusive. Never collect prompts, references, seeds,
files, paths, URLs, raw errors or new identifiers.

## Separate Pro decision

Follow [the Pro gate](new-tool-playbook.md#5b-pro-too-big-for-a-device).
First document measured limits after shrinking and testing smaller local
alternatives. An unsupported device alone does not qualify a model.
Obtain owner approval separately for services, spend and pricing. Before
any upload require explicit hosted-job consent explaining what leaves the
device, cost and deletion after the job. Declining keeps local use available.
Diagnostics consent and a Pro link click authorize no upload. Never switch
automatically. Require per-account limits, scale to zero, no content logs
or retention, and separate cold, warm and deletion checks before rollout.
