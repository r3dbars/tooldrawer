import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { validQaRun, withHost } from "../../src/telemetry/qa-run.js";

const quick = ["craft-fuzz", "craft-switch", "craft-failure", "stress/no-worker", "site-search-parity"];
const audio = ["stress/roundtrip", "stress/transcribe-stop", "stress/storage", "stress/burst"];
const hosts =
  "simulated (ChatGPT|Claude) opens Transcribe|ChatGPT plays Nova without blob|ChatGPT reports blocked playback";
export const suites = {
  quick,
  audio,
  gpu: ["stress/roundtrip"],
  stress: [...quick, "stress/"],
  hosts: ["embedded"],
  sweep: [...quick, "stress/", "atelier-tools", "embedded"],
};

// Repo paths packed into each host's isolated archive (scripts/fleet/run.mjs).
// Must include every file imported by tests/qa/** (including score-reporter.mjs)
// and scripts/fleet/**; tests/fleet.test.mjs checks transitive imports.
export const ARCHIVE_PATHS = Object.freeze([
  "src",
  "public",
  "plugin/plugin.json",
  "packages/tooldrawer/src/catalog.mjs",
  "packages/tooldrawer/src/skills.mjs",
  "packages/tooldrawer/src/skills.generated.json",
  "packages/tooldrawer/src/core/errors.mjs",
  "packages/tooldrawer/src/core/ort-env.mjs",
  "packages/tooldrawer/src/core/ort.mjs",
  "packages/tooldrawer/src/shared/kokoro-voices.js",
  "packages/tooldrawer/src/tools/voices.mjs",
  "scripts/agent-report.mjs",
  "scripts/analytics",
  "scripts/args.mjs",
  "scripts/bench",
  "scripts/iphone-safari.mjs",
  "scripts/iphone-target.mjs",
  "scripts/qa-iphone-six.mjs",
  "scripts/proof/contract.mjs",
  "scripts/proof/proofs/iphone-six.mjs",
  "scripts/parity/backend.mjs",
  "scripts/parity/cases.mjs",
  "scripts/parity/encoder.mjs",
  "scripts/parity/media.mjs",
  "scripts/parity/moments-list.mjs",
  "scripts/parity/photos.mjs",
  "scripts/parity/upscale-reference.json",
  "scripts/build-cache.mjs",
  "scripts/build-offline-worker.mjs",
  "scripts/build-home.mjs",
  "scripts/build-html.mjs",
  "scripts/build-video-cli.mjs",
  "scripts/compact-chat.mjs",
  "scripts/edit-video-asset.mjs",
  "scripts/media-tools-asset.mjs",
  "scripts/copy-check-asset.mjs",
  "scripts/site-outcomes.mjs",
  "scripts/drawer-tools-asset.mjs",
  "scripts/edit-video-runtime.mjs",
  "scripts/guard-deploy.mjs",
  "scripts/iphone-voice",
  "scripts/loop",
  "scripts/posthog-scope.mjs",
  "scripts/qa",
  "scripts/short-names.mjs",
  "scripts/site-assets.mjs",
  "scripts/ui-sources.mjs",
  "scripts/voice",
  "scripts/voice-wav.mjs",
  "tests/build-output.mjs",
  "tests/heif-build.mjs",
  "tests/discovery-sets.mjs",
  "tests/qa",
  "tests/fixtures",
  "package.json",
  "package-lock.json",
  "server.json",
  "wrangler.toml",
]);

export function plan(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      seed: { type: "string", default: String(0xb186199) },
      workers: { type: "string", default: "2" },
      repeat: { type: "string", default: "1" },
      headed: { type: "boolean", default: false },
      fresh: { type: "boolean", default: false },
    },
  });
  const [suite = "quick", ...targets] = positionals;
  if (!Object.hasOwn(suites, suite)) throw Error("Choose " + Object.keys(suites).join(", "));
  if (!targets.length) targets.push("local");
  if (
    targets.length > 12 ||
    new Set(targets).size !== targets.length ||
    targets.some((t) => !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(t))
  )
    throw Error("Provide unique SSH host aliases or local");
  const number = (key, min, max) => {
    const n = Number(values[key]);
    if (!/^\d+$/.test(values[key]) || !Number.isInteger(n) || n < min || n > max)
      throw Error(key + " must be an integer in " + min + "–" + max);
    return n;
  };
  return {
    targets,
    suite,
    seed: number("seed", 0, 0xffffffff),
    workers: number("workers", 1, 8),
    repeat: number("repeat", 1, 50),
    headed: values.headed,
    fresh: values.fresh,
  };
}

export function playwrightArgs({ suite, workers, headed }) {
  const specs = suites[suite].map((name) => (name.endsWith("/") ? name : name + "\\.spec\\.mjs$"));
  const args = ["test", "--config=tests/qa/playwright.config.mjs", "--workers=" + workers, ...specs];
  if (suite === "hosts") args.push("--grep", hosts);
  if (suite === "gpu") args.push("--grep", "@webgpu");
  if (suite === "sweep") args.push("--grep", "^(?!.*embedded\\.spec\\.mjs)|" + hosts);
  if (headed) args.push("--headed");
  return args;
}

