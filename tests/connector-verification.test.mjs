import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { crc32, deflateSync } from "node:zlib";

// No account, token or network. Exercise the command with an in-memory response.
function challenge(status, body, contentType = "text/plain", token = "fixture") {
  const stub = "globalThis.fetch = async () => new Response(" + JSON.stringify(body) + ", " +
    JSON.stringify({ status, headers: { "content-type": contentType } }) + ")";
  return spawnSync(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(stub),
    "scripts/verify-connectors.mjs", "--challenge",
  ], { encoding: "utf8", env: { ...process.env, OPENAI_APPS_CHALLENGE: token } });
}

test("submission check accepts only a matching plaintext domain challenge", () => {
  assert.equal(challenge(200, "fixture", "text/plain; charset=utf-8").status, 0);
  for (const failure of [
    challenge(404, "fixture"), challenge(200, "previous"), challenge(200, "fixture\n"),
    challenge(200, "fixture", "text/html"), challenge(200, "", "text/plain", ""),
  ]) {
    assert.equal(failure.status, 1);
    assert.doesNotMatch(failure.stderr + failure.stdout, /fixture|previous/);
  }
});

import { AUDIT_MCP_URL, METHOD, live, tasks, toolOutcome, inspectExport, clients, surfaces, interview, latest, outcome, target } from "../scripts/connector-acceptance.mjs";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { startingTools } from "../src/tools/registry.js";
import { formatSpeakersJson } from "../src/tools/identify-speakers/export.js";
import { attachTranscript } from "../src/tools/identify-speakers/format.js";

const answers = (...items) => async () => {
  assert.ok(items.length, "Unexpected question");
  return items.shift();
};

const sample = "And so, my fellow Americans: ask not what your country can do for you — ask what you can do for your country.";
const examples = {
  WAV: readFileSync("public/examples/jfk.wav"),
  PNG: readFileSync("public/examples/butterfly.png"),
  video: readFileSync("public/examples/story.mp4"),
  TXT: Buffer.from(sample),
  JSON: Buffer.from(JSON.stringify({ speakerCount: 2, turns: [
    { speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 },
  ] })),
};

const SHIPPED = ["voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"];
const hasExample = id => SHIPPED.includes(id);

// These in-memory answers never go through the signed-in receipt writer.
async function fixture(client = "claude", surface = "web", copied = sample) {
  const replies = ["yes", "yes", "1.2.3", "yes", "inline"];
  for (const { id } of live) {
    replies.push("inline", "yes");
    if (id === "transcribe") replies.push(copied, "yes");
    replies.push("host", "yes", hasExample(id) ? "private example " + id : "", "yes");
    if (id === "transcribe") replies.push("yes");
  }
  const r = await interview(client, surface, answers(...replies), async path => {
    const id = path.split(" ").at(-1);
    return id === "remove-music" ? stereoFromJfk() : examples[tasks[id][0]];
  });
  assert.equal(outcome(r), copied === sample ? "partial" : "failed");
  // A new tool's export has no example here, and inspectExport may not read its type yet.
  for (const { id } of live) if (!hasExample(id)) {
    r.tools[id].file = { id, format: tasks[id][0], seconds: 1, bytes: 1024, sha256: "a".repeat(64) };
    r.tools[id].fileCheck = "valid";
  }
  // Stand in for distinct outputs where the fixture reuses the same example bytes.
  for (const [index, row] of Object.values(r.tools).entries()) {
    assert.equal(row.fileCheck, "valid");
    row.file.sha256 = index.toString(16).padStart(64, "0");
  }
  return r;
}

test("each target requires the whole live catalog and discards paths and copied text", async () => {
  assert.throws(() => target("grokbuild", "mac"));
  assert.throws(() => target("claude", "desktop"));
  assert.deepEqual(Object.keys(tasks).sort(), startingTools.map(t => t.id).sort());
  assert.deepEqual(live.map(t => t.id).sort(), Object.keys(tasks).sort());
  for (const client of Object.keys(clients)) for (const surface of surfaces) {
    const r = await fixture(client, surface);
    assert.equal(outcome(r), "passed");
    assert.equal(r.tools.voice.file.seconds, 11);
    assert.equal(r.tools["remove-music"].file.seconds, 0.5);
    assert.doesNotMatch(JSON.stringify(r), /private example|americans/i);
    assert.equal(outcome({ ...r, version: "unknown" }), "partial");
    assert.equal(outcome({ ...r, private: "no" }), "failed");
    assert.equal(outcome({ ...r, repeat: undefined }), "partial");
    assert.equal(outcome({ ...r, phrase: undefined }), "partial");
  }
});

test("missing, incorrect, blocked and browser evidence cannot pass for any tool", async () => {
  const r = await fixture();
  for (const { id } of live) {
    const row = r.tools[id];
    const other = live.find(t => t.id !== id);
    const duplicate = r.tools[other.id].file.sha256;
    delete r.tools[id];
    assert.equal(toolOutcome(r, id), "pending");
    assert.equal(outcome(r), "partial");
    for (const [change, state] of [
      [{ panel: "browser" }, "fallback"], [{ route: "browser" }, "fallback"],
      [{ route: "unavailable" }, "blocked"], [{ panel: "blocked" }, "blocked"],
      [{ route: "failed" }, "failed"], [{ result: "no" }, "failed"],
      [{ reopened: "no" }, "failed"], [{ recovery: "no" }, "failed"],
      [{ recovery: undefined }, "partial"], [{ result: "unknown" }, "partial"],
      [{ reopened: undefined }, "partial"], [{ file: undefined }, "partial"],
      [{ file: { ...row.file, id: "other" } }, "partial"],
      [{ file: { ...row.file, format: "other" } }, "partial"],
      [{ file: { ...row.file, sha256: "bad" } }, "partial"],
      [{ file: { ...row.file, sha256: duplicate } }, "partial"],
      [{ fileCheck: "invalid" }, "failed"],
      [{ file: { ...row.file, bytes: 0 } }, "partial"],
    ]) {
      r.tools[id] = { ...row, ...change };
      assert.equal(toolOutcome(r, id), state, id);
      assert.equal(outcome(r), state, id);
    }
    r.tools[id] = row;
    assert.equal(inspectExport(id, Buffer.alloc(1024)), undefined);
  }
  assert.equal(inspectExport("remove-music", examples.WAV), undefined);
  assert.equal(inspectExport("transcribe", Buffer.from("my fellow americans your country")), undefined);
  assert.equal(inspectExport("identify-speakers", Buffer.from('{"turns":[]}')), undefined);
  assert.equal(outcome(await fixture("claude", "mac", "my fellow americans your country")), "failed");
});

test("the audit address and isolation are required before any prompts", async () => {
  const asked = [];
  const r = await interview("claude", "web", async question => { asked.push(question); return "blocked"; });
  assert.equal(outcome(r), "blocked");
  assert.ok(asked[0].includes(AUDIT_MCP_URL));
  assert.equal(new URL(AUDIT_MCP_URL).searchParams.get("td_probe"), "audit");
  for (const answer of ["no", "unknown"])
    assert.equal(outcome(await interview("chatgpt", "web", answers("yes", answer))), "blocked");
});

