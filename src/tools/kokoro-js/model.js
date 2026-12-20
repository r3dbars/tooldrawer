// A reader for pinned graphs only (Kokoro Q8, Moonshine Tiny Q8). The caller
// must verify the model first. The progressive reader authenticates the
// graph and each weight chunk separately before use. This is not a loader for
// user-supplied ONNX files. `full` also keeps graph input and output names,
// If branches and whole tensor attributes, which the Kokoro graph never uses.
const utf8 = new TextDecoder();
const ASCII = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));
// A stable telemetry reason (ERROR_CODES) for a file this reader cannot read.
const formatError = message => Object.assign(Error(message), { code: "bad_format" });

let nextPos = 0;
function readVarintSlow(bytes, i, b0) {
  let n = b0 & 127;
  let b = bytes[i++];
  if (b < 128) {
    nextPos = i;
    return n | (b << 7);
  }
  n |= (b & 127) << 7;
  b = bytes[i++];
  if (b < 128) {
    nextPos = i;
    return n | (b << 14);
  }
  n |= (b & 127) << 14;
  b = bytes[i++];
  if (b < 128) {
    nextPos = i;
    return n | (b << 21);
  }
  n |= (b & 127) << 21;
  b = bytes[i++];
  n |= (b & 127) << 28;
  while (b >= 128) b = bytes[i++];
  nextPos = i;
  return n;
}

function decodeStr(bytes, start, end) {
  const len = end - start;
  if (len === 0) return "";
  if (len > 128) return utf8.decode(bytes.subarray(start, end));
  let out = "";
  let i = start;
  const end8 = end - 7;
  for (; i < end8; i += 8) {
    const c0 = bytes[i],
      c1 = bytes[i + 1],
      c2 = bytes[i + 2],
      c3 = bytes[i + 3],
      c4 = bytes[i + 4],
      c5 = bytes[i + 5],
      c6 = bytes[i + 6],
      c7 = bytes[i + 7];
    if ((c0 | c1 | c2 | c3 | c4 | c5 | c6 | c7) >= 128) return utf8.decode(bytes.subarray(start, end));
    out += String.fromCharCode(c0, c1, c2, c3, c4, c5, c6, c7);
  }
  if (i < end - 3) {
    const c0 = bytes[i],
      c1 = bytes[i + 1],
      c2 = bytes[i + 2],
      c3 = bytes[i + 3];
    if ((c0 | c1 | c2 | c3) >= 128) return utf8.decode(bytes.subarray(start, end));
    out += String.fromCharCode(c0, c1, c2, c3);
    i += 4;
  }
  for (; i < end; i++) {
    const c = bytes[i];
    if (c >= 128) return utf8.decode(bytes.subarray(start, end));
    out += ASCII[c];
  }
  return out;
}

function readPackedVarints(bytes, start, end) {
  const list = [];
  let i = start;
  while (i < end) {
    let v = bytes[i++];
    if (v >= 128) {
      v = readVarintSlow(bytes, i, v);
      i = nextPos;
    }
    list.push(v);
  }
  return new Float32Array(list);
}

function viewFloat32(buf, baseOffset, start, end) {
  const abs = baseOffset + start;
  const len = end - start;
  if ((abs & 3) === 0 && (len & 3) === 0) return new Float32Array(buf, abs, len >>> 2);
  return new Float32Array(buf.slice(abs, abs + len));
}

function viewInt32(buf, baseOffset, start, end) {
  const abs = baseOffset + start;
  const len = end - start;
  if ((abs & 3) === 0 && (len & 3) === 0) return new Int32Array(buf, abs, len >>> 2);
  return new Int32Array(buf.slice(abs, abs + len));
}

