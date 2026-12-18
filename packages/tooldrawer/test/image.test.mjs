// convert-image and image-info: no models, no network. Every case checks the
// written file itself (pixels, size, metadata), not only the reported JSON.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import sharp from "sharp";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { exifCategories } from "../src/tools/image.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));

function runCli(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [BIN_PATH, ...args], { timeout: 30_000, env: { ...process.env, TOOLDRAWER_DIAGNOSTICS: "0" } }, (error, stdout, stderr) => {
      if (error?.killed) return reject(new Error(`timed out: ${args.join(" ")}`));
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr });
    });
  });
}

async function cliJson(args, expectedCode = 0) {
  const res = await runCli([...args, "--json"]);
  assert.equal(res.code, expectedCode, `${args.join(" ")}\n${res.stdout}\n${res.stderr}`);
  const trimmed = res.stdout.trim();
  assert.ok(trimmed.startsWith("{") && trimmed.endsWith("}"), `stdout must be one JSON object: ${trimmed}`);
  return JSON.parse(trimmed);
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

async function pixel(file, x, y) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return [...data.subarray(i, i + 4)];
}

// A synthetic phone-style photo: stored 60x30 landscape with EXIF orientation 6
// (display 30x60 portrait), red on the stored left and blue on the stored right,
// with camera, date and GPS tags.
async function makeGpsPhoto(file) {
  const raw = Buffer.alloc(60 * 30 * 3);
  for (let y = 0; y < 30; y++) {
    for (let x = 0; x < 60; x++) raw[(y * 60 + x) * 3 + (x < 30 ? 0 : 2)] = 220;
  }
  await sharp(raw, { raw: { width: 60, height: 30, channels: 3 } })
    .jpeg({ quality: 95 })
    .withExif({
      IFD0: { Make: "SynthCam", Model: "X1", DateTime: "2026:01:02 03:04:05", Artist: "Test Person" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "0/1 7/1 0/1" },
    })
    .withMetadata({ orientation: 6 })
    .toFile(file);
}

