import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import manifest from "../src/shared/model-files.json" with { type: "json" };
import { runCli } from "../src/cli.mjs";
import { EXIT_CODES, unsupportedError } from "../src/core/errors.mjs";
import {
  compareModels, diskBand, formatDoctor, isGlobalInstall, manifestDigest, modelRows, probePath, resolveSite, runDoctor,
} from "../src/core/doctor.mjs";
import { MIN_NODE, compareVersions } from "../src/version.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const GB = 1024 ** 3;

const okFs = (free = 50 * GB) => ({
  mkdir: async () => {}, writeFile: async () => {}, unlink: async () => {},
  statfs: async () => ({ bavail: free / 4096, bsize: 4096 }),
});
const statusBody = (over = {}) => ({
  ok: true, release: "abc1234", version: "0.5.2", manifest_sha: manifestDigest(manifest),
  models: Object.entries(modelRows(manifest)).map(([id, row]) => ({ id, ...row, mirror_path: "/v1/x.bin" })),
  ...over,
});
// Fake network: HEAD to the model host, GET of the site's status and of npm's latest version.
function fakeFetch({ mirror = 200, site = 200, body = statusBody(), calls = [], npm = "0.5.2" } = {}) {
  return async (url, init = {}) => {
    calls.push([String(url), init.method ?? "GET"]);
    if (String(url).startsWith("https://registry.npmjs.org/")) {
      if (npm === "down") throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ version: npm }));
    }
    if (String(url).startsWith("https://models.tooldrawer.app/")) {
      if (mirror === "down") throw new TypeError("fetch failed");
      return new Response(null, { status: mirror });
    }
    if (site === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(body), { status: site, headers: { "content-type": "application/json" } });
  };
}
const allCached = async (key, file) => ({ path: "/cache/" + key + "/" + file, sha256: "a", source: "cache" });
// Reframe Video and the HF-origin ONNX tools keep their files in folders of their own.
const reframeStatus = (cached) => async () => ({ files: Array.from({ length: 6 }, (_, i) => ({ name: "m/" + i, bytes: 5e6, cached })) });
const originStatus = (count, bytesEach) => (cached) => async () => ({
  files: Array.from({ length: count }, (_, i) => ({ name: "o/" + i, bytes: bytesEach, cached })),
});
const options = (over = {}) => ({
  version: "0.5.2", cacheDir: "/cache", fs: okFs(), fetch: fakeFetch(), findAsset: allCached,
  reframeStatus: reframeStatus(true),
  findMomentsStatus: originStatus(2, 45e6)(true),
  identifySpeakersStatus: originStatus(2, 42e6)(true),
  removeMusicStatus: originStatus(1, 43e6)(true),
  nodeVersion: "22.3.0", platform: "darwin", arch: "arm64", site: "https://example.com",
  checkVideo: async () => ({ chrome: "ready", error: null }), ...over,
});

