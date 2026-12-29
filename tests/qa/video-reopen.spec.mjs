import { readFileSync } from "node:fs";
import { test, expect } from "./fixture.mjs";
import { checkReframed, savedVideo, WIDE_CLIP } from "./helpers/reframe.mjs";
import { videoStats } from "./helpers/video.mjs";

test("@reframe-video both decoders reopen a video too large for one base64 DevTools message", async ({ page }) => {
  await page.route("**/qa-reopen", route => route.fulfill({ contentType: "text/html", body: "<title>Reopen</title>" }), { times: 1 });
  await page.goto("/qa-reopen");
  const small = readFileSync(WIDE_CLIP), times = [0.5, 2.4, 4];
  // A trailing MP4 free box adds legal padding without changing any media or sample offsets.
  const large = Buffer.alloc(small.length + 76 * 1024 * 1024);
  small.copy(large);
  large.writeUInt32BE(large.length - small.length, small.length);
  large.write("free", small.length + 4);
  const saved = await savedVideo(page, large, times);
  checkReframed(saved, null, { size: [800, 450], length: 4.75 });
  await expect(savedVideo(page, Buffer.from("invalid"), times)).rejects.toThrow("The saved video does not open");
  const control = await savedVideo(page, small, times);
  expect(saved).toEqual({ ...control, bytes: large.length });
  expect(control).toMatchObject(await videoStats(page, small));
});
