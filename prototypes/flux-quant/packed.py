"""Local FLUX.2 klein BF16 -> grouped weight streams. No downloads or file writes."""
import argparse
import base64
from functools import lru_cache
from hashlib import sha256
import json
from math import prod
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[2] / "public/flux"
PINS = json.loads((ROOT / "manifest.json").read_text())
META = json.loads((ROOT / "shapes.json").read_text())
CACHE = (Path.home() / ".cache/huggingface/hub/models--black-forest-labs--FLUX.2-klein-4B"
         / "snapshots" / PINS["revision"])
PART = 4 << 20
TILE = 1 << 19  # weights, rounded down to whole rows
FORMAT = "flux-g32-v1"


def digest(data):
    return sha256(data).hexdigest()


class Source:
    def __init__(self, root=CACHE, pins=PINS):
        self.root, self.pins = root, pins

    @lru_cache(maxsize=2)
    def part(self, path, index):
        pin = self.pins["files"][path]
        with (self.root / path).open("rb") as f:
            if f.seek(0, 2) != pin["bytes"]:
                raise ValueError(f"wrong file size: {path}")
            f.seek(index * PART)
            data = f.read(PART)
        if sha256(data).digest() != base64.b64decode(pin["parts"][index], validate=True):
            raise ValueError(f"bad block: {path} {index}")
        return data

    def rows(self, name, start=0, count=None):
        shape, dtype, path, offset, size = META[name]
        if dtype != "BF16" or not shape or size != 2 * prod(shape):
            raise ValueError(f"expected BF16 tensor: {name}")
        count = shape[0] - start if count is None else count
        if start < 0 or count <= 0 or start + count > shape[0]:
            raise ValueError("invalid row range")
        width = prod(shape[1:])
        step = max(2, TILE // width // 2 * 2)
        for row in range(start, start + count, step):
            n = min(step, start + count - row)
            lo = offset + 2 * row * width
            hi = lo + 2 * n * width
            raw = bytearray()
            while lo < hi:
                index, pos = divmod(lo, PART)
                length = min(hi - lo, PART - pos)
                raw.extend(self.part(path, index)[pos:pos + length])
                lo += length
            words = np.frombuffer(raw, "<u2").astype("<u4")
            yield (words << 16).view("<f4").reshape(n, width)


def pack(x, bits):
    """One LE u32 scale pair, then 64 biased codes. Lower nibble comes first."""
    if bits not in (4, 8) or not x.size or x.size % 64 or x.shape[-1] % 32:
        raise ValueError("expected whole aligned groups")
    groups = x.reshape(-1, 32)
    zero = 1 << (bits - 1)
    peak = np.max(np.abs(groups), axis=1, keepdims=True)
    scale = (peak / (zero - 1)).astype("<f2")
    if not np.isfinite(scale).all() or np.any((peak > 0) & (scale == 0)):
        raise ValueError("nonfinite or unrepresentable group scale")
    q = np.rint(groups / np.where(scale == 0, 1, scale).astype(np.float32))
    codes = (q.clip(1 - zero, zero - 1) + zero).astype(np.uint8).reshape(-1, 64)
    if bits == 4:
        codes = codes[:, ::2] | (codes[:, 1::2] << 4)
    return np.concatenate((scale.reshape(-1, 2).view(np.uint8), codes), axis=1).tobytes()


def unpack(data, bits):
    if bits not in (4, 8):
        raise ValueError("invalid precision")
    records = np.frombuffer(data, np.uint8).reshape(-1, 4 + 8 * bits)
    scales = records[:, :4].view("<f2").astype("<f4").reshape(-1, 1)
    codes = records[:, 4:]
    if bits == 4:
        codes = np.stack((codes & 15, codes >> 4), axis=-1)
    return ((codes.reshape(-1, 32).astype("<f4") - (1 << (bits - 1))) * scales).ravel()


def convert(source, name, bits, write, *, start=0, count=None, observe=None):
    """Call write(bytes) serially. Publish metadata only after every block succeeds."""
    shape, _, path, *_ = META[name]
    width = prod(shape[1:])
    if len(shape) < 2 or width % 32 or width * (count or shape[0]) % 64:
        raise ValueError("expected matrix with complete scale pairs")
    packed, decoded = sha256(), sha256()
    parts = []
    size = 0
    for x in source.rows(name, start, count):
        data = pack(x, bits)
        y = unpack(data, bits).reshape(x.shape)
        packed.update(data)
        decoded.update(y)
        parts.append(dict(bytes=len(data), sha256=digest(data)))
        if observe:
            observe(x, y)
        written = write(data)
        if written is not None and written != len(data):
            raise OSError("short packed write")
        size += len(data)
    return dict(format=FORMAT, revision=PINS["revision"], source=PINS["files"][path]["sha256"],
                name=name, start=start, rows=count if count is not None else shape[0] - start,
                width=width, bits=bits, bytes=size, parts=parts, sha256=packed.hexdigest(),
                decoded=decoded.hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("bits", type=int, choices=[4, 8])
    parser.add_argument("--start", type=int, default=0)
    parser.add_argument("--rows", type=int)
    parser.add_argument("--pipe", action="store_true", help="small binary stream to stdout, metadata to stderr")
    args = parser.parse_args()
    if args.pipe:
        shape = META[args.name][0]
        if sys.stdout.isatty() or (args.rows or shape[0]) * prod(shape[1:]) > 4 << 20:
            parser.error("pipe at most 4M weights to a binary sink")
    sink = sys.stdout.buffer.write if args.pipe else lambda data: None
    result = convert(Source(), args.name, args.bits, sink, start=args.start, count=args.rows)
    print(json.dumps(result), file=sys.stderr if args.pipe else sys.stdout)
