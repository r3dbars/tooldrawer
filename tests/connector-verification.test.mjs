import { encodeWav } from "../src/tools/encode-wav.js";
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

import { AUDIT_MCP_URL, METHOD, NOT_TRIED, clients, surfaces, interview, latest, outcome, target } from "../scripts/connector-acceptance.mjs";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { startingTools } from "../src/tools/registry.js";

const answers = (...items) => async () => {
  assert.ok(items.length, "Unexpected question");
  return items.shift();
};

test("each manual target needs its own observed inline results and excludes raw input", async () => {
  assert.throws(() => target("grokbuild", "mac"));
  assert.throws(() => target("claude", "desktop"));
  const pcm = Int16Array.from({length: 24000}, (_, i) => 5000 * Math.sin(i / 12));
  const bytes = Buffer.from(await encodeWav([pcm], 24000).arrayBuffer());
  for (const client of Object.keys(clients)) for (const surface of surfaces) {
    const record = await interview(client, surface, answers("yes", "yes", "1.2.3", "yes", "inline",
      "inline", "yes", "host", "yes", "private example", "inline",
      "And so, my fellow Americans: ask not what your country can do for you — ask what you can do for your country.",
      "yes", "yes"), async () => bytes);
    assert.equal(outcome(record), "passed");
    assert.equal(record.wav.seconds, 1);
    assert.equal(outcome({ ...record, route: "browser" }), "fallback");
    assert.equal(outcome({ ...record, route: "unavailable" }), "blocked");
    assert.equal(outcome({ ...record, version: "unknown" }), "partial");
    assert.equal(outcome({ ...record, wav: undefined }), "partial");
    assert.doesNotMatch(JSON.stringify(record), /private example|americans/i);
    assert.equal(outcome({ ...record, voice: "browser" }), "fallback");
    assert.equal(outcome({ ...record, playback: "unknown" }), "partial");
    assert.equal(outcome({ ...record, private: "no" }), "failed");
    assert.equal(outcome({ ...record, repeat: undefined }), "partial");
  }
});

test("a tester is sent to the audit address and told which tools a result leaves out", async () => {
  const asked = [];
  await interview("claude", "web", async question => { asked.push(question); return "blocked"; });
  assert.ok(asked[0].includes(AUDIT_MCP_URL));
  assert.equal(new URL(AUDIT_MCP_URL).searchParams.get("td_probe"), "audit");
  assert.equal(NOT_TRIED.length, startingTools.length - 2);
  assert.ok(!NOT_TRIED.includes("Text to Speech") && !NOT_TRIED.includes("Speech to Text"));
});

test("blocked setup and an incorrect transcript cannot pass", async () => {
  assert.equal(outcome(await interview("grokbot", "iphone", answers("blocked"))), "blocked");
  for (const answer of ["no", "unknown"])
    assert.equal(outcome(await interview("chatgpt", "web", answers("yes", answer))), "blocked");
  const r = await interview("claude", "mac", answers("yes", "yes", "1.2", "yes", "inline", "inline",
    "yes", "host", "yes", "file", "inline", "my fellow americans your country", "yes", "yes"),
    async () => Buffer.alloc(1024));
  assert.equal(r.export, "no");
  assert.equal(outcome(r), "failed");
  assert.equal(r.sample, "no");
});

test("status isolates releases, clients and devices and never borrows a simulation or an older pass", () => {
  const r = { method: METHOD, endpoint: AUDIT_MCP_URL, sha: "a", client: "grokbot",
    surface: "windows", checkedAt: "2026-01-01T00:00:00Z" };
  const recent = { ...r, checkedAt: "2026-01-02T00:00:00Z", setup: "blocked" };
  for (const change of [{ method: "simulation" }, { sha: "b" }, { surface: "mac" }, { client: "claude" }, { endpoint: HOSTED_MCP_URL }]) {
    assert.equal(latest([{ ...recent, ...change }], "a", "grokbot", "windows"), undefined);
  }
  assert.equal(latest([null, { ...r, checkedAt:"2099-01-01T00:00:00Z" }, recent, r], "a", "grokbot", "windows"), recent);
});
