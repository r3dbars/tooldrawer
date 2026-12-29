"""Look inside an ONNX file for what breaks in a browser, and make small safe edits.

  python graph.py inspect model.onnx [--dim batch=1 --dim samples=16000]
  python graph.py prepare model.onnx out.onnx [--dim batch=1]   # fix sizes, fold constants
  python graph.py tap model.onnx tapped.onnx [--count 24] [--after NODE --before NODE]

inspect lists the graph's risks, each with a next step. Which operations the graphics
card really runs is asked of the runtime itself by match-model, not guessed here.
tap adds layer results as outputs, so match-model --trace can name the first wrong layer.
"""
import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto as T, helper, shape_inference

sys.path.insert(0, str(Path(__file__).parent))
from failures import advise  # noqa: E402

MIB = 1024 ** 2
BINDING = 128 * MIB     # the storage buffer size every WebGPU device must allow
WIDTH = {T.FLOAT: 4, T.FLOAT16: 2, T.BFLOAT16: 2, T.DOUBLE: 8, T.INT64: 8, T.INT32: 4, T.INT8: 1, T.UINT8: 1, T.BOOL: 1, T.INT4: .5, T.UINT4: .5}


def fix_dims(model, dims):
    for value in model.graph.input:
        for dim in value.type.tensor_type.shape.dim:
            if dim.dim_param in dims:
                dim.dim_value = dims[dim.dim_param]
    del model.graph.value_info[:]
    return model


def sizes(model):
    """Bytes of each tensor whose size is known, after shape inference."""
    try:
        graph = shape_inference.infer_shapes(model, data_prop=True).graph
    except Exception:
        graph = model.graph
    known, unknown = {}, []
    for value in [*graph.input, *graph.value_info, *graph.output]:
        kind = value.type.tensor_type
        dims = [d.dim_value if d.HasField("dim_value") else None for d in kind.shape.dim]
        if None in dims or not kind.elem_type:
            unknown.append(value.name)
        else:
            known[value.name] = int(np.prod(dims, dtype="f8") * WIDTH.get(kind.elem_type, 4))
    return known, unknown


def peak(model, known):
    """The most layer results alive at once, in file order. Weights are not in it."""
    last = {}
    for i, node in enumerate(model.graph.node):
        for name in node.input:
            last[name] = i
    for value in model.graph.output:
        last[value.name] = len(model.graph.node)
    alive, most, ending = 0, 0, defaultdict(list)
    for name, i in last.items():
        ending[i].append(name)
    weights = {t.name for t in model.graph.initializer}
    alive = sum(known.get(v.name, 0) for v in model.graph.input if v.name not in weights)
    for i, node in enumerate(model.graph.node):
        alive += sum(known.get(n, 0) for n in node.output if n in last)
        most = max(most, alive)
        alive -= sum(known.get(n, 0) for n in ending[i] if n not in weights)
    return int(most)


