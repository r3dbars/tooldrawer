"""Test cases shared by the converter, the browser comparison and the shrinker.

A case folder holds cases.json and one raw little-endian file per tensor, so that
JavaScript and Python read exactly the same numbers. Outputs come from the ORIGINAL
model. Every later step is judged against them, never against the step before it.
"""
import hashlib
import json
from pathlib import Path

import numpy as np

TYPES = {"float32", "float16", "int64", "int32", "uint8", "int8", "bool"}


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def tensors(folder, prefix, items):
    out = {}
    for i, (name, value) in enumerate(items.items()):
        value = np.asarray(value)
        if value.dtype == np.float64:
            value = value.astype(np.float32)
        if value.dtype.name not in TYPES:
            raise SystemExit(f"cases: {name} is {value.dtype}, use one of {sorted(TYPES)}")
        file = f"{prefix}-{i}.bin"
        Path(folder, file).write_bytes(np.ascontiguousarray(value).astype(value.dtype.newbyteorder("<")).tobytes())
        out[name] = {"dtype": value.dtype.name, "dims": list(value.shape), "file": file}
    return out


def save(folder, cases, **about):
    """cases: [{name, split, inputs, outputs}] with numpy arrays."""
    Path(folder).mkdir(parents=True, exist_ok=True)
    rows = [{"name": c["name"], "split": c.get("split", "tune"),
             "inputs": tensors(folder, f"{i}-in", c["inputs"]), "outputs": tensors(folder, f"{i}-out", c["outputs"])}
            for i, c in enumerate(cases)]
    Path(folder, "cases.json").write_text(json.dumps({"version": 1, **about, "cases": rows}, indent=2) + "\n")


def load(folder):
    data = json.loads(Path(folder, "cases.json").read_text())
    for case in data["cases"]:
        for side in ("inputs", "outputs"):
            case[side] = {n: np.frombuffer(Path(folder, t["file"]).read_bytes(), np.dtype(t["dtype"]).newbyteorder("<")).reshape(t["dims"])
                          for n, t in case[side].items()}
    return data


def distance(got, want):
    """How far one output is from the original's. relative is rms(error) / rms(original)."""
    got, want = np.asarray(got), np.asarray(want)
    if got.shape != want.shape:
        return {"shape": [list(got.shape), list(want.shape)], "relative": float("inf"), "largest": float("inf")}
    if not np.isfinite(got.astype("f8")).all():
        return {"nonFinite": int((~np.isfinite(got.astype("f8"))).sum()), "relative": float("inf"), "largest": float("inf")}
    if not got.size:
        return {"relative": 0.0, "largest": 0.0}
    error, scale = got.astype("f8") - want.astype("f8"), np.sqrt(np.mean(want.astype("f8") ** 2))
    return {"relative": float(np.sqrt(np.mean(error ** 2)) / max(scale, 1e-12)), "largest": float(np.abs(error).max())}