test("an unreadable export keeps the other observations without recording the path", async () => {
  const r = await interview("claude", "mac", answers("yes", "yes", "1.2", "yes", "inline",
    "inline", "yes", "host", "yes", "private example", "yes", ...live.slice(1).map(() => "unknown")),
    async () => undefined);
  assert.equal(r.tools.voice.fileCheck, "unreadable");
  assert.equal(Object.keys(r.tools).length, live.length);
  assert.equal(outcome(r), "partial");
  assert.doesNotMatch(JSON.stringify(r), /private example/);
});

test("status isolates releases, clients and devices and never borrows a simulation or an older pass", async () => {
  const r = { ...await fixture("grokbot", "windows"), method: METHOD, endpoint: AUDIT_MCP_URL, sha: "a", client: "grokbot",
    surface: "windows", checkedAt: "2026-01-01T00:00:00Z" };
  assert.equal(outcome(r), "passed");
  const recent = { ...r, checkedAt: "2026-01-02T00:00:00Z", setup: "blocked" };
  for (const change of [{ method: "manual-v4" }, { method: "simulation" }, { checkedAt: "bad" }, { sha: "b" }, { surface: "mac" }, { client: "claude" }, { endpoint: HOSTED_MCP_URL }]) {
    assert.equal(latest([{ ...r, ...change }], "a", "grokbot", "windows"), undefined);
  }
  assert.equal(latest([null, { ...r, checkedAt:"2099-01-01T00:00:00Z" }, recent, r], "a", "grokbot", "windows"), recent);
});

// ---- Hardened inspectExport helpers & regression tests ----

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngChunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function buildPng({ width = 2, height = 2, bitDepth = 8, colorType = 6, interlace = 0, raw, plte, extraChunk, extraBetweenIdats, emptyIdat } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[12] = interlace;
  const samples = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType] ?? 4;
  const payload = raw ?? Buffer.alloc(height * (1 + Math.ceil((width * samples * bitDepth) / 8)));
  const idat = deflateSync(payload);
  const chunks = [PNG_SIG, pngChunk("IHDR", ihdr)];
  if (plte) chunks.push(pngChunk("PLTE", plte));
  if (extraChunk) chunks.push(extraChunk);
  if (emptyIdat) chunks.push(pngChunk("IDAT"));
  if (extraBetweenIdats) {
    const mid = Math.max(1, idat.length >> 1);
    chunks.push(pngChunk("IDAT", idat.subarray(0, mid)), pngChunk("tEXt", Buffer.from("k\0v")), pngChunk("IDAT", idat.subarray(mid)));
  } else {
    chunks.push(pngChunk("IDAT", idat));
  }
  chunks.push(pngChunk("IEND"));
  return Buffer.concat(chunks);
}

function mp4Box(type, ...parts) {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

function u32be(...vals) {
  const b = Buffer.alloc(vals.length * 4);
  vals.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
}

function u64be(val) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(val), 0);
  return b;
}

function makeTrak({ trackId = 1, kind = "vide", codec = "avc1", width = 64, height = 64, entryLen = 78,
  sampleSizes = [], chunkOffset = 0, sttsEntries = null, sampleDescIdx = 1 } = {}) {
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(trackId, 12);
  tkhd.writeUInt32BE(width << 16, 76);
  tkhd.writeUInt32BE(height << 16, 80);
  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(1000, 12);
  if (sampleSizes.length) mdhd.writeUInt32BE(sampleSizes.length * 40, 16);
  const hdlr = Buffer.alloc(24);
  hdlr.write(kind, 8, "latin1");
  const entryBody = Buffer.alloc(entryLen);
  if (kind === "vide" && entryLen >= 28) {
    entryBody.writeUInt16BE(width, 24);
    entryBody.writeUInt16BE(height, 26);
  }
  const stsd = mp4Box("stsd", u32be(0, 1), mp4Box(codec, entryBody));
  const stts = sttsEntries
    ? mp4Box("stts", u32be(0, sttsEntries.length, ...sttsEntries.flat()))
    : sampleSizes.length
      ? mp4Box("stts", u32be(0, 1, sampleSizes.length, 40))
      : mp4Box("stts", u32be(0, 0));
  const stsc = sampleSizes.length
    ? mp4Box("stsc", u32be(0, 1, 1, sampleSizes.length, sampleDescIdx))
    : mp4Box("stsc", u32be(0, 0));
  const stsz = mp4Box("stsz", u32be(0, 0, sampleSizes.length, ...sampleSizes));
  const stco = sampleSizes.length
    ? mp4Box("stco", u32be(0, 1, chunkOffset))
    : mp4Box("stco", u32be(0, 0));
  const stbl = mp4Box("stbl", stsd, stts, stsc, stsz, stco);
  return mp4Box("trak", mp4Box("tkhd", tkhd), mp4Box("mdia", mp4Box("mdhd", mdhd), mp4Box("hdlr", hdlr), mp4Box("minf", stbl)));
}

function buildFragmentedMp4({ mdatBytes = Buffer.from([0, 0, 0, 8, 0x65, 1, 2, 3, 4, 5, 6, 7]), extraSidxBytes = 0, sidxScale = 1000 } = {}) {
  const ftyp = mp4Box("ftyp", Buffer.from("isom"), u32be(0), Buffer.from("iso5"));
  const mvhd = Buffer.alloc(96);
  mvhd.writeUInt32BE(1000, 12);
  const trex = Buffer.alloc(24);
  trex.writeUInt32BE(1, 4);
  trex.writeUInt32BE(mdatBytes.length, 16);
  const moov = mp4Box("moov", mp4Box("mvhd", mvhd), makeTrak({ trackId: 1 }), mp4Box("mvex", mp4Box("trex", trex)));
  const mfhd = mp4Box("mfhd", u32be(0, 1));
  const tfhd = mp4Box("tfhd", u32be(0x020000, 1));
  const makeMoof = (dataOffset) => mp4Box("moof", mfhd, mp4Box("traf", tfhd, mp4Box("trun", u32be(0x000201, 1, dataOffset, mdatBytes.length))));
  const moof = makeMoof(makeMoof(0).length + 8);
  const mdat = mp4Box("mdat", mdatBytes);
  const sidxBody = Buffer.alloc(36);
  sidxBody.writeUInt32BE(1, 4);
  sidxBody.writeUInt32BE(sidxScale, 8);
  sidxBody.writeUInt16BE(1, 22);
  sidxBody.writeUInt32BE(moof.length + mdat.length + extraSidxBytes, 24);
  const sidx = mp4Box("sidx", sidxBody);
  return Buffer.concat([ftyp, moov, sidx, moof, mdat]);
}

function ebmlVint(n) {
  if (n < 0x7f) return Buffer.from([0x80 | n]);
  if (n < 0x3fff) return Buffer.from([0x40 | (n >> 8), n & 0xff]);
  throw Error("Test VINT too large");
}

