// Real-user fix, end to end. Production showed the first Kokoro weights download on iPhone
// failing with a TypeError the classifier did not name (Sentry: td_error model_fetch unknown;
// PostHog: 3 of 16 cold iPhone loads in real traffic), while a second load worked. This proof
// runs the repro from ctx.root as a subprocess, which replays that failure shape through the
// real engine, and reads back what the person and the reports get. Then it runs the engine's
// unit tests, which hold the guards: no retry after the model loaded, offline or for a code bug.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../contract.mjs";

const REPRO = "scripts/repro/voice-download-typeerror.mjs";
const ENGINE = "src/tools/engine.js";

export const proof = {
  id: "ios-download-retry",
  title: "An iPhone voice download the network dropped is named fetch_failed and retried once on the same backend",
  needs: [],
  mutations: [
    {
      id: "no-retry",
      describe: "The engine never retries a dropped cold download",
      patch: [{ file: ENGINE, find: "if (!retriesDownload(original, 1, cold && failedCold)) throw e;", replace: "throw e;" }],
    },
    {
      id: "typeerror-unknown",
      describe: "A TypeError at model_fetch is no longer treated as a network failure",
      patch: [{ file: ENGINE, find: `if (code === "unknown" && err?.name === "TypeError" && err.stage === "model_fetch"`,
        replace: `if (code === "never" && err?.name === "TypeError" && err.stage === "model_fetch"` }],
    },
    {
      id: "retry-after-ready",
      describe: "The retry also runs after the model loaded, so a voice file outage downloads again",
      patch: [{ file: ENGINE, find: "if (!retriesDownload(original, 1, cold && failedCold)) throw e;",
        replace: "if (!retriesDownload(original, 1, true)) throw e;" }],
    },
    {
      id: "code-bug-retried",
      describe: "A TypeError that reads like a bug in our own code is retried as a network failure",
      patch: [{ file: ENGINE, find: "&& !CODE_BUG.test(String(err.message ?? \"\"))", replace: "" }],
    },
  ],
  async run(ctx) {
    const checks = [];
    ctx.log("Replaying the iPhone download TypeError through the engine");
    const repro = spawnSync(process.execPath, [REPRO, "--json"], { cwd: ctx.root, encoding: "utf8", env: ctx.env, timeout: 5 * 60000 });
    let out = null;
    try { out = JSON.parse(repro.stdout); } catch { /* checked below */ }
    if (out) writeFileSync(join(ctx.outDir, "repro.json"), JSON.stringify({ metrics: out.metrics, failed: out.failed }, null, 1));
    const m = out?.metrics ?? {};
    checks.push(check("repro exit code", repro.status === 0, 0, repro.status));
    checks.push(check("transient failures that end in a loaded voice", m.recovered_rate === 1, 1, m.recovered_rate));
    checks.push(check("retries that stay on the chosen backend", m.backend_kept_rate === 1, 1, m.backend_kept_rate));
    checks.push(check("reports still coded unknown", m.unknown_codes === 0, 0, m.unknown_codes));
    checks.push(check("persistent failures that give connection advice", m.connection_advice_rate === 1, 1, m.connection_advice_rate));
    checks.push(check("most downloads for one job", m.max_downloads === 2, 2, m.max_downloads));
    checks.push(check("extra downloads for a code bug or offline", m.guard_extra_downloads === 0, 0, m.guard_extra_downloads));

    ctx.log("Engine unit tests");
    const unit = spawnSync(process.execPath, ["--test", "tests/engine.test.mjs", "tests/telemetry-engine.test.mjs"],
      { cwd: ctx.root, encoding: "utf8", env: ctx.env, timeout: 5 * 60000 });
    const count = k => Number((unit.stdout.match(new RegExp("ℹ " + k + " (\\d+)")) || [])[1]);
    checks.push(check("engine unit tests failed", unit.status === 0 && count("fail") === 0, 0, Number.isFinite(count("fail")) ? count("fail") : "no result"));
    checks.push(check("engine unit tests passed", count("pass") >= 44, ">= 44", count("pass")));
    return { checks, evidence: { repro: REPRO, metrics: m, unit_pass: count("pass"), unit_fail: count("fail") } };
  },
};
