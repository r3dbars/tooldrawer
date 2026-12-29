// Runs the tests that measure picture and sound against this computer's own FFmpeg.
//
//   node scripts/test-video-timing.mjs
//
// The package tests skip these without FFmpeg, and a skip is not a pass. Here only a missing model may
// skip one. Check runs this with Ubuntu's FFmpeg, whose clocks differ between versions.
import { execFileSync } from "node:child_process";
import { run } from "node:test";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "./args.mjs";
import brief from "./test-reporter.mjs";

const folder = new URL("../packages/tooldrawer/test/", import.meta.url);
export const FILES = ["native-captions", "native-reframe", "local-video", "transcribe-video-clock"].map(name => fileURLToPath(new URL(name + ".test.mjs", folder)));
// Tracking people needs downloaded models. The timing tests do not. Each may skip for its own reason only.
export const MODEL_SKIPS = {
  "fresh native analysis works offline on silent footage and can be reused":
    "needs npm run build:video-cli and cached reframe-video models; run npm run models -- --cache first",
  "only fresh FFmpeg analysis reports a native Reframe session": "needs cached reframe models",
};

// Why a finished test does not count as run, or null. node reports a todo as passed even when it fails.
export function notRun({ name, nesting, skip, todo }) {
  if (todo !== undefined && todo !== false) return `${name}: todo`;
  if (skip === undefined || skip === false) return null;
  return nesting === 0 && Object.hasOwn(MODEL_SKIPS, name) && MODEL_SKIPS[name] === skip ? null : `${name}: ${skip}`;
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  for (const tool of ["ffmpeg", "ffprobe"]) console.log(execFileSync(tool, ["-version"], { encoding: "utf8" }).split("\n")[0]);
  const bad = [];
  let passed = 0, failed = 0;
  async function* watched(events) {
    for await (const event of events) {
      const { type, data } = event;
      if (type === "test:fail") failed++;
      if (type === "test:pass" || type === "test:fail") {
        const why = notRun(data);
        if (why) bad.push(why);
        else if (type === "test:pass" && data.skip === undefined && data.details?.type !== "suite") passed++;
      }
      yield event;
    }
  }
  for await (const line of brief(watched(run({ files: FILES, concurrency: 1, timeout: 300_000 })))) process.stdout.write(line);
  if (bad.length) console.error("These must run here, not skip or wait as a todo:\n  " + bad.join("\n  "));
  if (failed || bad.length || !passed) process.exitCode = 1;
}
