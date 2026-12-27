"""Offline FLUX projection screen. No model or image output."""
import argparse
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "flux-quant"))
from packed import FORMAT, META, PINS, Source, digest, pack, unpack

MATRICES = (
    "model.layers.0.self_attn.q_proj.weight",
    "model.layers.26.mlp.down_proj.weight",
    "x_embedder.weight",
    "transformer_blocks.4.ff.linear_out.weight",
    "single_transformer_blocks.19.attn.to_out.weight",
    "proj_out.weight",
)
SEED = 20261226
PROBES = 32
ROWS = 8


def relative_l2(reference, trial):
    baseline = np.linalg.norm(reference)
    if not np.isfinite(baseline) or baseline == 0:
        raise ValueError("undefined relative error")
    error = np.linalg.norm(trial - reference) / baseline
    if not np.isfinite(error):
        raise ValueError("invalid trial")
    return float(error)


def measure(weights, inputs):
    original = weights.astype(np.float64)
    reference = inputs @ original.T
    results = {}
    for bits in (8, 4):
        payload = pack(weights, bits)
        candidate = unpack(payload, bits).reshape(weights.shape).astype(np.float64)
        outputs = inputs @ candidate.T
        errors = [relative_l2(a, b) for a, b in zip(reference, outputs, strict=True)]
        results[f"q{bits}"] = dict(
            bytes=len(payload), sha256=digest(payload),
            weightRelativeL2=relative_l2(original, candidate),
            projectionMean=float(np.mean(errors)),
            projectionP95=float(np.percentile(errors, 95, method="linear")),
            projectionMax=max(errors),
        )
    return results


def sample(source, name):
    (height, width), dtype, path, _, size = META[name]
    if dtype != "BF16" or height < 3 * ROWS or not 0 < width <= 12288 or width % 64:
        raise ValueError("unexpected matrix dimensions or precision")
    starts = [0, (height - ROWS) // 2, height - ROWS]
    weights = np.vstack([next(source.rows(name, start, ROWS)) for start in starts])
    if weights.shape != (3 * ROWS, width):
        raise ValueError("incomplete sample")
    rng = np.random.Generator(np.random.PCG64([SEED, width]))
    inputs = rng.standard_normal((PROBES, width))
    return dict(name=name, sourceSha256=PINS["files"][path]["sha256"],
                starts=starts, width=width, sampleBF16Bytes=weights.size * 2,
                fullMatrixPayloadEstimate=dict(bf16=size, q8=size // 128 * 68, q4=size // 128 * 36),
                **measure(weights, inputs))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cached-samples", action="store_true", required=True,
                        help="read verified local blocks and test lossy copies in memory")
    parser.parse_args()
    source = Source()
    report = dict(kind="synthetic-linear-projections", renderedImages=0,
                  revision=PINS["revision"], format=FORMAT, numpy=np.__version__,
                  seed=SEED, probes=PROBES, rowsPerWindow=ROWS,
                  matrices=[sample(source, name) for name in MATRICES])
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
