---
name: discover-models
description: Discover obscure, high-utility local AI model candidates across Hugging Face, GitHub and papers for ToolDrawer. Screens licenses, exact file bytes, local feasibility, existing and retired tool overlap, and separates candidates, holds and rejections with evidence. On-demand only.
---

# Discover Models (On-Demand)

Find under-the-radar, single-job open-weight models across **Hugging Face**, **GitHub**, and **papers** (Hugging Face Daily Papers + arXiv) that fit ToolDrawer's free on-device philosophy, then produce metadata evidence and conditional trial briefs for `.agents/skills/new-tool/SKILL.md`.

## Operating rules

- **On-demand only.** Run only when asked. Never create cron jobs, launchd timers, GitHub Actions schedules, or background polling loops.
- **Metadata only — zero weight downloads.** Inspect public APIs (`?blobs=true`, GitHub repo/release metadata, arXiv Atom feeds, HF Daily Papers) without downloading model weights, executing remote code, or deserializing pickle files.
- **Keep evidence outside Git.** Write all raw snapshots, JSON evaluations, reports, and briefs to an external scratch or lab directory. The CLI refuses output paths inside the repository.
- **No external writes, spend, or personal data.** Read-only public requests only, under a generic client name that never mentions this project. Optional `GITHUB_TOKEN` from the environment raises GitHub search rate limits and is never logged or saved.
- **Do not duplicate downstream skills.** Stop at metadata screening and a conditional `new-tool` brief. Hand off actual prototyping to `.agents/skills/new-tool/SKILL.md` and transfer compression to `.agents/skills/shrink-model/SKILL.md`.
- **Read ToolDrawer guides first.** Ground every brief in `AGENTS.md`, `docs/app-design.md` (the seven agent-first product rules), `docs/component-guide.md`, `docs/tool-quality.md`, `docs/new-tool-playbook.md`, and `docs/open-model-strategy.md`.

## Quick run

Work from the repository root with Node.js 24+. Pick an external output folder outside Git.

```sh
helper=.agents/skills/discover-models/scripts
out=$(mktemp -d "$HOME/td-discover.XXXXXX")
node "$helper/discover.mjs" --out "$out" --focus all --top 3
```

Focused sweeps and custom queries:

```sh
# Focus on a single domain (all | audio | vision | document)
node "$helper/discover.mjs" --out "$out" --focus audio --top 3

# Target a specific obscure job
node "$helper/discover.mjs" --out "$out" --query "dewarp" --top 3

# Deterministic offline replay of a captured snapshot
node "$helper/discover.mjs" --out "$out-replay" --fixture "$out/raw-sample.json" --top 3
```

Run offline unit tests before or after modifying any discovery script:

```sh
node --test .agents/skills/discover-models/scripts/discover.test.mjs
```

## Make the decision first

For a saved sample, run `node "$helper/discover.mjs" --fixture "$out/raw-sample.json" --json --top 1`. Read the proposed result, how to check it, the pipeline tag, matched words, weight and code labels, selected bytes and next action. The score ranks candidates only after the following checks. A sample can yield zero briefs.

- **Candidate** means worth checking against pinned sources. A job match is a hypothesis. Require one useful saved result a person can inspect and a practical headless handoff. If a current tool already solves it, compare engines privately instead.
- **Review** means hold. Resolve each listed gap before trial. Examples include uncertain terms, missing revision, unknown input, incompatible output, custom code, uncertain graph sets, conversion and retired overlap. A GitHub code license never supplies missing weight rights.
- **Rejected** means skip this proposal. Keep the existing workflow or look for a local alternative. Never switch to a hosted service.

Record a short decision outside Git. Cite the revision and source section for each fact. Mark unknowns explicitly. Use a fresh output directory per sample.

| Question | Evidence to record before recommending a trial |
| --- | --- |
| Who needs this? | Input, useful saved result, a visible or audible check, and the improvement over the current workflow. |
| May we use it? | Separate weight, code and upstream terms, redistribution, restrictions and required notices. A clean metadata label still needs full text review. |
| What does it accept? | Card example and preprocessing, language or domain, channels and sample rate or dimensions, length limits, required extra inputs and actual outputs. Separate model tensors from proposed file decoders. Name one unsupported case. |
| Can it run locally? | Selected graph, sidecars and support bytes, opset or custom operators and conversion needs. Size tiers only prioritize trials. Leave working memory, latency and browser support untested here. |
| What if it fails? | Specify the local CPU/WASM baseline, original pinned file if compact delivery fails, and a safe stop preserving the input if neither works. Later trials must reopen the result and compare a synthetic positive and hard negative, including fallback. |

## Outputs

