"""Local OR-MBG experiments. Only called after checking the manifest pin."""
import json
import sys
from collections import defaultdict
from pathlib import Path

if __name__ == "__main__" and sys.argv[1:2] != ["--allow-weight-changes"]:
    sys.exit("Explicit weight opt-in required")

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper as h, numpy_helper as nh, TensorProto as T
from PIL import Image


def weights(model):
    return {t.name: t for t in model.graph.initializer}


def convs(model):
    return [n for n in model.graph.node if n.op_type == "ConvInteger"]


def rounded(w, zero, step):
    return np.clip(np.rint((w - zero) / step), np.ceil(-zero / step),
                   np.floor((255 - zero) / step)) * step + zero


def compensate(w, patches, zero, step):
    # Independent Hessian blocks of four input channels x nine kernel taps.
    # Parallelize across blocks, propagating errors only within a block.
    width = 36
    x = patches.reshape(len(patches), -1, width).transpose(1, 0, 2)
    H = x.transpose(0, 2, 1) @ x / len(patches)
    H += np.eye(width) * (0.01 * H.diagonal(axis1=1, axis2=2).mean(1)[:, None, None] + 1e-7)
    U = np.linalg.cholesky(np.linalg.inv(H)).transpose(0, 2, 1).astype('f')
    blocks = w.reshape(len(w), -1, width).transpose(1, 0, 2).copy()
    for i in range(width):
        col = blocks[:, :, i]
        q = rounded(col, zero, step)
        err = (col - q) / U[:, i, i, None]
        blocks[:, :, i+1:] -= err[:, :, None] * U[:, None, i, i+1:]
        col[:] = q
    return blocks.transpose(1, 0, 2).reshape(w.shape)


def calibrate(model, images, large):
    by_output = {y: n for n in model.graph.node for y in n.output}
    taps = {n.input[1]: by_output[n.input[0]].input[0] for n in large}
    for name in dict.fromkeys(taps.values()):
        model.graph.output.append(h.make_tensor_value_info(name, T.FLOAT, None))
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.log_severity_level = 3
    session = ort.InferenceSession(model.SerializeToString(), opts, providers=["CPUExecutionProvider"])
    patches = defaultdict(list)
    samples, targets = [], []
    rng = np.random.default_rng(42)
    for path in images:
        with Image.open(path) as im:
            rgb = np.asarray(im.convert("RGB").resize((1024, 1024), Image.Resampling.BICUBIC), 'f') / 255
        names = [o.name for o in session.get_outputs()]
        outputs = dict(zip(names, session.run(None, {"pixel_values": rgb.transpose(2, 0, 1)[None]})))
        idx = rng.choice(1024**2, 16384, replace=False)
        samples.append(rgb.reshape(-1, 3)[idx])
        targets.append(outputs["alphas"].ravel()[idx])
        for n in large:
            key = n.input[1]
            a = outputs[taps[key]][0]
            attrs = {attr.name: h.get_attribute_value(attr) for attr in n.attribute}
            dy, dx = attrs.get("dilations", [1, 1])
            padded = np.pad(a, ((0, 0), (dy, dy), (dx, dx)))
            y, x = [rng.integers(s, size=64) for s in a.shape[1:]]
            patch = np.stack([padded[:, y+i*dy, x+j*dx].T for i in range(3) for j in range(3)], -1)
            patches[key].append(patch.reshape(64, -1).astype('d'))
    return patches, np.concatenate(samples), np.concatenate(targets)


def student(x, y):
    # Soft-target logit regression on RGB and fixed nonlinear color features.
    rng = np.random.default_rng(19)
    W = rng.normal(size=(32, 3)).astype('f')
    b = -(rng.random((32, 3)) * W).sum(1).astype('f')
    hidden = np.maximum(0, x @ W.T + b)
    design = np.column_stack([hidden, np.ones(len(x))])
    target = np.log(np.clip(y, .001, .999) / np.clip(1-y, .001, .999))
    theta = np.linalg.solve(design.T @ design + np.eye(33), design.T @ target).astype('f')
    params = [nh.from_array(a, name) for name, a in [
        ("W", W[:, :, None, None]), ("b", b), ("v", theta[:-1].reshape(1, 32, 1, 1)), ("c", theta[-1:])]]
    nodes = [h.make_node(op, args, [out]) for op, args, out in [
        ("Conv", ["pixel_values", "W", "b"], "features"), ("Relu", ["features"], "hidden"),
        ("Conv", ["hidden", "v", "c"], "logits"), ("Sigmoid", ["logits"], "alphas")]]
    def tensor(name, channels):
        return h.make_tensor_value_info(name, T.FLOAT, [1, channels, 1024, 1024])
    graph = h.make_graph(nodes, "student", [tensor("pixel_values", 3)], [tensor("alphas", 1)], params)
    return h.make_model(graph, ir_version=9, opset_imports=[h.make_opsetid("", 17)])


