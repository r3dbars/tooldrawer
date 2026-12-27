// Pure-Node binary format screening for model weights and strict PNG pixel
// comparison. Format validation checks structural integrity only; it does not
// prove model inference executed or establish semantic output quality.
import { isUtf8 } from "node:buffer";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { extname } from "node:path";
import { crc32, gunzipSync, inflateSync } from "node:zlib";

export const SUPPORT_EXTS = new Set([".json", ".txt", ".vocab", ".merges", ".spm", ".bpe", ".tiktoken"]);
export const WEIGHT_EXTS = new Set([
  ".onnx", ".safetensors", ".gguf", ".wasm", ".tflite", ".ort", ".task", ".gz",
  ".bin", ".weights", ".data", ".onnx_data", ".params", ".mlmodel", ".pb", ".npy", ".npz", ".msgpack", ".tdk",
]);
const STRICT_FORMAT_EXTS = new Set([".onnx", ".safetensors", ".wasm", ".gguf", ".tflite", ".ort", ".task", ".gz"]);
const STUB_WEIGHT_TEXT_RE =
  /\b(?:stub|mock|fake|dummy|placeholder|synthetic)\s+(?:model|weights?|onnx|binary|tensor|graph|file|bytes?|data)\b|^(?:stub|mock|fake|dummy|placeholder|synthetic)(?:[-_\s.]+\w+){0,5}$/i;

// Buffered O(1)-RAM reader for large binary weight files.
function createFdReader(fd, fileSize) {
  const CHUNK = 8192;
  const buf = Buffer.allocUnsafe(CHUNK);
  let bufStart = -1;
  let bufEnd = -1;
  const readByte = (pos) => {
    if (pos < 0 || pos >= fileSize) return -1;
    if (pos < bufStart || pos >= bufEnd) {
      bufStart = pos;
      const got = readSync(fd, buf, 0, Math.min(CHUNK, fileSize - pos), pos);
      bufEnd = bufStart + got;
      if (got <= 0) return -1;
    }
    return buf[pos - bufStart];
  };
  const readVarint = (pos, limit = fileSize) => {
    let value = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (pos >= limit) return null;
      const b = readByte(pos);
      if (b < 0) return null;
      pos += 1;
      value |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return { value, pos };
      shift += 7n;
    }
    return null;
  };
  return { readByte, readVarint };
}

function inspectProtoSubmessage(reader, start, end, { maxField = 64, onField } = {}) {
  let pos = start;
  let count = 0;
  while (pos < end) {
    if (++count > 200_000) return false;
    const tag = reader.readVarint(pos, end);
    if (!tag) return false;
    pos = tag.pos;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (fieldNum < 1 || fieldNum > maxField) return false;
    if (wireType === 0) {
      const val = reader.readVarint(pos, end);
      if (!val) return false;
      onField?.(fieldNum, wireType, val.pos, 0, val.value);
      pos = val.pos;
    } else if (wireType === 1) {
      if (pos + 8 > end) return false;
      onField?.(fieldNum, wireType, pos, 8, null);
      pos += 8;
    } else if (wireType === 2) {
      const len = reader.readVarint(pos, end);
      if (!len || len.value < 0n || len.value > BigInt(end - len.pos)) return false;
      const fLen = Number(len.value);
      onField?.(fieldNum, wireType, len.pos, fLen, null);
      pos = len.pos + fLen;
    } else if (wireType === 5) {
      if (pos + 4 > end) return false;
      onField?.(fieldNum, wireType, pos, 4, null);
      pos += 4;
    } else {
      return false;
    }
  }
  return count > 0 && pos === end;
}

function inspectOnnxNode(reader, start, end) {
  let hasOpType = false;
  let isConstant = false;
  let hasAttr = false;
  const ok = inspectProtoSubmessage(reader, start, end, {
    maxField: 16,
    onField: (fieldNum, wireType, fStart, fLen) => {
      if (fieldNum === 4 && wireType === 2 && fLen > 0 && fLen <= 64) {
        let op = "";
        let ascii = true;
        for (let k = 0; k < fLen; k++) {
          const b = reader.readByte(fStart + k);
          if (b < 0x20 || b > 0x7e) { ascii = false; break; }
          op += String.fromCharCode(b);
        }
        if (ascii) {
          hasOpType = true;
          if (op === "Constant") isConstant = true;
        }
      } else if (fieldNum === 5 && wireType === 2 && fLen > 0) {
        hasAttr = true;
      }
    },
  });
  return { valid: ok && hasOpType, isConstantWeight: ok && isConstant && hasAttr };
}

