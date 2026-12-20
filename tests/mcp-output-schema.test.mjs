// Every tool declares an outputSchema, and every result it returns validates
// against it, on both hosted endpoints. Hosts such as the MCP SDK client reject a
// result that does not match, so a drift here breaks real clients. The test runs
// each result through the two validators the SDK ships (Ajv and cfworker) and
// also checks that every returned field is documented in the schema.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/client/validators/cf-worker";

const generatedUrl = new URL("../src/worker/html.generated.js", import.meta.url);
const built = existsSync(generatedUrl);
const ORIGIN = "https://tooldrawer.app";
const validators = [["ajv", new AjvJsonSchemaValidator()], ["cfworker", new CfWorkerJsonSchemaValidator()]];

let nextId = 1;
async function rpc(path, method, params) {
  const { default: worker } = await import("../src/worker/index.js");
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  return JSON.parse(await res.text());
}

// Arguments for each call: {} where allowed, plus every argument path that
// changes the shape of the result.
function cases(tool, liveIds) {
  const props = tool.inputSchema.properties ?? {};
  const required = tool.inputSchema.required ?? [];
  const out = [];
  if (!required.length) out.push({});
  if (tool.name === "read_aloud") out.push({ text: "Hello from the test." }, { text: "Hello.", voice: "bm_george" });
  else if (tool.name === "find_tool") out.push({ query: "remove a photo background" }, { query: "convert a PDF to Word" }, { query: "zzqx nothing matches" }, { query: "get the transcript of a youtube video" });
  else if (tool.name === "open_tool") {
    const ids = props.tool_id.enum ?? ["home", ...liveIds, "not-a-tool"];
    for (const id of ids) out.push({ tool_id: id });
    out.push({ tool_id: "home" });
    if (!props.tool_id.enum) out.push({ tool_id: "voice", text: "Read this.", voice: "af_bella" });
    out.push({ tool_id: "redact", text: "Call Ada at 555-0100." });
  } else if (props.text) out.push({ text: "Example text from chat." });
  return out;
}

for (const path of ["/mcp", "/mcp/claude"]) {
  test(`${path}: every tools/call result validates against its outputSchema`, { skip: !built && "run npm run build:ui first" }, async () => {
    const { TOOLS_CATALOG } = await import("../src/worker/catalog.js");
    // The hosted endpoint omits some live website tools (src/edition.js hostedMcpOmits).
    const { hostedMcpOmits } = await import("../src/edition.js");
    const liveIds = TOOLS_CATALOG.filter((t) => t.status === "live" && !hostedMcpOmits.includes(t.id)).map((t) => t.id);
    const { result } = await rpc(path, "tools/list");
    let checked = 0;
    for (const tool of result.tools) {
      const schema = tool.outputSchema;
      assert.equal(schema?.type, "object", `${tool.name} declares an object outputSchema`);
      const compiled = validators.map(([name, v]) => [name, v.getValidator(schema)]);
      for (const args of cases(tool, liveIds)) {
        const reply = await rpc(path, "tools/call", { name: tool.name, arguments: args });
        const label = `${path} ${tool.name} ${JSON.stringify(args)}`;
        if (reply.error) {
          // Only open_tool may refuse here: the focused edition rejects tools it does not serve.
          assert.ok(tool.name === "open_tool" && path === "/mcp/claude", `${label} failed: ${reply.error.message}`);
          continue;
        }
        const sc = reply.result.structuredContent;
        assert.ok(sc && typeof sc === "object" && !reply.result.isError, `${label} returns structuredContent`);
        for (const [name, check] of compiled) {
          const verdict = check(sc);
          assert.ok(verdict.valid, `${label} fails ${name}: ${verdict.errorMessage}`);
        }
        const undocumented = Object.keys(sc).filter((key) => !Object.hasOwn(schema.properties, key));
        assert.deepEqual(undocumented, [], `${label} returns fields its outputSchema does not document`);
        checked++;
      }
    }
    assert.ok(checked >= result.tools.length, `checked ${checked} results`);
  });
}
