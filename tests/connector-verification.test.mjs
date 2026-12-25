import { readFileSync } from "node:fs";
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

import { AUDIT_MCP_URL, METHOD, live, tasks, toolOutcome, inspectExport, clients, surfaces, interview, latest, outcome, target } from "../scripts/connector-acceptance.mjs";
import { HOSTED_MCP_URL } from "../src/connectors.js";
import { startingTools } from "../src/tools/registry.js";

const answers = (...items) => async () => {
  assert.ok(items.length, "Unexpected question");
  return items.shift();
};

const sample = "And so, my fellow Americans: ask not what your country can do for you — ask what you can do for your country.";
const examples = {
  WAV: readFileSync("public/examples/jfk.wav"),
  PNG: readFileSync("public/examples/butterfly.png"),
  video: readFileSync("public/examples/story.mp4"),
  TXT: Buffer.from(sample),
  JSON: Buffer.from(JSON.stringify({ speakerCount: 2, turns: [
    { speakerId: "A", start: 0, end: 1 }, { speakerId: "B", start: 1, end: 2 },
  ] })),
};

// These in-memory answers never go through the signed-in receipt writer.
async function fixture(client = "claude", surface = "web", copied = sample) {
  const replies = ["yes", "yes", "1.2.3", "yes", "inline"];
  for (const { id } of live) {
    replies.push("inline", "yes");
    if (id === "transcribe") replies.push(copied, "yes");
    replies.push("host", "yes", id === "remove-music" ? "" : "private example " + tasks[id][0], "yes");
    if (id === "transcribe") replies.push("yes");
  }
  const r = await interview(client, surface, answers(...replies), async path => examples[path.split(" ").at(-1)]);
  assert.equal(outcome(r), copied === sample ? "partial" : "failed");
  // No stereo sample in the checkout. Exercise receipt validation without making audio.
  r.tools["remove-music"].file = { id: "remove-music", format: "WAV", seconds: 1, bytes: 176444, sha256: "a".repeat(64) };
  r.tools["remove-music"].fileCheck = "valid";
  // Stand in for distinct outputs where the fixture reuses the same example bytes.
  for (const [index, row] of Object.values(r.tools).entries()) {
    assert.equal(row.fileCheck, "valid");
    row.file.sha256 = index.toString(16).padStart(64, "0");
  }
  return r;
}

test("each target requires the whole live catalog and discards paths and copied text", async () => {
  assert.throws(() => target("grokbuild", "mac"));
  assert.throws(() => target("claude", "desktop"));
  assert.deepEqual(Object.keys(tasks).sort(), startingTools.map(t => t.id).sort());
  assert.deepEqual(live.map(t => t.id).sort(), Object.keys(tasks).sort());
  for (const client of Object.keys(clients)) for (const surface of surfaces) {
    const r = await fixture(client, surface);
    assert.equal(outcome(r), "passed");
    assert.equal(r.tools.voice.file.seconds, 11);
    assert.doesNotMatch(JSON.stringify(r), /private example|americans/i);
    assert.equal(outcome({ ...r, version: "unknown" }), "partial");
    assert.equal(outcome({ ...r, private: "no" }), "failed");
    assert.equal(outcome({ ...r, repeat: undefined }), "partial");
    assert.equal(outcome({ ...r, phrase: undefined }), "partial");
  }
});

test("missing, incorrect, blocked and browser evidence cannot pass for any tool", async () => {
  const r = await fixture();
  for (const { id } of live) {
    const row = r.tools[id];
    const other = live.find(t => t.id !== id);
    const duplicate = r.tools[other.id].file.sha256;
    delete r.tools[id];
    assert.equal(toolOutcome(r, id), "pending");
    assert.equal(outcome(r), "partial");
    for (const [change, state] of [
      [{ panel: "browser" }, "fallback"], [{ route: "browser" }, "fallback"],
      [{ route: "unavailable" }, "blocked"], [{ panel: "blocked" }, "blocked"],
      [{ route: "failed" }, "failed"], [{ result: "no" }, "failed"],
      [{ reopened: "no" }, "failed"], [{ recovery: "no" }, "failed"],
      [{ recovery: undefined }, "partial"], [{ result: "unknown" }, "partial"],
      [{ reopened: undefined }, "partial"], [{ file: undefined }, "partial"],
      [{ file: { ...row.file, id: "other" } }, "partial"],
      [{ file: { ...row.file, format: "other" } }, "partial"],
      [{ file: { ...row.file, sha256: "bad" } }, "partial"],
      [{ file: { ...row.file, sha256: duplicate } }, "partial"],
      [{ fileCheck: "invalid" }, "failed"],
      [{ file: { ...row.file, bytes: 0 } }, "partial"],
    ]) {
      r.tools[id] = { ...row, ...change };
      assert.equal(toolOutcome(r, id), state, id);
      assert.equal(outcome(r), state, id);
    }
    r.tools[id] = row;
    assert.equal(inspectExport(id, Buffer.alloc(1024)), undefined);
  }
  assert.equal(inspectExport("remove-music", examples.WAV), undefined);
  assert.equal(inspectExport("transcribe", Buffer.from("my fellow americans your country")), undefined);
  assert.equal(inspectExport("identify-speakers", Buffer.from('{"turns":[]}')), undefined);
  assert.equal(outcome(await fixture("claude", "mac", "my fellow americans your country")), "failed");
});

test("the audit address and isolation are required before any prompts", async () => {
  const asked = [];
  const r = await interview("claude", "web", async question => { asked.push(question); return "blocked"; });
  assert.equal(outcome(r), "blocked");
  assert.ok(asked[0].includes(AUDIT_MCP_URL));
  assert.equal(new URL(AUDIT_MCP_URL).searchParams.get("td_probe"), "audit");
  for (const answer of ["no", "unknown"])
    assert.equal(outcome(await interview("chatgpt", "web", answers("yes", answer))), "blocked");
});

test("an unreadable export keeps the other observations without recording the path", async () => {
  const r = await interview("claude", "mac", answers("yes", "yes", "1.2", "yes", "inline",
    "inline", "yes", "host", "yes", "private example", "yes", ...live.slice(1).map(() => "unknown")),
    async () => undefined);
  assert.equal(r.tools.voice.fileCheck, "unreadable");
  assert.equal(Object.keys(r.tools).length, live.length);
  assert.equal(outcome(r), "partial");
  assert.doesNotMatch(JSON.stringify(r), /private example/);
});

test("status isolates releases, clients and devices and never borrows a simulation or an older pass", async () => {
  const r = { ...await fixture("grokbot", "windows"), method: METHOD, endpoint: AUDIT_MCP_URL, sha: "a", client: "grokbot",
    surface: "windows", checkedAt: "2026-01-01T00:00:00Z" };
  assert.equal(outcome(r), "passed");
  const recent = { ...r, checkedAt: "2026-01-02T00:00:00Z", setup: "blocked" };
  for (const change of [{ method: "manual-v4" }, { method: "simulation" }, { checkedAt: "bad" }, { sha: "b" }, { surface: "mac" }, { client: "claude" }, { endpoint: HOSTED_MCP_URL }]) {
    assert.equal(latest([{ ...r, ...change }], "a", "grokbot", "windows"), undefined);
  }
  assert.equal(latest([null, { ...r, checkedAt:"2099-01-01T00:00:00Z" }, recent, r], "a", "grokbot", "windows"), recent);
});
