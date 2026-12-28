---
name: discover-models
description: Discover obscure local models across Hugging Face, GitHub and papers for ToolDrawer. Run an on-demand daily search with private history, deduplicate results, and review rights, file sizes, portability and tool overlap. Replay a capture offline.
---

# Discover Models (On-Demand)

Find under-the-radar, single-job open-weight models across **Hugging Face**, **GitHub**, and **papers** (Hugging Face Daily Papers + arXiv) that fit ToolDrawer's free on-device philosophy, then produce metadata evidence and conditional trial briefs for `.agents/skills/new-tool/SKILL.md`.

## Operating rules

- **On-demand only.** Run only when asked. Never create cron jobs, launchd timers, GitHub Actions schedules, or background polling loops.
- **Metadata only — zero weight downloads.** Inspect public APIs (`?blobs=true`, GitHub repo/release metadata, arXiv Atom feeds, HF Daily Papers) without downloading model weights, executing remote code, or deserializing pickle files.
- **Keep evidence outside Git.** Write all raw snapshots, JSON evaluations, reports, and briefs to an external scratch or lab directory. The CLI refuses output paths inside the repository.
- **No external writes, spend, or personal data.** Use anonymous public requests with a generic client name. The reader ignores local credentials and refuses HTTP redirects. Check harvest warnings for missing coverage.
- **Do not duplicate downstream skills.** Stop at metadata screening and a conditional `new-tool` brief. Hand off actual prototyping to `.agents/skills/new-tool/SKILL.md` and transfer compression to `.agents/skills/shrink-model/SKILL.md`.
- **Read ToolDrawer guides first.** Ground every brief in `AGENTS.md`, `docs/app-design.md` (the seven agent-first product rules), `docs/component-guide.md`, `docs/tool-quality.md`, `docs/new-tool-playbook.md`, and `docs/open-model-strategy.md`.

## Quick run

Work from the repository root with Node.js 24+. To run a single daily search, reuse one private directory outside Git. Each invocation covers the UTC date when the command starts.

```sh
helper=.agents/skills/discover-models/scripts
root="$HOME/td-discovery"
node "$helper/discover.mjs" --daily "$root"
```

Open the printed report first. The `daily` pack searches recently modified ONNX listings across several specialist jobs, GitHub repositories and papers. Search budgets favor unseen sources and revised Hub models. Review warnings and coverage before drawing conclusions. A search is a sample.

- To skip earlier research, add `--exclude "$root/prior.txt"` on each daily run. Use one entry per line, such as `example/model`, `gh:example/repo`, `paper:2601.12345` or `job:document-layout`. Blank lines and lines beginning with `#` are ignored. Exclusions stay local. Use public terms only in `--query`, which goes to the search services.
- `YYYY-MM-DD/queue.json` groups new and updated candidates and holds by job. It keeps one lead with alternative keys, source links, rights declarations, selected files and remaining checks. Only candidates can get briefs. `--top` limits briefs, and the defaults inspect up to 18 Hub models, 10 GitHub repositories and 16 papers. Adjust with `--hf-limit`, `--gh-limit` and `--paper-limit`.
- Keep each dated directory intact. The next run checks the saved history, including rejections. It compares source IDs, revisions and decision evidence, ignoring popularity alone. Cross-repository graph matches require published SHA-256 values for every selected ONNX graph and external tensor. Equal sizes, common upstream models and shared papers alone never establish identity.
- Check `candidates.json` for repeats, exclusions, duplicate links and changes to rejected entries. A changed license can remove an earlier candidate. A held job still needs human review. An interrupted or entirely failed harvest can be retried. An existing day is never replaced.

To reproduce a completed day, use the same checkout, its tool inventory and the original snapshot. The snapshot includes the search plan and matching prior history. This works offline without the original queue or exclusion file. Leave `--top` unchanged for identical output.

```sh
day=$(date -u +%Y-%m-%d)
out=$(mktemp -d "$HOME/td-replay.XXXXXX")
node "$helper/discover.mjs" --fixture "$root/$day/raw-sample.json" --out "$out"
```

