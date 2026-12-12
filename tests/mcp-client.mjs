// Run against a local Worker or an explicitly selected shared preview.
// The SDK handles negotiation and transport. This test never executes returned HTML.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const endpoint = new URL("/mcp", process.argv[2] || "http://127.0.0.1:8787");
const client = new Client({ name: "tooldrawer-qa", version: "1.0.0" });
const tabs = {
  read_aloud: "voice", transcribe_audio: "transcribe", redact: "redact", clean_audio: "clean-audio",
  cutout: "cutout", extract: "extract", spreadsheet: "spreadsheet", caption: "caption",
  audiobook: "audiobook", clip: "clip",
  trace: "trace",
  erase: "erase",
  compare: "compare",
  client_check: "client-check",
  fit_thread: "fit-thread",
  dumpling: "dumpling",
  upscale: "upscale",
  cluster: "cluster",
};
// These exercise ToolDrawer discovery, separate from a chat model choosing a tool.
const prompts = {
  upscale: "Enlarge this tiny photo",
  cluster: "Sort my ideas by topic",
  trace: "Make a coloring sheet from my toy photo",
  erase: "Erase a leash from my photo",
  compare: "Compare two versions of an estimate",
  "client-check": "Check a proposal for the wrong client",
  "fit-thread": "Find relevant messages in a long thread",
  dumpling: "Make a dumpling reaction GIF from my selfie",
  voice: "Read my draft aloud",
  transcribe: "Turn this voice memo into a transcript",
  redact: "Hide contact details in a screenshot",
  "clean-audio": "Remove background chatter from my voice memo",
  cutout: "Turn this photo into a transparent PNG",
  extract: "Read the text in this image",
  spreadsheet: "Extract the totals from these receipts",
  caption: "Subtitle my clip",
  audiobook: "Read this ebook aloud",
  clip: "Find a quote in my voice memo",
};
const inputs = {
  cluster: { text: "Book flights.\nBook a hotel." },
  read_aloud: { text: "The red kite flew home.", voice: "af_bella" },
  transcribe_audio: { hint: "Synthetic transcript" },
  redact: { text: "demo@example.invalid" },
  audiobook: { text: "Chapter one. The red kite flew home." },
};
try {
  await client.connect(new StreamableHTTPClientTransport(endpoint));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), [...Object.keys(tabs), "find_tool", "open_tool"].sort());
  const { resources } = await client.listResources();
  assert.equal(resources.length, 1);
  const [{ uri }] = resources;
  const { contents: [app] } = await client.readResource({ uri });
  assert.equal(app.mimeType, "text/html;profile=mcp-app");
  assert.equal(uri, "ui://tooldrawer/app-" + createHash("sha256").update(app.text).digest("hex").slice(0, 8) + ".html");

  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, name);
    assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
    if (name === "find_tool") assert.ok(!result._meta?.ui);
    else {
      assert.equal(result._meta.ui.resourceUri, uri);
      assert.equal(result._meta["openai/outputTemplate"], uri);
    }
    return result.structuredContent;
  }
  const catalog = await call("find_tool", {});
  const requested = await call("find_tool", { query: "Which ToolDrawer tools are ready?" });
  assert.deepEqual(requested.readyNow.map(t => t.id).sort(), Object.values(tabs).sort());
  const directory = await (await fetch(new URL("/tools.json", endpoint))).json();
  assert.equal(directory.mcpUrl, "https://tooldrawer.app/mcp");
  assert.deepEqual(directory.tools.map(t => t.id).sort(), Object.values(tabs).sort());
  assert.deepEqual(catalog.readyNow.map(t => t.id).sort(), Object.values(tabs).sort());
  for (const [name, tab] of Object.entries(tabs)) {
    const args = inputs[name] || {};
    const { readyNow: [entry] } = await call("find_tool", { query: prompts[tab] });
    assert.equal(entry?.id, tab, prompts[tab]);
    assert.deepEqual(entry, catalog.readyNow.find(t => t.id === tab));
    assert.equal(entry.mcpToolName, name);
    assert.deepEqual(entry.openArgs, { tool_id: tab });
    const published = directory.tools.find(t => t.id === tab);
    assert.equal(published.mcpToolName, name);
    assert.equal(published.webUrl, entry.webUrl);
    assert.deepEqual(published.openArgs, entry.openArgs);
    assert.deepEqual(published.inputSchema, tools.find(t => t.name === name).inputSchema);
    assert.ok(published.examplePrompt && published.description);
    assert.equal(entry.webUrl, endpoint.origin + "/" + tab);
    for (const method of [entry.mcpToolName, "open_tool"]) {
      const output = await call(method, method === name ? args : { ...entry.openArgs, ...args });
      assert.equal(output.tab, tab);
      assert.match(output.note, /press Play|sample|Review text|Set up chapters|Continue/, method);
      const fallback = new URL(output.webUrl);
      assert.equal(fallback.origin + fallback.pathname, entry.webUrl);
      for (const [key, value] of Object.entries(args)) assert.equal(output[key], value);
    }
  }
  console.log("SDK verified discovery, all 18 direct and 18 routed calls, and", uri);
} finally {
  await client.close();
}