Every `--out <dir>` run writes four clean artifacts outside Git:

1. `raw-sample.json` — exact captured public metadata snapshot from HF, GitHub, and papers for reproducible offline replay.
2. `candidates.json` — full structured evaluation of every unified candidate (shortlist including holds, top picks, and rejected items with exact rejection reasons).
3. `report.md` — concise review report with source stats, top-candidates summary table, detailed evidence cards, rejected candidates table with reasons, and embedded briefs.
4. `briefs/<rank>-<slug>.md` — standalone draft `new-tool` briefs answering all seven product rules and providing the exact `new-tool` intake command.

## Screening gates

1. **Obscure single-job utility.** The model's declared input has to fit the job. A face anti-spoofing model never fills an audio job. Prefer concrete file-to-file transformations where a chat text reply falls short and a person gets a verifiable file back (e.g., room dereverberation, document dewarp/layout/table/formula extraction, sound-event timestamps, pitch-to-MIDI, motion deblur, low-light enhancement, depth maps, photo colorization, privacy face blur). Reject generic chat LLMs, massive diffusion/video generators, benchmark collections, and vague wrappers.
2. **License hygiene.** Mirror `.agents/skills/new-tool/scripts/intake.mjs` and `docs/open-model-strategy.md`:
   - **Blocked:** private, gated, or disabled HF repos; non-commercial (`nc`, `cc-by-nc`, `non-commercial`), proprietary, geo-restricted or research-only terms.
   - **Review:** missing, dual, or non-standard licenses (`gpl`, `agpl`, `cc-by-sa`, `rail`, `openmdw`, `llama`, `other`) and any `license_name`, `license_link`, `base_model`, or `datasets` card fields. Always verify full pinned license text before downloading weights.
   - **Copyleft hidden by a permissive label:** a YOLO version number or `ultralytics` in the name, tags or files holds the candidate at `copyleft-review`, whatever its card says.
   - **Clean:** single standard commercial-permissive license matching `new-tool/scripts/intake.mjs` (`mit`, `apache-2.0`, `bsd-3-clause`, `bsd-2-clause`, `cc0-1.0`).
3. **Exact byte accounting.** Sum only the smallest viable portable runtime set (single graph or encoder+decoder pair) plus required `.onnx_data` external tensors and tokenizer/config support files. Count every stage of a multi-graph model, such as backbone + head. Never double-count mutually exclusive precision variants (`fp32`, `fp16`, `q8`, `q4`). When graph names differ for no known reason, the report says the size may be low. Flag single assets above Cloudflare's 25 MiB limit as requiring `models.tooldrawer.app` mirrored delivery.
4. **Local feasibility tiers:**
   - `size-fit-phone` — portable ONNX bundle up to 80 MiB (headroom under iOS Safari's ~600–800 MiB Jetsam ceiling; physical phone test still required).
   - `size-fit-desktop` — portable ONNX bundle 80–350 MiB (test desktop CPU/WASM and CLI first; run `shrink-model` and physical phone checks before mobile rollout).
   - `bundle-review` — incomplete sizes, ambiguous stages, architecture-specific graphs or release assets without a verified bundle.
   - `conversion-needed` — safetensors/tflite/wasm up to 350 MiB without ONNX export yet.
   - `cli-or-shrink-first` — 350–900 MiB; check lossless delivery or a desktop CLI baseline first.
   - `pro-or-too-large` / `blocked-pickle` / `unverified-no-weights` — rejected for Free Local tier (paper-only without released weights, pickle-only checkpoints without safe conversion, or multi-GB weights).
5. **Live and retired overlap.** Reads `src/tools/drawers.js`, `src/tools/tool-names.js` (including `RETIRED`), and `src/tools/model-files.json` live from the checkout:
   - `existing-overlap` — rejected as a duplicate *new tool* (log as a potential engine upgrade for the existing tool instead).
   - `retired-overlap` — held for review until the implementer checks `git log` for the original retirement reason before rebuilding.

## Human judgment pass after running the script

Automated screening narrows a fresh multi-source sample quickly, but before handing any brief to `new-tool`, the reviewing agent must:

1. Open the pinned HF model card / GitHub README / paper abstract for the top three candidates and verify the inferred job matches what the weights actually output (watch for mislabeled tags, domain-narrow fine-tunes, or multi-model pipelines missing an unlisted stage).
2. Confirm no hidden upstream license restriction exists in `LICENSE`, `NOTICE`, or `base_model` terms.
3. Verify the proposed two-tool composition passes a real compatible file format within both tools' hard limits.
4. Explicitly record what remains unverified (actual ONNX operator compatibility, latency, peak RSS, and real-output quality on synthetic + hard-negative inputs).
