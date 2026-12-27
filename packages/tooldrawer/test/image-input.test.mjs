// What the image tools say about files they cannot take. No models, no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { openStillRgba } from "../src/core/still-image.mjs";
import { NAMED_BACKGROUNDS, cutout } from "../src/tools/cutout.mjs";
import { upscale } from "../src/tools/upscale.mjs";
import { heifHeader, withIrot } from "../../../tests/heif-build.mjs";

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
      ["empty.png", /^Could not decode image/, /valid PNG/],
      ["cut.png", /^Could not decode image/, /valid PNG/],
      ["drawing.svg", /cannot read SVG files/, /valid PNG/],
      ["moving.gif", /holds 2 images or animation frames/, /single still image/],
    ]) {
      await assert.rejects(upscale({ inputPath: file(name), offline: true }), (err) => {
        assert.equal(err.code, "invalid_input");
        assert.match(err.message, says, name);
        assert.match(err.hint, hint, name);
        return true;
      });
    }
  });

  it("upscale names the size it found, as the photo is seen", async () => {
    for (const [name, size] of [["wide.png", "1600 × 900"], ["area.png", "1000 × 900"], ["turned.jpg", "1600 × 900"]]) {
      await assert.rejects(upscale({ inputPath: file(name), offline: true }), (err) => {
        assert.equal(err.code, "invalid_input");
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
