"""Read a checkpoint as data and save it as safetensors. Nothing in it is run.

  python -I weights.py model.pth out.safetensors [--part state_dict.model] [--list]

A .safetensors file is copied through its own reader. A PyTorch zip (.pt, .pth, .bin,
.ckpt) holds a pickle, which can run code when it is loaded normally. This never loads
one: it walks the pickle's opcodes, imports nothing, calls nothing, and understands only
the few records that describe a tensor. Anything else stays an inert label.
"""
import argparse
import json
import pickletools
import sys
import zipfile
from pathlib import Path

import numpy as np

DTYPES = {"FloatStorage": "<f4", "DoubleStorage": "<f8", "HalfStorage": "<f2", "LongStorage": "<i8", "IntStorage": "<i4",
          "ShortStorage": "<i2", "CharStorage": "i1", "ByteStorage": "u1", "BoolStorage": "?", "BFloat16Storage": "bf16"}
MOST_ITEMS = 5_000_000


class Refused(Exception):
    """The checkpoint cannot be read as plain data. The message is matched by failures.json."""


class Label:
    """A name the pickle wanted to import. It is text here and is never looked up."""
    def __init__(self, name):
        self.name = name


class Tensor:
    def __init__(self, storage, offset, size, stride):
        self.storage, self.offset, self.size, self.stride = storage, offset, size, stride


def reduce(func, args):
    name = func.name if isinstance(func, Label) else "?"
    if name == "collections OrderedDict":
        return dict(args[0]) if args and args[0] else {}
    if name == "torch._utils _rebuild_tensor_v2":
        return Tensor(*args[:4])
    if name == "torch._utils _rebuild_parameter":
        return args[0]
    return Label("call " + name)


def walk(data):
    """The object a pickle describes, with every import and call left as a Label."""
    stack, memo, marks, count = [], {}, [], 0

    def since_mark():
        at = marks.pop()
        items = stack[at:]
        del stack[at:]
        return items

    def put(target, pairs):
        if isinstance(target, dict):
            for key, value in pairs:
                target[key if isinstance(key, (str, int, float, bool, tuple)) else repr(type(key))] = value

    for op, arg, _ in pickletools.genops(data):
        name, count = op.name, count + 1
        if count > MOST_ITEMS:
            raise Refused("pickle too large to read as data")
        if name in ("PROTO", "FRAME"):
            continue
        if name == "STOP":
            return stack.pop()
        if name == "MARK":
            marks.append(len(stack))
        elif name in ("BINPUT", "LONG_BINPUT", "PUT"):
            memo[int(arg)] = stack[-1]
        elif name == "MEMOIZE":
            memo[len(memo)] = stack[-1]
        elif name in ("BINGET", "LONG_BINGET", "GET"):
            stack.append(memo[int(arg)])
        elif name == "GLOBAL":
            stack.append(Label(arg))
        elif name == "STACK_GLOBAL":
            attr, module = stack.pop(), stack.pop()
            stack.append(Label(f"{module} {attr}"))
        elif name in ("EMPTY_DICT", "EMPTY_LIST", "EMPTY_TUPLE", "EMPTY_SET"):
            stack.append({"EMPTY_DICT": dict, "EMPTY_LIST": list, "EMPTY_TUPLE": tuple, "EMPTY_SET": list}[name]())
        elif name in ("NONE", "NEWTRUE", "NEWFALSE"):
            stack.append({"NONE": None, "NEWTRUE": True, "NEWFALSE": False}[name])
        elif name in ("TUPLE1", "TUPLE2", "TUPLE3"):
            n = int(name[-1])
            items = tuple(stack[-n:])
            del stack[-n:]
            stack.append(items)
        elif name == "TUPLE":
            stack.append(tuple(since_mark()))
        elif name == "LIST":
            stack.append(since_mark())
        elif name == "DICT":
            items = since_mark()
            stack.append(dict(zip(items[::2], items[1::2])))
        elif name == "SETITEM":
            value, key = stack.pop(), stack.pop()
            put(stack[-1], [(key, value)])
        elif name == "SETITEMS":
            items = since_mark()
            put(stack[-1], zip(items[::2], items[1::2]))
        elif name in ("APPEND", "APPENDS", "ADDITEMS"):
            items = [stack.pop()] if name == "APPEND" else since_mark()
            if isinstance(stack[-1], list):
                stack[-1].extend(items)
        elif name in ("REDUCE", "NEWOBJ"):
            args, func = stack.pop(), stack.pop()
            stack.append(reduce(func, args) if name == "REDUCE" else Label("object " + getattr(func, "name", "?")))
        elif name == "BUILD":
            stack.pop()
        elif name == "BINPERSID":
            stack.append(("storage", stack.pop()))
        elif name == "POP":
            stack.pop()
        elif arg is not None or name in ("BINUNICODE", "SHORT_BINUNICODE"):
            stack.append(arg)
        else:
            raise Refused(f"pickle opcode {name} is not plain tensor data")
    raise Refused("pickle ended early")


