import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/version.js";
import { VERSION as PACKAGE_VERSION } from "../packages/tooldrawer/src/version.mjs";
import { diagnostics } from "../src/tools/capabilities.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const version = json("package.json").version;

// tests/server-manifest.test.mjs checks that the manifests agree with package.json.
test("the Worker, panel diagnostics and local package report the package.json version", async () => {
  assert.equal(VERSION, version);
  assert.equal(PACKAGE_VERSION, version);

  globalThis.self ??= globalThis;
  globalThis.top ??= globalThis;
  assert.equal(diagnostics(false, false).split("\n")[0], "ToolDrawer " + version);

  const { default: worker } = await import("../src/worker/index.js");
  const res = await worker.fetch(new Request("https://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "example-client", version: "1.0.0" } } }),
  }), {}, { waitUntil() {} });
  assert.equal((await res.json()).result.serverInfo.version, version);
});

// A line that names a fixed minimum release, which must not follow the bump,
// ends with "// minimum release".
test("source code never hard-codes the release version", () => {
  const literal = JSON.stringify(version);
  const walk = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return walk(file);
    return /\.m?js$/.test(entry.name) && !entry.name.includes(".generated.") ? [file] : [];
  });
  const found = [...walk("src/"), ...walk("packages/tooldrawer/src")]
    .filter((file) => readFileSync(join(root, file), "utf8").split("\n")
      .some((line) => line.includes(literal) && !line.trimEnd().endsWith("// minimum release")));
  assert.deepEqual(found, [], "import the version from src/version.js or packages/tooldrawer/src/version.mjs instead");
});