function isValidOnnxInitializer(reader, start, end) {
  let hasDataOrDims = false;
  const ok = inspectProtoSubmessage(reader, start, end, {
    maxField: 32,
    onField: (fieldNum, wireType, _fStart, fLen) => {
      // TensorProto: dims(1), data_type(2), float_data(4), int32_data(5), int64_data(7),
      // name(8), raw_data(9), double_data(10), uint64_data(11), external_data(13), data_location(14)
      if ([1, 2, 4, 5, 7, 9, 10, 11, 13, 14].includes(fieldNum) && (wireType !== 2 || fLen > 0)) {
        hasDataOrDims = true;
      }
    },
  });
  return ok && hasDataOrDims;
}

function isValidOnnxValueInfo(reader, start, end) {
  let hasName = false;
  const ok = inspectProtoSubmessage(reader, start, end, {
    maxField: 16,
    onField: (fieldNum, wireType, _fStart, fLen) => {
      if (fieldNum === 1 && wireType === 2 && fLen > 0) hasName = true;
    },
  });
  return ok && hasName;
}

function validateOnnxGraph(reader, start, end) {
  let pos = start;
  let hasNode = false;
  let hasWeights = false;
  let hasInput = false;
  let hasOutput = false;
  let fields = 0;
  while (pos < end) {
    if (++fields > 5_000_000) return "ONNX GraphProto exceeds field limit";
    const tag = reader.readVarint(pos, end);
    if (!tag) return "ONNX GraphProto is not valid protobuf (stub or corrupt weights)";
    pos = tag.pos;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (fieldNum < 1 || fieldNum > 64) return "ONNX GraphProto contains invalid field tag";
    if (wireType === 0) {
      const val = reader.readVarint(pos, end);
      if (!val) return "ONNX GraphProto has truncated varint";
      pos = val.pos;
    } else if (wireType === 1) {
      if (pos + 8 > end) return "ONNX GraphProto has truncated 64-bit field";
      pos += 8;
    } else if (wireType === 2) {
      const len = reader.readVarint(pos, end);
      if (!len || len.value < 0n || len.value > BigInt(end - len.pos)) {
        return "ONNX GraphProto has truncated length-delimited field";
      }
      const fieldStart = len.pos;
      const fieldEnd = fieldStart + Number(len.value);
      if (fieldNum === 1 && len.value > 0n) {
        if (!hasNode || !hasWeights) {
          const info = inspectOnnxNode(reader, fieldStart, fieldEnd);
          if (info.valid) hasNode = true;
          if (info.isConstantWeight) hasWeights = true;
        }
      } else if ((fieldNum === 5 || fieldNum === 15) && len.value > 0n) {
        if (!hasWeights && isValidOnnxInitializer(reader, fieldStart, fieldEnd)) hasWeights = true;
      } else if (fieldNum === 11 && len.value > 0n) {
        if (!hasInput && isValidOnnxValueInfo(reader, fieldStart, fieldEnd)) hasInput = true;
      } else if (fieldNum === 12 && len.value > 0n) {
        if (!hasOutput && isValidOnnxValueInfo(reader, fieldStart, fieldEnd)) hasOutput = true;
      }
      pos = fieldEnd;
    } else if (wireType === 5) {
      if (pos + 4 > end) return "ONNX GraphProto has truncated 32-bit field";
      pos += 4;
    } else {
      return "ONNX GraphProto has invalid protobuf wire type";
    }
  }
  if (!hasNode || !hasWeights || !hasInput || !hasOutput) {
    return "ONNX GraphProto lacks executable nodes, initializers, inputs, or outputs (stub or empty graph)";
  }
  return null;
}

