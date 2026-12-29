"""Turn an original PyTorch model into one ONNX file and prove it gives the same numbers.

  python export.py recipe.py weights.safetensors OUT --model owner/name --revision COMMIT [--opset 20]
       [--existing model.onnx]   # the repo already has one: check that file, export nothing

The recipe is a short file YOU write after reading the model's code as text. Never point
this at a file downloaded from the model's repo. It says:

  INPUTS = ["samples"]; OUTPUTS = ["pitch"]
  DYNAMIC = {"samples": {0: "batch"}}          # axes that change size, or {} for none
  def build(tensors, load): ...                # return the module; load(module, tensors) is strict
  def cases(): yield {"name", "inputs": {...}, "split": "tune" | "holdout"}   # numpy, at least 3

It runs the original first, saves those answers, then climbs down a ladder of exporters.
A rung counts only if the file loads in ONNX Runtime and matches the original on every
case. OUT gets model.onnx, cases/ and receipt.json. Exit 1 means every rung failed: read
receipt.json, whose "next" lists what to try, taken from failures.json.
"""
import argparse
import importlib.util
import json
import shutil
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch

sys.path.insert(0, str(Path(__file__).parent))
import casefile  # noqa: E402
import graph  # noqa: E402
from failures import advise  # noqa: E402

LIMIT = 1e-3  # relative error against the original. A float copy of a healthy model lands near 1e-6.


def load(module, tensors, ignore=()):
    """Every weight must land somewhere and every slot must be filled."""
    module.load_state_dict({k: torch.from_numpy(np.array(v)) for k, v in tensors.items() if k not in ignore}, strict=True)
    return module


def run_original(module, names, inputs):
    with torch.no_grad():
        out = module(*[torch.from_numpy(np.array(inputs[n])) for n in names])
    out = [out] if torch.is_tensor(out) else list(out.values()) if isinstance(out, dict) else list(out)
    return [o.detach().cpu().numpy() for o in out]


def originals(module, recipe):
    rows = [dict(c) for c in recipe.cases()]
    if len(rows) < 3 or not any(c.get("split") == "holdout" for c in rows):
        raise ValueError("the recipe needs at least three cases, one of them split holdout")
    for case in rows:
        first, again = (run_original(module, recipe.INPUTS, case["inputs"]) for _ in range(2))
        if len(first) != len(recipe.OUTPUTS):
            raise ValueError(f"the model returns {len(first)} outputs, the recipe names {len(recipe.OUTPUTS)}")
        if any(casefile.distance(a, b)["relative"] > 1e-5 for a, b in zip(first, again)):
            raise ValueError("nondeterministic original: two runs on one input differ")
        case["outputs"] = dict(zip(recipe.OUTPUTS, first))
        if not all(np.isfinite(v.astype("f8")).all() for v in case["outputs"].values()):
            raise ValueError("the original model itself gives NaN on " + case["name"])
    for name in recipe.OUTPUTS:
        if len({c["outputs"][name].tobytes() for c in rows}) == 1:
            raise ValueError(f"output {name} is the same for every case, so it cannot show a fault")
    return rows


def rungs(module, recipe, rows, out, opset, existing=None):
    first = tuple(torch.from_numpy(np.array(rows[0]["inputs"][n])) for n in recipe.INPUTS)
    if existing:
        yield "the ONNX file from the model's repo", True, lambda: shutil.copyfile(existing, out)
        return
    common = {"input_names": recipe.INPUTS, "output_names": recipe.OUTPUTS, "opset_version": opset}

    def graph_exporter(dynamic):
        shapes = tuple({axis: torch.export.Dim.DYNAMIC for axis in recipe.DYNAMIC.get(n, {})} or None for n in recipe.INPUTS)
        torch.onnx.export(module, first, out, dynamo=True, external_data=False, verbose=False, **common,
                          **({"dynamic_shapes": shapes} if dynamic else {}))

    def tracer(dynamic):
        # No constant folding here: it can bake in a value that depended on the input size.
        torch.onnx.export(module, first, out, dynamo=False, **common, **({"dynamic_axes": recipe.DYNAMIC} if dynamic else {}))

    if recipe.DYNAMIC:
        yield "graph exporter, sizes free", True, lambda: graph_exporter(True)
        yield "tracer, sizes free", True, lambda: tracer(True)
    yield "graph exporter, sizes fixed", False, lambda: graph_exporter(False)
    yield "tracer, sizes fixed", False, lambda: tracer(False)


