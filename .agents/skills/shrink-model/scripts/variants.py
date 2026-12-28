"""Make smaller copies of any ONNX model. Every copy changes the weights.

  python variants.py model.onnx OUT --approved "his own words" [--only half,eight,mixed,four] [--keep NAME ...]

half   16-bit floats. Half the size and half the memory. Meant for a graphics card.
eight  8-bit weights with one scale per row, turned back into floats as the model loads.
       A quarter of the download. Memory stays close to the original's.
mixed  eight, but the first and last weights stay 32-bit. Most damage starts there.
four   4-bit weights for matrix products only. For models made mostly of those.

Writes OUT/<name>.onnx and OUT/variants.json. It decides nothing about quality: shrink.mjs
runs each copy against the original model's answers. build.py stays the tool for OR-MBG.
"""
import argparse
import gzip
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto as T, helper, numpy_helper

SMALL = 1024  # values. Biases, norms and tiny tables cost little and break first.


def weights_of(model):
    """{name: row axis} for float weights whose every use has a known row axis."""
    floats = {t.name: t for t in model.graph.initializer if t.data_type == T.FLOAT}
    axes, spoiled = {}, set()
    for node in model.graph.node:
        for i, name in enumerate(node.input):
            if name not in floats:
                continue
            dims = floats[name].dims
            axis = None
            if i == 1 and node.op_type == "Conv":
                axis = 0
            elif i == 1 and node.op_type == "ConvTranspose":
                axis = 1
            elif i == 1 and node.op_type == "MatMul" and len(dims) == 2:
                axis = 1
            elif i == 1 and node.op_type == "Gemm":
                flipped = any(a.name == "transB" and a.i for a in node.attribute)
                axis = 0 if flipped else 1
            elif i == 0 and node.op_type == "Gather" and len(dims) == 2:
                axis = 0
            if axis is None or axes.get(name, axis) != axis or np.prod(dims) < SMALL:
                spoiled.add(name)
            axes[name] = axis
    order = [n for node in model.graph.node for n in node.input if n in axes and n not in spoiled]
    return {n: axes[n] for n in dict.fromkeys(order)}


def eight(model, keep=()):
    rows = {n: a for n, a in weights_of(model).items() if n not in keep}
    tensors = {t.name: t for t in model.graph.initializer}
    nodes = []
    for name, axis in rows.items():
        value = numpy_helper.to_array(tensors[name])
        others = tuple(i for i in range(value.ndim) if i != axis)
        scale = np.abs(value).max(axis=others) / 127
        scale = np.where(scale == 0, 1, scale).astype("f4")
        shape = [-1 if i == axis else 1 for i in range(value.ndim)]
        code = np.clip(np.rint(value / scale.reshape(shape)), -127, 127).astype("i1")
        model.graph.initializer.remove(tensors[name])
        model.graph.initializer.extend([numpy_helper.from_array(code, name + "_q"), numpy_helper.from_array(scale, name + "_s"),
                                        numpy_helper.from_array(np.zeros(len(scale), "i1"), name + "_z")])
        nodes.append(helper.make_node("DequantizeLinear", [name + "_q", name + "_s", name + "_z"], [name], axis=axis, name=name + "_dq"))
    old = list(model.graph.node)
    del model.graph.node[:]
    model.graph.node.extend([*nodes, *old])
    for i in reversed([i for i, v in enumerate(model.graph.input) if v.name in rows]):
        del model.graph.input[i]
    return model, len(rows)


def in_order(model):
    """The 16-bit converter appends its casts at the end. ONNX wants makers before users."""
    made = {t.name for t in model.graph.initializer} | {v.name for v in model.graph.input} | {""}
    waiting, sorted_nodes = list(model.graph.node), []
    while waiting:
        ready = [n for n in waiting if all(i in made for i in n.input)]
        if not ready:
            raise ValueError("the graph has a loop or a missing input")
        sorted_nodes += ready
        made |= {o for n in ready for o in n.output}
        done = {id(n) for n in ready}
        waiting = [n for n in waiting if id(n) not in done]
    del model.graph.node[:]
    model.graph.node.extend(sorted_nodes)
    return model


def half(model, keep=()):
    from onnxruntime.transformers.float16 import convert_float_to_float16
    changed = sum(t.data_type == T.FLOAT for t in model.graph.initializer)
    made = convert_float_to_float16(model, keep_io_types=True, node_block_list=[
        n.name for n in model.graph.node if set(n.input) & set(keep)])
    return in_order(made), changed


def mixed(model, keep=()):
    names = list(weights_of(model))
    return eight(model, {*keep, *names[:1], *names[-1:]})


def four(model, keep=()):
    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
    blocked = [n.name for n in model.graph.node if set(n.input) & set(keep)]
    tool = MatMulNBitsQuantizer(model, bits=4, block_size=32, is_symmetric=True, accuracy_level=4, nodes_to_exclude=blocked)
    tool.process()
    result = tool.model.model
    return result, sum(n.op_type == "MatMulNBits" for n in result.graph.node)


def main():
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("model")
    args.add_argument("out")
    args.add_argument("--approved", default="")
    args.add_argument("--only", default="half,eight,mixed,four")
    args.add_argument("--keep", action="append", default=[])
    a = args.parse_args()
    if len(a.approved.split()) < 2:
        sys.exit("Changing weights needs the owner's own words in --approved. Compressing the transfer does not: use compare.mjs.")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    def entry(name, path, **more):
        data = Path(path).read_bytes()
        return {"variant": name, "file": str(Path(path).resolve()), "bytes": len(data), "gzip": len(gzip.compress(data, 9, mtime=0)),
                "sha256": hashlib.sha256(data).hexdigest(), **more}

    rows, skipped = [entry("full", a.model, changedWeights=False, loaded=Path(a.model).stat().st_size)], []
    for name in a.only.split(","):
        model = onnx.load(a.model)
        for i, node in enumerate(model.graph.node):
            node.name = node.name or f"n{i}"
        try:
            made, changed = {"half": half, "eight": eight, "mixed": mixed, "four": four}[name](model, a.keep)
            if not changed:
                raise ValueError("this model has no weights of that kind")
            path = out / f"{name}.onnx"
            onnx.save(made, str(path))
            onnx.checker.check_model(str(path))
            rows.append(entry(name, path, changedWeights=True, changedTensors=changed,
                              # Only 4-bit products stay packed once the model has loaded.
                              loaded=Path(path if name == "four" else a.model).stat().st_size))
        except Exception as error:
            skipped.append({"variant": name, "why": f"{type(error).__name__}: {error}"[:600]})
    report = {"approved": a.approved, "variants": rows, "skipped": skipped}
    Path(out, "variants.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
