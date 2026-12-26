# Private direct Q4 pilot on a 16, 24 or 32 GiB Mac

Can this Mac generate a square PNG, then use the same worker and weights
for a different prompt? Keep one private receipt per attempt, including
failures. Confirm physical hardware with the operator. Browser memory hints
and unsigned reports cannot establish that on their own.

## Check without a GPU

Use Node 24 or 26 from the private checkout root. The tests use fixtures.
Inspection needs the existing Standard package in
`~/tooldrawer-lab/flux/runs/q8-next/q4pack/artifacts`. It downloads nothing.

```sh
node --test prototypes/flux-q4-device-pilot/run.test.mjs
node prototypes/flux-q4-device-pilot/run.mjs --inspect
node prototypes/flux-q4-device-pilot/run.mjs --inspect --size 1024
```

Look for `target: true` and an inventory. The size records the intended trial.
Inspection never checks GPU capacity at either size. It checks the pinned manifest,
file sizes, tokenizer, tensor metadata and worker syntax. Tensor payloads get
checked during real upload. The buffer estimate sums aligned weight sizes.
It excludes activations, other GPU buffers, browser overhead and the OS.
Neither that estimate nor the package size measures peak memory.

## Run only with approval and an assigned GPU slot

Use a clean candidate, its installed development dependencies, normal desktop
Chrome and a free QA port. Keep the window visible. The pilot requires Apple
Silicon, a negative VM check, exactly 16, 24 or 32 GiB of physical RAM and 31 GiB
free disk space. It takes the shared `~/tooldrawer-lab/flux/gpu-dec26.lock`.
Leave an existing lock alone.

```sh
QA_PORT=63287 TOOLDRAWER_DIAGNOSTICS=audit npm run loop:slot -- run \
  --owner direct-q4-mac -- node prototypes/flux-q4-device-pilot/run.mjs --physical
```

Start at 512 × 512 (the default). For a separate 1024 × 1024 trial, append
`--size 1024` to the command after `--physical`. Each attempt starts a fresh
browser and runs both prompts at the requested size. Keep results separate
by physical RAM and size. A successful 512 trial leaves 1024 untested.

The driver prints a new receipt path under
`~/tooldrawer-lab/flux/runs/compact26/hardware`. It uses an offline page in
a temporary profile. No server listens on the port. The compact worker reads
the four local files directly, bypassing browser cache and transfer. No Q8
or Original files are required.

- `observed` means both jobs completed on Apple WebGPU with four ordered
  steps each, actual reuse on the second prompt and distinct, opaque, varied
  PNGs matching their respective previews. Each `ms` ends at blob receipt.
  The first starts at worker creation, the second at repeat dispatch. Disk
  caches may already be warm. A single pair cannot establish a speedup.
- Check `first.png` for a red teapot between two blue cups on white linen
  and `repeat.png` for a blue tool chest on wood. Record visual review
  separately. The automated receipt leaves quality at `not_run`.
- The pilot stops on pressure, new swapouts, swap growth, a sampling gap over
  2.5 seconds, low disk or a six-minute render timeout. Counters are system-wide
  and sampled about once a second. They can miss spikes or reflect other apps.
  An interrupted or failed run leaves the result inconclusive.

Keep exact host details and PNGs private. This trial covers one direct path
on one machine. Other dimensions, edits, download consent, cache recovery, the
website Save control and telemetry need separate tests. See the
[hardware worksheet](../../docs/flux-pilot.md) for the browser checks.
