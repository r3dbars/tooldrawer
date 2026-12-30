import test from "node:test";
import assert from "node:assert/strict";
import { canEditVideo } from "../src/tools/edit-video/support.js";
import { canReframeVideo } from "../src/tools/reframe-video/support.js";
import { findCard } from "../src/tools/reframe-video/accelerate.js";

function blocked() { throw new DOMException("Access denied", "SecurityError"); }

test("Reframe falls back to CPU when GPU access or the runtime probe is blocked", async () => {
  const desktop = { userAgent: "Chrome/143", deviceMemory: 8 };
  const available = { ...desktop, gpu: { requestAdapter: async () => ({ info: {} }) } };
  const pause = () => true;
  assert.equal(await findCard(available, { pause }), true);
  assert.equal(await findCard({ ...desktop, get gpu() { return blocked(); } }, { pause }), false);
  assert.equal(await findCard(available, { pause: blocked }), false);
});

test("blocked codecs keep browser guidance and allow silent reframing", () => {
  class Codec {}
  const video = { VideoDecoder: Codec, VideoEncoder: Codec, OffscreenCanvas: Codec };
  const silent = { ...video, get AudioDecoder() { return blocked(); } };
  assert.equal(canEditVideo(silent), false);
  assert.equal(canReframeVideo(silent), true);
  assert.equal(canReframeVideo({ ...video, get VideoEncoder() { return blocked(); } }), false);
  assert.equal(canEditVideo({ ...video, AudioDecoder: Codec, AudioEncoder: Codec }), true);
});
