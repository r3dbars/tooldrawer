// Byte-level guard for the MCP server path. Every reply body, status, header
// and analytics payload is hashed after normalizing random ids, clocks and
// build hashes. Regenerate after an intended change:
//   UPDATE_MCP_SNAPSHOT=1 node --test tests/mcp-snapshot.test.mjs
// The fixture keeps only hashes. To read a failure as a diff, dump the replies
// at a commit that passes, then point the failing run at that dump:
//   MCP_SNAPSHOT_DUMP=dist/mcp-before.txt node --test tests/mcp-snapshot.test.mjs
//   MCP_SNAPSHOT_BASE=dist/mcp-before.txt node --test tests/mcp-snapshot.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { formatDump, lineDiff, parseDump } from "./helpers.mjs";
import { withBuildFiles } from "./build-output.mjs";

const generatedUrl = new URL("../src/worker/html.generated.js", import.meta.url);
const snapshotUrl = new URL("./fixtures/mcp-responses.json", import.meta.url);
const ORIGIN = "https://tooldrawer.app";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
const SESSION = /<uuid>\.\d+\.([^.]+)\.([^.]+)\.([^."]+)\.[A-Za-z0-9_-]{43}/g;

async function transcript() {
  const generated = withBuildFiles(await import(generatedUrl.href));
  const { default: worker } = await import("../src/worker/index.js");
  const build = [
    [generated.UI_HTML, "<UI_HTML>"],
    [generated.DIRECTORY_HTML, "<DIRECTORY_HTML>"],
    [generated.UI_HASH, "<UI_HASH>"],
    [generated.DIRECTORY_HASH, "<DIRECTORY_HASH>"],
    [generated.APP_BUILD, "<APP_BUILD>"],
  ];
  const normalize = (text) => {
    for (const [value, label] of build) {
      if (value) text = text.replaceAll(JSON.stringify(value).slice(1, -1), label).replaceAll(value, label);
    }
    return text
      .replace(UUID, "<uuid>")
      .replace(SESSION, "<uuid>.<issued>.$1.$2.$3.<mac>")
      .replace(/"\$mcp_duration_ms":\d+/g, '"$mcp_duration_ms":0');
  };

  const entries = {};
  const posthog = [];
  const points = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    posthog.push(String(url) + " " + init.headers["Content-Type"] + " " + init.body);
    return new Response("{}");
  };
  const envs = {
    off: {},
    smoke: { MCP_METRICS: "on", MCP_POSTHOG: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) }, MCP_SESSION_KEY: "s".repeat(40), POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "phc_test" },
    on: { MCP_METRICS: "on", MCP_POSTHOG: "on", MCP_USAGE: { writeDataPoint: (p) => points.push(p) }, MCP_SESSION_KEY: "s".repeat(40), POSTHOG_REGION: "eu", POSTHOG_PROJECT_TOKEN: "phc_test", RELEASE_SHA: "abc123" },
    nokey: { MCP_POSTHOG: "on", POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "phc_test" },
  };

  async function send(name, { path = "/mcp", method = "POST", body, raw, headers = {}, env = "off" }) {
    const pending = [];
    const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {} };
    const init = { method, headers: { "content-type": "application/json", ...headers } };
    if (env === "smoke") init.headers["x-tooldrawer-probe"] = "smoke";
    if (raw !== undefined) init.body = raw;
    else if (body !== undefined) init.body = JSON.stringify(body);
    posthog.length = 0;
    points.length = 0;
    const res = await worker.fetch(new Request(ORIGIN + path, init), envs[env], ctx);
    const bytes = new Uint8Array(await res.arrayBuffer());
    await Promise.all(pending);
    const text = new TextDecoder().decode(bytes);
    if (text.includes('"contents":[')) {
      const parsed = JSON.parse(text);
      const html = path === "/mcp/claude" ? generated.DIRECTORY_HTML : generated.UI_HTML;
      for (const r of [parsed].flat()) {
        if (r.result?.contents) assert.equal(r.result.contents[0].text, html, name + " inlines the exact app HTML");
      }
    }
    const headerLines = [...res.headers].map(([k, v]) => k + ": " + v).sort();
    const record = normalize(
      [
        // Length after normalizing, so rebuilding the app HTML alone does not
        // change the record. The exact HTML is asserted above.
        res.status + " " + Buffer.byteLength(normalize(text)),
        ...headerLines,
        text,
        ...posthog,
        ...points.map((p) => JSON.stringify({ ...p, doubles: [0, ...p.doubles.slice(1)] })),
      ].join("\n")
    );
    entries[name] = record;
    return { res, text };
  }

  const rpc = (id, method, params) => (params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params });
  const toolList = JSON.parse((await send("seed tools/list", { body: rpc(1, "tools/list") })).text).result.tools;
  const liveIds = (await import("../src/worker/catalog.js")).TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id);

  for (const env of ["off", "smoke", "on"]) {
    for (const path of ["/mcp", "/mcp/claude"]) {
      const p = `${env} ${path} `;
      const opt = { path, env };
      let session;
      for (const pv of ["2025-06-18", "2025-03-26", "2025-11-25", "1999-01-01", undefined]) {
        const { res } = await send(p + "initialize " + pv, {
          ...opt,
          body: rpc("init-界", "initialize", pv ? { protocolVersion: pv, capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } }, clientInfo: { name: "claude-ai", version: "1.2.3" } } : {}),
        });
        session ??= res.headers.get("mcp-session-id");
      }
      const sopt = { ...opt, headers: session ? { "mcp-session-id": session } : {} };
      await send(p + "initialize codex", { ...opt, body: rpc(2, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "codex-mcp-client", version: "0.9" } }) });
      await send(p + "ping", { ...sopt, body: rpc(3, "ping") });
      await send(p + "notification", { ...sopt, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
      await send(p + "tools/list", { ...sopt, body: rpc(4, "tools/list") });
      await send(p + "tools/list string id", { ...sopt, body: rpc("x\"y", "tools/list", {}) });
      await send(p + "templates", { ...sopt, body: rpc(5, "resources/templates/list") });
      for (const ua of ["Claude-User", "openai-mcp/1.0", "ChatGPT claude", ""]) {
        const { text } = await send(p + "resources/list " + ua, { ...sopt, headers: { ...sopt.headers, "user-agent": ua }, body: rpc(6, "resources/list") });
        const uri = JSON.parse(text).result.resources[0].uri;
        await send(p + "resources/read " + ua, { ...sopt, headers: { ...sopt.headers, "user-agent": ua }, body: rpc(7, "resources/read", { uri }) });
      }
      await send(p + "resources/read legacy", { ...sopt, body: rpc(8, "resources/read", { uri: "ui://pocketgpu/app.html" }) });
      await send(p + "resources/read unknown", { ...sopt, body: rpc(9, "resources/read", { uri: "ui://other/x.html" }) });
      await send(p + "unknown method", { ...sopt, body: rpc(10, "sampling/createMessage") });
      await send(p + "parse error", { ...sopt, raw: "{nope" });
      await send(p + "empty batch", { ...sopt, body: [] });
      await send(p + "batch", {
        ...sopt,
        body: [
          { jsonrpc: "2.0", method: "notifications/initialized" },
          rpc("b1", "tools/list"),
          rpc("b2", "tools/call", { name: "open_tool", arguments: { tool_id: "home" } }),
          rpc("b3", "nope"),
          rpc("b4", "tools/call", { name: "find_tool", arguments: { query: "subtitles" } }),
        ],
      });
      await send(p + "session tampered", { ...opt, headers: { "mcp-session-id": session ? session.slice(0, -2) + "AA" : "x" }, body: rpc(11, "ping") });

      const call = (label, name, args, id = 20) => send(p + "call " + label, { ...sopt, body: rpc(id, "tools/call", args === undefined ? { name } : { name, arguments: args }) });
      for (const tool of toolList) {
        await call(tool.name + " {}", tool.name, {});
        await call(tool.name + " no args", tool.name, undefined);
        if (tool.inputSchema.properties.text) {
          await call(tool.name + " text", tool.name, { text: "Synthetic sample from Alex at Example Co.\nSecond line." });
          await call(tool.name + " blank text", tool.name, { text: "   " });
        }
      }
      // Absorbed calls are no longer listed but stay callable (src/tools/call-modes.js).
      // Same labels as when they were listed, so their recorded replies must not move.
      // Both endpoints get all seven, as before: /mcp/claude still rejects the five it never served.
      for (const name of ["clip_proof", "grab", "handwriting", "compare_estimates", "feedback", "find_screenshot", "bleep"]) {
        await call(name + " {}", name, {});
        await call(name + " no args", name, undefined);
      }
      for (const [name, mode] of [["clip", "context"], ["cutout", "object"], ["extract", "handwriting"], ["compare", "estimates"],
        ["cluster", "feedback"], ["find_source", "screenshots"], ["edit_audio", "mute"], ["clip", "excerpt"], ["compare", "versions"]]) {
        await call(name + " mode " + mode, name, { mode });
      }
      await call("cutout bad mode", "cutout", { mode: "Alex's photo" });
      await call("cluster feedback text", "cluster", { mode: "feedback", text: "Synthetic reply from Example Co." });
      await call("read_aloud voice", "read_aloud", { text: "Hi there", voice: "bella" });
      await call("read_aloud voice prefix", "read_aloud", { text: "Hi there", voice: "AM_Adam" });
      await call("read_aloud bad voice", "read_aloud", { text: "Hi", voice: "robot" });
      await call("read_aloud long", "read_aloud", { text: "word ".repeat(3000) });
      await call("read_aloud missing", "read_aloud", {});
      await call("transcribe youtube redirect", "transcribe_audio", { youtube_url: "https://youtu.be/abcDE123_-4" });
      await call("youtube bad url", "youtube_transcript", { youtube_url: "https://example.com/v" });
      await call("transcribe hint", "transcribe_audio", { hint: "meeting notes" });
      await call("youtube url", "youtube_transcript", { youtube_url: "https://www.youtube.com/watch?v=abcDE123_-4" });
      for (const q of ["", "  ", "remove background", "translate subtitles", "zzzz qqqq", "pdf", "transcript of a youtube video", "transcript"]) await call("find " + JSON.stringify(q), "find_tool", { query: q });
      for (const id of ["home", "HOME ", "Voice", "missing", "", ...liveIds]) await call("open " + id, "open_tool", { tool_id: id });
      await call("open home extra", "open_tool", { tool_id: "home", text: "x" });
      await call("open voice text", "open_tool", { tool_id: "voice", text: "Read me", voice: "George" });
      await call("open voice bad voice", "open_tool", { tool_id: "voice", voice: "robot" });
      await call("open transcribe hint", "open_tool", { tool_id: "transcribe", hint: "lecture" });
      await call("open redact text", "open_tool", { tool_id: "redact", text: "card 4111" });
      await call("open cutout text", "open_tool", { tool_id: "cutout", text: "nope" });
      await call("open bad key", "open_tool", { tool_id: "voice", extra: "1" });
      await call("args array", "open_tool", []);
      await call("args null", "open_tool", null);
      await call("number arg", "find_tool", { query: 3 });
      await call("unknown tool", "no_such_tool", {});
      await call("name missing", undefined, {});
      for (const id of [0, -1, 1.5, "", "ü", null, { a: 1 }, true]) await send(p + "id " + JSON.stringify(id), { ...sopt, body: rpc(id, "ping") });
    }
  }
  for (const path of ["/mcp", "/mcp/claude"]) {
    await send("nokey initialize " + path, { path, env: "nokey", body: rpc(1, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "Claude Code" } }) });
    await send("nokey call " + path, { path, env: "nokey", body: rpc(2, "tools/call", { name: "open_tool", arguments: { tool_id: "home" } }) });
    for (const method of ["GET", "DELETE", "OPTIONS", "PUT"]) await send(method + " " + path, { path, method });
  }
  globalThis.fetch = realFetch;
  return entries;
}