def read_zip(path):
    try:
        archive = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise Refused("legacy pickle checkpoint, not a PyTorch zip") from None
    names = archive.namelist()
    index = next((n for n in names if n.endswith("/data.pkl") or n == "data.pkl"), None)
    if not index:
        raise Refused("TorchScript or unknown archive without data.pkl")
    if any(n.endswith("/constants.pkl") for n in names):
        raise Refused("TorchScript archive carries code, not only weights")
    root = index[: -len("data.pkl")]
    if root + "byteorder" in names and archive.read(root + "byteorder").strip() != b"little":
        raise Refused("big-endian checkpoint")
    return walk(archive.read(index)), lambda key: archive.read(f"{root}data/{key}")


def groups(value, name="", depth=0):
    """Every dict that directly holds tensors, by its dotted place in the checkpoint."""
    if not isinstance(value, dict) or depth > 6:
        return {}
    found = {}
    own = {str(k): v for k, v in value.items() if isinstance(v, Tensor)}
    if own:
        found[name or "."] = own
    for key, child in value.items():
        found.update(groups(child, f"{name}.{key}" if name else str(key), depth + 1))
    return found


def choose(found, part):
    if part:
        if part not in found:
            raise Refused(f"no part named {part}. It has: " + ", ".join(found))
        return part
    if not found:
        raise Refused("no plain tensors in the checkpoint")
    # Training checkpoints keep optimizer copies, and often an averaged copy meant for use.
    usable = [n for n in found if "optim" not in n.lower()] or list(found)
    best = max(usable, key=lambda n: sum(int(np.prod(t.size)) for t in found[n].values()))
    size = sum(int(np.prod(t.size)) for t in found[best].values())
    rivals = [n for n in usable if n != best and sum(int(np.prod(t.size)) for t in found[n].values()) == size]
    if rivals:
        raise Refused(f"several weight sets of the same size: {best}, {', '.join(rivals)}. Pass --part. Prefer the ema copy when the card says inference uses it")
    return best


def arrays(tensors, read):
    cache, out = {}, {}
    for name, t in tensors.items():
        _, (_, kind, key, _, length) = t.storage
        dtype = DTYPES.get(kind.name.split(" ")[-1]) if isinstance(kind, Label) else None
        if not dtype:
            raise Refused(f"unsupported storage {getattr(kind, 'name', kind)}")
        if key not in cache:
            raw = read(key)
            if dtype == "bf16":
                cache[key] = (np.frombuffer(raw, "<u2").astype("<u4") << 16).view("<f4")
            else:
                cache[key] = np.frombuffer(raw, dtype)
        flat, item = cache[key], cache[key].itemsize
        last = t.offset + sum((n - 1) * s for n, s in zip(t.size, t.stride)) if all(t.size) else t.offset
        if min([t.offset, *t.stride, *t.size]) < 0 or last >= max(len(flat), 1) or len(flat) < length:
            raise Refused(f"{name} points outside its storage")
        out[name] = np.ascontiguousarray(np.lib.stride_tricks.as_strided(
            flat[t.offset:], t.size, [s * item for s in t.stride], writeable=False)) if t.size else flat[t.offset: t.offset + 1].reshape(())
    return out


def read(path, part=None):
    """({name: array}, notes) for one checkpoint file."""
    if Path(path).suffix == ".safetensors":
        from safetensors.numpy import load_file
        return load_file(path), {"format": "safetensors", "parts": ["."]}
    tree, storage = read_zip(path)
    found = groups(tree)
    name = choose(found, part)
    return arrays(found[name], storage), {"format": "pytorch-zip, read as data", "part": name, "parts": {n: len(v) for n, v in found.items()}}


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("checkpoint")
    args.add_argument("out", nargs="?")
    args.add_argument("--part")
    args.add_argument("--list", action="store_true")
    args = args.parse_args()
    try:
        tensors, notes = read(args.checkpoint, args.part)
    except Refused as error:
        sys.exit("weights: " + str(error))
    notes |= {"tensors": len(tensors), "values": int(sum(t.size for t in tensors.values())),
              "dtypes": sorted({str(t.dtype) for t in tensors.values()}),
              "nonFinite": [n for n, t in tensors.items() if t.dtype.kind == "f" and not np.isfinite(t).all()]}
    if args.list:
        notes["shapes"] = {n: list(t.shape) for n, t in tensors.items()}
    if args.out:
        from safetensors.numpy import save_file
        save_file(tensors, args.out)
    print(json.dumps(notes, indent=2))