function ebmlEl(idHex, payload, unknownSize = false) {
  const id = Buffer.from(idHex, "hex");
  const body = Buffer.isBuffer(payload) ? payload : Buffer.concat(payload);
  const size = unknownSize ? Buffer.from("01ffffffffffffff", "hex") : ebmlVint(body.length);
  return Buffer.concat([id, size, body]);
}

function buildWebm({
  docType = "webm", trackType = 1, codec = null, width = 64, height = 48,
  frameBytes = Buffer.from([0x9d, 0x01, 0x2a, 0x40, 0x00]), includeCluster = true,
  unknownSizes = false, useBlockGroup = false, timestampScale = 1000000,
  tsBytes = 4, duration = null, includeClusterTs = true, clusterFirst = false,
  trailing = Buffer.alloc(0),
} = {}) {
  const ebml = ebmlEl("1a45dfa3", [ebmlEl("4282", Buffer.from(docType, "ascii"))]);
  const tsBuf = Buffer.alloc(tsBytes);
  if (tsBytes === 8) tsBuf.writeBigUInt64BE(BigInt(timestampScale), 0);
  else tsBuf.writeUInt32BE(timestampScale, 0);
  const infoKids = [ebmlEl("2ad7b1", tsBuf)];
  if (duration !== null) {
    const db = Buffer.alloc(4);
    db.writeFloatBE(duration, 0);
    infoKids.push(ebmlEl("4489", db));
  }
  const info = ebmlEl("1549a966", infoKids);
  const trackKids = [
    ebmlEl("d7", Buffer.from([1])),
    ebmlEl("83", Buffer.from([trackType])),
    ebmlEl("86", Buffer.from(codec ?? (trackType === 1 ? "V_VP9" : "A_OPUS"), "ascii")),
  ];
  if (trackType === 1) {
    trackKids.push(ebmlEl("e0", [ebmlEl("b0", Buffer.from([width])), ebmlEl("ba", Buffer.from([height]))]));
  }
  const tracks = ebmlEl("1654ae6b", [ebmlEl("ae", trackKids)]);
  const segKids = [];
  let cluster = null;
  if (includeCluster) {
    const blockPayload = Buffer.concat([Buffer.from([0x81, 0x00, 0x00, 0x80]), frameBytes]);
    const block = useBlockGroup ? ebmlEl("a0", [ebmlEl("a1", blockPayload)]) : ebmlEl("a3", blockPayload);
    const cKids = includeClusterTs ? [ebmlEl("e7", Buffer.from([0])), block] : [block];
    cluster = ebmlEl("1f43b675", cKids, unknownSizes);
  }
  if (clusterFirst && cluster) segKids.push(cluster, info, tracks);
  else { segKids.push(info, tracks); if (cluster) segKids.push(cluster); }
  return Buffer.concat([ebml, ebmlEl("18538067", segKids, unknownSizes), trailing]);
}

function buildWav({ channels = 1, sampleRate = 16000, format = 1, bits = 16, pcm, trailing = Buffer.alloc(0), extraChunk = Buffer.alloc(0), extensible = false }) {
  const blockAlign = (channels * bits) / 8;
  let fmt;
  if (extensible) {
    fmt = Buffer.alloc(48);
    fmt.write("fmt ", 0, "ascii");
    fmt.writeUInt32LE(40, 4);
    fmt.writeUInt16LE(0xfffe, 8);
    fmt.writeUInt16LE(channels, 10);
    fmt.writeUInt32LE(sampleRate, 12);
    fmt.writeUInt32LE(sampleRate * blockAlign, 16);
    fmt.writeUInt16LE(blockAlign, 20);
    fmt.writeUInt16LE(bits, 22);
    fmt.writeUInt16LE(22, 24);
    fmt.writeUInt16LE(bits, 26);
    fmt.writeUInt32LE(format, 32);
    fmt.write("00001000800000aa00389b71", 36, "hex");
  } else {
    fmt = Buffer.alloc(24);
    fmt.write("fmt ", 0, "ascii");
    fmt.writeUInt32LE(16, 4);
    fmt.writeUInt16LE(format, 8);
    fmt.writeUInt16LE(channels, 10);
    fmt.writeUInt32LE(sampleRate, 12);
    fmt.writeUInt32LE(sampleRate * blockAlign, 16);
    fmt.writeUInt16LE(blockAlign, 20);
    fmt.writeUInt16LE(bits, 22);
  }
  const dataHead = Buffer.alloc(8);
  dataHead.write("data", 0, "ascii");
  dataHead.writeUInt32LE(pcm.length, 4);
  const body = Buffer.concat([fmt, extraChunk, dataHead, pcm, trailing]);
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write("WAVE", 8, "ascii");
  return Buffer.concat([riff, body]);
}

// Derive legitimate PCM slices from existing checkout jfk.wav bytes (no synthesis).
const jfkDataAt = examples.WAV.indexOf("data", 12, "ascii");
const jfkPcm = examples.WAV.subarray(jfkDataAt + 8, jfkDataAt + 8 + examples.WAV.readUInt32LE(jfkDataAt + 4));

function stereoFromJfk({ rightSilent = false, frames = 8000 } = {}) {
  const n = Math.min(frames, jfkPcm.length >> 1);
  const stereoPcm = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const s = jfkPcm.readInt16LE(i * 2);
    stereoPcm.writeInt16LE(s, i * 4);
    stereoPcm.writeInt16LE(rightSilent ? 0 : s, i * 4 + 2);
  }
  return buildWav({ channels: 2, sampleRate: 16000, pcm: stereoPcm });
}

