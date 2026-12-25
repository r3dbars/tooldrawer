import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const INTAKE_SCRIPT = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/intake.mjs", import.meta.url));
export const TRIAL_SCRIPT = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/trial.mjs", import.meta.url));
export const REVIEW_SCRIPT = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/review.mjs", import.meta.url));

export function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "td-intake-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  let seq = 0;
  const put = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const runIntake = (meta, extraArgs = [], urlOverride = null) => {
    const file = put(`meta-${++seq}.json`, meta);
    const result = spawnSync(
      process.execPath,
      [INTAKE_SCRIPT, urlOverride ?? meta.id, "--fixture", file, ...extraArgs],
      { encoding: "utf8" },
    );
    assert.ok([0, 2].includes(result.status), `Unexpected intake exit ${result.status}: ${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    const allFindings = Object.values(parsed.findings).flat();
    for (const msg of parsed.blocked) {
      assert.ok(allFindings.some(f => f.severity === "blocked" && f.message === msg), "Unclassified block: " + msg);
    }
    for (const msg of parsed.review) {
      assert.ok(allFindings.some(f => f.severity === "review" && f.message === msg), "Unclassified review: " + msg);
    }
    return [result.status, parsed];
  };
  const codes = (report, cat) => report.findings[cat].map(f => f.code);
  return { dir, put, runIntake, codes };
}

export const STD_SIBLINGS = [
  { rfilename: "README.md", size: 640 },
  { rfilename: "LICENSE", size: 1080 },
  { rfilename: "model.onnx", size: 4_200_000, lfs: { size: 4_200_000, sha256: "a".repeat(64) } },
  { rfilename: "config.json", size: 220 },
];