test("MCP replies and analytics payloads match the recorded snapshot", { skip: !existsSync(generatedUrl) && "run npm run build:ui first" }, async () => {
  const entries = await transcript();
  const hashes = Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, createHash("sha256").update(v).digest("hex").slice(0, 24)]));
  if (process.env.MCP_SNAPSHOT_DUMP) {
    writeFileSync(process.env.MCP_SNAPSHOT_DUMP, formatDump(entries));
  }
  if (process.env.UPDATE_MCP_SNAPSHOT === "1") {
    writeFileSync(snapshotUrl, JSON.stringify(hashes, null, 1) + "\n");
    return;
  }
  const expected = JSON.parse(readFileSync(snapshotUrl, "utf8"));
  assert.deepEqual(Object.keys(hashes), Object.keys(expected), "case list changed; rerun with UPDATE_MCP_SNAPSHOT=1 if intended");
  const changed = Object.keys(expected).filter((key) => hashes[key] !== expected[key]);
  if (changed.length) assert.fail(describeChanges(changed, entries));
});

// Every changed case at once, as a diff against MCP_SNAPSHOT_BASE when given,
// otherwise as the new reply text.
function describeChanges(changed, entries) {
  const base = process.env.MCP_SNAPSHOT_BASE ? parseDump(readFileSync(process.env.MCP_SNAPSHOT_BASE, "utf8")) : {};
  const shown = changed.slice(0, 20).map((key) => {
    const body = key in base ? lineDiff(base[key], entries[key]) : entries[key].slice(0, 4000);
    return "### " + key + (key in base ? " (diff against MCP_SNAPSHOT_BASE)" : " (new reply)") + "\n" + body;
  });
  return [
    `${changed.length} MCP replies changed; rerun with UPDATE_MCP_SNAPSHOT=1 if intended.`,
    process.env.MCP_SNAPSHOT_BASE ? "" : "For a diff, dump a passing commit with MCP_SNAPSHOT_DUMP=<file> and rerun with MCP_SNAPSHOT_BASE=<file>.",
    ...shown,
    changed.length > shown.length ? `…and ${changed.length - shown.length} more: ${changed.slice(shown.length).join(", ")}` : "",
  ].filter(Boolean).join("\n\n");
}