test("inspectExport accepts legitimate PNG exports and rejects corrupt PNGs with valid outer markers", () => {
  const twoColorPlte = Buffer.from([10, 20, 30, 40, 50, 60]);
  // Valid Sub-filtered 8-bit indexed PNG: row 0 = [0, 1] (raw Sub: 0, 1); row 1 = Up [1, 0] (raw Up: 1, 255 -> 1+0=1, 255+1=0)
  const filteredIndexed = buildPng({ width: 2, height: 2, colorType: 3, bitDepth: 8, plte: twoColorPlte, raw: Buffer.from([1, 0, 1, 2, 1, 255]) });
  // Valid 4-bit indexed PNG width=1: high nibble index 1 (<2), low padding nibble 0xf (must be ignored!)
  const padded4BitIndexed = buildPng({ width: 1, height: 1, colorType: 3, bitDepth: 4, plte: twoColorPlte, raw: Buffer.from([0, 0x1f]) });
  // Valid Adam7 interlaced 3x3 RGBA PNG (passes 0, 3, 4, 5, 6 = 5+5+9+10+13 = 42 raw bytes)
  const adam7Rgba = buildPng({ width: 3, height: 3, colorType: 6, interlace: 1, raw: Buffer.alloc(42) });
  // Valid Adam7 interlaced 3x3 indexed PNG (passes 0,3,4,5,6 = 2+2+3+4+4 = 15 raw bytes)
  const adam7Indexed = buildPng({ width: 3, height: 3, colorType: 3, bitDepth: 8, interlace: 1, plte: twoColorPlte, raw: Buffer.alloc(15) });
  // Valid Paeth/Average filtered indexed PNG (row 0 = Avg [0, 1] -> [0, 1]; row 1 = Paeth [1, 255] -> [1, 0])
  const paethAvgIndexed = buildPng({ width: 2, height: 2, colorType: 3, bitDepth: 8, plte: twoColorPlte, raw: Buffer.from([3, 0, 1, 4, 1, 255]) });
  // Leading 0-byte IDAT chunk before real IDAT (spec-legal)
  const withEmptyIdat = buildPng({ width: 2, height: 2, colorType: 6, emptyIdat: true });

  const validPngs = [
    examples.PNG,
    readFileSync("public/examples/daisy.png"),
    readFileSync("src/home/chapters/video/assets/clip.png"),
    filteredIndexed, padded4BitIndexed, adam7Rgba, adam7Indexed, paethAvgIndexed, withEmptyIdat,
    new Uint8Array(examples.PNG),
  ];
  for (const id of ["cutout", "upscale", "find-moments"]) {
    for (const png of validPngs) assert.ok(inspectExport(id, png), id);
  }

  const shallowFake = Buffer.alloc(64);
  PNG_SIG.copy(shallowFake, 0);
  shallowFake.write("IHDR", 12, "latin1");
  shallowFake.write("IEND", 56, "latin1");

  const badCrc = Buffer.from(examples.PNG);
  badCrc[badCrc.length - 1] ^= 0x01;

  const ihdr2x2 = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
  const ihdrOnly = Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr2x2), pngChunk("IEND")]);
  const emptyIdatOnly = Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr2x2), pngChunk("IDAT"), pngChunk("IEND")]);
  const badZlib = Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr2x2), pngChunk("IDAT", Buffer.from("not-valid-zlib-data")), pngChunk("IEND")]);
  const idatTrailing = Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr2x2), pngChunk("IDAT", Buffer.concat([deflateSync(Buffer.alloc(18)), Buffer.from("junk")])), pngChunk("IEND")]);
  const shortScanlines = buildPng({ width: 2, height: 2, colorType: 6, raw: Buffer.alloc(17) });
  const badFilterRaw = Buffer.alloc(18);
  badFilterRaw[0] = 9;
  const badFilter = buildPng({ width: 2, height: 2, colorType: 6, raw: badFilterRaw });
  const splitIdat = buildPng({ width: 4, height: 4, colorType: 6, extraBetweenIdats: true });
  const missingPlte = buildPng({ width: 2, height: 2, colorType: 3, bitDepth: 8, raw: Buffer.alloc(6) });
  const outOfRangePlte = buildPng({ width: 1, height: 1, colorType: 3, bitDepth: 8, plte: Buffer.from([10, 20, 30]), raw: Buffer.from([0, 255]) });
  // Sub filter adds to previous pixel: [1, 1] -> [1, 2] which is >= 2-entry PLTE!
  const filteredOutOfRangePlte = buildPng({ width: 2, height: 1, colorType: 3, bitDepth: 8, plte: twoColorPlte, raw: Buffer.from([1, 1, 1]) });
  const outOfRange4BitPlte = buildPng({ width: 2, height: 1, colorType: 3, bitDepth: 4, plte: twoColorPlte, raw: Buffer.from([0, 0x02]) });
  const unknownCritical = buildPng({ width: 2, height: 2, colorType: 6, extraChunk: pngChunk("FAKE", Buffer.from("no")) });
  const zeroWidth = buildPng({ width: 0, height: 2, colorType: 6, raw: Buffer.alloc(0) });
  const hugeDim = Buffer.concat([PNG_SIG, pngChunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0x50, 0, 8, 0, 0, 0, 0])), pngChunk("IDAT", deflateSync(Buffer.alloc(4))), pngChunk("IEND")]);
  const badDepth = buildPng({ width: 2, height: 2, colorType: 6, bitDepth: 4, raw: Buffer.alloc(10) });
  const trailingBytes = Buffer.concat([examples.PNG, Buffer.from("extra")]);
  const truncatedPng = examples.PNG.subarray(0, -12);
  // Deflate bomb: 2 MB all-zero stream shoved into a 2x2 RGBA PNG (maxOutputLength=18 aborts immediately)
  const bombIdat = deflateSync(Buffer.alloc(2 * 1024 * 1024), { level: 9 });
  const deflateBomb = Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr2x2), pngChunk("IDAT", bombIdat), pngChunk("IEND")]);

  for (const [label, bad] of [
    ["shallow fake", shallowFake], ["bad CRC", badCrc], ["no IDAT", ihdrOnly], ["empty IDAT only", emptyIdatOnly],
    ["bad zlib", badZlib], ["IDAT trailing", idatTrailing], ["short scanlines", shortScanlines],
    ["bad filter", badFilter], ["non-consecutive IDAT", splitIdat], ["missing PLTE", missingPlte],
    ["out-of-range PLTE", outOfRangePlte], ["filtered out-of-range PLTE", filteredOutOfRangePlte],
    ["4-bit out-of-range PLTE", outOfRange4BitPlte], ["unknown critical chunk", unknownCritical],
    ["zero width", zeroWidth], ["oversized dim", hugeDim], ["bad bitDepth", badDepth],
    ["trailing bytes", trailingBytes], ["truncated", truncatedPng], ["deflate bomb", deflateBomb],
  ]) {
    for (const id of ["cutout", "upscale", "find-moments"]) {
      assert.equal(inspectExport(id, bad), undefined, `${id}: ${label}`);
    }
  }
});