For a separate search on the same day, use a fresh empty directory for each run. Available packs are `all`, `audio`, `vision`, `document` and `daily`. A custom query replaces the pack's search terms.

```sh
node "$helper/discover.mjs" --out "$(mktemp -d "$HOME/td-audio.XXXXXX")" --focus audio
node "$helper/discover.mjs" --out "$(mktemp -d "$HOME/td-query.XXXXXX")" --query "dewarp"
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

1. `raw-sample.json` — the selected public metadata, source plan and warnings for offline replay.
2. `candidates.json` — full structured evaluation of every unified candidate (shortlist including holds, top picks, and rejected items with exact rejection reasons).
3. `report.md` — concise review report with source stats, top-candidates summary table, detailed evidence cards, rejected candidates table with reasons, and embedded briefs.
4. `briefs/<rank>-<slug>.md` — standalone draft `new-tool` briefs answering all seven product rules and providing the exact `new-tool` intake command.

## Screening gates

1. **Obscure single-job utility.** The model's declared input has to fit the job. A face anti-spoofing model never fills an audio job. Prefer concrete file-to-file transformations where a chat text reply falls short and a person gets a verifiable file back (e.g., room dereverberation, document dewarp/layout/table/formula extraction, sound-event timestamps, pitch-to-MIDI, motion deblur, low-light enhancement, depth maps, photo colorization, privacy face blur). Reject generic chat LLMs, massive diffusion/video generators, benchmark collections, and vague wrappers.
2. **License hygiene.** Mirror `.agents/skills/new-tool/scripts/intake.mjs` and `docs/open-model-strategy.md`:
   - **Blocked:** private, gated, or disabled HF repos; non-commercial (`nc`, `cc-by-nc`, `non-commercial`), proprietary, geo-restricted or research-only terms.
   - **Review:** missing, dual, or non-standard licenses (`gpl`, `agpl`, `cc-by-sa`, `rail`, `openmdw`, `llama`, `other`) and any `license_name`, `license_link`, `base_model`, or `datasets` card fields. Always verify full pinned license text before downloading weights.
   - **Not offered:** copyleft and any label new-tool cannot clear, such as `other` or `openrail`. Each would stop a build for a person's decision after hours of work. They stay in the report under rejected candidates with the reason.
   - **Copyleft hidden by a permissive label:** a YOLO version number or `ultralytics` in the name, tags or files marks the candidate `copyleft-review` and keeps it out of the queue, whatever its card says.
   - **Clean:** single standard permissive label matching `new-tool/scripts/intake.mjs` (`mit`, `apache-2.0`, `bsd-3-clause`, `bsd-2-clause`, `cc0-1.0`). Check independent license tags, base models, declared datasets and evaluation references under `license.rights`. Redistribution remains unverified even with a clean label.
3. **Selected file sizes.** Count the smallest measured portable graph per recognized stage, external tensors and matching support files. Missing sizes stay unknown. Ambiguous variants, incomplete stages, adapter dependencies and architecture-specific exports need review. Check the pinned card for required preprocessing, other graphs and recommended versions. A measured sum covers only the selected files. Transfer size, working memory and operator support still need trials. Flag single assets above 25 MiB for a delivery review.
4. **Local feasibility tiers:**
   - `size-fit-phone` — portable ONNX bundle up to 80 MiB (headroom under iOS Safari's ~600–800 MiB Jetsam ceiling; physical phone test still required).
   - `size-fit-desktop` — portable ONNX bundle 80–350 MiB (test desktop CPU/WASM and CLI first; run `shrink-model` and physical phone checks before mobile rollout).
   - `bundle-review` — incomplete sizes, ambiguous stages, architecture-specific graphs or release assets without a verified bundle.
   - `conversion-needed` — safetensors/tflite/wasm up to 350 MiB without ONNX export yet. Held until [convert-model](../convert-model/SKILL.md) makes a matching ONNX file.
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