function readInt64AsFloat32(buf, baseOffset, dv, start, end) {
  const len = end - start;
  if ((len & 7) !== 0) {
    const abs = baseOffset + start;
    return Float32Array.from(new BigInt64Array(buf.slice(abs, abs + len)), Number);
  }
  const count = len >>> 3;
  const out = new Float32Array(count);
  for (let k = 0, p = start; k < count; k++, p += 8) {
    out[k] = dv.getInt32(p + 4, true) * 4294967296 + dv.getUint32(p, true);
  }
  return out;
}

function parseTensor(bytes, buf, baseOffset, dv, start, end, initial, offsets) {
  let i = start;
  const s = [];
  let kind = -1;
  let rawStart = -1,
    rawEnd = 0;
  let nameStart = -1,
    nameEnd = 0;
  let f4Start = -1,
    f4End = 0,
    f4;
  let i5Start = -1,
    i5End = 0,
    i5;
  let i7Start = -1,
    i7End = 0,
    i7;

  while (i < end) {
    let tag = bytes[i++];
    if (tag >= 128) {
      tag = readVarintSlow(bytes, i, tag);
      i = nextPos;
    }
    const wire = tag & 7;
    const num = tag >>> 3;
    if (wire === 0) {
      if (num === 1 || num === 2 || num === 5 || num === 7) {
        let v = bytes[i++];
        if (v >= 128) {
          v = readVarintSlow(bytes, i, v);
          i = nextPos;
        }
        if (num === 1) s.push(v);
        else if (num === 2) {
          if (kind === -1) kind = v;
        } else if (num === 5) (i5 ??= []).push(v);
        else (i7 ??= []).push(v);
      } else {
        while (bytes[i++] >= 128) {}
      }
    } else if (wire === 2) {
      let size = bytes[i++];
      if (size >= 128) {
        size = readVarintSlow(bytes, i, size);
        i = nextPos;
      }
      const fStart = i;
      i += size;
      if (num === 9) {
        if (rawStart === -1) {
          rawStart = fStart;
          rawEnd = i;
        }
      } else if (num === 8) {
        if (initial && nameStart === -1) {
          nameStart = fStart;
          nameEnd = i;
        }
      } else if (num === 4) {
        if (f4Start === -1) {
          f4Start = fStart;
          f4End = i;
        }
      } else if (num === 5) {
        if (i5Start === -1) {
          i5Start = fStart;
          i5End = i;
        }
      } else if (num === 7) {
        if (i7Start === -1) {
          i7Start = fStart;
          i7End = i;
        }
      }
    } else if (wire === 5) {
      if (num === 4) (f4 ??= []).push(dv.getFloat32(i, true));
      i += 4;
    } else {
      throw formatError("Unexpected Kokoro graph field");
    }
  }

  let d;
  if (rawStart === -1) {
    if (f4Start !== -1) d = kind === 1 ? viewFloat32(buf, baseOffset, f4Start, f4End) : readPackedVarints(bytes, f4Start, f4End);
    else if (f4) d = new Float32Array(f4);
    else if (i5Start !== -1) d = readPackedVarints(bytes, i5Start, i5End);
    else if (i5) d = new Float32Array(i5);
    else if (i7Start !== -1) d = readPackedVarints(bytes, i7Start, i7End);
    else d = new Float32Array(i7);
  } else if (kind === 2) {
    d = bytes.subarray(rawStart, rawEnd);
  } else if (kind === 3) {
    d = new Int8Array(buf, baseOffset + rawStart, rawEnd - rawStart);
  } else if (kind === 1) {
    d = viewFloat32(buf, baseOffset, rawStart, rawEnd);
  } else if (kind === 6) {
    d = viewInt32(buf, baseOffset, rawStart, rawEnd);
  } else if (kind === 7) {
    d = readInt64AsFloat32(buf, baseOffset, dv, rawStart, rawEnd);
  } else {
    throw formatError("Unknown weight type");
  }

  const tensor = { s, d };
  offsets?.set(tensor, rawStart);
  if (initial) initial.set(decodeStr(bytes, nameStart, nameEnd), tensor);
  return tensor;
}