describe("convert-image and image-info", () => {
  let dir;
  let photo;
  let alphaPng;
  let anim;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-image-test-"));
    photo = path.join(dir, "phone photo.jpg");
    alphaPng = path.join(dir, "logo.png");
    anim = path.join(dir, "spinner.gif");
    await makeGpsPhoto(photo);
    // Left half opaque blue, right half fully transparent.
    await sharp({ create: { width: 80, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 40, height: 40, channels: 4, background: "#0000ff" } }, left: 0, top: 0 }])
      .png()
      .toFile(alphaPng);
    const frames = await Promise.all(
      ["#ff0000", "#00ff00", "#0000ff"].map((c) =>
        sharp({ create: { width: 20, height: 10, channels: 4, background: c } }).png().toBuffer()),
    );
    await sharp(frames, { join: { animated: true } }).gif({ delay: [100, 100, 100] }).toFile(anim);
  });

  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("reports which private details a photo carries without printing them", async () => {
    const info = await cliJson(["image-info", photo]);
    assert.equal(info.ok, true);
    assert.equal(info.tool, "image-info");
    assert.equal(info.format, "jpeg");
    assert.deepEqual([info.width, info.height, info.orientation], [30, 60, 6]);
    assert.equal(info.hasGps, true);
    assert.ok(info.metadata.includes("exif"));
    for (const kind of ["gps", "camera", "capturedAt", "author"]) assert.ok(info.exifDetails.includes(kind), kind);
    assert.doesNotMatch(JSON.stringify(info), /SynthCam|Test Person|2026:01:02|51\/1/);
    assert.equal(info.sha256, sha(await readFile(photo)));
  });

  it("removes GPS and other metadata, bakes in rotation and resizes", async () => {
    const out = path.join(dir, "shared.webp");
    const before = await readFile(photo);
    const res = await cliJson(["convert-image", photo, "--width", "15", "-o", out]);
    assert.equal(res.tool, "convert-image");
    assert.equal(res.path, out);
    assert.deepEqual([res.format, res.width, res.height], ["webp", 15, 30]);
    assert.deepEqual([res.originalWidth, res.originalHeight, res.resized], [30, 60, true]);
    assert.equal(res.metadataStripped, true);
    assert.equal(res.removedGps, true);
    assert.ok(res.removedMetadata.includes("exif"));
    assert.deepEqual(res.keptMetadata, []);

    const bytes = await readFile(out);
    assert.equal(res.bytes, bytes.length);
    assert.equal(res.sha256, sha(bytes));
    assert.equal((await stat(out)).mode & 0o777, 0o600);
    const meta = await sharp(bytes).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 15, 30]);
    assert.equal(meta.exif, undefined);
    assert.equal(meta.xmp, undefined);
    assert.equal(meta.orientation, undefined);
    assert.ok(!bytes.includes("SynthCam") && !bytes.includes("Test Person"));
    // Orientation 6 turns the stored left (red) to the top and right (blue) to the bottom.
    const top = await pixel(bytes, 7, 3);
    const bottom = await pixel(bytes, 7, 26);
    assert.ok(top[0] > 150 && top[2] < 80, `top should be red: ${top}`);
    assert.ok(bottom[2] > 150 && bottom[0] < 80, `bottom should be blue: ${bottom}`);
    assert.deepEqual(await readFile(photo), before, "original must be unchanged");

    const check = await cliJson(["image-info", out]);
    assert.deepEqual([check.hasGps, check.metadata, check.exifDetails], [false, [], []]);
  });

  it("writes a default copy beside the input and keeps metadata on request", async () => {
    const res = await cliJson(["convert-image", photo]);
    assert.equal(res.path, path.join(dir, "phone photo-converted.jpg"));
    assert.equal((await sharp(res.path).metadata()).exif, undefined);

    const kept = path.join(dir, "kept.jpg");
    const keep = await cliJson(["convert-image", photo, "--keep-metadata", "-o", kept]);
    assert.equal(keep.metadataStripped, false);
    assert.ok(keep.keptMetadata.includes("exif"));
    const meta = await sharp(kept).metadata();
    assert.ok(exifCategories(meta.exif).includes("gps"));
    assert.equal(meta.orientation, 1, "rotation is applied, so orientation resets");
    assert.deepEqual([meta.width, meta.height], [30, 60]);
  });

  it("flattens transparency onto the chosen background for JPEG", async () => {
    const out = path.join(dir, "logo.jpg");
    const res = await cliJson(["convert-image", alphaPng, "-o", out, "--bg", "#ff0000", "--quality", "95"]);
    assert.deepEqual([res.format, res.width, res.height, res.resized], ["jpeg", 80, 40, false]);
    const left = await pixel(out, 10, 20);
    const right = await pixel(out, 70, 20);
    assert.ok(left[2] > 200 && left[0] < 50, `left should stay blue: ${left}`);
    assert.ok(right[0] > 200 && right[2] < 50, `transparent side should be red: ${right}`);
  });

  it("covers and letterboxes to exact sizes and does not enlarge unless asked", async () => {
    const cover = await cliJson(["convert-image", alphaPng, "--width", "20", "--height", "20", "--fit", "cover", "-o", path.join(dir, "c.png")]);
    assert.deepEqual([cover.width, cover.height], [20, 20]);
    const contain = await cliJson(["convert-image", alphaPng, "--width", "40", "--height", "40", "--fit", "contain", "-o", path.join(dir, "k.png")]);
    assert.deepEqual([contain.width, contain.height], [40, 40]);
    assert.equal((await pixel(contain.path, 20, 2))[3], 0, "PNG letterbox stays transparent");
    const small = await cliJson(["convert-image", alphaPng, "--width", "400", "-o", path.join(dir, "s.png")]);
    assert.deepEqual([small.width, small.resized], [80, false]);
    const big = await cliJson(["convert-image", alphaPng, "--width", "400", "--enlarge", "-o", path.join(dir, "b.png")]);
    assert.deepEqual([big.width, big.height], [400, 200]);
    const meta = await sharp(big.path).metadata();
    assert.deepEqual([meta.width, meta.height], [400, 200]);
  });

  it("keeps animation for GIF and WebP and reports dropped frames otherwise", async () => {
    const webp = await cliJson(["convert-image", anim, "-o", path.join(dir, "spin.webp"), "--width", "10"]);
    assert.deepEqual([webp.frames, webp.framesDropped, webp.width, webp.height], [3, 0, 10, 5]);
    const meta = await sharp(webp.path, { animated: true }).metadata();
    assert.deepEqual([meta.pages, meta.pageHeight], [3, 5]);
    const png = await cliJson(["convert-image", anim, "-o", path.join(dir, "spin.png")]);
    assert.deepEqual([png.frames, png.framesDropped, png.height], [1, 2, 10]);
  });

  it("rejects unsafe or unclear requests with exit code 2 and clean JSON", async () => {
    const cases = [
      ["convert-image"],
      ["convert-image", photo, "-o", photo],
      ["convert-image", photo, "-o", path.join(dir, "x.bmp")],
      ["convert-image", photo, "--format", "png", "-o", path.join(dir, "x.jpg")],
      ["convert-image", photo, "--format", "heic"],
      ["convert-image", photo, "--width", "0"],
      ["convert-image", photo, "--width", "20000"],
      ["convert-image", photo, "--fit", "cover", "--width", "10"],
      ["convert-image", photo, "--fit", "stretch", "--width", "10"],
      ["convert-image", photo, "--quality", "50", "-o", path.join(dir, "q.png")],
      ["convert-image", photo, "--bg", "plaid", "-o", path.join(dir, "bg.jpg")],
      ["convert-image", path.join(dir, "missing.jpg")],
      ["image-info"],
      ["image-info", path.join(dir, "missing.jpg")],
    ];
    const notImage = path.join(dir, "notes.jpg");
    await writeFile(notImage, "not an image");
    cases.push(["image-info", notImage], ["convert-image", notImage]);
    for (const args of cases) {
      const res = await cliJson(args, 2);
      assert.equal(res.ok, false, args.join(" "));
      assert.equal(res.error.code, "invalid_input", args.join(" "));
    }
    const original = await readFile(photo);
    assert.equal(sha(original), (await cliJson(["image-info", photo])).sha256);
  });

  it("returns unsupported (exit 4) with a way forward for HEIC", async () => {
    const heic = path.join(dir, "IMG_0001.HEIC");
    await writeFile(heic, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic\0\0\0\0mif1heic")]));
    const res = await cliJson(["convert-image", heic, "--format", "jpeg"], 4);
    assert.equal(res.error.code, "unsupported");
    assert.match(res.error.hint, /JPEG/);
    // Background Remover gives the same plain answer before loading a model.
    const cut = await cliJson(["cutout", heic, "--offline"], 4);
    assert.equal(cut.error.code, "unsupported");
    assert.match(cut.error.hint, /JPEG/);
  });

  it("finds GPS only when the GPS block holds more than a version tag", () => {
    const tiff = (le, entries) => {
      const buf = Buffer.alloc(8 + 2 + entries.length * 12 + 4 + 2 + 12 + 4);
      buf.write(le ? "II" : "MM", 0, "latin1");
      const w16 = (v, at) => (le ? buf.writeUInt16LE(v, at) : buf.writeUInt16BE(v, at));
      const w32 = (v, at) => (le ? buf.writeUInt32LE(v, at) : buf.writeUInt32BE(v, at));
      w16(42, 2); w32(8, 4); w16(entries.length, 8);
      const gpsAt = 10 + entries.length * 12 + 4;
      entries.forEach((tag, i) => { w16(tag, 10 + i * 12); if (tag === 0x8825) w32(gpsAt, 18 + i * 12); });
      w16(1, gpsAt); w16(0x0000, gpsAt + 2);
      return buf;
    };
    assert.deepEqual(exifCategories(tiff(true, [0x010f, 0x8825])), ["camera"]);
    assert.deepEqual(exifCategories(tiff(false, [0x0131])), ["software"]);
    assert.deepEqual(exifCategories(Buffer.from("garbage-bytes-here")), ["other"]);
    assert.deepEqual(exifCategories(undefined), []);
  });

  it("serves both tools over stdio MCP with catalog-matching schemas", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN_PATH, "mcp"],
      env: { ...getDefaultEnvironment(), TOOLDRAWER_DIAGNOSTICS: "" },
      stderr: "pipe",
    });
    const client = new Client({ name: "tooldrawer-image-test", version: "1.0.0" }, { capabilities: {} });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      for (const name of ["convert_image", "image_info"]) {
        const tool = tools.find((t) => t.name === name);
        const entry = LOCAL_TOOLS.find((t) => t.mcpName === name);
        assert.ok(tool && entry, name);
        const expected = entry.jsonSchema.input;
        assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), Object.keys(expected.properties).sort());
        assert.deepEqual([...(tool.inputSchema.required ?? [])].sort(), [...expected.required].sort());
        for (const [key, field] of Object.entries(expected.properties)) {
          for (const c of ["minimum", "maximum", "enum"]) {
            if (field[c] !== undefined) assert.deepEqual(tool.inputSchema.properties[key][c], field[c], `${name}.${key}.${c}`);
          }
        }
      }
      assert.equal(tools.find((t) => t.name === "image_info").annotations.readOnlyHint, true);
      assert.equal(tools.find((t) => t.name === "convert_image").annotations.readOnlyHint, false);

      const out = path.join(dir, "mcp-shared.jpg");
      const result = await client.callTool({ name: "convert_image", arguments: { inputPath: photo, outputPath: out, width: 20 } });
      assert.ok(!result.isError, JSON.stringify(result.content));
      const data = result.structuredContent;
      assert.deepEqual([data.width, data.height, data.removedGps], [20, 40, true]);
      assert.deepEqual(JSON.parse(result.content[0].text), data);
      const link = result.content.find((c) => c.type === "resource_link");
      assert.equal(link.mimeType, "image/jpeg");
      assert.equal(link.size, (await readFile(out)).length);

      const info = await client.callTool({ name: "image_info", arguments: { inputPath: out } });
      assert.deepEqual([info.structuredContent.hasGps, info.structuredContent.metadata], [false, []]);
      assert.equal(info.content.some((c) => c.type === "resource_link"), false);

      const bad = await client.callTool({ name: "convert_image", arguments: { inputPath: photo, outputPath: photo } });
      assert.equal(bad.isError, true);
      assert.match(bad.content[0].text, /output path is the input/i);
    } finally {
      await client.close().catch(() => {});
    }
  });
});
