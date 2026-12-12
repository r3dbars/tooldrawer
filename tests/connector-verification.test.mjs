import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// No account, token or network. Exercise the command with an in-memory response.
function challenge(status, body, contentType = "text/plain", token = "fixture") {
  const stub = "globalThis.fetch = async () => new Response(" + JSON.stringify(body) + ", " +
    JSON.stringify({ status, headers: { "content-type": contentType } }) + ")";
  return spawnSync(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(stub),
    "scripts/verify-connectors.mjs", "--challenge",
  ], { encoding: "utf8", env: { ...process.env, OPENAI_APPS_CHALLENGE: token } });
}

test("submission check accepts only a matching plaintext domain challenge", () => {
  assert.equal(challenge(200, "fixture", "text/plain; charset=utf-8").status, 0);
  for (const failure of [
    challenge(404, "fixture"), challenge(200, "previous"), challenge(200, "fixture\n"),
    challenge(200, "fixture", "text/html"), challenge(200, "", "text/plain", ""),
  ]) {
    assert.equal(failure.status, 1);
    assert.doesNotMatch(failure.stderr + failure.stdout, /fixture|previous/);
  }
});