def name_sizes(path, recipe):
    """The graph exporter calls a free size s41. Give it the recipe's own name."""
    model = onnx.load(path)
    values = [*model.graph.input, *model.graph.output, *model.graph.value_info]
    names = {}
    for value in model.graph.input:
        for axis, name in recipe.DYNAMIC.get(value.name, {}).items():
            names[value.type.tensor_type.shape.dim[axis].dim_param] = name
    names.pop("", None)
    for value in values:
        for dim in value.type.tensor_type.shape.dim:
            if dim.dim_param in names:
                dim.dim_param = names[dim.dim_param]
    onnx.save(model, path)


def check(path, recipe, rows, free):
    """Per case distance between ONNX Runtime on the processor and the original."""
    onnx.checker.check_model(str(path), full_check=True)
    options = ort.SessionOptions()
    options.log_severity_level = 3
    session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
    fixed = [list(rows[0]["inputs"][n].shape) for n in recipe.INPUTS]
    results = []
    for case in rows:
        if not free and [list(case["inputs"][n].shape) for n in recipe.INPUTS] != fixed:
            results.append({"case": case["name"], "skipped": "another input size"})
            continue
        # The exporter drops an input the model never reads.
        taken = {i.name for i in session.get_inputs()}
        got = session.run(None, {n: v for n, v in case["inputs"].items() if n in taken})
        for name, value in zip([o.name for o in session.get_outputs()], got):
            if name not in case["outputs"]:
                raise ValueError(f"the file has an output named {name} that the recipe does not")
            results.append({"case": case["name"], "output": name, **casefile.distance(value, case["outputs"][name])})
    return results


def main():
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("recipe")
    args.add_argument("weights")
    args.add_argument("out")
    args.add_argument("--model", required=True)
    args.add_argument("--revision", required=True)
    args.add_argument("--opset", type=int, default=20)
    args.add_argument("--existing")
    args = args.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    receipt = {"model": args.model, "revision": args.revision, "verdict": "blocked", "attempts": [],
               "weightsSha256": casefile.digest(args.weights), "recipeSha256": casefile.digest(args.recipe),
               "tools": {"torch": torch.__version__, "onnx": onnx.__version__, "onnxruntime": ort.__version__}}

    def finish():
        Path(out, "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
        print(json.dumps(receipt, indent=2))
        raise SystemExit(0 if receipt["verdict"] == "pass" else 1)

    try:
        from weights import read
        spec = importlib.util.spec_from_file_location("recipe", args.recipe)
        recipe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(recipe)
        module = recipe.build(read(args.weights)[0], load).eval().float().cpu()
        for p in module.parameters():
            p.requires_grad_(False)
        rows = originals(module, recipe)
    except Exception as error:
        text = f"{type(error).__name__}: {error}"
        receipt["attempts"].append({"rung": "original", "error": text[-4000:]})
        receipt["next"] = advise("convert", text)
        finish()
    casefile.save(out / "cases", rows, model=args.model, revision=args.revision, source="original PyTorch model, float32, processor")

    model = out / "model.onnx"
    for rung, free, export in rungs(module, recipe, rows, str(model), args.opset, args.existing):
        attempt, start = {"rung": rung}, time.time()
        receipt["attempts"].append(attempt)
        try:
            model.unlink(missing_ok=True)
            with warnings.catch_warnings(record=True) as said:
                warnings.simplefilter("always")
                export()
            # A traced branch keeps the way the first case went, for every later input.
            baked = [str(w.message) for w in said if "might cause the trace to be incorrect" in str(w.message)]
            if baked:
                raise ValueError("data-dependent: the tracer fixed a choice that depends on the input. " + baked[0][:300])
            if free and not args.existing:
                name_sizes(str(model), recipe)
            results = check(model, recipe, rows, free)
            attempt["results"] = results
            wrong = [r for r in results if r.get("relative", 0) > LIMIT]
            if wrong:
                raise ValueError(f"numbers differ from the original on {wrong[0]['case']}: relative {wrong[0]['relative']:.2g}")
            attempt["seconds"] = round(time.time() - start, 1)
            skipped = [r["case"] for r in results if "skipped" in r]
            if len(results) - len(skipped) < 1 or not any(r["case"] == c["name"] and c.get("split") == "holdout" and "relative" in r for r in results for c in rows):
                raise ValueError("fixed sizes left no held-out case to check. Give a held-out case the first case's size")
            receipt |= {"verdict": "pass", "rung": rung, "sizesFixed": not free, "skipped": skipped, "file": str(model),
                        "sha256": casefile.digest(model), "bytes": model.stat().st_size, "cases": str(out / "cases"),
                        "graph": graph.inspect(str(model))}
            finish()
        except Exception as error:
            text = f"{type(error).__name__}: {error}"
            attempt |= {"error": text[-4000:], "next": advise("convert", text)}
    model.unlink(missing_ok=True)
    receipt["next"] = list(dict.fromkeys(step for a in receipt["attempts"] for step in a.get("next", [])))
    finish()


if __name__ == "__main__":
    main()
