# Image Generator model notice and release checklist

The [desktop beta](flux-beta.md) runs locally for free. A person can describe
a picture, optionally supply a reference, inspect the result and save a PNG.
Regular builds exclude the beta. This review covers the model download at
`d86ef7cdf` and gives no legal or release clearance.

## Repository notice

ToolDrawer uses **FLUX.2 [klein] 4B** from **Black Forest Labs**, licensed
under the [Apache License, Version 2.0][license]. The [model card][card]
describes commercial use and generation and editing. The [ToolDrawer MIT
license](../LICENSE) covers ToolDrawer's own code. Model files come separately
from Hugging Face. ToolDrawer claims no sponsorship or endorsement by Black
Forest Labs. The model comes without warranty. Check generated images for
errors, bias, misleading details and third-party rights before sharing them.

### Exact source

The [manifest](../public/flux/manifest.json) selects five original files from
[black-forest-labs/FLUX.2-klein-4B][tree] at
`e7b7dc27f91deacad38e78976d1f2b499d76a294`. All paths below are relative
to that snapshot, including the [Qwen3 encoder][encoder] and tokenizer.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `text_encoder/model-00001-of-00002.safetensors` | 4967215360 | `8c0506e7f4936fa7e26183a4fd8da4e2bdbc5990ba64ae441f965d51228f36ea` |
| `text_encoder/model-00002-of-00002.safetensors` | 3077766632 | `82f2bd839378541b0557bfabaf37c7d3d637071fdcb73302dedd7cf61162ce07` |
| `tokenizer/tokenizer.json` | 11422654 | `aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4` |
| `transformer/diffusion_pytorch_model.safetensors` | 7751109744 | `9f29f9edcfdae452a653ffb51a534ca4decd389952c225724ff3b94042612a6e` |
| `vae/diffusion_pytorch_model.safetensors` | 168120878 | `ca70d2202afe6415bdbcb8793ba8cd99fd159cfe6192381504d6c4d3036e0f04` |

On 2026-12-26, the [Hub metadata][metadata] reported an ungated repository.
Each path, size and LFS SHA-256 matched the manifest. Total size was
15,975,635,268 bytes. The manifest contained 3,812 base64 SHA-256 entries
for 4 MiB blocks including each file's final block. This check covered counts
and encoding only. It did not download or hash model bytes. The root
`flux-2-klein-4b.safetensors` is a different file. Do not substitute it,
a separate Qwen download, the base variant or a 9B checkpoint.

### Terms to review before distribution

- The pinned [LICENSE.md][license] matches the [Apache 2.0 terms][apache]
  through section 9 ignoring whitespace. It omits the application appendix.
  The snapshot lists no separate NOTICE file. Recheck on every revision.
- Read the card's out-of-scope uses and safety guidance. It discourages
  harmful and deceptive uses and recommends safeguards for 4B. It says the
  card does not change the license. The 9B non-commercial terms and its
  filter or review requirement concern a different model.
- Black Forest Labs' [Usage Policy][policy] (revised August 4, 2026) states
  it extends to use outside its services and to derivatives. It addresses
  consent, protection of minors, deception, provenance, privacy, high-risk
  uses and human review, among other issues. **Resolve applicability and
  required safeguards before rollout.** Record the review for each delivery
  path. Do not assume API filtering or signed provenance exists locally.
  Review [Hub terms][hub] separately for downloads and traffic limits.

## Prepare a private copy for offline checks