// Compare the selected cases to the cases that actually ran, including nested groups.
export function selection(report) {
  const ids = [];
  function visit(group) {
    for (const spec of group.specs || [])
      for (const test of spec.tests) {
        if (!spec.id) throw Error("Test ID missing");
        ids.push([spec.id, test.projectId || ""]);
      }
    for (const sub of group.suites || []) visit(sub);
  }
  visit(report);
  if (!ids.length || report.errors?.length) throw Error("Empty or invalid test selection");
  return createHash("sha256").update(JSON.stringify(ids.sort())).digest("hex");
}

// Playwright can exit zero for an all-skipped suite. Require actual coverage.
export function score(report, exit, suite) {
  if (!report?.stats || report.errors?.length) throw Error("Browser run did not produce a complete report");
  const tests = [];
  let inference;
  function visit(group) {
    for (const spec of group.specs || [])
      for (const test of spec.tests) {
        for (const result of test.results) {
          const proof = result.attachments?.find((a) => a.name === "inference.json");
          if (proof?.body) inference = JSON.parse(Buffer.from(proof.body, "base64").toString());
        }
        tests.push({
          file: spec.file,
          title: spec.title,
          status: test.status,
          passed: test.status === "expected" && test.results.length === 1 && test.results[0].status === "passed",
        });
      }
    for (const sub of group.suites || []) visit(sub);
  }
  visit(report);
  const missing = suites[suite].filter(
    (name) =>
      !tests.some(
        (t) =>
          t.file.endsWith("/" + name + ".spec.mjs") ||
          t.file === name + ".spec.mjs" ||
          (name.endsWith("/") && t.file.startsWith(name)),
      ),
  );
  if (["hosts", "sweep"].includes(suite))
    for (const client of ["Claude", "ChatGPT"]) {
      if (!tests.some((t) => t.title.includes("simulated " + client + " opens Transcribe"))) missing.push(client);
    }
  if (
    ["audio", "stress", "gpu", "sweep"].includes(suite) &&
    (inference?.audio?.ok !== true || inference.backend !== (suite === "gpu" ? "webgpu" : "wasm"))
  )
    missing.push("confirmed inference");
  const failed = tests.filter((t) => !t.passed).map(({ file, title, status }) => ({ file, title, status }));
  const { expected, unexpected, flaky, skipped } = report.stats;
  const ok =
    exit === 0 &&
    !missing.length &&
    !failed.length &&
    tests.length > 0 &&
    expected === tests.length &&
    unexpected === 0 &&
    flaky === 0 &&
    skipped === 0;
  return {
    status: ok ? "passed" : "failed",
    total: tests.length,
    passed: tests.length - failed.length,
    missing,
    failed,
    inference,
  };
}

// The GPU suite and the worker's adapter probe launch Chrome the same way, so the probe sees the test's adapter.
// Linux Chrome exposes WebGPU only through Vulkan.
export function gpuLaunchOptions(os = process.platform) {
  return {
    headless: false,
    executablePath: process.env.QA_CHROME_PATH || undefined,
    ignoreDefaultArgs: ["--enable-unsafe-swiftshader"],
    args: ["--mute-audio", "--enable-gpu", ...(os === "linux"
      ? ["--enable-features=Vulkan", "--use-angle=vulkan", "--ozone-platform=x11"]
      : [])],
  };
}

// Chrome labels every Mesa adapter with device ID 0 "software", including Apple GPUs under Asahi Linux.
// For Mesa the fallback flag (a CPU device) decides; named software renderers never pass.
export function hardwareGpu(adapter) {
  if (adapter?.fallback !== false) return false;
  const { architecture, ...rest } = adapter;
  if (/swiftshader|llvmpipe|lavapipe|software/i.test(JSON.stringify(rest))) return false;
  return adapter.vendor === "mesa" || !/software/i.test(architecture ?? "");
}

// The QA run one host uses: the job's id plus a suffix from the host alias, or
// "host<n>" when the alias has too few letters or digits to name it.
export function hostQaRun(run, target, index = 0) {
  try {
    return withHost(run, target);
  } catch {
    return withHost(run, "host" + index);
  }
}

export function validateReceipt(job, r, exit) {
  if (!r || !Object.entries(job).every(([key, value]) => r[key] === value))
    throw Error("Receipt is for different inputs");
  if (job.qa_run !== undefined && r.host_qa_run !== undefined &&
      !(validQaRun(r.host_qa_run) && r.host_qa_run.startsWith(job.qa_run + "-")))
    throw Error("Receipt is for a different QA run");
  if (!["passed", "failed", "blocked"].includes(r.status) || !Array.isArray(r.runs) || !r.hardware?.os)
    throw Error("Invalid receipt");
  if (r.status !== "passed") return r;
  if (
    exit !== 0 ||
    r.runs.length !== job.repeat ||
    r.runs.some(
      (v, i) =>
        v.selection !== job.selection ||
        v.seed !== (job.seed + i) >>> 0 ||
        v.status !== "passed" ||
        !Number.isSafeInteger(v.total) ||
        v.total < 1 ||
        v.total !== v.passed ||
        v.failed.length ||
        v.missing.length,
    )
  )
    throw Error("Incomplete passing receipt");
  if (
    job.suite === "gpu" &&
    (!hardwareGpu(r.hardware.adapter) ||
      r.runs.some((v) => v.inference?.backend !== "webgpu" || v.inference.audio?.ok !== true))
  )
    throw Error("No GPU proof");
  if (["audio", "stress", "sweep"].includes(job.suite) &&
      r.runs.some(v => v.inference?.backend !== "wasm" || v.inference.audio?.ok !== true))
    throw Error("No verified audio inference");
  return r;
}
