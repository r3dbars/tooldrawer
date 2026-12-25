// Measure UTF-8 on the wire (including stdout's newline) and on disk
// (including the installer's checksum). Keep the original eleven commands
// in these fixtures as the real catalog grows.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { aboutTool } from "../src/cli-list.mjs";
import { runCli } from "../src/cli.mjs";
import { renderSkill } from "../src/install-skill.mjs";
import { searchLocalTools } from "../src/mcp-discovery.mjs";

const original = "speak transcribe cutout clean-audio upscale edit-video add-captions reframe-video find-moments identify-speakers remove-music".split(" ");
const bytes = body => Buffer.byteLength(JSON.stringify(body) + "\n");

// Match a scaffolded tool, including a real handoff and the empty-call URL.
function extraTool(n) {
  const id = `restore-tv-${n}`;
  const summary = "Restore the picture in a local video and save an MP4.";
  return {
    ...aboutTool({
      id, cliName: id, mcpName: id.replaceAll("-", "_"), title: `Restore Video ${n}`,
      mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/" + id },
      model: "example/video-restore", approxSize: "~50 MB", summary,
      inputSummary: "Local .mp4 file", outputSummary: ".mp4 file, bytes and SHA-256",
      exampleCli: `tooldrawer ${id} sample.mp4 -o result.mp4 --json`,
    }),
    composition: {
      accepts: [".mp4"], produces: [".mp4"], purpose: summary,
      next: [{ tool: "transcribe", goal: "Make timed subtitles for the restored video." }],
    },
  };
}

for (const count of [11, 13, 14, 25]) test(`local discovery with ${count} tools`, async t => {
  let stdout = "";
  assert.equal(await runCli(["list", "--json"], { stdout: { write: text => { stdout += text; } } }), 0);
  const list = JSON.parse(stdout);
  const tools = list.tools.filter(tool => original.includes(tool.cliName));
  assert.equal(tools.length, original.length);
  for (let n = tools.length + 1; n <= count; n++) tools.push(extraTool(n));
  const full = { ...list, count, tools };
  if (LOCAL_TOOLS.length === original.length && count === original.length) assert.equal(bytes(full), Buffer.byteLength(stdout));

  const guide = renderSkill(tools);
  const body = guide.split("<!-- tooldrawer-install ")[0];
  assert.equal(guide, body + "<!-- tooldrawer-install " + createHash("sha256").update(body).digest("hex") + " -->\n");
  assert.ok(Buffer.byteLength(guide) < 1000);
  assert.match(guide, /--offline.*--json/);
  assert.match(guide, /tooldrawer schema <command>/);
  assert.match(guide, /reframe-video .* -o tall.mp4.*\n +tooldrawer add-captions tall.mp4/);
  const examples = [...guide.matchAll(/^    tooldrawer (\S+) /gm)].map(match => match[1]);
  const others = guide.match(/^Other commands\n(.+)$/m)?.[1].split(" ") ?? [];
  assert.deepEqual([...examples, ...others].sort(), tools.map(tool => tool.cliName).sort());

  // A full 25-entry response with all compatibility fields exceeds 15 KB.
  // Check the existing filtered path too. Never truncate an unfiltered list.
  const query = count === 11 ? "cutout" : "restore";
  const { matches } = searchLocalTools(query, tools);
  const filtered = { ...full, query, total: count, count: matches.length, tools: matches };
  t.diagnostic(`bytes: skill ${Buffer.byteLength(guide)}, list ${bytes(full)}, query ${bytes(filtered)}`);
  if (count <= 14) {
    assert.ok(bytes(full) < 15_000);
    // The scaffold rows are smaller than real tools with several handoffs.
    // Repeat the largest distinct live row sizes, including the comma for each.
    const sizes = tools.slice(0, original.length).map(bytes).sort((a, b) => b - a);
    const projected = bytes({ ...full, tools: tools.slice(0, original.length) })
      + sizes.slice(0, count - original.length).reduce((sum, size) => sum + size, 0);
    t.diagnostic(`list with largest real rows: ${projected} bytes`);
    assert.ok(projected < 15_000);
  }
  assert.equal(matches.length, Math.min(8, Math.max(1, count - 11)));
  assert.ok(bytes(filtered) < 15_000);
  for (const tool of tools) {
    assert.ok(tool.inputSummary && tool.outputSummary && tool.composition.next.length);
    assert.equal(tool.help, `tooldrawer ${tool.cliName} --help`);
    assert.equal(searchLocalTools(tool.mcpName, tools).matches[0].id, tool.id);
  }
});

test("compact guide keeps long command names and the video handoff", () => {
  const names = Array.from({ length: 14 }, (_, i) => "restore-video-v" + (12 + i));
  const guide = renderSkill([...LOCAL_TOOLS.filter(t => original.includes(t.cliName)), ...names.map(cliName => ({ cliName }))]);
  assert.ok(Buffer.byteLength(guide) < 1000);
  for (const name of [...original, ...names]) assert.ok(guide.split(/\s+/).includes(name), name);
  assert.match(guide, /reframe-video .* -o tall.mp4.*\n +tooldrawer add-captions tall.mp4/);
});