function parseAttr(bytes, buf, baseOffset, dv, start, end, attrs, full) {
  let i = start;
  let nameStart = -1,
    nameEnd = 0;
  let f, iv, ints;
  let sStart = -1,
    sEnd = 0;
  let tStart = -1,
    tEnd = 0;
  let gStart = -1,
    gEnd = 0;

  while (i < end) {
    let tag = bytes[i++];
    if (tag >= 128) {
      tag = readVarintSlow(bytes, i, tag);
      i = nextPos;
    }
    const wire = tag & 7;
    const num = tag >>> 3;
    if (wire === 0) {
      if (num === 3 || num === 8) {
        let v = bytes[i++];
        if (v >= 128) {
          v = readVarintSlow(bytes, i, v);
          i = nextPos;
        }
        if (num === 3) {
          if (iv === undefined) iv = v;
        } else {
          (ints ??= []).push(v);
        }
      } else {
        while (bytes[i++] >= 128) {}
      }
    } else if (wire === 2) {
      let size = bytes[i++];
      if (size >= 128) {
        size = readVarintSlow(bytes, i, size);
        i = nextPos;
      }
      const fStart = i;
      i += size;
      if (num === 1) {
        if (nameStart === -1) {
          nameStart = fStart;
          nameEnd = i;
        }
      } else if (num === 4) {
        if (sStart === -1) {
          sStart = fStart;
          sEnd = i;
        }
      } else if (num === 5) {
        if (tStart === -1) {
          tStart = fStart;
          tEnd = i;
        }
      } else if (num === 6 && full) {
        if (gStart === -1) {
          gStart = fStart;
          gEnd = i;
        }
      }
    } else if (wire === 5) {
      if (num === 2 && f === undefined) f = dv.getFloat32(i, true);
      i += 4;
    } else {
      throw formatError("Unexpected Kokoro graph field");
    }
  }

  const name = decodeStr(bytes, nameStart, nameEnd);
  if (full && gStart !== -1) {
    attrs[name] = parseGraph(bytes, buf, baseOffset, dv, gStart, gEnd, true);
    return;
  }
  if (full && tStart !== -1) {
    attrs[name] = parseTensor(bytes, buf, baseOffset, dv, tStart, tEnd, null);
    return;
  }
  attrs[name] =
    f !== undefined
      ? f
      : iv !== undefined
        ? iv
        : ints !== undefined
          ? ints
          : sStart !== -1
            ? decodeStr(bytes, sStart, sEnd)
            : parseTensor(bytes, buf, baseOffset, dv, tStart, tEnd, null).d[0];
}

function parseNode(bytes, buf, baseOffset, dv, start, end, index, last, full) {
  let i = start;
  const inputs = [],
    outputs = [],
    attrs = {};
  let opStart = -1,
    opEnd = 0;

  while (i < end) {
    let tag = bytes[i++];
    if (tag >= 128) {
      tag = readVarintSlow(bytes, i, tag);
      i = nextPos;
    }
    const wire = tag & 7;
    const num = tag >>> 3;
    if (wire === 0) {
      while (bytes[i++] >= 128) {}
    } else if (wire === 2) {
      let size = bytes[i++];
      if (size >= 128) {
        size = readVarintSlow(bytes, i, size);
        i = nextPos;
      }
      const fStart = i;
      i += size;
      if (num === 1) {
        const name = decodeStr(bytes, fStart, i);
        inputs.push(name);
        last.set(name, index);
      } else if (num === 2) {
        outputs.push(decodeStr(bytes, fStart, i));
      } else if (num === 4) {
        if (opStart === -1) {
          opStart = fStart;
          opEnd = i;
        }
      } else if (num === 5) {
        parseAttr(bytes, buf, baseOffset, dv, fStart, i, attrs, full);
      }
    } else if (wire === 5) {
      i += 4;
    } else {
      throw formatError("Unexpected Kokoro graph field");
    }
  }

  return { op: decodeStr(bytes, opStart, opEnd), attrs, inputs, outputs };
}

