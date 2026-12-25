import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fingerprint } from "./evidence.mjs";

export function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trial-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const run = (action, ...args) => spawnSync(process.execPath,
    [fileURLToPath(new URL("./trial.mjs", import.meta.url)), action, dir, ...args], { encoding: "utf8" });
  const pair = (i, value = "result-" + i) => {
    const input = put(i + "-input", "source-" + i);
    const expected = put(i + "-ref", value);
    const { bytes, sha256 } = fingerprint(expected);
    const local = put(i + "-receipt", { id: "example", bytes, sha256,
      cli: put(i + "-cli", value), stdio: put(i + "-stdio", value), batch: put(i + "-batch", value) });
    return { input, expected, local, web: put(i + "-web", value) };
  };
  return { dir, put, pair, run };
}
