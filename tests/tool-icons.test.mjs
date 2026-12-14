import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

test("each live tool has its own editable glyph and matching WebP in both catalogs", () => {
  const images = new Map();
  const live = TOOLS_CATALOG.filter(tool => tool.status === "live");
  assert.deepEqual(new Set(live.map(t => t.id)), new Set(TOOL_REGISTRY.map(t => t.id)));
  for (const { id, art } of live) {
    assert.equal(art, id);
    const glyph = readFileSync(new URL(`../art/tools/${id}.svgfrag`, import.meta.url), "utf8");
    assert.match(glyph, /url\(#accent\)/, id);
    for (const [folder, limit, size] of [["", 32, 360], ["grid/", 16, 204]]) {
      const image = readFileSync(new URL(`../public/art/${folder}${id}.webp`, import.meta.url));
      assert.equal(image.toString("ascii", 0, 4), "RIFF", id);
      assert.equal(image.toString("ascii", 8, 12), "WEBP", id);
      // Chrome writes transparent WebP files with VP8X canvas dimensions.
      assert.equal(image.toString("ascii", 12, 16), "VP8X", id);
      assert.equal(image.readUIntLE(24, 3) + 1, size, id);
      assert.equal(image.readUIntLE(27, 3) + 1, size, id);
      assert.ok(image.length < limit * 1024, `${folder}${id} is over ${limit} KiB`);
      const hash = createHash("sha256").update(image).digest("hex");
      assert.ok(!images.has(hash), `${id} shares an icon with ${images.get(hash)}`);
      images.set(hash, id);
    }
  }
});