function validateOnnxFile(filePath, fileSize) {
  if (fileSize < 12) return "ONNX weight file is too small to be a valid ModelProto";
  const fd = openSync(filePath, "r");
  try {
    const reader = createFdReader(fd, fileSize);
    let pos = 0;
    let hasIrVersion = false;
    let hasValidGraph = false;
    let fields = 0;
    while (pos < fileSize) {
      if (++fields > 100_000) return "ONNX weight file has too many top-level protobuf fields";
      const tag = reader.readVarint(pos, fileSize);
      if (!tag) return "ONNX weight file is not valid protobuf (stub or corrupt weights)";
      pos = tag.pos;
      const fieldNum = Number(tag.value >> 3n);
      const wireType = Number(tag.value & 7n);
      if (fieldNum < 1 || fieldNum > 64) {
        return "ONNX weight file contains invalid ModelProto field tag (stub or corrupt weights)";
      }
      if (wireType === 0) {
        const val = reader.readVarint(pos, fileSize);
        if (!val) return "ONNX weight file has truncated varint";
        pos = val.pos;
        if (fieldNum === 1 && val.value >= 1n && val.value <= 100n) hasIrVersion = true;
      } else if (wireType === 1) {
        if (pos + 8 > fileSize) return "ONNX weight file has truncated 64-bit field";
        pos += 8;
      } else if (wireType === 2) {
        const len = reader.readVarint(pos, fileSize);
        if (!len || len.value < 0n || len.value > BigInt(fileSize - len.pos)) {
          return "ONNX weight file has truncated length-delimited field";
        }
        const fieldStart = len.pos;
        const fieldEnd = fieldStart + Number(len.value);
        if (fieldNum === 7) {
          const graphErr = validateOnnxGraph(reader, fieldStart, fieldEnd);
          if (graphErr) return graphErr;
          hasValidGraph = true;
        }
        pos = fieldEnd;
      } else if (wireType === 5) {
        if (pos + 4 > fileSize) return "ONNX weight file has truncated 32-bit field";
        pos += 4;
      } else {
        return "ONNX weight file is not valid protobuf wire format (stub or corrupt weights)";
      }
    }
    if (!hasIrVersion || !hasValidGraph) {
      return "ONNX weight file lacks ModelProto ir_version or valid graph (stub or corrupt weights)";
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function isConstantFillFile(fd, fileSize, startOffset = 0, minLen = 4) {
  const payloadLen = fileSize - startOffset;
  if (payloadLen < minLen) return payloadLen <= 0;
  const sampleSize = Math.min(4096, payloadLen);
  const offsets = payloadLen <= 12288
    ? [startOffset]
    : [startOffset, startOffset + Math.floor((payloadLen - sampleSize) / 2), fileSize - sampleSize];
  const sample = Buffer.allocUnsafe(sampleSize);
  let refByte = null;
  for (const off of offsets) {
    const len = payloadLen <= 12288 ? payloadLen : sampleSize;
    const buf = len === sampleSize ? sample : Buffer.allocUnsafe(len);
    const got = readSync(fd, buf, 0, len, off);
    if (got <= 0) return false;
    if (refByte === null) refByte = buf[0];
    for (let i = 0; i < got; i++) {
      if (buf[i] !== refByte) return false;
    }
  }
  return true;
}

const SAFETENSORS_DTYPE_BYTES = {
  BOOL: 1, U8: 1, I8: 1, F8_E5M2: 1, F8_E4M3: 1,
  I16: 2, U16: 2, F16: 2, BF16: 2,
  I32: 4, U32: 4, F32: 4,
  I64: 8, U64: 8, F64: 8, C64: 8,
};

function validateSafetensorsFile(filePath, fileSize) {
  if (fileSize < 16) return "Safetensors file is too small";
  const fd = openSync(filePath, "r");
  try {
    const lenBuf = Buffer.allocUnsafe(8);
    if (readSync(fd, lenBuf, 0, 8, 0) !== 8) return "Safetensors header truncated";
    const headerLen = lenBuf.readBigUInt64LE(0);
    if (headerLen < 2n || headerLen > BigInt(fileSize - 8) || headerLen > 100_000_000n) {
      return "Safetensors file has invalid header length (stub or corrupt weights)";
    }
    const headerBuf = Buffer.allocUnsafe(Number(headerLen));
    if (readSync(fd, headerBuf, 0, headerBuf.length, 8) !== headerBuf.length) {
      return "Safetensors header truncated";
    }
    let parsed;
    try {
      parsed = JSON.parse(headerBuf.toString("utf8"));
    } catch {
      return "Safetensors header is not valid JSON (stub or corrupt weights)";
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "Safetensors header is empty or invalid";
    }
    const payloadStart = 8 + Number(headerLen);
    const payloadBytes = fileSize - payloadStart;
    const spans = [];
    let hasNonEmptyTensor = false;
    for (const [key, meta] of Object.entries(parsed)) {
      if (key === "__metadata__") {
        if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "Invalid safetensors __metadata__";
        continue;
      }
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
        return `Safetensors tensor "${key}" has invalid metadata`;
      }
      const elemBytes = SAFETENSORS_DTYPE_BYTES[meta.dtype];
      if (!elemBytes) return `Safetensors tensor "${key}" has unsupported dtype`;
      if (!Array.isArray(meta.shape) || !meta.shape.every((d) => Number.isSafeInteger(d) && d >= 0)) {
        return `Safetensors tensor "${key}" has invalid shape`;
      }
      if (
        !Array.isArray(meta.data_offsets) ||
        meta.data_offsets.length !== 2 ||
        !meta.data_offsets.every((v) => Number.isSafeInteger(v) && v >= 0)
      ) {
        return `Safetensors tensor "${key}" has invalid data_offsets`;
      }
      const [start, end] = meta.data_offsets;
      if (start > end || end > payloadBytes) {
        return `Safetensors tensor "${key}" data_offsets exceed file payload`;
      }
      let expected = BigInt(elemBytes);
      for (const dim of meta.shape) expected *= BigInt(dim);
      if (BigInt(end - start) !== expected) {
        return `Safetensors tensor "${key}" byte size does not match dtype and shape`;
      }
      if (end > start) {
        hasNonEmptyTensor = true;
        spans.push([start, end]);
      }
    }
    if (!spans.length || !hasNonEmptyTensor) {
      return "Safetensors file contains no non-empty weight tensors (stub weights)";
    }
    spans.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) {
      if (spans[i][0] < spans[i - 1][1]) {
        return "Safetensors tensors have overlapping data_offsets (corrupt or stub weights)";
      }
    }
    if (isConstantFillFile(fd, fileSize, payloadStart, 4)) {
      return "Safetensors weight payload contains constant fill bytes (stub weights)";
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function validateWasmFile(filePath, fileSize) {
  if (fileSize <= 8) return "WASM module has no sections (empty header stub)";
  const fd = openSync(filePath, "r");
  try {
    const magic = Buffer.allocUnsafe(8);
    if (readSync(fd, magic, 0, 8, 0) !== 8 || !magic.equals(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]))) {
      return "WASM model file lacks valid WebAssembly magic header (stub or corrupt weights)";
    }
    const reader = createFdReader(fd, fileSize);
    let pos = 8;
    let hasCodeOrData = false;
    while (pos < fileSize) {
      const sectionId = reader.readByte(pos);
      if (sectionId < 0 || sectionId > 13) return "WASM model file contains invalid section id";
      pos += 1;
      const len = reader.readVarint(pos, fileSize);
      if (!len || len.value < 0n || len.value > BigInt(fileSize - len.pos)) {
        return "WASM model file has truncated section";
      }
      if ((sectionId === 10 || sectionId === 11) && len.value > 0n) hasCodeOrData = true;
      pos = len.pos + Number(len.value);
    }
    if (!hasCodeOrData) return "WASM model file lacks code or data sections (stub module)";
  } finally {
    closeSync(fd);
  }
  if (fileSize <= 64 * 1024 * 1024 && typeof WebAssembly?.validate === "function") {
    if (!WebAssembly.validate(readFileSync(filePath))) {
      return "WASM model file fails WebAssembly bytecode validation (stub or corrupt module)";
    }
  }
  return null;
}

function validateGgufFile(filePath, fileSize) {
  if (fileSize < 40) return "GGUF model file is too small (stub or truncated header)";
  const fd = openSync(filePath, "r");
  try {
    const hdr = Buffer.allocUnsafe(24);
    if (readSync(fd, hdr, 0, 24, 0) !== 24 || hdr.subarray(0, 4).toString("ascii") !== "GGUF") {
      return "GGUF model file lacks valid GGUF magic header (stub or corrupt weights)";
    }
    const version = hdr.readUInt32LE(4);
    const tensorCount = hdr.readBigUInt64LE(8);
    const kvCount = hdr.readBigUInt64LE(16);
    if (version < 1 || version > 3 || tensorCount < 1n || kvCount > 10_000_000n) {
      return "GGUF model file has invalid version or zero tensors (stub or corrupt weights)";
    }
    if (isConstantFillFile(fd, fileSize, 24, 4)) {
      return "GGUF payload contains constant fill bytes (stub weights)";
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function validateFlatBufferModel(filePath, fileSize, magics, label) {
  if (fileSize < 20) return `${label} model file is too small`;
  const fd = openSync(filePath, "r");
  try {
    const hdr = Buffer.allocUnsafe(Math.min(fileSize, 4096));
    const got = readSync(fd, hdr, 0, hdr.length, 0);
    if (got < 20) return `${label} model header truncated`;
    const rootOff = hdr.readUInt32LE(0);
    const id = hdr.subarray(4, 8).toString("ascii");
    if (!magics.includes(id) || rootOff < 8 || rootOff + 4 > fileSize) {
      return `${label} model file lacks valid FlatBuffer header (stub or corrupt weights)`;
    }
    const rootBuf = Buffer.allocUnsafe(4);
    if (readSync(fd, rootBuf, 0, 4, rootOff) !== 4) return `${label} FlatBuffer root truncated`;
    const vtableRel = rootBuf.readInt32LE(0);
    const vtablePos = rootOff - vtableRel;
    if (vtablePos < 4 || vtablePos + 4 > fileSize) {
      return `${label} FlatBuffer vtable offset out of bounds (stub or corrupt weights)`;
    }
    const vtBuf = Buffer.allocUnsafe(4);
    if (readSync(fd, vtBuf, 0, 4, vtablePos) !== 4) return `${label} FlatBuffer vtable truncated`;
    const vtableSize = vtBuf.readUInt16LE(0);
    const tableSize = vtBuf.readUInt16LE(2);
    if (vtableSize < 4 || vtableSize % 2 !== 0 || vtablePos + vtableSize > fileSize || tableSize < 4 || rootOff + tableSize > fileSize) {
      return `${label} FlatBuffer vtable structure invalid (stub or corrupt weights)`;
    }
    if (isConstantFillFile(fd, fileSize, 8, 4)) return `${label} model file contains constant fill bytes (stub weights)`;
    return null;
  } finally {
    closeSync(fd);
  }
}

function validateZipTaskFile(filePath, fileSize) {
  if (fileSize < 30) return "MediaPipe .task archive is too small";
  const fd = openSync(filePath, "r");
  try {
    const head = Buffer.allocUnsafe(30);
    if (readSync(fd, head, 0, 30, 0) !== 30 || !head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      return "MediaPipe .task archive lacks valid ZIP header";
    }
    const nameLen = head.readUInt16LE(26);
    if (nameLen < 1 || 30 + nameLen > fileSize) return "MediaPipe .task archive has empty or truncated entry";
    const tailLen = Math.min(fileSize, 65557);
    const tail = Buffer.allocUnsafe(tailLen);
    readSync(fd, tail, 0, tailLen, fileSize - tailLen);
    const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
    if (tail.lastIndexOf(eocdSig) < 0) return "MediaPipe .task archive lacks ZIP end-of-central-directory record";
    return null;
  } finally {
    closeSync(fd);
  }
}

function validateGzipFile(filePath, fileSize) {
  if (fileSize < 20) return "Gzip model file is too small";
  const fd = openSync(filePath, "r");
  try {
    const head = Buffer.allocUnsafe(10);
    if (readSync(fd, head, 0, 10, 0) !== 10 || head[0] !== 0x1f || head[1] !== 0x8b || head[2] !== 8 || (head[3] & 0xe0) !== 0) {
      return "Gzip model file lacks valid gzip header";
    }
    if (isConstantFillFile(fd, fileSize, 10, 4)) return "Gzip model payload contains constant fill bytes";
  } finally {
    closeSync(fd);
  }
  if (fileSize <= 4 * 1024 * 1024) {
    try {
      const inflated = gunzipSync(readFileSync(filePath), { maxOutputLength: 64 * 1024 * 1024 });
      if (!inflated.length) return "Gzip model file decompresses to empty payload";
    } catch {
      return "Gzip model file fails decompression (stub or corrupt archive)";
    }
  }
  return null;
}

export function verifySupportAssetFile(filePath, expectedBytes = null) {
  if (!filePath || !existsSync(filePath)) return "Missing pinned support asset";
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) return "Pinned support asset is empty";
  if (Number.isSafeInteger(expectedBytes) && expectedBytes > 0 && stat.size !== expectedBytes) {
    return `Support asset size (${stat.size}) does not match pinned intake size (${expectedBytes})`;
  }
  if (extname(filePath).toLowerCase() === ".json") {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (!parsed || typeof parsed !== "object") return "Support JSON asset is invalid";
    } catch {
      return "Support JSON asset is not valid JSON";
    }
  }
  return null;
}

export function verifyModelWeightFile(filePath, expectedBytes = null, { isPrimaryModel = false, name = null } = {}) {
  if (!filePath || !existsSync(filePath)) return "Missing model weight file";
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) return "Model weight file is empty";
  if (Number.isSafeInteger(expectedBytes) && expectedBytes > 0 && stat.size !== expectedBytes) {
    return `Model weight file size (${stat.size}) does not match pinned intake size (${expectedBytes})`;
  }
  const pathExt = extname(filePath).toLowerCase();
  const nameExt = name ? extname(name).toLowerCase() : "";
  const ext = STRICT_FORMAT_EXTS.has(nameExt) ? nameExt : (pathExt || nameExt);

  if (ext === ".onnx") return validateOnnxFile(filePath, stat.size);
  if (ext === ".safetensors") return validateSafetensorsFile(filePath, stat.size);
  if (ext === ".wasm") return validateWasmFile(filePath, stat.size);
  if (ext === ".gguf") return validateGgufFile(filePath, stat.size);
  if (ext === ".tflite") return validateFlatBufferModel(filePath, stat.size, ["TFL2", "TFL3"], "TFLite");
  if (ext === ".ort") return validateFlatBufferModel(filePath, stat.size, ["ORTM"], "ORT");
  if (ext === ".task") return validateZipTaskFile(filePath, stat.size);
  if (ext === ".gz") return validateGzipFile(filePath, stat.size);

  if (ext === ".json") {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      return "JSON model/config asset is not valid JSON";
    }
    if (!parsed || typeof parsed !== "object") return "JSON model/config asset is empty or invalid";
    if (isPrimaryModel) {
      if (parsed.stub || parsed.mock || parsed.fake || parsed.placeholder) {
        return "JSON model topology declares stub/mock flags";
      }
      const topologyKeys = ["modelTopology", "weightsManifest", "graph", "weights", "layers", "tensors", "nodes", "format"];
      if (!topologyKeys.some((k) => k in parsed)) {
        return "JSON model file lacks model topology or weights manifest structure";
      }
    }
    return null;
  }

  const headLen = Math.min(stat.size, 4096);
  const head = Buffer.allocUnsafe(headLen);
  const fd = openSync(filePath, "r");
  try {
    readSync(fd, head, 0, headLen, 0);
    if (isConstantFillFile(fd, stat.size, 0, 16)) {
      return "Model weight file contains constant fill bytes (stub weights)";
    }
    if (!SUPPORT_EXTS.has(ext) && !head.includes(0) && isUtf8(head)) {
      const text = head.toString("utf8").trim();
      if (stat.size <= 4096 && STUB_WEIGHT_TEXT_RE.test(text)) {
        return "Model weight file contains stub/placeholder text instead of model weights";
      }
      if (isPrimaryModel && stat.size < 256 && /^[\x20-\x7e\r\n\t]+$/.test(text)) {
        return "Primary model weight file is short plain ASCII text rather than binary weights";
      }
    }
  } finally {
    closeSync(fd);
  }
  return null;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
const KNOWN_CRITICAL_CHUNKS = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePngRgba(filePath) {
  const buf = readFileSync(filePath);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Require single 8-bit PNG");
  }
  let pos = 8;
  let ihdr = null;
  let trns = null;
  let sawIdat = false;
  let idatClosed = false;
  let sawIend = false;
  const idats = [];

  while (pos + 12 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    if (!/^[A-Za-z]{4}$/.test(type)) throw new Error("Invalid PNG chunk type");
    const isCritical = (buf[pos + 4] & 0x20) === 0;
    if (isCritical && !KNOWN_CRITICAL_CHUNKS.has(type)) {
      throw new Error(`Unknown critical PNG chunk ${type}`);
    }
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error("Truncated PNG chunk");
    const data = buf.subarray(dataStart, dataEnd);
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(pos + 4, dataEnd)) >>> 0;
    if (actualCrc !== expectedCrc) throw new Error(`Corrupt PNG ${type} CRC32`);
    pos = dataEnd + 4;

    if (!ihdr) {
      if (type !== "IHDR" || length !== 13) throw new Error("PNG must start with valid IHDR");
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      const interlace = data[12];
      if (
        width < 1 || height < 1 || width * height > 16_777_216 ||
        bitDepth !== 8 || !(colorType in PNG_CHANNELS) ||
        compression !== 0 || filter !== 0 || interlace !== 0
      ) {
        throw new Error("Require single 8-bit non-palette non-interlaced PNG");
      }
      ihdr = { width, height, colorType };
      continue;
    }
    if (type === "IHDR") throw new Error("Duplicate PNG IHDR");
    if (type === "acTL") throw new Error("Require single 8-bit PNG");
    if (type === "PLTE" && (ihdr.colorType === 0 || ihdr.colorType === 4 || sawIdat || length === 0 || length % 3 !== 0)) {
      throw new Error("Invalid PNG PLTE chunk");
    }
    if (type === "tRNS") {
      if (trns || sawIdat || ihdr.colorType === 4 || ihdr.colorType === 6) throw new Error("Invalid PNG tRNS placement");
      if ((ihdr.colorType === 0 && length !== 2) || (ihdr.colorType === 2 && length !== 6)) {
        throw new Error("Invalid PNG tRNS length");
      }
      trns = data;
    } else if (type === "IDAT") {
      if (idatClosed) throw new Error("Non-contiguous PNG IDAT chunks");
      sawIdat = true;
      idats.push(data);
    } else if (type === "IEND") {
      if (length !== 0) throw new Error("Invalid non-empty PNG IEND");
      sawIend = true;
      break;
    } else if (sawIdat) {
      idatClosed = true;
    }
  }
  if (!ihdr || !idats.length || !sawIend || pos !== buf.length) {
    throw new Error("Incomplete PNG image or trailing bytes after IEND");
  }

  const { width, height, colorType } = ihdr;
  const bpp = PNG_CHANNELS[colorType];
  const stride = width * bpp;
  const expectedRawLen = height * (1 + stride);
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idats), { maxOutputLength: expectedRawLen + 1 });
  } catch {
    throw new Error("Corrupt PNG zlib stream");
  }
  if (raw.length !== expectedRawLen) throw new Error("Corrupt PNG scanlines");

  const recon = Buffer.allocUnsafe(height * stride);
  for (let y = 0; y < height; y++) {
    const rowIn = y * (1 + stride);
    const rowOut = y * stride;
    const filterType = raw[rowIn];
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowIn + 1 + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
      let val;
      if (filterType === 0) val = byte;
      else if (filterType === 1) val = (byte + a) & 0xff;
      else if (filterType === 2) val = (byte + b) & 0xff;
      else if (filterType === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error("Invalid PNG scanline filter");
      recon[rowOut + x] = val;
    }
  }

  let rgba = recon;
  if (colorType !== 6) {
    rgba = Buffer.allocUnsafe(width * height * 4);
    if (colorType === 2) {
      const tr = trns ? trns.readUInt16BE(0) : -1;
      const tg = trns ? trns.readUInt16BE(2) : -1;
      const tb = trns ? trns.readUInt16BE(4) : -1;
      for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
        const r = recon[i], g = recon[i + 1], b = recon[i + 2];
        rgba[j] = r; rgba[j + 1] = g; rgba[j + 2] = b;
        rgba[j + 3] = trns && r === tr && g === tg && b === tb ? 0 : 255;
      }
    } else if (colorType === 0) {
      const tv = trns ? trns.readUInt16BE(0) : -1;
      for (let i = 0, j = 0; i < recon.length; i += 1, j += 4) {
        const v = recon[i];
        rgba[j] = v; rgba[j + 1] = v; rgba[j + 2] = v;
        rgba[j + 3] = trns && v === tv ? 0 : 255;
      }
    } else {
      for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
        const v = recon[i];
        rgba[j] = v; rgba[j + 1] = v; rgba[j + 2] = v; rgba[j + 3] = recon[i + 1];
      }
    }
  }

  const min = [255, 255, 255];
  const max = [0, 0, 0];
  let minA = 255;
  let maxA = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
    if (a > 16) {
      for (let c = 0; c < 3; c++) {
        if (rgba[i + c] < min[c]) min[c] = rgba[i + c];
        if (rgba[i + c] > max[c]) max[c] = rgba[i + c];
      }
    }
  }
  const hasContrast = max.some((v, c) => v - min[c] >= 16) || (maxA - minA >= 16);
  return { width, height, rgba, hasContrast };
}