Use Node 24 or 26 with the existing [private preview packages](flux-dev.md#try-the-smaller-models).
This stages the existing quantized weights unchanged. It does not build weights,
switch the preview, edit production pins, upload files or grant release clearance.

```sh
script=scripts/flux-compact-distribution.mjs
node "$script" --q4-package "$Q4" --q8-package "$Q8" --encoder "$ENCODER" --plan
node "$script" --q4-package "$Q4" --q8-package "$Q8" --encoder "$ENCODER" --out "$NEW"
```

Set each input to the folder containing its pinned `manifest.json`. Omit
`--encoder "$ENCODER"` from both commands for text only. An encoder requested
explicitly must pass verification. The plan checks pins, shapes, layout, file
sizes and tokenizer. It reports `verified: false` because it skips the weights.
Allow about 12 GB free for each full copy. Use a new directory under an
existing parent outside Git.

The script saves package manifests and 4 MiB parts under `v1/<sha256>.bin`,
sharing identical objects. Each file starts at offset zero and ends with its
exact remaining bytes. The script reopens the objects, checks tensor parts,
tensors and whole files, then renames the pending index to `distribution.json`.
Keep the successful run's `pin` (SHA-256 of that index) separately. A folder
without the completed index is unusable.

```sh
node "$script" --verify "$NEW" --pin "$NEW_PIN"
node "$script" --verify "$NEW" --pin "$NEW_PIN" --rollback "$OLD" --rollback-pin "$OLD_PIN"
```

Use the second command when a previous copy exists. Supply its independently
recorded digest. The two indexes must differ. The old package pins may differ
from today's pins but must target the same source revision and shapes.
The command checks both copies in place and fails if either is damaged.
Retain the prior code and files together. This checks rollback data only.
The [preview](flux-dev.md) still reads the original package directories.

## Release checklist

Keep evidence with the candidate SHA outside Git. Leave untested items open.

- [ ] Compare the exact snapshot and metadata above with the candidate.
  Check the revision in the [panel](../src/tools/generate-image.js),
  [engine](../public/flux/engine.js) and [direct loader](../public/flux/delivery.js).
  Verify all file sizes, whole hashes and block hashes from approved bytes.
  Audit any separately sourced code, tokenizer, encoder or converted weights
  for licenses, attribution and change notices.
- [ ] Make the model identity, terms, download size and destination available
  before consent. For any redistribution, include a complete Apache license
  copy with the files, preserve applicable copyright, patent, trademark and
  attribution notices, mark changed files prominently and carry forward
  relevant NOTICE text if supplied. Inspect the actual package offline.
  This repository page alone does not supply a license copy to recipients.
- [ ] Keep the [development relay](flux-dev.md) separate from direct delivery.
  Confirm no model request before consent, no silent source change on failure,
  and no prompt, reference or output in requests or logs. Explain that Hugging
  Face and its download hosts receive connection metadata. Test allowed
  redirects, range responses, throttling and rejected or corrupt blocks.
- [ ] For a proposed [mirror](model-delivery.md), obtain Justin's approval
  before uploading. Use immutable content-addressed objects, verify them
  before changing routing and never overwrite or delete an existing object.
  Keep weights out of Git. Require separate approval for weight changes.
- [ ] On each supported desktop, follow [beta checks](flux-beta.md) for cold
  download, cancellation, resume, repair, offline reuse and removal. Reject
  stale consent after revision changes. Test low storage and GPU failure.
  Reopen the saved PNG, check the picture against a synthetic prompt and
  reference, and pass the file to Image Upscaler. Preserve prior results
  on failure. Keep phones out of scope pending [device QA](device-qa.md).
- [ ] Run [quality gates](tool-quality.md) including headless handoff and
  document unsupported surfaces. Verify [audit telemetry](telemetry.md)
  separately with fresh run IDs and zero adoption matches. Keep regular
  builds gated until explicit release approval for the exact candidate.

## Future Pro requires separate consent

Local download consent never authorizes uploading a prompt or image. Keep
the free path account-free even after a local failure. Before proposing
[Pro](new-tool-playbook.md#5b-pro-too-big-for-a-device), measure why smaller
local options fall short. Review the specific model, hosting rights and
provider terms again. Obtain Justin's approval for services, GPU spend and
pricing. Before transmission, show where the job runs, what leaves the device,
cost and deletion behavior. Require an explicit choice to send that job.
Test refusal without transmission, signed-out local use, deletion after
completion, cancellation or error, content-free logs, account limits,
scale-to-zero, cold and warm timings and cost per run.

[tree]: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/tree/e7b7dc27f91deacad38e78976d1f2b499d76a294
[card]: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/e7b7dc27f91deacad38e78976d1f2b499d76a294/README.md
[license]: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/e7b7dc27f91deacad38e78976d1f2b499d76a294/LICENSE.md
[encoder]: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/e7b7dc27f91deacad38e78976d1f2b499d76a294/text_encoder/config.json
[metadata]: https://huggingface.co/api/models/black-forest-labs/FLUX.2-klein-4B/revision/e7b7dc27f91deacad38e78976d1f2b499d76a294?blobs=true
[apache]: https://www.apache.org/licenses/LICENSE-2.0
[policy]: https://bfl.ai/legal/usage-policy
[hub]: https://huggingface.co/terms-of-service
