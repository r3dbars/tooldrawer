// What the image tools say about files they cannot take. No models, no network.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import sharp from "sharp";
import { NAMED_BACKGROUNDS, cutout } from "../src/tools/cutout.mjs";
import { upscale } from "../src/tools/upscale.mjs";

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

  it("both tools explain HEIC the same way", async () => {
    for (const tool of [cutout, upscale]) {
      await assert.rejects(tool({ inputPath: file("photo.heic"), offline: true }), (err) => {
        assert.equal(err.code, "unsupported");
        assert.match(err.message, /HEIC\/HEIF photos cannot be decoded here/);
        assert.match(err.hint, /JPEG/);
        return true;
      });
    }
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