describe("doctor checks", () => {
  it("marks a QA status check only on ToolDrawer's own site", async t => {
    const saved = {...process.env};
    process.env.TOOLDRAWER_DIAGNOSTICS = "1";
    t.after(() => {
      for (const key of ["TOOLDRAWER_QA_RUN", "TOOLDRAWER_DIAGNOSTICS"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });
    const response = fakeFetch();
    for (const site of ["https://tooldrawer.app", "https://example.com"]) {
      for (const id of ["abcd123456", "invalid probe"]) {
        process.env.TOOLDRAWER_QA_RUN = id;
        const seen = [];
        await runDoctor(options({site, fetch: (url, init) => {
          seen.push([String(url), new Headers(init?.headers)]);
          return response(url, init);
        }}));
        assert.equal(seen.length, 3);
        for (const [url, headers] of seen) {
          const own = url === "https://tooldrawer.app/api/status";
          assert.equal(headers.get("X-ToolDrawer-Probe"), own ? "audit" : null);
          assert.equal(headers.get("X-ToolDrawer-QA-Run"), own && id === "abcd123456" ? id : null);
        }
      }
    }
  });

  it("reports ready when every check passes", async () => {
    const calls = [];
    const report = await runDoctor(options({ fetch: fakeFetch({ calls }) }));
    assert.equal(report.ok, true);
    assert.equal(report.exitCode, EXIT_CODES.OK);
    assert.deepEqual(report.problems, []);
    const c = report.checks;
    assert.deepEqual(Object.keys(c), ["node", "platform", "cache", "disk", "models", "video", "network", "site", "release"]);
    assert.deepEqual(c.node, { status: "ok", version: "22.3.0", required: ">=" + MIN_NODE });
    assert.deepEqual(c.disk, { status: "ok", free_band: "over_20gb" });
    assert.equal(c.cache.writable, true);
    assert.ok(c.models.tools.every(t => t.status === "ready" || t.status === "bundled"));
    assert.deepEqual(c.models.tools.map(t => t.tool),
      ["speak", "transcribe", "cutout", "upscale", "clean-audio", "add-captions", "edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"]);
    assert.equal(c.models.tools.find(t => t.tool === "speak").files, 3, "speak needs the model, tokenizer and default voice");
    assert.deepEqual(c.video, { status: "ok", chrome: "ready" });
    assert.match(formatDoctor(report), /\[ok {2}\] edit-video, add-captions and reframe-video: Google Chrome can save an H\.264\/AAC MP4/);
    assert.equal(c.network.status, "ok");
    assert.equal(c.site.status, "ok");
    assert.equal(c.site.manifest_match, true);
    assert.equal(c.site.release, "abc1234");
    assert.deepEqual(calls, [
      ["https://models.tooldrawer.app" + probePath(manifest), "HEAD"],
      ["https://example.com/api/status", "GET"],
      ["https://registry.npmjs.org/tooldrawer/latest", "GET"],
    ]);
    assert.equal(c.release.status, "ok");
    assert.match(formatDoctor(report), /\nOK$/);
  });

  it("makes no requests with --offline", async () => {
    const calls = [];
    const report = await runDoctor(options({ offline: true, fetch: fakeFetch({ calls }) }));
    assert.equal(calls.length, 0);
    assert.equal(report.checks.network.status, "skipped");
    assert.equal(report.checks.site.status, "skipped");
    assert.equal(report.ok, true);
  });

  it("fails with UNSUPPORTED on an old Node", async () => {
    const report = await runDoctor(options({ nodeVersion: "18.19.0", offline: true }));
    assert.equal(report.ok, false);
    assert.equal(report.exitCode, EXIT_CODES.UNSUPPORTED);
    assert.equal(report.checks.node.status, "fail");
  });

  it("warns on a platform without prebuilt runtimes", async () => {
    const report = await runDoctor(options({ platform: "darwin", arch: "x64", offline: true }));
    assert.equal(report.ok, true);
    assert.equal(report.checks.platform.status, "warn");
  });

  it("fails with ERROR when the cache is not writable", async () => {
    const fs = { ...okFs(), writeFile: async () => { throw Object.assign(Error("denied"), { code: "EACCES" }); } };
    const report = await runDoctor(options({ fs, offline: true }));
    assert.equal(report.exitCode, EXIT_CODES.ERROR);
    assert.equal(report.error.code, "cache_error");
    assert.equal(report.checks.cache.status, "fail");
    assert.equal(report.checks.cache.writable, false);
  });

  it("bands free disk and warns under 1 GB", async () => {
    assert.equal(diskBand(512 * 1024 ** 2), "under_1gb");
    assert.equal(diskBand(2 * GB), "1_5gb");
    assert.equal(diskBand(10 * GB), "5_20gb");
    assert.equal(diskBand(NaN), "unknown");
    const low = await runDoctor(options({ fs: okFs(0.5 * GB), offline: true }));
    assert.equal(low.checks.disk.status, "warn");
    const unknown = await runDoctor(options({ fs: { ...okFs(), statfs: async () => { throw Error("no statfs"); } }, offline: true }));
    assert.deepEqual(unknown.checks.disk, { status: "skipped", free_band: "unknown" });
  });

  it("warns about missing models and names the prepare command", async () => {
    const findAsset = async (key, file) => file.startsWith("voices/") ? null : allCached(key, file);
    const report = await runDoctor(options({ findAsset, offline: true }));
    assert.equal(report.ok, true);
    assert.equal(report.checks.models.status, "warn");
    const speak = report.checks.models.tools.find(t => t.tool === "speak");
    assert.deepEqual([speak.status, speak.verified, speak.files], ["missing", 2, 3]);
    assert.ok(report.problems.some(p => p.hint.includes("tooldrawer cache prepare speak")));
  });

  it("reports Chrome apart from the model cache, and never as a failure", async () => {
    const error = unsupportedError("Chrome on this computer cannot save an MP4 video.", "Use a Mac or Windows computer.");
    const checkVideo = async () => ({ chrome: "no_mp4", error });
    const cached = await runDoctor(options({ offline: true, checkVideo }));
    assert.equal(cached.exitCode, EXIT_CODES.OK);
    assert.deepEqual(cached.checks.video, { status: "warn", chrome: "no_mp4" });
    assert.equal(cached.checks.models.status, "ok", "the files are there all the same");
    assert.match(formatDoctor(cached), /\[warn\] edit-video, add-captions and reframe-video: Google Chrome cannot save an H\.264\/AAC MP4/);

    const empty = await runDoctor(options({ offline: true, checkVideo, findAsset: async () => null, reframeStatus: reframeStatus(false) }));
    for (const tool of ["edit-video", "reframe-video"]) {
      const hint = empty.problems.find(p => p.check === "models" && p.message.startsWith(tool)).hint;
      assert.doesNotMatch(hint, /cache prepare/, tool + ": no advice to download files that this Chrome cannot use");
    }

    const unasked = await runDoctor(options({ offline: true, checkVideo: null }));
    assert.deepEqual(unasked.checks.video, { status: "skipped", chrome: "unknown" });
    assert.deepEqual(unasked.problems, []);
  });

  it("keeps why Chrome could not be checked, without Chrome's own error text", async () => {
    const error = Object.assign(Error("Google Chrome could not start.", { cause: Error("/home/example/profile") }), { hint: "Update Chrome." });
    const checkVideo = async () => ({ chrome: "failed", reason: "start_failed", ms: 812, chromeExit: 21, error });
    const report = await runDoctor(options({ offline: true, checkVideo }));
    assert.deepEqual(report.checks.video, { status: "warn", chrome: "failed", reason: "start_failed", ms: 812, chromeExit: 21 });
    assert.equal(report.exitCode, EXIT_CODES.OK);
    assert.doesNotMatch(JSON.stringify(report), /home\/example/);
  });

  it("recommends only the usable FFmpeg fallback when Chrome lacks MP4", async () => {
    const report = await runDoctor(options({
      offline: true, findAsset: async () => null,
      checkVideo: async () => ({ chrome: "no_mp4", error: unsupportedError("No AAC encoder.", "Try a Mac.") }),
      checkNative: async () => ({ ffprobe: true, h264: true, aac: true, captions: false }),
    }));
    const advice = name => report.problems.find(p => p.check === "models" && p.message.startsWith(name)).hint;
    assert.match(advice("edit-video"), /cache prepare edit-video/);
    assert.doesNotMatch(advice("add-captions"), /cache prepare/);
  });

  it("suggests preparing Reframe alone on a browser that can copy AAC but cannot make it", async () => {
    const checkVideo = async () => ({ chrome: "no_mp4", canReframeAac: true, error: unsupportedError("No AAC encoder.", "Try a Mac.") });
    const report = await runDoctor(options({ offline: true, checkVideo, findAsset: async () => null, reframeStatus: reframeStatus(false) }));
    assert.equal(report.checks.video.canReframeAac, true);
    assert.match(formatDoctor(report), /reframe-video can copy.*AAC/);
    const advice = name => report.problems.find(p => p.check === "models" && p.message.startsWith(name)).hint;
    assert.match(advice("reframe-video"), /cache prepare reframe-video/);
    assert.doesNotMatch(advice("edit-video"), /cache prepare/);
  });

  it("counts Reframe Video and HF-origin ONNX files, and a miss there never fails the network check", async () => {
    const report = await runDoctor(options({
      reframeStatus: reframeStatus(false),
      findMomentsStatus: originStatus(2, 45e6)(false),
      fetch: fakeFetch({ mirror: "down" }),
    }));
    assert.deepEqual(report.checks.models.tools.find(t => t.tool === "reframe-video"),
      { tool: "reframe-video", model: null, status: "missing", files: 6, verified: null, found: 0 });
    assert.deepEqual(report.checks.models.tools.find(t => t.tool === "find-moments"),
      { tool: "find-moments", model: null, status: "missing", files: 2, verified: null, found: 0 });
    assert.match(formatDoctor(report), /reframe-video: 0 of 6 model files found in the cache\. Run `tooldrawer cache prepare reframe-video` .*about 30 MB/);
    assert.match(formatDoctor(report), /find-moments: 0 of 2 model files found in the cache\. Run `tooldrawer cache prepare find-moments` .*about 90 MB/);
    assert.equal(report.checks.network.status, "warn", "its files are not on the model host");
    assert.equal(report.exitCode, EXIT_CODES.OK);
  });

  it("asks the asset lookup for compact Kokoro only for speak", async () => {
    const seen = [];
    await runDoctor(options({ offline: true, findAsset: async (key, file, opts) => (seen.push([key, opts.preferCompact]), allCached(key, file)) }));
    assert.ok(seen.filter(([k]) => k === "Kokoro-82M-v1.0-ONNX").every(([, c]) => c === true));
    assert.ok(seen.filter(([k]) => k !== "Kokoro-82M-v1.0-ONNX").every(([, c]) => c === false));
  });

  it("network failure is fatal only when models are missing", async () => {
    const cached = await runDoctor(options({ fetch: fakeFetch({ mirror: "down", site: "down" }) }));
    assert.equal(cached.checks.network.status, "warn");
    assert.equal(cached.checks.site.status, "warn");
    assert.equal(cached.exitCode, EXIT_CODES.OK);

    const missing = await runDoctor(options({ findAsset: async () => null, fetch: fakeFetch({ mirror: 503 }) }));
    assert.equal(missing.checks.network.status, "fail");
    assert.equal(missing.exitCode, EXIT_CODES.NETWORK);
  });

  it("a site pinning other models is a warning that names them", async () => {
    const body = statusBody({ manifest_sha: "0".repeat(64) });
    body.models[0] = { ...body.models[0], revision_short: "000000000000" };
    body.models.pop();
    body.models.push({ id: "new-model", revision_short: null, files: 1, bytes: 10 });
    const report = await runDoctor(options({ fetch: fakeFetch({ body }) }));
    assert.equal(report.ok, true);
    assert.equal(report.checks.site.status, "warn");
    assert.equal(report.checks.site.manifest_match, false);
    const ids = Object.keys(manifest);
    assert.deepEqual(report.checks.site.mismatches, [
      { id: ids[0], field: "revision_short" },
      { id: ids.at(-1), field: "missing_on_site" },
      { id: "new-model", field: "missing_in_cli" },
    ]);
    assert.match(formatDoctor(report), /pins different models/);
  });

  it("an older site without /api/status is a warning", async () => {
    const report = await runDoctor(options({ fetch: fakeFetch({ site: 404 }) }));
    assert.equal(report.checks.site.status, "warn");
    assert.match(report.problems[0].message, /no \/api\/status/);
    assert.equal(report.exitCode, EXIT_CODES.OK);
  });

  it("names an old copy, and a global install as the reason npx keeps running it", async () => {
    const old = (over) => runDoctor(options({ fetch: fakeFetch({ npm: "0.6.0" }), ...over }));
    const global = await old({ globalInstall: true });
    assert.equal(global.exitCode, EXIT_CODES.OK);
    assert.equal(global.checks.release.status, "warn");
    const [problem] = global.problems;
    assert.match(problem.message, /This is ToolDrawer 0\.5\.2\. npm has 0\.6\.0/);
    assert.match(problem.hint, /npm uninstall -g tooldrawer/);
    const [other] = (await old({ globalInstall: false })).problems;
    assert.doesNotMatch(other.hint, /-g/);
    assert.match(other.hint, /npx -y tooldrawer@latest/);
    const down = await runDoctor(options({ fetch: fakeFetch({ npm: "down" }) }));
    assert.equal(down.checks.release.status, "skipped");
    assert.deepEqual(down.problems, []);
  });

  it("never recommends the global install that causes it", async () => {
    const report = await runDoctor(options({ fetch: fakeFetch({ body: statusBody({ manifest_sha: "0" }) }) }));
    assert.equal(report.checks.site.manifest_match, false);
    assert.doesNotMatch(JSON.stringify(report.problems), /install -g/);
  });

  it("tells a global install from npx, a project, pnpm and a checkout", () => {
    const none = () => false;
    assert.equal(isGlobalInstall("/usr/local/lib/node_modules/tooldrawer/src/core/doctor.mjs", none), true);
    assert.equal(isGlobalInstall("C:\\npm\\node_modules\\tooldrawer\\src\\core\\doctor.mjs", none), true);
    assert.equal(isGlobalInstall("/home/a/.npm/_npx/1f/node_modules/tooldrawer/src/core/doctor.mjs", none), false);
    assert.equal(isGlobalInstall("/work/app/node_modules/tooldrawer/src/core/doctor.mjs", () => true), false);
    assert.equal(isGlobalInstall("/work/app/node_modules/.pnpm/tooldrawer@0.6.0/node_modules/tooldrawer/src/core/doctor.mjs", none), false);
    assert.equal(isGlobalInstall("/work/tooldrawer/packages/tooldrawer/src/core/doctor.mjs", none), false);
  });

  it("helpers", () => {
    assert.ok(compareVersions("20.12.0", MIN_NODE) === 0);
    assert.ok(compareVersions("20.11.1", MIN_NODE) < 0, "20.11 cannot decode the compact voice model");
    assert.ok(compareVersions("24.0.0", MIN_NODE) > 0);
    assert.deepEqual(compareModels(modelRows(manifest), statusBody().models), []);
    assert.equal(probePath({}), null);
    assert.equal(probePath({ empty: { files: {} } }), null);
    assert.equal(probePath(null), null);
    assert.equal(resolveSite(""), "https://tooldrawer.app");
    assert.equal(resolveSite("https://example.com/some/path"), "https://example.com");
    assert.equal(resolveSite("http://localhost:9118"), "http://localhost:9118");
    for (const bad of ["http://example.com", "ftp://example.com", "nonsense", "https://user:pw@example.com"]) {
      assert.throws(() => resolveSite(bad), { code: "invalid_input" });
    }
  });
});

describe("tooldrawer doctor command", () => {
  const capture = () => {
    let text = "";
    return { stream: { write: s => { text += s; return true; } }, get text() { return text; } };
  };

  it("--json prints one report object and exits with its code", async () => {
    const out = capture();
    const code = await runCli(["doctor", "--json", "--site", "https://example.com"],
      { stdout: out.stream, stderr: capture().stream, doctor: options({ site: undefined }) });
    assert.equal(code, 0);
    const report = JSON.parse(out.text);
    assert.equal(report.ok, true);
    assert.equal(report.checks.site.url, "https://example.com/api/status");
    assert.equal(report.error, undefined);
  });

  it("--json failure keeps the shared error shape", async () => {
    const out = capture();
    const code = await runCli(["doctor", "--json", "--offline"],
      { stdout: out.stream, stderr: capture().stream, doctor: options({ nodeVersion: "18.0.0" }) });
    assert.equal(code, EXIT_CODES.UNSUPPORTED);
    const report = JSON.parse(out.text);
    assert.equal(report.ok, false);
    assert.equal(report.error.code, "unsupported");
    assert.equal(report.error.exitCode, EXIT_CODES.UNSUPPORTED);
  });

  it("rejects an unsafe --site as invalid input", async () => {
    const out = capture();
    const code = await runCli(["doctor", "--json", "--site", "http://example.com"], { stdout: out.stream, stderr: capture().stream });
    assert.equal(code, EXIT_CODES.INPUT);
    assert.equal(JSON.parse(out.text).error.code, "invalid_input");
  });

  it("is listed in help and suggested for common names", async () => {
    const out = capture();
    await runCli(["--help"], { stdout: out.stream });
    assert.match(out.text, /doctor\s+Check Node/);
    const help = capture();
    assert.equal(await runCli(["help", "doctor"], { stdout: help.stream }), 0);
    assert.match(help.text, /--offline/);
    const err = capture();
    assert.equal(await runCli(["health", "--json"], { stdout: err.stream, stderr: capture().stream }), EXIT_CODES.INPUT);
    assert.equal(JSON.parse(err.text).error.details.suggestion, "doctor");
  });

  it("runs offline from the real binary against an empty cache", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "td-doctor-"));
    try {
      const { code, stdout } = await new Promise((resolve) => {
        execFile(process.execPath, [BIN_PATH, "doctor", "--offline", "--json"],
          { env: { ...process.env, TOOLDRAWER_CACHE_DIR: dir, TOOLDRAWER_DIAGNOSTICS: "0", QA_MODEL_DIR: dir }, cwd: dir, timeout: 30_000 },
          (error, stdout) => resolve({ code: error ? error.code : 0, stdout }));
      });
      assert.equal(code, 0);
      const report = JSON.parse(stdout);
      assert.equal(report.checks.cache.dir, dir);
      assert.equal(report.checks.cache.writable, true);
      assert.equal(report.checks.network.status, "skipped");
      assert.ok(["ok", "warn"].includes(report.checks.models.status));
      // Depends on the Chrome here, if any. It is asked either way, and exit 0 holds.
      assert.ok(["ready", "missing", "no_mp4", "failed"].includes(report.checks.video.chrome));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("read-only cache lookups", () => {
  it("find only verified files and never write", async () => {
    const { findCachedAsset } = await import("../src/core/assets.mjs");
    const { writeFile, readdir } = await import("node:fs/promises");
    const dir = await mkdtemp(path.join(os.tmpdir(), "td-doctor-cache-"));
    const saved = { cache: process.env.TOOLDRAWER_CACHE_DIR, qa: process.env.QA_MODEL_DIR };
    process.env.TOOLDRAWER_CACHE_DIR = dir;
    process.env.QA_MODEL_DIR = dir;
    // A developer may have every real model in dist/qa-models. Use a unique
    // digest so those verified fallback files cannot mask a missing/bad file.
    const bytes = Buffer.from(dir);
    const file = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    manifest.fixture = { files: { "config.json": file } };
    try {
      assert.equal(await findCachedAsset("fixture", "config.json"), null);
      const target = path.join(dir, file.sha256 + ".bin");
      await writeFile(target, "x".repeat(file.bytes));
      assert.equal(await findCachedAsset("fixture", "config.json"), null, "wrong bytes are not verified");
      await assert.rejects(findCachedAsset("fixture", "nope.json"), { code: "invalid_input" });
      await writeFile(target, bytes);
      assert.equal((await findCachedAsset("fixture", "config.json")).path, target);
      assert.deepEqual(await readdir(dir), [file.sha256 + ".bin"], "lookups create nothing");
    } finally {
      delete manifest.fixture;
      for (const [k, v] of [["TOOLDRAWER_CACHE_DIR", saved.cache], ["QA_MODEL_DIR", saved.qa]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
});