test("inspectExport accepts legitimate MP4/MOV/WebM exports and rejects shallow, fake or corrupt videos", () => {
  const mov = readFileSync("tests/fixtures/camera-clip.mov");
  const demoMp4 = readFileSync("public/listing/voiceover-demo.mp4");
  const demoWebm = readFileSync("public/listing/voiceover-demo.webm");
  const fragMp4 = buildFragmentedMp4();
  const webm = buildWebm();
  const liveWebm = buildWebm({ unknownSizes: true, useBlockGroup: true });
  const webm8ByteTs = buildWebm({ tsBytes: 8, includeClusterTs: false });
  const webmTrailingVoid = buildWebm({ trailing: ebmlEl("ec", Buffer.alloc(8)) });
  const webmClusterFirst = buildWebm({ clusterFirst: true });

  // Valid ISOBMFF fMP4 with mdat BEFORE moof using tfhd base_data_offset and omitting trun data_offset
  const ftyp = mp4Box("ftyp", Buffer.from("isom"), u32be(0), Buffer.from("isom"));
  const mvhd = Buffer.alloc(96);
  mvhd.writeUInt32BE(1000, 12);
  const trex = Buffer.alloc(24);
  trex.writeUInt32BE(1, 4);
  const moovFrag = mp4Box("moov", mp4Box("mvhd", mvhd), makeTrak({ trackId: 1 }), mp4Box("mvex", mp4Box("trex", trex)));
  const vidPayload = Buffer.from([0, 0, 0, 4, 0x65, 0x88, 0x80, 0x40]);
  const mdatBefore = mp4Box("mdat", vidPayload);
  const mdatBeforeOffset = ftyp.length + moovFrag.length + 8;
  const fmp4BaseOffset = Buffer.concat([
    ftyp, moovFrag, mdatBefore,
    mp4Box("moof", mp4Box("mfhd", u32be(0, 1)), mp4Box("traf", mp4Box("tfhd", u32be(0x000001, 1), u64be(mdatBeforeOffset)), mp4Box("trun", u32be(0x000200, 1, vidPayload.length)))),
  ]);

  // Valid flat MP4 with playable video + empty 0-sample audio track + QuickTime ©too metadata box
  const flatMdat = mp4Box("mdat", vidPayload);
  const flatMoov = mp4Box("moov", mp4Box("mvhd", mvhd), mp4Box("\u00a9too", Buffer.from("ToolDrawer")),
    makeTrak({ trackId: 1, kind: "vide", sampleSizes: [vidPayload.length], chunkOffset: ftyp.length + 8 }),
    makeTrak({ trackId: 2, kind: "soun", codec: "mp4a", sampleSizes: [] }));
  const flatEmptyAudio = Buffer.concat([ftyp, flatMdat, flatMoov]);

  for (const [box, delta] of [["stts", 12], ["stsc", 16]]) {
    const inconsistent = Buffer.from(flatEmptyAudio);
    inconsistent.writeUInt32BE(2, inconsistent.indexOf(box) + delta);
    assert.equal(inspectExport("edit-video", inconsistent), undefined, box);
  }

  // A second chunk cannot be hidden behind an exhausted sample count.
  const extraOffset = Buffer.from(flatEmptyAudio);
  const extraStcoAt = extraOffset.indexOf("stco");
  for (const box of ["moov", "trak", "mdia", "minf", "stbl", "stco"]) {
    const at = extraOffset.indexOf(box) - 4;
    extraOffset.writeUInt32BE(extraOffset.readUInt32BE(at) + 4, at);
  }
  extraOffset.writeUInt32BE(2, extraStcoAt + 8);
  assert.equal(inspectExport("edit-video", Buffer.concat([
    extraOffset.subarray(0, extraStcoAt + 16), u32be(0xffffffff), extraOffset.subarray(extraStcoAt + 16),
  ])), undefined);

  // Valid multi-trun fMP4 where second trun omits data_offset and continues inside mdat
  const twoSliceMdat = mp4Box("mdat", vidPayload, vidPayload);
  const makeTwoTrun = off => mp4Box("moof", mp4Box("mfhd", u32be(0, 1)),
    mp4Box("traf", mp4Box("tfhd", u32be(0x020000, 1)),
      mp4Box("trun", u32be(0x000201, 1, off, vidPayload.length)),
      mp4Box("trun", u32be(0x000200, 1, vidPayload.length))));
  const twoTrunMoof = makeTwoTrun(makeTwoTrun(0).length + 8);
  const validMultiTrun = Buffer.concat([ftyp, moovFrag, twoTrunMoof, twoSliceMdat]);

  // Valid long fragmented MP4 with >4096 top-level boxes (2200 fragments = 4402 boxes)
  const makeSmallMoof = off => mp4Box("moof", mp4Box("mfhd", u32be(0, 1)),
    mp4Box("traf", mp4Box("tfhd", u32be(0x020000, 1)), mp4Box("trun", u32be(0x000201, 1, off, vidPayload.length))));
  const smallMoof = makeSmallMoof(makeSmallMoof(0).length + 8);
  const manyFragParts = [ftyp, moovFrag];
  for (let i = 0; i < 2200; i++) manyFragParts.push(smallMoof, flatMdat);
  const longFragMp4 = Buffer.concat(manyFragParts);

  for (const id of ["edit-video", "add-captions", "reframe-video"]) {
    for (const [label, ok] of [
      ["story.mp4", examples.video], ["voiceover-demo.mp4", demoMp4], ["camera-clip.mov", mov],
      ["fragmented mp4", fragMp4], ["fmp4 base_data_offset", fmp4BaseOffset],
      ["flat mp4 empty audio", flatEmptyAudio], ["multi-trun fmp4", validMultiTrun],
      ["2200-frag fmp4", longFragMp4], ["voiceover-demo.webm", demoWebm],
      ["standard webm", webm], ["live webm", liveWebm], ["8-byte uint webm", webm8ByteTs],
      ["trailing void webm", webmTrailingVoid], ["cluster-first webm", webmClusterFirst],
    ]) assert.ok(inspectExport(id, ok), `${id}: ${label}`);
  }

  // Shallow / fake / corrupt videos
  const shallowFtyp = Buffer.concat([Buffer.alloc(4), Buffer.from("ftyp"), Buffer.alloc(24)]);
  const shallowEbml = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(28)]);
  const heicStub = mp4Box("ftyp", Buffer.from("heic"), u32be(0), Buffer.from("mif1"));
  const audioOnlyM4a = readFileSync("public/examples/street.m4a");

  // Bogus 0-duration fake-codec M4A-branded 1-byte MP4
  const bogusFtyp = mp4Box("ftyp", Buffer.from("M4A "), u32be(0));
  const bogusMoov = mp4Box("moov", mp4Box("mvhd", mvhd),
    makeTrak({ trackId: 1, codec: "fake", entryLen: 28, sampleSizes: [1], chunkOffset: bogusFtyp.length + 8, sttsEntries: [] }));
  const bogusMp4 = Buffer.concat([bogusFtyp, mp4Box("mdat", Buffer.from([1])), bogusMoov]);

  // Valid isom brand + avc1 codec + 78B entry, but 0-duration stts
  const zeroSttsMp4 = Buffer.concat([
    ftyp, flatMdat,
    mp4Box("moov", mp4Box("mvhd", mvhd), makeTrak({ trackId: 1, sampleSizes: [vidPayload.length], chunkOffset: ftyp.length + 8, sttsEntries: [[1, 0]] })),
  ]);

  // Bad stsc sample_description_index (0)
  const badDescIdxMp4 = Buffer.concat([
    ftyp, flatMdat,
    mp4Box("moov", mp4Box("mvhd", mvhd), makeTrak({ trackId: 1, sampleSizes: [vidPayload.length], chunkOffset: ftyp.length + 8, sampleDescIdx: 0 })),
  ]);

  // Multi-traf fMP4: audio traf has non-zero bytes at mdat.start, video traf omits data_offset and its bytes are ALL ZEROS
  const trexA = Buffer.alloc(24); trexA.writeUInt32BE(1, 4);
  const trexV = Buffer.alloc(24); trexV.writeUInt32BE(2, 4);
  const moovMulti = mp4Box("moov", mp4Box("mvhd", mvhd),
    makeTrak({ trackId: 1, kind: "soun", codec: "mp4a" }),
    makeTrak({ trackId: 2, kind: "vide" }),
    mp4Box("mvex", mp4Box("trex", trexA), mp4Box("trex", trexV)));
  const zeroVidMultiTraf = Buffer.concat([
    ftyp, moovMulti,
    mp4Box("moof", mp4Box("mfhd", u32be(0, 1)),
      mp4Box("traf", mp4Box("tfhd", u32be(0, 1)), mp4Box("trun", u32be(0x000200, 1, 8))),
      mp4Box("traf", mp4Box("tfhd", u32be(0, 2)), mp4Box("trun", u32be(0x000200, 1, 8)))),
    mp4Box("mdat", Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), Buffer.alloc(8)),
  ]);

  // Multi-trun fMP4 where second trun (omitting data_offset) overflows mdat
  const overflowMultiTrun = Buffer.concat([ftyp, moovFrag, twoTrunMoof, mp4Box("mdat", vidPayload, Buffer.alloc(2))]);

  // Mutated / truncated story.mp4
  const story = examples.video;
  const mdatAt = story.indexOf("mdat", 0, "latin1") - 4;
  const stcoAt = story.indexOf("stco", 0, "latin1") - 4;
  const stszAt = story.indexOf("stsz", 0, "latin1") - 4;
  const stsdAt = story.indexOf("stsd", 0, "latin1") - 4;
  const avc1At = story.indexOf("avc1", stsdAt, "latin1") - 4;
  const zeroMdat = Buffer.from(story); zeroMdat.fill(0, mdatAt + 8);
  const badStco = Buffer.from(story); badStco.writeUInt32BE(16, stcoAt + 16);
  const badStsz = Buffer.from(story); badStsz.writeUInt32BE(999999, stszAt + 16);
  const zeroDims = Buffer.from(story); zeroDims.writeUInt16BE(0, avc1At + 32);

  // Corrupt WebMs
  const badDocTypeWebm = buildWebm({ docType: "junk" });
  const audioOnlyWebm = buildWebm({ trackType: 2 });
  const audioCodecOnVideoWebm = buildWebm({ trackType: 1, codec: "A_OPUS" });
  const noClusterWebm = buildWebm({ includeCluster: false });
  const zeroFrameWebm = buildWebm({ frameBytes: Buffer.alloc(16) });
  const truncWebm = webm.subarray(0, -1);
  const trailingGarbageWebm = buildWebm({ trailing: Buffer.from("junk") });
  const zeroScaleWebm = buildWebm({ timestampScale: 0 });
  const zeroDurWebm = buildWebm({ duration: 0 });
  // Forbidden all-zero EBML Element ID (0x80) inside Segment
  const badEbmlIdWebm = buildWebm({ trailing: Buffer.from([0x80, 0x80]) });

  for (const [label, bad] of [
    ["shallow ftyp", shallowFtyp], ["shallow ebml", shallowEbml], ["heic ftyp", heicStub],
    ["audio-only m4a", audioOnlyM4a], ["bogus fake-codec mp4", bogusMp4], ["zero-duration stts", zeroSttsMp4],
    ["bad stsc descIdx", badDescIdxMp4], ["all-zero video in multi-traf fmp4", zeroVidMultiTraf],
    ["overflow multi-trun fmp4", overflowMultiTrun], ["zero mdat", zeroMdat], ["stco outside mdat", badStco],
    ["stsz overrun", badStsz], ["zero video dims", zeroDims], ["no mdat", story.subarray(0, mdatAt)],
    ["truncated by 1 byte", story.subarray(0, -1)], ["truncated moov", story.subarray(0, 120)],
    ["trailing garbage", Buffer.concat([story, Buffer.from("stray")])],
    ["zero fragmented mdat", buildFragmentedMp4({ mdatBytes: Buffer.alloc(16) })],
    ["truncated sidx", buildFragmentedMp4({ extraSidxBytes: 64 })],
    ["zero sidx timescale", buildFragmentedMp4({ sidxScale: 0 })],
    ["fake webm codec", buildWebm({ codec: "V_FAKE" })],
    ["bad webm doctype", badDocTypeWebm], ["audio-only webm", audioOnlyWebm],
    ["audio codec on video webm", audioCodecOnVideoWebm], ["no webm cluster", noClusterWebm],
    ["zero webm frame", zeroFrameWebm], ["truncated webm", truncWebm],
    ["trailing garbage webm", trailingGarbageWebm], ["zero webm timestamp scale", zeroScaleWebm],
    ["zero webm duration", zeroDurWebm], ["forbidden ebml id", badEbmlIdWebm],
  ]) {
    for (const id of ["edit-video", "add-captions", "reframe-video"]) {
      assert.equal(inspectExport(id, bad), undefined, `${id}: ${label}`);
    }
  }
});