// Mirror image-score.mjs geometry here so the wider ruled-page tolerance
// cannot admit an unrelated page with similar average brightness.
// Track blue rules across the middle of a synthetic workbook. Compare their
// count and spacing to the independently drawn page, even if margins move.
function pageRules({ rgba: data, width, height }) {
  const tracks = [];
  for (let x = Math.round(width * .14); x <= width * .86; x += 2) {
    const blue = y => {
      const i = (y * width + x) * 4;
      return data[i+2] - data[i] > 32 && data[i+2] > 105 && data[i] < 140;
    };
    for (let y = Math.round(height * .18); y < height * .92; y++) {
      if (!blue(y)) continue;
      const start = y;
      while (y < height && blue(y+1)) y++;
      if (y - start > 8) continue;
      const mid = (start + y) / 2;
      let best, distance = 7;
      for (const track of tracks) {
        const delta = Math.abs(track.ys.at(-1) - mid);
        if (track.x < x && x - track.x <= 18 && delta < distance) { best = track; distance = delta; }
      }
      if (!best) tracks.push(best = { ys: [] });
      best.x = x;
      best.ys.push(mid);
    }
  }
  return tracks.filter(t => t.ys.length > width * .21).map(({ ys }) => {
    const y = ys.reduce((a,b) => a+b) / ys.length;
    return { y, rms: Math.sqrt(ys.reduce((s,v) => s + (v-y)**2, 0) / ys.length) };
  }).sort((a,b) => a.y-b.y);
}