export function parseModel(bytes, full = false, offsets) {
  const buf = bytes.buffer;
  const baseOffset = bytes.byteOffset;
  const dv = new DataView(buf, baseOffset, bytes.byteLength);

  // 1. Scan ModelProto for GraphProto (field 7)
  let graphStart = -1,
    graphEnd = 0;
  let i = 0;
  const totalLen = bytes.length;
  while (i < totalLen) {
    let tag = bytes[i++];
    if (tag >= 128) {
      tag = readVarintSlow(bytes, i, tag);
      i = nextPos;
    }
    const wire = tag & 7;
    if (wire === 0) {
      while (bytes[i++] >= 128) {}
    } else if (wire === 2) {
      let size = bytes[i++];
      if (size >= 128) {
        size = readVarintSlow(bytes, i, size);
        i = nextPos;
      }
      const fStart = i;
      i += size;
      if ((tag >>> 3) === 7 && graphStart === -1) {
        graphStart = fStart;
        graphEnd = i;
      }
    } else if (wire === 5) {
      i += 4;
    } else {
      throw formatError("Unexpected Kokoro graph field");
    }
  }

  if (graphStart === -1) throw Object.assign(TypeError("Missing Kokoro graph"), { code: "bad_format" });

  return parseGraph(bytes, buf, baseOffset, dv, graphStart, graphEnd, full, offsets);
}

// The name of a graph input or output (ValueInfoProto field 1).
function valueName(bytes, start, end) {
  let i = start;
  while (i < end) {
    let tag = bytes[i++];
    if (tag >= 128) {
      tag = readVarintSlow(bytes, i, tag);
      i = nextPos;
    }
    const wire = tag & 7;
    if (wire === 0) {
      while (bytes[i++] >= 128) {}
    } else if (wire === 2) {
      let size = bytes[i++];
      if (size >= 128) {
        size = readVarintSlow(bytes, i, size);
        i = nextPos;
      }
      if (tag >>> 3 === 1) return decodeStr(bytes, i, i + size);
      i += size;
    } else if (wire === 5) {
      i += 4;
    } else {
      throw formatError("Unexpected graph field");
    }
  }
  return "";
}

// GraphProto initializers (field 5), nodes (field 1) and, in full mode,
// input (11) and output (12) names.
function parseGraph(bytes, buf, baseOffset, dv, graphStart, graphEnd, full, offsets) {
  const initial = new Map(),
    last = new Map(),
    nodes = [];
  const inputs = full ? [] : undefined,
    outputs = full ? [] : undefined;
  let i = graphStart;
  while (i < graphEnd) {
    let tag = bytes[i++];
    if (tag >= 128) {
      tag = readVarintSlow(bytes, i, tag);
      i = nextPos;
    }
    const wire = tag & 7;
    if (wire === 0) {
      while (bytes[i++] >= 128) {}
    } else if (wire === 2) {
      let size = bytes[i++];
      if (size >= 128) {
        size = readVarintSlow(bytes, i, size);
        i = nextPos;
      }
      const fStart = i;
      i += size;
      const num = tag >>> 3;
      if (num === 5) {
        parseTensor(bytes, buf, baseOffset, dv, fStart, i, initial, offsets);
      } else if (num === 1) {
        nodes.push(parseNode(bytes, buf, baseOffset, dv, fStart, i, nodes.length, last, full));
      } else if (full && num === 11) {
        inputs.push(valueName(bytes, fStart, i));
      } else if (full && num === 12) {
        outputs.push(valueName(bytes, fStart, i));
      }
    } else if (wire === 5) {
      i += 4;
    } else {
      throw formatError("Unexpected Kokoro graph field");
    }
  }
  return full ? { initial, nodes, last, inputs, outputs } : { initial, nodes, last };
}
