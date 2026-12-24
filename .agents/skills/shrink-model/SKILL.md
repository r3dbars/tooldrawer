---
name: shrink-model
description: Compare ways to reduce a ToolDrawer model download from a Hugging Face ID, URL or pinned local artifact. Run lossless and lossy experiments including quantization, GPTQ, TDK1, pruning, distillation, lazy delivery and cache replay. Use standalone or during model onboarding before changing delivery.
---

# Shrink a model

Return a JSON report and a recommendation to the caller. Keep the current model usable. Read AGENTS.md, docs/model-compression.md (especially prior failures and host limits), docs/model-delivery.md and docs/tool-quality.md. For a new task use docs/new-tool-playbook.md and docs/app-design.md to identify the input, result, check and exported file. Keep the same headless workflow. For example, a folder of photos can pass transparent PNGs from cutout to upscale without choosing a codec.

## Intake and run

Use Node 24 or 26 from the repo root. Put request JSON next to synthetic or approved public fixtures **outside Git**, in a private scratch directory with room for caches. A caller can supply this object or describe the same fields in prose.

```json
{
  "model": "https://huggingface.co/onnx-community/ormbg-ONNX",
  "task": "cutout",
  "devices": ["desktop-cpu", "iphone"],
  "sweep": true,
  "calibration": ["/absolute/path/to/calibration.png"],
  "fixtures": ["/absolute/path/to/product.png"],
  "alphaChecks": [[[10, 10, 0], [120, 140, 255]]],
  "port": 9431
}
```

- Set optional `revision` to a full commit and `file` to a repository-relative filename. Short IDs use onnx-community. The script reads src/tools/model-files.json and defaults to its largest file. Select the actual runtime variant explicitly for multi-file models. Repeat for required sidecars and external tensors. A largest-file comparison cannot establish total first-use savings.
- For other HF links resolve the revision from the model page or HF API (`https://huggingface.co/api/models/OWNER/NAME?blobs=true`). Check license, task, runtime and sizes. Choose one compatible data file, pin the returned commit and LFS SHA-256, and obtain the matching file from that immutable revision in scratch space. Supply `local`, `file`, `revision` and `sha256`. Never run remote code or deserialize pickle. If access, rights, pins or a suitable fixture are missing, identify the missing evidence. Never substitute a different owner's identically named model.
- The script uses local bytes only, defaulting to `~/.cache/tooldrawer/<sha256>.bin`. It buffers files up to 384 MiB. For bigger models use streaming codecs with bounded memory. Keep outputs, reports, activation data, compact files and weights outside Git.
- For the built-in desktop CPU cutout proof install package dependencies per AGENTS.md. Pick an unused allowed loopback port. Supply upright PNGs and per-image arrays of [x, y, expected alpha] using 0 or 255. Include interior details, holes and background. Use the full sweep by default when comparing techniques. Set `sweep` to false for a transport-only run. Omit the port for file screening alone.

## Full experiment

The included weight builder targets the pinned OR-MBG Q8 graph. Other models get the three lossless trials. For a different model implement the matching graph transform, training input and task scorer before claiming full coverage. Report unsupported methods as pending. Never pass a different graph through the OR-MBG builder.

Use a private Python 3.12 environment and Node dependencies from the repo setup. Allow about 1 GB scratch space per run and several GB RAM. Run sequentially in a shared heavy-job slot. Supply separate calibration images and held-out fixtures. The runner rejects duplicate bytes. Keep near duplicates, tuning images and related crops out of evaluation. Use a representative independent set for a decision.

```sh
S=.agents/skills/shrink-model/scripts
python3.12 -m venv "$LAB/env"
"$LAB/env/bin/python" -m pip install -r "$S/requirements.txt"
PATH="$LAB/env/bin:$PATH" npm run loop:slot -- run --owner shrink-model -- node "$S/compare.mjs" "$REQUEST"
```

The sweep builds actual ONNX files, measures the HTTP body to a fresh CLI process per candidate and reopens every PNG. The test child sets a process-local digest and byte count for locally generated candidates. Nothing writes to the tracked manifest. Compare these controlled pairs.

- **Quantized vs mixed** rounds Q8 codes to multiples of four about their zero point, first on all convolutions and then only on tensors with at least 500,000 codes. Storage stays Q8 after decoding.
- **Mixed vs GPTQ** holds the grid fixed and adds activation-based error compensation within 36-column blocks. Calibration also supplies soft teacher targets to a tiny two-layer color student. This intentionally cheap distillation baseline cannot learn object geometry.
- **GPTQ vs TDK** tests the same reconstructed weights with gzip and the repository TDK1 decoder. Require exact reconstruction and matching exports. The test adapter handles TDK before CLI verification. A separate isolated CLI fetchAsset test injects compact metadata in memory, verifies offline reuse, corrupts the packed payload and requires fallback to the original pin.
- **Pruned** physically removes the lowest mean absolute weight channels on eligible concatenation paths and slices the corresponding next-layer inputs.
- **Lazy** runs the existing flat-background path offline with an empty cache. Judge it only on eligible artwork. **Warm** reopens the verified cache in a new process. Neither savings figure applies to a cold photo.
- **Quality** compares alpha MAE, reference boundary MAE, foreground IoU, missing foreground pixels and expected probes. Review worst images over light and dark backgrounds. Check the baseline against ground truth too. Set acceptance thresholds before tuning. A smaller exact-output candidate is shortlisted automatically. Keep lossy options under review unless independent evidence supports the trade.

