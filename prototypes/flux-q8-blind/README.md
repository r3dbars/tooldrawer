# Offline paired PNG review

An independent reviewer can compare saved images from two runs without seeing model names. The coordinator keeps the originals and the private mapping. This experiment requires Python 3.9+ with Pillow (tested on 11.3). It never runs a model or contacts a service.

## Freeze the inputs

Reserve the six original cases in prompts.json for evaluation. Keep tuning examples separate. Use the exact prompts and unsigned seeds on both runs with the same initial noise, engine revision, device, sampler, four steps, decoder and 512 × 512 dimensions. Only the weight variant should change. The stock engine samples fresh randomness. The generation harness must actually control it and record the values used. A receipt cannot prove how pixels were generated.

In a private input folder outside Git, make bf16/ and q8/. Each contains count.png, lettering.png, portrait.png, texture.png, geometry.png, light.png and run.json. Use actual saved opaque 8-bit RGB or RGBA sRGB PNGs without embedded ICC profiles. Record the run in this shape, replacing the example settings with actual identifiers and the empty array with the full ordered contents of prompts.json as observed by the harness. Use "q8" in the second receipt.

```json
{
  "model": "bf16",
  "settings": {
    "width": 512, "height": 512, "steps": 4,
    "device": "device-id", "sampler": "sampler-id",
    "decoder": "decoder-revision", "engine": "common-revision"
  },
  "cases": []
}
```

## Conduct a review

From this directory run the following with a fresh output path per reviewer.

```sh
python3 -B blind.py prepare /path/to/inputs /path/to/trial
# Give the reviewer access only to a copy of trial/review/.
# Put their completed scores.json back in trial/review/.
python3 -B blind.py reveal /path/to/trial
python3 -B -m unittest -v
```

Preparation shuffles cases and independently flips each pair. It checks PNG integrity, dimensions, opacity and nonuniform pixels, strips metadata, then reopens and compares every review copy pixel for pixel. Keep private.json, including source and copy SHA-256 hashes, away from the reviewer. Folder separation assumes a trusted coordinator. Never distribute a partial packet after an error. Retry in a fresh folder.

Reveal verifies the review copies against the key and requires all grades, preferences and reasons. Keep report.json with the key and completed ballot for audit. Inspect every regression and tied failure. Six subjective pairs cannot establish equivalence. Repeat the baseline separately to assess run variation and record export failures, timings and memory alongside the review. No release threshold is implied.

For a 50-pair SQLite review, use the [regression screen](REGRESSION.md).
