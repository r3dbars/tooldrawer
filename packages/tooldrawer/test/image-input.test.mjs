// What the image tools say about files they cannot take. No models, no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { readHeicRgba } from "../src/core/heic-read.mjs";
import { openStillRgba } from "../src/core/still-image.mjs";
import { NAMED_BACKGROUNDS, cutout } from "../src/tools/cutout.mjs";
import { upscale } from "../src/tools/upscale.mjs";
import { HEIC_CORNERS } from "../../../tests/fixtures/heic-corners.mjs";
import { heifGrid, heifHeader, withIrot } from "../../../tests/heif-build.mjs";
import { parseHevcStill } from "../src/shared/heif.js";

// A plain red 300 x 200 HEIC.
const HEIC = "AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABwm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAA5WlwcnAAAADEaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMY2xsaQDLAEAAAAAUaXNwZQAAAAAAAAEsAAAAyAAAAAlpcm90AAAAABBwaXhpAAAAAAMICAgAAABwaHZjQwEDcAAAALAAAAAAADzwAPz9+PgAAAsDoAABABdAAQwB//8DcAAAAwCwAAADAAADADxwJKEAAQAiQgEBA3AAAAMAsAAAAwAAAwA8oAmIDR3LiHuRZVNwICBgCKIAAQAJRAHAYXLIRFNkAAAAGWlwbWEAAAAAAAAAAQABBoECAwWGhAAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAAJCAAAAaQACAAAAAQAAAfYAAABMAAAAAW1kYXQAAAAAAAAAxQAAAAZFeGlmAABNTQAqAAAACAADARoABQAAAAEAAAAyARsABQAAAAEAAAA6ASgAAwAAAAEAAgAAAAAAAAAAABkAAAABAAAAGQAAAAEAAABlKAGvnLlikpRARoF8//yFJ//wI+y+0vo+xb9npR7JMa8BqSQ+bcX844qL8r803ilgIrFiI+1inf2oBRQKr16i2EUAACHgAuHwigAAAwAlYAPSwAAAAwAM2AAAAwAAAwAAAwAAZUA=";