test("a host WAV must describe the samples before its data chunk", () => {
  const stereo = stereoFromJfk();
  const dataFirst = Buffer.concat([stereo.subarray(0, 12), stereo.subarray(36), stereo.subarray(12, 36)]);
  assert.ok(inspectExport("remove-music", stereo));
  assert.equal(inspectExport("remove-music", dataFirst), undefined);
});

test("speaker exports keep turn identities, labels, shares and voice samples consistent", () => {
  const turns = [
    { id: "t1", speakerId: "A", speaker: "Speaker 1", start: 0, end: 1 },
    { id: "t2", speakerId: "B", speaker: "Speaker 2", start: 1, end: 3 },
    { id: "t3", speakerId: "A", speaker: "Speaker 1", start: 4, end: 7 },
  ];
  const speakers = [
    { id: "A", share: 0.6667, speakingSec: 4, sampleStartSec: 4, sampleEndSec: 7 },
    { id: "B", share: 0.3333, speakingSec: 2, sampleStartSec: 1, sampleEndSec: 3 },
  ];
  const check = data => inspectExport("identify-speakers", Buffer.from(JSON.stringify({ speakerCount: 2, ...data })));
  assert.ok(check({ turns, speakers }));
  assert.ok(check({ turns }));
  assert.equal(check({ turns: [...turns.slice(0, 2), { ...turns[2], id: "t1" }] }), undefined);
  assert.equal(check({ turns: [...turns.slice(0, 2), { ...turns[2], speaker: "Speaker 2" }] }), undefined);
  assert.equal(check({ turns, speakers: speakers.map(s => ({ ...s, share: 0.5 })) }), undefined);
  assert.equal(check({ turns, speakers: [{ ...speakers[0], sampleStartSec: 1, sampleEndSec: 3 }, speakers[1]] }), undefined);
});

