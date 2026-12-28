import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectCachedCopies, modelFor, PREPARE_TARGETS } from "../src/core/assets.mjs";
import { inspectBatchReadiness } from "../src/core/doctor.mjs";
import { CAPTION_FILES, VIDEO_FILES } from "../src/core/video-assets.mjs";

const ready = {
  runtimeCheck: async () => ({ ffmpeg: true, missing: [] }),
  storageCheck: async () => ({ cache: { writable: true }, freeBytes: 10 * 1024 ** 3 }),
  inspectAsset: async () => ({ status: "verified" }),
};
const missing = async () => ({ status: "missing" });
const unexpected = () => assert.fail("unexpected check");
const noChecks = { runtimeCheck: unexpected, storageCheck: unexpected, inspectAsset: unexpected };
const bytes = files => files.reduce((sum, [key, name]) => sum + modelFor(key).files[name].bytes, 0);

test("checks the selected voice only and separates installed bytes from a compact transfer", async () => {
  const [key, model, tokenizer] = PREPARE_TARGETS.speak;
  const voice = "voices/bf_emma.bin";
  const seen = [];
  const { readiness, downloads, estimatedDownloadBytes } = await inspectBatchReadiness([
    { tool: "speak", voice: "Emma" }, { tool: "clean-audio", inputTypes: [".wav"] },
  ], {
    ...ready,
    runtimeCheck: async tools => {
      assert.deepEqual(tools, ["speak", "clean-audio"]);
      return { missing: ["sharp"], ffmpeg: false };
    },
    inspectAsset: async (k, name, options) => {
      assert.equal(k, key);
      assert.equal(options.preferCompact, true);
      assert.equal(options.sizeOnly, false);
      seen.push(name);
      return { status: name === tokenizer ? "verified" : "missing" };
    },
  });
  assert.deepEqual(seen, [model, tokenizer, voice]);
  const pins = modelFor(key).files;
  assert.equal(readiness.missingBytes, pins[model].bytes + pins[voice].bytes);
  assert.equal(estimatedDownloadBytes, pins[model].compact.bytes + pins[voice].bytes);
  assert.deepEqual(downloads, [{ tool: "speak", bytes: estimatedDownloadBytes }]);
  const [speech, cleanup] = readiness.tools;
  assert.equal(speech.voice, "bf_emma");
  assert.equal(speech.verified, 1);
  assert.equal(speech.status, "needs-model-download");
  assert.match(speech.fix, /cache prepare speak --voice bf_emma/);
  assert.equal(cleanup.status, "ready");
});

test("checks shared video pins once, reports both tools and keeps encoder uncertainty visible", async () => {
  const inspected = new Set();
  const steps = [{ tool: "add-captions" }, { tool: "edit-video" }];
  const { readiness, downloads, estimatedDownloadBytes } = await inspectBatchReadiness(steps, {
    ...ready, inspectAsset: async (key, name, { sizeOnly }) => {
      assert.equal(sizeOnly, false);
      const { sha256 } = modelFor(key).files[name];
      assert.ok(!inspected.has(sha256));
      inspected.add(sha256);
      return missing();
    },
  });
  assert.equal(inspected.size, VIDEO_FILES.length);
  assert.equal(estimatedDownloadBytes, bytes(VIDEO_FILES));
  assert.equal(readiness.missingBytes, estimatedDownloadBytes);
  assert.deepEqual(downloads.map(d => d.bytes), [bytes(CAPTION_FILES), bytes(VIDEO_FILES) - bytes(CAPTION_FILES)]);
  assert.deepEqual(readiness.tools.map(t => t.missingBytes), [bytes(CAPTION_FILES), bytes(VIDEO_FILES)]);
  for (const row of readiness.tools) {
    assert.equal(row.status, "needs-model-download");
    assert.deepEqual(row.warnings, ["codecs_unchecked"]);
  }
  const cached = await inspectBatchReadiness(steps, ready);
  assert.equal(cached.readiness.status, "degraded");
  assert.ok(cached.readiness.tools.every(row => row.verified === row.files && /doctor --offline/.test(row.fix)));
});

test("combined storage, individual cache access and runtime failures have distinct remedies", async () => {
  const steps = [{ tool: "cutout" }, { tool: "upscale" }];
  const storage = (writable, freeBytes) => async () => ({ cache: { writable }, freeBytes });
  const limit = Math.max(...steps.map(({ tool }) => bytes([PREPARE_TARGETS[tool]])));
  const combined = await inspectBatchReadiness(steps, {
    ...ready, inspectAsset: missing, storageCheck: storage(true, limit),
  });
  assert.ok(combined.readiness.tools.every(t => t.status === "needs-model-download"));
  assert.ok(combined.readiness.missingBytes > limit);
  assert.equal(combined.readiness.status, "unavailable");
  assert.match(combined.readiness.fix, /Make room/);
  const blocked = await inspectBatchReadiness(steps, {
    ...ready, inspectAsset: missing, storageCheck: storage(false, 0),
  });
  assert.ok(blocked.readiness.tools.every(t => t.blockers.includes("disk") && t.blockers.includes("cache")));
  const runtime = await inspectBatchReadiness(steps, {
    ...ready, runtimeCheck: async () => ({ missing: ["sharp"], ffmpeg: true }),
  });
  assert.equal(runtime.estimatedDownloadBytes, 0);
  assert.equal(runtime.readiness.status, "unavailable");
  assert.match(runtime.readiness.tools[0].fix, /sharp/);
});

test("completed jobs skip all checks and bundled jobs depend on the actual input types", async () => {
  const empty = await inspectBatchReadiness([], noChecks);
  assert.deepEqual(empty.readiness, { status: "no-work", tools: [], missingBytes: 0 });
  assert.equal(empty.estimatedDownloadBytes, 0);
  const check = async step => (await inspectBatchReadiness([step], {
    ...noChecks, runtimeCheck: async () => ({ missing: [], ffmpeg: false }),
  })).readiness.tools[0];
  assert.equal((await check({ tool: "clean-audio", inputTypes: [".wav"] })).status, "ready");
  assert.deepEqual((await check({ tool: "clean-audio", inputTypes: [".wav", ".mp3"] })).blockers, ["ffmpeg"]);
  const heic = await check({ tool: "cutout", solidBackground: true, inputTypes: [".heic"] });
  assert.equal(heic.status, "unavailable");
  assert.match(heic.fix, /HEVC/);
  assert.equal((await check({ tool: "cutout", solidBackground: true, inputTypes: [".png"] })).status, "ready");
});

test("a decoded copy with no size pin still requires its digest, and a good fallback wins without repairs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-verdict-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const good = Buffer.from("synthetic verified copy");
  const sha256 = createHash("sha256").update(good).digest("hex");
  const first = { path: join(dir, "first"), sha256 };
  const second = { path: join(dir, "second"), sha256 };
  await writeFile(first.path, Buffer.alloc(good.length));
  await writeFile(second.path, good);
  assert.equal((await inspectCachedCopies([first], { sizeOnly: true })).status, "corrupt");
  assert.deepEqual(await inspectCachedCopies([first, second]), { status: "verified" });
  assert.deepEqual(await readFile(first.path), Buffer.alloc(good.length));
  const signal = AbortSignal.abort();
  await assert.rejects(inspectCachedCopies([second], { signal }), { name: "AbortError" });
  await assert.rejects(inspectBatchReadiness([{ tool: "speak" }], { ...noChecks, signal }), { name: "AbortError" });
});
