# Screen a change to image generation

Can someone still save a usable image of what they asked for? Compare a candidate
with a named reference on the same 25 new prompts at two seeds each. Keep the
plan, receipts, PNGs, ballots and results outside Git. This script only reads
local files. Python 3.9+ needs no extra packages.

## Before looking at any images

Freeze the candidate, reference, prompt checks and failure criteria. Use the
original weights as a reference and run a separate comparison with the current
smaller model when relevant. Keep comparisons separate even if they reuse images.

Create two JSON arrays. Each plan entry has a two-digit `id` from `01` through
`50` in order, a `prompt` string and a unique unsigned 32-bit integer `seed`.
Repeat each prompt verbatim twice. History entries need only `prompt` and `seed`.
Include all prior evaluation, calibration and tuning cases. Check for paraphrases
by hand. The script only detects overlap after normalization of case, punctuation,
spacing and Unicode. Save the returned plan hash and compare it at scoring time.

```sh
python3 -B regression.py "$PLAN" "$HISTORY" check
python3 -B -m unittest -v test_regression
```

Include hands using objects, motion, perspective, reflections, lettering, counts,
placement, low contrast and fine texture. Give each prompt one concrete check.
For example, trace a tool from the handle through the pivot to the cutting edge.
Retire this set after review. Any follow-up tuning requires another fresh set.

## Blind review

Use matched four-step 512 × 512 runs. Keep the device, sampler, decoder, engine
and initial noise fixed except for the change under test. Record exact revisions,
and repeat the baseline separately to check run variation. Verify PNG decoding
and review copies before voting. Stop on missing or broken exports.

Use the local SQLite ballot format from commit `919232682` with the candidate
first in the packet and the reference second. The coordinator shuffles the order
and balances A/B assignments. Keep the mapping private. This is a separate
protocol from the six-pair JSON review in this folder.

Compare both full frames and both at 100%. Use the [rubric](RUBRIC.md) to
check prompt fidelity first, then structure and finish. Record the specific
failure and its location while blind. Pick A or B if one is more useful. Choose
`tie` for two usable images with no meaningful preference. Choose `both` if
neither is usable. Never force a winner for a shared failure.

## After all 50 votes

```sh
python3 -B regression.py "$PLAN" "$HISTORY" score "$PACKET" "$DATABASE" q4 bf16
```

Replace the last two arguments with the actual model labels. The packet folder
contains NN.json and NN-MODEL.png per case. Each receipt repeats the plan entry,
`steps` and a record per model with matching prompt, seed, steps, noise,
deviceInfo, mode, width, height and sha256. The script checks these fields and
the ballot fingerprint against saved bytes. It cannot prove how the images were
generated, whether they decode or who reviewed them.

- Exit 1 indicates invalid evidence. Resolve the mismatch before interpreting votes.
- Exit 2 with a JSON report requests review if the candidate loses more than it
  wins, loses both seeds of any prompt, or both images fail even once. Report
  shared failures separately. They affect usefulness without assigning blame.
- Exit 0 means the requested check raised no flags. Inspect every listed loss
  even then. Block a recommendation on a confirmed new unusable result, such as
  an illegible required word, impossible anatomy or a missing subject. Record
  the reason, get an independent blind recheck and repeat with fresh inputs.

These are proposed investigation triggers. A small preference sample cannot
establish equivalence or authorize a release. A repeated seed pair represents
one prompt, and a comparison against one variant says nothing about another.