Include `targets` as an array of RGBA PNG paths in fixture order when ground truth is available. Alpha represents the desired foreground. The judge checks each saved PNG digest, compares with the targets and ranks smaller general-purpose candidates that preserve or improve every image on IoU, alpha error, boundary error and previously correct probes. This conservative rule can reject minor differences. Inspect the paired scores. For later rescoring run `node "$S/judge.mjs" "$REPORT" /absolute/path/to/target-1.png /absolute/path/to/target-2.png` with one target per fixture. It writes judged.json beside the report.

In a sweep, `runs[0]` holds the transport and recovery proof on the first fixture. `baseline.outputs` and each weight candidate's `outputs` cover the full set. Index 0 includes cold download and session creation. Later entries reuse the session. Check each candidate for blocked errors. Never treat a successful process exit as quality acceptance.

For file screening or transport alone run the following commands.

```sh
node .agents/skills/shrink-model/scripts/compare.mjs "$REQUEST"
node --test .agents/skills/shrink-model/scripts/compare.test.mjs
```

Read stdout or `comparison-*/report.json` beside the request. A blocked run exits 1. Treat input files and reports as private. The report includes the evidence directory, pins, baseline, candidates, shortlist, device gates, limitations and recommendedVariant. Each runs entry records gzip, br, warm and bad cases with HTTP body downloadBytes, cutout latencyMs through export, child peakMemoryBytes (process RSS), requests, hashes and output paths. File-only measurements have no app timing or memory. Return missing metrics as null or pending. Preserve the raw report and add any further proof in a separate decision JSON referencing it.

## Choose the next experiment

1. Compare against the actual preferred path including existing compact delivery. Track total cold bytes through first usable result, optional downloads and offline warm bytes separately. Defer unused voices, language packs and alternate backends first. Reuse verified cache entries across repeat calls. Include decoder/runtime overhead and retries. Never add sizes of mutually exclusive variants.
2. The quick screen verifies exact decoded hashes for gzip 9, Brotli 6 and Zstd 9. For finalists repeat with the stronger settings in docs/model-compression.md. A smaller file only earns a trial. Keep baseline if gains are marginal or decode, memory or reliability regress.
3. If still needed, inspect tensor dtypes and operator support. Compare an existing compatible Q8 export first for dense float weights. For already quantized models prioritize delivery. Only try coarser weights with an adequate judge. Freeze separate calibration, tuning and held-out sets. Measure sensitivity one module at a time, retain precision on sensitive paths and allocate fewer bits to tolerant layers. For cutout, test large bottleneck convolutions separately from boundary layers. Check mask IoU, alpha error, edges and false holes on light and dark backgrounds. For text check exact names, numbers and word errors. For speech check timing, pronunciation and listening separately.
4. Consider structured pruning only if removing channels reduces measured runtime or transfer on supported kernels. Consider distillation when smaller architectures are needed and training rights, resources and a teacher evaluation exist. Avoid unapproved compute or services. Never assume the research encoder is installed. For lossy compact files verify both packed and decoded pins and Python/JS agreement. Compare paired mean, p95 and worst cases to the shipped yardstick and repeat-run noise floor.

## Interpret proof

The cutout adapter routes the real CLI downloader to loopback with native HTTP content decoding at the gzip URL. Each sample uses a fresh process. It checks disk SHA, offline reuse, corrupt decoded bytes followed by raw retry, and reopened PNG and RGBA hashes. A desktop device pass covers execution only. Check the expected alpha samples and inspect the image yourself. A parity match can preserve a bad mask.

For other tasks build a matching adapter around the actual headless command with isolated caches and real exported fixtures. For browser claims use docs/browser-qa.md and docs/model-benchmarks.md in a heavy-job slot. Capture actual encoded body sizes, verify late-block corruption and retry separately from first-block fallback, and check the saved result. A benchmark that bypasses delivery cannot prove transfer. Repeat cold and warm runs before making speed claims. Test CPU first, then GPU with CPU fallback. Keep phones on CPU until physical proof per docs/device-qa.md. Track website, embedded host, CLI and physical device separately. Audit-tag live tests per AGENTS.md.

Return **blocked** for invalid evidence or failed integrity, **review** for missing gates or quality concerns, **pass** only for the explicitly tested scope. The script conservatively recommends baseline. Promote a candidate in the decision report only with meaningful measured savings, acceptable peak memory and latency, quality review and fallback on every target. No status authorizes uploads, manifest changes or release.

## Judge a lossy cutout trial

Freeze synthetic inputs, masks and split assignments before inspecting outputs. Use separate calibration, tuning and held-out examples. For each held-out image, compare the two reopened RGBA exports to the same independent grayscale truth PNG (8-bit, same dimensions, up to 16 million pixels). Install the package dependencies first.

```sh
node .agents/skills/shrink-model/scripts/masks.mjs "$TRUTH" "$BASELINE" "$CANDIDATE"
node --test .agents/skills/shrink-model/scripts/*.test.mjs
```

Keep the JSON with the input hash, variant pins and delivery evidence. The script thresholds alpha at 128 for IoU and pixel counts. It measures absolute alpha error on a 0–255 scale across the image and on both sides of horizontal and vertical truth transitions. Positive edgeChange means more error. Newly missing foreground and newly included background count regressions even when other pixels improve. Review each worst case on light and dark backgrounds. Check skinny objects and holes by region because an average can conceal their loss. This judge does not evaluate RGB, prove delivery or authorize promotion.