test("inspectExport hardens WAV (mono & stereo), TXT, JSON and unknown inputs", () => {
  // Legitimate mono & stereo WAVs derived from existing checkout jfk.wav
  const validStereo = stereoFromJfk();
  const oneChannelStereo = stereoFromJfk({ rightSilent: true });
  const extensibleStereo = buildWav({ channels: 2, sampleRate: 16000, pcm: validStereo.subarray(44), extensible: true });
  // Odd-sized JUNK chunk with required 1-byte RIFF word-alignment pad
  const oddJunk = Buffer.concat([Buffer.from("JUNK"), Buffer.from([5, 0, 0, 0]), Buffer.from("12345\0")]);
  const paddedChunkMono = buildWav({ channels: 1, sampleRate: 16000, pcm: jfkPcm.subarray(0, 16000), extraChunk: oddJunk });
  // Unaligned Uint8Array view (odd byteOffset)
  const oddViewBuf = Buffer.concat([Buffer.from([0]), examples.WAV]);
  const oddView = new Uint8Array(oddViewBuf.buffer, oddViewBuf.byteOffset + 1, examples.WAV.length);

  assert.ok(inspectExport("voice", oddView));
  assert.ok(inspectExport("voice", paddedChunkMono));
  assert.ok(inspectExport("remove-music", validStereo));
  assert.ok(inspectExport("remove-music", oneChannelStereo));
  assert.ok(inspectExport("remove-music", extensibleStereo));
  const badSubtype = Buffer.from(extensibleStereo);
  badSubtype[59] ^= 1;
  assert.equal(inspectExport("remove-music", badSubtype), undefined);
  assert.equal(inspectExport("voice", validStereo), undefined);
  assert.equal(inspectExport("clean-audio", validStereo), undefined);

  // Mutate a copy of the existing speech fixture. At 48 kHz a brief clamp
  // from the cleanup quantizer should not fail the whole recording.
  const peak = buildWav({ sampleRate: 48000, pcm: jfkPcm.subarray(0, 16000) });
  for (let i = 44; i < 50; i += 2) peak.writeInt16LE(32767, i);
  assert.ok(inspectExport("clean-audio", peak));
  for (let i = 50; i < 70; i += 2) peak.writeInt16LE(32767, i);
  assert.equal(inspectExport("clean-audio", peak), undefined);

  // Corrupt stereo WAVs
  const silentStereo = buildWav({ channels: 2, sampleRate: 44100, pcm: Buffer.alloc(44100 * 4) });
  const dcStereo = buildWav({ channels: 2, sampleRate: 44100, pcm: Buffer.alloc(8820, 0x41) });
  const clippedStereoPcm = Buffer.from(validStereo.subarray(44));
  for (let i = 0; i < 4; i++) clippedStereoPcm.writeInt16LE(32767, i * 4);
  const clippedStereo = buildWav({ channels: 2, sampleRate: 16000, pcm: clippedStereoPcm });
  const floatStereo = buildWav({ channels: 2, sampleRate: 44100, format: 3, bits: 32, pcm: Buffer.alloc(8820, 0x3f) });
  const pcm8Stereo = buildWav({ channels: 2, sampleRate: 44100, bits: 8, pcm: Buffer.alloc(4410, 0x90) });
  const twoFrameStereo = buildWav({ channels: 2, sampleRate: 16000, pcm: Buffer.from([0xd0, 0x07, 0, 0, 0x30, 0xf8, 0, 0]) });
  for (const [label, bad] of [
    ["silent stereo", silentStereo], ["dc stereo", dcStereo], ["clipped stereo", clippedStereo],
    ["float stereo", floatStereo], ["8-bit stereo", pcm8Stereo], ["2-frame click stereo", twoFrameStereo],
  ]) assert.equal(inspectExport("remove-music", bad), undefined, label);

  // Corrupt mono WAVs
  const dcMono = buildWav({ channels: 1, sampleRate: 16000, pcm: Buffer.alloc(8000, 0x41) });
  const bogusRateMono = buildWav({ channels: 1, sampleRate: 100, pcm: jfkPcm.subarray(0, 2000) });
  const strayTailMono = buildWav({ channels: 1, sampleRate: 16000, pcm: jfkPcm.subarray(0, 8000), trailing: Buffer.from("xyz") });
  const dupFmt = Buffer.alloc(24); dupFmt.write("fmt ", 0, "ascii"); dupFmt.writeUInt32LE(16, 4);
  const dupFmtMono = buildWav({ channels: 1, sampleRate: 16000, pcm: jfkPcm.subarray(0, 8000), extraChunk: dupFmt });
  const twoSampleClick = buildWav({ channels: 1, sampleRate: 16000, pcm: Buffer.from([0xd0, 0x07, 0x30, 0xf8]) });
  const impulseInSilencePcm = Buffer.alloc(16000 * 2);
  impulseInSilencePcm.writeInt16LE(4000, 8000);
  const impulseInSilence = buildWav({ channels: 1, sampleRate: 16000, pcm: impulseInSilencePcm });
  for (const [label, bad] of [
    ["dc mono", dcMono], ["bogus rate", bogusRateMono], ["stray tail", strayTailMono],
    ["duplicate fmt", dupFmtMono], ["truncated wav", examples.WAV.subarray(0, -10)],
    ["2-sample click", twoSampleClick], ["1-sample impulse in silence", impulseInSilence],
  ]) {
    assert.equal(inspectExport("voice", bad), undefined, label);
    assert.equal(inspectExport("clean-audio", bad), undefined, label);
  }

  // TXT: valid BOM/CRLF/typographic punctuation pass; JSON wrappers, mojibake/BiDi, SRT, controls fail
  assert.ok(inspectExport("transcribe", Buffer.from("\uFEFF" + sample + "\r\n", "utf8")));
  assert.ok(inspectExport("transcribe", Buffer.from("“And so, my fellow Americans — ask not what your country can do for you; ask what you can do for your country…”\n", "utf8")));
  for (const [label, bad] of [
    ["invalid UTF-8", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sample)])],
    ["NUL byte", Buffer.from("my\0fellow americans ask not what your country can do for you ask what you can do for your country")],
    ["SRT timestamps", Buffer.from("1\n00:00:00,000 --> 00:00:11,000\n" + sample + "\n")],
    ["JSON wrapper", Buffer.from(`{"": "${sample}"}`)],
    ["emoji/CJK/BiDi corruption", Buffer.from("My fellow 🔥中文Кириллица\u202e Americans ask not what your country can do for you ask what you can do for your country")],
    ["embedded BOM", Buffer.from("My fellow \uFEFFAmericans ask not what your country can do for you ask what you can do for your country")],
    ["vertical tab", Buffer.from("My fellow\vAmericans ask not what your country can do for you ask what you can do for your country")],
    ["oversized padding", Buffer.from("!".repeat(500) + sample)],
  ]) assert.equal(inspectExport("transcribe", bad), undefined, label);

  // JSON: full formatSpeakersJson, BOM JSON, and ToolDrawer attachTranscript Unknown turn pass; contradictory/inverted fail
  const baseSpeakers = {
    durationSec: 12,
    speakerCount: 2,
    transcriptAligned: false,
    speakers: [
      { id: "S1", label: "Speaker 1", speakingSec: 3, share: 0.5, turnCount: 1, sampleStartSec: 0, sampleEndSec: 3 },
      { id: "S2", label: "Speaker 2", speakingSec: 3, share: 0.5, turnCount: 1, sampleStartSec: 4, sampleEndSec: 7 },
    ],
    turns: [
      { id: "t1", speakerId: "S1", speaker: "Speaker 1", start: 0, end: 3, durationSec: 3, overlap: false },
      { id: "t2", speakerId: "S2", speaker: "Speaker 2", start: 4, end: 7, durationSec: 3, overlap: false },
    ],
  };
  const fullJson = Buffer.from(formatSpeakersJson(baseSpeakers));
  const bomJson = Buffer.from("\uFEFF" + formatSpeakersJson(baseSpeakers), "utf8");
  const alignedWithUnknown = Buffer.from(formatSpeakersJson(attachTranscript(baseSpeakers, [
    { start: 0.1, end: 2.9, text: "First line." },
    { start: 4.1, end: 6.9, text: "Second line." },
    { start: 9.0, end: 12.25, text: "Unaligned caption past the recording." },
  ])));
  assert.ok(inspectExport("identify-speakers", fullJson));
  assert.ok(inspectExport("identify-speakers", bomJson));
  assert.ok(inspectExport("identify-speakers", alignedWithUnknown));

  for (const [label, bad] of [
    ["non-string speakerId", Buffer.from(JSON.stringify({ speakerCount: 2, turns: [{ speakerId: 1, start: 0, end: 1 }, { speakerId: 2, start: 1, end: 2 }] }))],
    ["blank speakerId", Buffer.from(JSON.stringify({ speakerCount: 2, turns: [{ speakerId: "  ", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 }] }))],
    ["null speakerId without transcriptAligned", Buffer.from(JSON.stringify({ speakerCount: 2, turns: [{ speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 }, { speakerId: null, speaker: "Unknown", start: 2, end: 3 }] }))],
    ["invalid UTF-8 in JSON", Buffer.concat([Buffer.from('{"speakerCount":2,"turns":[{"speakerId":"A'), Buffer.from([0xff]), Buffer.from('","start":0,"end":1},{"speakerId":"B","start":1,"end":2}]}')])],
    ["mismatched speakers", Buffer.from(JSON.stringify({ speakerCount: 2, speakers: [{ id: "A" }, { id: "C" }], turns: [{ speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 }] }))],
    ["turn past durationSec", Buffer.from(JSON.stringify({ durationSec: 1, speakerCount: 2, turns: [{ speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 5 }] }))],
    ["bad turn durationSec", Buffer.from(JSON.stringify({ speakerCount: 2, turns: [{ speakerId: "A", start: 0, end: 1, durationSec: 9 }, { speakerId: "B", start: 1, end: 2, durationSec: 1 }] }))],
    ["inverted timestamps", Buffer.from(JSON.stringify({ speakerCount: 2, turns: [{ speakerId: "B", start: 4, end: 5 }, { speakerId: "A", start: 0, end: 1 }] }))],
    ["contradictory turnCount", Buffer.from(JSON.stringify({ speakerCount: 2, speakers: [{ id: "A", turnCount: 99 }, { id: "B", turnCount: 1 }], turns: [{ speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 }] }))],
    ["contradictory speakingSec", Buffer.from(JSON.stringify({ speakerCount: 2, speakers: [{ id: "A", speakingSec: 999 }, { id: "B", speakingSec: 1 }], turns: [{ speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 }] }))],
    ["mismatched speaker label", Buffer.from(JSON.stringify({ speakerCount: 2, speakers: [{ id: "A", label: "Alice" }, { id: "B", label: "Bob" }], turns: [{ speakerId: "A", speaker: "NOT_ALICE", start: 0, end: 1 }, { speakerId: "B", speaker: "Bob", start: 1, end: 2 }] }))],
  ]) assert.equal(inspectExport("identify-speakers", bad), undefined, label);

  // Unknown id or non-byte inputs never throw
  assert.equal(inspectExport("unknown-tool", Buffer.alloc(64)), undefined);
  assert.equal(inspectExport("__proto__", Buffer.alloc(64)), undefined);
  assert.equal(inspectExport("cutout", null), undefined);
  assert.equal(inspectExport("cutout", "not-bytes"), undefined);
});