describe("image input errors", () => {
  let dir;
  const file = (name) => path.join(dir, name);
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "td-image-input-"));
    await writeFile(file("photo.heic"), Buffer.from(HEIC, "base64"));
    const blank = (width, height) => sharp({ create: { width, height, channels: 3, background: "#c33" } });
    await blank(1600, 900).png().toFile(file("wide.png"));
    await blank(1000, 900).png().toFile(file("area.png"));
    await blank(900, 1600).withMetadata({ orientation: 6 }).jpeg().toFile(file("turned.jpg"));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  const noFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0;

  it("opens a HEIC still as a 300 × 200 red photo", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    const rgba = await openStillRgba(file("photo.heic"));
    assert.equal(rgba.width, 300);
    assert.equal(rgba.height, 200);
    const i = (100 * 300 + 150) * 4;
    assert.ok(rgba.data[i] > 180 && rgba.data[i + 1] < 80 && rgba.data[i + 2] < 80,
      `center pixel ${[rgba.data[i], rgba.data[i + 1], rgba.data[i + 2]]}`);
    const png = await sharp(rgba.data, { raw: { width: rgba.width, height: rgba.height, channels: 4 } }).png().toBuffer();
    assert.equal((await sharp(png).metadata()).exif, undefined);
  });

  it("a rotated HEIC still comes out 200 × 300", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    await writeFile(file("turned.heic"), withIrot(Buffer.from(HEIC, "base64"), 1));
    const rgba = await openStillRgba(file("turned.heic"));
    assert.equal(rgba.width, 200);
    assert.equal(rgba.height, 300);
  });

  // The color in the middle of each 32 × 32 square, row by row.
  const squares = ({ data, width, height }) => {
    const rows = [];
    for (let y = 16; y < height; y += 32) {
      let row = "";
      for (let x = 16; x < width; x += 32) {
        const [r, g, b] = data.subarray((y * width + x) * 4);
        row += Math.max(r, g, b) < 90 ? "K" : "RGB"[[r, g, b].indexOf(Math.max(r, g, b))];
      }
      rows.push(row);
    }
    return rows;
  };

  it("a mirrored HEIC still flips left to right, not upside down", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    await writeFile(file("mirrored.heic"), HEIC_CORNERS);
    assert.deepEqual(squares(await openStillRgba(file("mirrored.heic"))), ["RG", "BK"]);
  });

  it("a sideways photo made of tiles is put together, then turned", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    const { hvcC, sample } = parseHevcStill(HEIC_CORNERS).tiles[0];
    const photo = { rows: 1, cols: 2, tile: [64, 64], width: 128, height: 64, hvcC, sample };
    await writeFile(file("tiles.heic"), heifGrid(photo));
    assert.deepEqual(squares(await openStillRgba(file("tiles.heic"))), ["GRGR", "KBKB"]);
    await writeFile(file("tiles-turned.heic"), heifGrid({ ...photo, rotation: 270 }));
    assert.deepEqual(squares(await openStillRgba(file("tiles-turned.heic"))), ["KG", "BR", "KG", "BR"]);
  });

  it("removes HEIC padding in the specified order relative to rotation", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    const still = parseHevcStill(await readFile(file("photo.heic")));
    const crop = { type: "clap", left: 0, top: 0, width: 300, height: 199 };
    const turn = { type: "irot", value: 90 };
    for (const [transforms, width, height] of [
      [[crop], 300, 199],
      [[crop, turn], 199, 300],
      [[turn, { type: "clap", left: 1, top: 2, width: 199, height: 298 }], 199, 298],
    ]) {
      const rgba = await readHeicRgba({ ...still, transforms });
      assert.deepEqual([rgba.width, rgba.height, rgba.data.length], [width, height, width * height * 4]);
    }
  });

  it("crops a clean aperture across joined HEIC tiles", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    const still = parseHevcStill(await readFile(file("photo.heic")));
    const [tile] = still.tiles;
    const rgba = await readHeicRgba({
      ...still, width: 600, tiles: [tile, { ...tile, x: 300 }],
      transforms: [{ type: "clap", left: 298, top: 197, width: 5, height: 3 }],
    });
    assert.deepEqual([rgba.width, rgba.height], [5, 3]);
    for (let i = 0; i < rgba.data.length; i += 4) {
      assert.ok(rgba.data[i] > 180 && rgba.data[i + 1] < 80 && rgba.data[i + 2] < 80);
      assert.equal(rgba.data[i + 3], 255);
    }
  });

  it("rejects an oversized HEIC grid even if the clean aperture is small", async () => {
    const still = {
      width: 10_001, height: 10_000, tiles: [],
      transforms: [{ type: "clap", left: 1, top: 1, width: 100, height: 100 }],
    };
    await assert.rejects(readHeicRgba(still), { code: "invalid_input", message: /too large/ });
  });

  it("cutout reads a HEIC still before it looks for a subject", { skip: noFfmpeg && "ffmpeg is not installed" }, async () => {
    // The fixture is a solid red field, so the outline step fails after decode.
    await assert.rejects(cutout({
      inputPath: file("photo.heic"),
      outputPath: file("heic-cutout.png"),
      offline: true,
      solidBackground: true,
    }), (err) => {
      assert.equal(err.code, "invalid_input");
      assert.match(err.message, /No distinct outline/);
      return true;
    });
  });

  it("upscale names a HEIC that is too large from its header", async () => {
    await writeFile(file("wide.heic"), heifHeader({ width: 1600, height: 900 }));
    await assert.rejects(upscale({ inputPath: file("wide.heic"), offline: true }), (err) => {
      assert.equal(err.code, "invalid_input");
      assert.ok(err.message.startsWith("This image is 1600 × 900 px."), err.message);
      return true;
    });
  });

  it("a damaged AVIF is not called HEIC", async () => {
    const avif = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#c33" } }).avif().toBuffer();
    await writeFile(file("damaged.avif"), avif.fill(0xff, avif.length - 20));
    for (const tool of [cutout, upscale]) {
      await assert.rejects(tool({ inputPath: file("damaged.avif"), offline: true }), (err) => {
        assert.equal(err.code, "invalid_input");
        assert.doesNotMatch(err.message, /HEIC|\n/);
        return true;
      });
    }
  });

  it("upscale says what is wrong with a file it cannot use", async () => {
    const frame = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#c33" } }).png().toBuffer();
    const other = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#3c3" } }).png().toBuffer();
    await writeFile(file("empty.png"), "");
    await writeFile(file("cut.png"), frame.subarray(0, 30));
    await writeFile(file("drawing.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>');
    await sharp([frame, other], { join: { animated: true } }).gif().toFile(file("moving.gif"));
    for (const [name, says, hint] of [
      ["empty.png", /file is empty/, /complete copy/],
      ["cut.png", /PNG is incomplete/, /copy or download/],
      ["drawing.svg", /cannot read SVG files/, /valid PNG/],
      ["moving.gif", /holds 2 images or animation frames/, /single still image/],
    ]) {
      await assert.rejects(upscale({ inputPath: file(name), offline: true }), (err) => {
        assert.equal(err.code, "invalid_input");
        assert.match(err.message, says, name);
        assert.match(err.hint, hint, name);
        assert.ok(!JSON.stringify(err).includes(dir) && !err.message.includes(name));
        return true;
      });
    }
  });

  it("both photo tools refuse a partial copy even when the decoder could draw the pixels", async () => {
    const png = await sharp({ create: { width: 24, height: 18, channels: 3, background: "#25e" } }).png().toBuffer();
    const inputPath = file("still-copying.png");
    await writeFile(inputPath, png.subarray(0, -12)); // all the picture data, no IEND
    for (const tool of [cutout, upscale]) {
      await assert.rejects(tool({ inputPath, offline: true }), {
        code: "invalid_input", message: /PNG is incomplete/, hint: /copy or download/,
      });
    }
    await writeFile(inputPath, Buffer.concat([png, Buffer.from("trailing note")]));
    const whole = await openStillRgba(inputPath);
    assert.deepEqual([whole.width, whole.height], [24, 18]);
  });

  it("both photo tools check the end of a JPEG, including progressive photos with metadata", async () => {
    const inputPath = file("photo.jpg");
    for (const progressive of [false, true]) {
      const jpeg = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#25e" } })
        .withMetadata().jpeg({ progressive }).toBuffer();
      await writeFile(inputPath, jpeg.subarray(0, -8));
      for (const tool of [cutout, upscale]) {
        await assert.rejects(tool({ inputPath, offline: true }), {
          code: "invalid_input", message: /JPEG is incomplete/, hint: /copy or download/,
        });
      }
      await writeFile(inputPath, Buffer.concat([jpeg, Buffer.from("trailing note")]));
      const whole = await openStillRgba(inputPath);
      assert.deepEqual([whole.width, whole.height], [96, 64]);
    }
  });

  it("upscale names the size it found, as the photo is seen", async () => {
    for (const [name, size] of [["wide.png", "1600 × 900"], ["area.png", "1000 × 900"], ["turned.jpg", "1600 × 900"]]) {
      await assert.rejects(upscale({ inputPath: file(name), offline: true }), (err) => {
        assert.equal(err.code, "invalid_input");
        assert.match(err.hint, /Crop or resize/);
        assert.ok(err.message.startsWith(`This image is ${size} px. Choose a single still image`), err.message);
        return true;
      });
    }
  });

  it("dark is the website's dark", async () => {
    const web = await readFile(new URL("../../../src/tools/local-vision.js", import.meta.url), "utf8");
    assert.match(web, /\["", "#fff", "#222"\]\[index\]/);
    assert.deepEqual(NAMED_BACKGROUNDS.dark, { r: 0x22, g: 0x22, b: 0x22 });
  });
});