def prune(model):
    # Only shrink private Conv -> bias -> Relu -> two-way Concat -> quantizer -> Conv edges.
    tensors = weights(model)
    consumers = defaultdict(list)
    producers = {}
    for node in model.graph.node:
        for x in node.input:
            consumers[x].append(node)
        for x in node.output:
            producers[x] = node
    removed = 0
    for node in convs(model):
        edge = node.output[0]
        chain = []
        for op in ("Cast", "Mul", "Add", "Relu", "Concat", "DynamicQuantizeLinear", "ConvInteger"):
            uses = consumers[edge]
            if len(uses) != 1 or uses[0].op_type != op:
                break
            chain.append(uses[0])
            edge = uses[0].output[0]
        if len(chain) != 7 or len(chain[4].input) != 2:
            continue
        a, b = node.input[1], chain[-1].input[1]
        bias = producers[chain[2].input[1]].input[0]
        wa, wb, offset = [nh.to_array(tensors[k]) for k in (a, b, bias)]
        if wa.size < 500000 or len(wa) * 2 != wb.shape[1]:
            continue
        zero = nh.to_array(tensors[node.input[3]]).item()
        norm = np.abs(wa.astype('f') - zero).mean((1, 2, 3))
        count = len(wa) // 8
        keep = np.sort(np.argsort(norm)[count:])
        start = list(chain[4].input).index(chain[3].output[0]) * len(wa)
        columns = np.delete(np.arange(wb.shape[1]), start + np.argsort(norm)[:count])
        for key, array in [(a, wa[keep]), (b, wb[:, columns]), (bias, offset[keep])]:
            tensors[key].CopyFrom(nh.from_array(array, key))
        removed += count
    if not removed:
        raise ValueError("No private channels found")
    del model.graph.value_info[:]
    return removed


def build(source, dest, images):
    raw = source.read_bytes()
    load = lambda: onnx.load_from_string(raw)
    model = load()
    tensors = weights(model)
    large = [n for n in convs(model) if len(tensors[n.input[1]].raw_data) >= 500000]
    patches, x, y = calibrate(model, images, large)
    summary = {"largeLayers": len(large), "layers": len(convs(model)), "teacherPixels": len(y)}
    for variant in ["quantized", "mixed", "gptq", "pruned", "distilled"]:
        print(variant, flush=True)
        m = load()
        if variant == "pruned":
            summary["removedChannels"] = prune(m)
        elif variant == "distilled":
            m = student(x, y)
        else:
            params = weights(m)
            for node in convs(m):
                key = node.input[1]
                if key not in patches and variant != "quantized":
                    continue
                w = nh.to_array(params[key]).astype('f')
                zero = float(nh.to_array(params[node.input[3]]).item())
                if variant == "gptq":
                    q = compensate(w, np.concatenate(patches[key]), zero, 4)
                else:
                    q = rounded(w, zero, 4)
                params[key].CopyFrom(nh.from_array(q.astype('uint8'), key))
        onnx.checker.check_model(m)
        data = m.SerializeToString()
        (dest / (variant + ".onnx")).write_bytes(data)
        if variant == "gptq":
            offsets = []
            for node in convs(m):
                blob = params[node.input[1]].raw_data
                if len(blob) < 500000:
                    continue
                pos = data.index(blob)
                if data.find(blob, pos + 1) >= 0:
                    raise ValueError("Ambiguous tensor offset")
                offsets.append([pos, len(blob)])
            (dest / "offsets.json").write_text(json.dumps(sorted(offsets)))
    (dest / "build.json").write_text(json.dumps(summary))


if __name__ == "__main__":
    build(Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4:])