test("inspectExport stays bounded in time on adversarial MP4 box/chunk layouts", () => {
  const ftyp = mp4Box("ftyp", Buffer.from("isom"), u32be(0), Buffer.from("iso5"));
  const mvhd = Buffer.alloc(96); mvhd.writeUInt32BE(1000, 12);
  const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(1, 12);
  const mdhd = Buffer.alloc(24); mdhd.writeUInt32BE(1000, 12); mdhd.writeUInt32BE(1000, 16);
  const hdlr = Buffer.alloc(24); hdlr.write("vide", 8, "latin1");
  const avc1 = Buffer.alloc(78); avc1.writeUInt16BE(64, 24); avc1.writeUInt16BE(64, 26);
  const stsd = mp4Box("stsd", u32be(0, 1), mp4Box("avc1", avc1));

  // Case 1: 3500 mdat boxes + 20000 stco chunks (previously O(N^2) ~115ms)
  const mdats = Array.from({ length: 3500 }, () => mp4Box("mdat", Buffer.from([1, 2, 3, 4])));
  const lastMdatOff = ftyp.length + 3499 * 12 + 8;
  const stco20k = Buffer.alloc(8 + 20000 * 4);
  stco20k.writeUInt32BE(20000, 4);
  for (let i = 0; i < 20000; i++) stco20k.writeUInt32BE(lastMdatOff, 8 + i * 4);
  const stbl1 = mp4Box("stbl", stsd, mp4Box("stts", u32be(0, 1, 20000, 1)), mp4Box("stsc", u32be(0, 1, 1, 1, 1)),
    mp4Box("stsz", u32be(0, 4, 20000)), mp4Box("stco", stco20k));
  const manyMdatMp4 = Buffer.concat([ftyp, ...mdats, mp4Box("moov", mp4Box("mvhd", mvhd),
    mp4Box("trak", mp4Box("tkhd", tkhd), mp4Box("mdia", mp4Box("mdhd", mdhd), mp4Box("hdlr", hdlr), mp4Box("minf", stbl1))))]);

  // Overlapping ranges would require over three billion cached page visits.
  const chunkCount = 100000, bytes = 8 * 1024 * 1024;
  const zeroMdat = mp4Box("mdat", Buffer.alloc(bytes));
  const repeatedOffsets = Buffer.alloc(8 + chunkCount * 4);
  repeatedOffsets.writeUInt32BE(chunkCount, 4);
  for (let i = 0; i < chunkCount; i++) repeatedOffsets.writeUInt32BE(ftyp.length + 8, 8 + i * 4);
  const stbl2 = mp4Box("stbl", stsd, mp4Box("stts", u32be(0, 1, chunkCount, 1)), mp4Box("stsc", u32be(0, 1, 1, 1, 1)),
    mp4Box("stsz", u32be(0, bytes, chunkCount)), mp4Box("stco", repeatedOffsets));
  const overlapZeroMp4 = Buffer.concat([ftyp, zeroMdat, mp4Box("moov", mp4Box("mvhd", mvhd),
    mp4Box("trak", mp4Box("tkhd", tkhd), mp4Box("mdia", mp4Box("mdhd", mdhd), mp4Box("hdlr", hdlr), mp4Box("minf", stbl2))))]);

  assert.ok(inspectExport("edit-video", manyMdatMp4));
  const padding = Buffer.alloc(131072 * 8).fill(mp4Box("free"));
  assert.equal(inspectExport("edit-video", Buffer.concat([manyMdatMp4, padding])), undefined);
  const start = performance.now();
  assert.equal(inspectExport("edit-video", overlapZeroMp4), undefined);
  assert.ok(performance.now() - start < 2000, "overlapping chunks must not rescan all cached pages");
});