def inspect(path, dims=None):
    model = fix_dims(onnx.load(path), dims or {})
    ops = Counter((n.domain + "." if n.domain not in ("", "ai.onnx") else "") + n.op_type for n in model.graph.node)
    weights = {t.name: int(np.prod(t.dims, dtype="f8") * WIDTH.get(t.data_type, 4)) for t in model.graph.initializer}
    known, unknown = sizes(model)
    names = {t.name for t in model.graph.initializer}
    risks = []

    def risk(code, detail):
        risks.append({"code": code, "detail": detail, "next": advise("graph", code)})

    io = [*model.graph.input, *model.graph.output]
    if any(v.type.tensor_type.elem_type == T.DOUBLE for v in io) or any(t.data_type == T.DOUBLE for t in model.graph.initializer):
        risk("float64", "64-bit floats")
    wide = [v.name for v in io if v.type.tensor_type.elem_type == T.INT64 and v.name not in names]
    if wide:
        risk("int64-io", ", ".join(wide))
    free = sorted({d.dim_param for v in model.graph.input for d in v.type.tensor_type.shape.dim if d.dim_param})
    if free:
        risk("free-size", ", ".join(free))
    for code, kinds in {"control-flow": {"If", "Loop", "Scan"}, "sequence": {"SequenceConstruct", "SplitToSequence", "ConcatFromSequence", "SequenceAt"},
                        "random": {"RandomNormal", "RandomUniform", "RandomNormalLike", "RandomUniformLike", "Multinomial", "Bernoulli"},
                        "data-sized": {"NonZero", "NonMaxSuppression", "Unique", "Compress"}, "fourier": {"DFT", "STFT"}}.items():
        hit = [o for o in ops if o in kinds]
        if hit:
            risk(code, ", ".join(hit))
    custom = [o for o in ops if "." in o and not o.startswith("com.microsoft.")]
    if custom:
        risk("custom-operator", ", ".join(custom))
    big = [n for n, b in {**known, **weights}.items() if b > BINDING]
    if big:
        risk("large-buffer", ", ".join(big[:5]))
    total = sum(weights.values())
    if any(t.data_location == T.EXTERNAL for t in model.graph.initializer):
        risk("side-file", "weights live in a second file")
    if total > 2_000 * MIB:
        risk("over-2gb", f"{total / MIB:.0f} MiB of weights")
    return {"opset": max(o.version for o in model.opset_import if o.domain in ("", "ai.onnx")), "nodes": sum(ops.values()), "operations": dict(ops.most_common()),
            "parameters": int(sum(np.prod(t.dims, dtype="f8") for t in model.graph.initializer)), "weightBytes": int(total),
            "peakLayerBytes": peak(model, known) if not unknown else None, "unknownSizes": len(unknown), "risks": risks}


def prepare(path, out, dims):
    import onnxruntime as ort
    fixed = str(out) + ".fixed"
    onnx.save(fix_dims(onnx.load(path), dims), fixed)
    options = ort.SessionOptions()
    options.log_severity_level = 3
    # Basic only: the next levels write operations that belong to one kind of processor.
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    options.optimized_model_filepath = str(out)
    ort.InferenceSession(fixed, options, providers=["CPUExecutionProvider"])
    Path(fixed).unlink()


def tap(path, out, count=24, after=None, before=None):
    model = onnx.load(path)
    nodes = list(model.graph.node)
    names = [n.output[0] for n in nodes]
    low = names.index(after) + 1 if after else 0
    high = names.index(before) + 1 if before else len(nodes)
    inferred = shape_inference.infer_shapes(model)
    kinds = {v.name: v.type.tensor_type.elem_type for v in inferred.graph.value_info}
    have = {v.name for v in model.graph.output}
    options = [n for n in names[low:high] if kinds.get(n) in (T.FLOAT, T.FLOAT16) and n not in have]
    step = max(1, -(-len(options) // count))
    chosen = options[::-1][::step][::-1]
    for name in chosen:
        model.graph.output.append(helper.make_tensor_value_info(name, kinds[name], None))
    onnx.save(model, out)
    return {"layers": chosen, "of": len(options), "operations": {n.output[0]: n.op_type for n in nodes if n.output[0] in chosen}}


def dims_of(items):
    return {k: int(v) for k, v in (item.split("=", 1) for item in items)}


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("action", choices=["inspect", "prepare", "tap"])
    args.add_argument("model")
    args.add_argument("out", nargs="?")
    args.add_argument("--dim", action="append", default=[])
    args.add_argument("--count", type=int, default=24)
    args.add_argument("--after")
    args.add_argument("--before")
    a = args.parse_args()
    if a.action != "inspect" and not a.out:
        args.error("name the file to write")
    if a.action == "inspect":
        print(json.dumps(inspect(a.model, dims_of(a.dim)), indent=2))
    elif a.action == "prepare":
        prepare(a.model, a.out, dims_of(a.dim))
        print(json.dumps(inspect(a.out), indent=2))
    else:
        print(json.dumps(tap(a.model, a.out, a.count, a.after, a.before), indent=2))