function alignedPage(actual, target) {
  const truth = pageRules(target);
  if (truth.length < 5 || truth.some(r => r.rms >= 1)) return false;
  const found = pageRules(actual);
  return found.length === truth.length &&
    found.every((r, i) => Math.abs(r.y - truth[i].y) < target.height * .09) &&
    found.reduce((sum, r) => sum + r.rms, 0) / found.length < target.height * .008;
}

export function comparePngPixels(pathA, pathB, { mode = "png-rgba-exact", repeat = false } = {}) {
  const a = decodePngRgba(pathA);
  const b = decodePngRgba(pathB);
  if (!a.hasContrast || !b.hasContrast) {
    return { match: false, maxDiff: Infinity, alphaMaxDiff: Infinity, meanDiff: Infinity, rmse: Infinity, reason: "Flat or blank PNG image" };
  }
  if (a.width !== b.width || a.height !== b.height) {
    return { match: false, maxDiff: Infinity, alphaMaxDiff: Infinity, meanDiff: Infinity, rmse: Infinity, reason: "PNG dimension mismatch" };
  }
  let maxDiff = 0;
  let alphaMaxDiff = 0;
  let sumDiff = 0;
  let sumSq = 0;
  for (let i = 0; i < a.rgba.length; i++) {
    const diff = Math.abs(a.rgba[i] - b.rgba[i]);
    if (diff > maxDiff) maxDiff = diff;
    if (i % 4 === 3 && diff > alphaMaxDiff) alphaMaxDiff = diff;
    sumDiff += diff;
    sumSq += diff * diff;
  }
  const meanDiff = sumDiff / a.rgba.length;
  const rmse = Math.sqrt(sumSq / a.rgba.length);
  let match;
  if (mode === "png-rgba-exact") {
    match = alphaMaxDiff <= 1 && maxDiff <= 1 && meanDiff <= 0.25;
  } else if (repeat) {
    match = alphaMaxDiff <= 1 && rmse <= 2 && meanDiff <= 0.5;
  } else if (mode === "ruled-page") {
    match = alphaMaxDiff <= 1 && rmse < 70 && alignedPage(a, b);
  } else {
    match = alphaMaxDiff <= 1 && rmse <= 12;
  }
  return { match, maxDiff, alphaMaxDiff, meanDiff, rmse };
}
