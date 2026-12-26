"""Offline CPU diagnostics on complete projections, followed by tiny VAE probes."""
from math import prod, sqrt
import json
import re

import numpy as np

from packed import META, PINS, Source, convert, pack, unpack

LAYERS = [
    "model.layers.0.self_attn.q_proj", "model.layers.13.mlp.gate_proj",
    "model.layers.26.mlp.down_proj", "model.layers.26.self_attn.v_proj",
    "x_embedder", "context_embedder", "transformer_blocks.0.attn.to_q",
    "transformer_blocks.4.ff.linear_out", "single_transformer_blocks.9.attn.to_qkv_mlp_proj",
    "single_transformer_blocks.19.attn.to_out", "proj_out",
    "post_quant_conv", "decoder.conv_in", "decoder.mid_block.attentions.0.to_q",
    "decoder.up_blocks.2.resnets.1.conv2", "decoder.conv_out",
]


def component(name):
    if name.startswith("model."):
        if name == "model.embed_tokens.weight" or (
            (m := re.match(r"model.layers\.(\d+)\.", name)) and int(m[1]) < 27
        ):
            return "text"
    elif name.startswith(("decoder.", "post_quant_conv.", "bn.")):
        return "decoder"
    elif META[name][2].startswith("transformer/"):
        return "denoiser"
    return None


def budget():
    cold = sum(f["bytes"] for f in PINS["files"].values())
    tokenizer = PINS["files"]["tokenizer/tokenizer.json"]["bytes"]
    sizes = {}
    for name, (shape, dtype, _, _, size) in META.items():
        key = component(name)
        if not key or dtype != "BF16":
            continue
        row = sizes.setdefault(key, dict(bf16=0, q8=0, q4=0))
        row["bf16"] += size
        for bits in (8, 4):
            amount = size
            if len(shape) > 1:
                if prod(shape) % 64 or prod(shape[1:]) % 32:
                    raise ValueError(name)
                amount = prod(shape) // 64 * (4 + bits * 8)
            row[f"q{bits}"] += amount
    totals = {k: tokenizer + sum(row[k] for row in sizes.values()) for k in ("bf16", "q8", "q4")}
    for k in ("q8", "q4"):
        totals[k + "_bf16_decoder"] = totals[k] - sizes["decoder"][k] + sizes["decoder"]["bf16"]
    return dict(manifest=cold, tokenizer=tokenizer, used=sizes, payloadOnly=totals)


def squared(x):
    return float(np.sum(x * x, dtype=np.float64))


def conditioning(source):
    """Two short paths where we can reproduce the inputs without full inference."""
    ids = [0, 11, 198, 500, 1234, 4095, 8192, 16383, 32768, 65535, 90000,
           129000, 151643, 151644, 151645, 151935]
    embeddings = np.concatenate([next(source.rows("model.embed_tokens.weight", i, 1)) for i in ids])
    norm = next(source.rows("model.layers.0.input_layernorm.weight")).ravel()
    # engine.js four-step schedule at 512 pixels
    n = (512 // 16) ** 2
    a = 0.0000873809524 * n + 1.89833333
    b = 0.00016927 * n + 0.45666666
    shift = np.exp(a - 6 * (b - a) / 190)
    t = np.array([1., .75, .5, .25])
    sigma = shift / (shift + 1 / t - 1)
    angle = 1000 * sigma[:, None] * 10000 ** (-np.arange(128) / 128)
    time = np.concatenate([np.cos(angle), np.sin(angle)], axis=1).astype(np.float32)

    def run(bits):
        def simulated(w):
            return unpack(pack(w, bits), bits).reshape(w.shape) if bits else w

        def linear(x, name):
            return np.concatenate([x @ simulated(w).T for w in source.rows(name + ".weight")], axis=1)

        x = simulated(embeddings)
        y = x / np.sqrt((x * x).mean(axis=1, keepdims=True) + 1e-6) * norm
        q = linear(y, "model.layers.0.self_attn.q_proj")
        h = time
        for i in (1, 2):
            h = linear(h, f"time_guidance_embed.timestep_embedder.linear_{i}")
            h = h / (1 + np.exp(-h))
        return dict(embeddings=x, firstQuery=q, timeEmbedding=h,
                    singleStreamModulation=linear(h, "single_stream_modulation.linear"))

    ref = run(None)
    return {f"q{bits}": {key: sqrt(squared(value - ref[key]) / squared(ref[key]))
                         for key, value in run(bits).items()} for bits in (8, 4)}


def probe(source, name, bits):
    width = prod(META[name][0][1:])
    inputs = np.random.default_rng(2601).standard_normal((16, width), dtype=np.float32)
    weight = error = worst = 0.
    outputs, predictions = [], []

    def measure(x, y):
        nonlocal weight, error, worst
        delta = x - y
        weight += squared(x)
        error += squared(delta)
        worst = max(worst, float(np.abs(delta).max()))
        outputs.append(inputs @ x.T)
        predictions.append(inputs @ y.T)

    info = convert(source, name, bits, lambda data: None, observe=measure)
    ref, test = (np.concatenate(rows, axis=1) for rows in (outputs, predictions))
    delta = ref - test
    rel = np.linalg.norm(delta, axis=1) / np.linalg.norm(ref, axis=1)
    return dict(name=name, component=component(name), bits=bits, bf16=META[name][4],
                packed=info["bytes"], sha256=info["sha256"], decoded=info["decoded"],
                parts=len(info["parts"]), weightRelativeL2=sqrt(error / weight),
                weightMaxAbs=worst, projectionRelativeL2=sqrt(squared(delta) / squared(ref)),
                projectionMean=float(rel.mean()), projectionP95=float(np.percentile(rel, 95)),
                projectionWorst=float(rel.max()), projectionMaxAbs=float(np.abs(delta).max()))


if __name__ == "__main__":
    source = Source()
    report = dict(revision=PINS["revision"], status="review", budget=budget(),
                  conditioningRelativeL2=conditioning(source),
                  projections=[probe(source, name + ".weight", bits)
                               for name in LAYERS for bits in (8, 4)])
    from decoder import sensitivity
    report["decoder"] = sensitivity(source)
    print(json.dumps(report, indent=2, allow_nan=False))
