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

for (const count of [11, 13, 14, 25, 100]) test(`local discovery with ${count} tools`, async t => {
  let stdout = "";
  assert.equal(await runCli(["list", "--json"], { stdout: { write: text => { stdout += text; } } }), 0);
  const list = JSON.parse(stdout);
  const tools = list.tools.filter(tool => original.includes(tool.cliName));
  assert.equal(tools.length, original.length);
  for (let n = tools.length + 1; n <= count; n++) tools.push(extraTool(n));
  const full = { ...list, count, tools };
  if (LOCAL_TOOLS.length === original.length && count === original.length) assert.equal(bytes(full), Buffer.byteLength(stdout));

  const guide = renderSkill(tools);
  assert.equal(renderSkill([...tools].reverse()), guide);
  if (count === 11 && LOCAL_TOOLS.length === 11) {
    assert.equal(createHash("sha256").update(guide).digest("hex"), "541d2d879378828ce0275602687e16d57f02a642b289dc72ff4e347ec802115c");
  }
  const body = guide.split("<!-- tooldrawer-install ")[0];
  assert.equal(guide, body + "<!-- tooldrawer-install " + createHash("sha256").update(body).digest("hex") + " -->\n");
  assert.ok(Buffer.byteLength(guide) < 1000);
  assert.match(guide, /--offline.*--json/);
  assert.match(guide, /tooldrawer schema <command>/);
  assert.match(guide, /reframe-video .* -o tall.mp4.*\n +tooldrawer add-captions tall.mp4/);
  if (count === 100) {
    assert.match(guide, /`tooldrawer list --json --index`/);
    const [, task, limit] = guide.match(/`--query "([^"]+)" --limit (\d+)`/);
    const found = searchLocalTools(task, tools, { limit: Number(limit) });
    assert.equal(found.matches[0].cliName, "transcribe");
    assert.equal((await json("schema", found.matches[0].cliName)).id, "transcribe");
    assert.doesNotMatch(guide, /restore-tv-/);
  } else {
    assert.doesNotMatch(guide, /--index/);
    const examples = [...guide.matchAll(/^    tooldrawer (\S+) /gm)].map(match => match[1]);
    const groups = [...guide.matchAll(/^- (?:Audio|Images|Video|Text|Other) — (.+)$/gm)].flatMap(match => match[1].split(" "));
    const others = guide.match(/^Other commands\n(.+)$/m)?.[1].split(" ") ?? [];
    assert.deepEqual([...examples, ...groups, ...others].sort(), tools.map(tool => tool.cliName).sort());
    if (count === 14) {
      assert.match(guide, /^- Audio — clean-audio identify-speakers remove-music transcribe$/m);
      assert.match(guide, /^- Video — edit-video find-moments restore-tv-12 restore-tv-13 restore-tv-14$/m);
    }
  }

  // A full 25-entry response with all compatibility fields exceeds 15 KB.
  // Check the existing filtered path too. Never truncate an unfiltered list.
  // At 100, "restore" alone occurs in 89 rows. Use the full phrase for that family.
  const query = count === 11 ? "cutout" : count === 100 ? "restore tv" : "restore";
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
  assert.match(guide, /^Other commands$/m);
  assert.doesNotMatch(guide, /--index/);
  for (const name of [...original, ...names]) assert.ok(guide.split(/\s+/).includes(name), name);
  assert.match(guide, /reframe-video .* -o tall.mp4.*\n +tooldrawer add-captions tall.mp4/);
});

test("switch to the index at 1000 installed bytes, including multibyte names", () => {
  const tools = LOCAL_TOOLS.filter(t => original.includes(t.cliName));
  for (let n = 12; n < 25; n++) tools.push({ cliName: "restore-video-v" + n });
  const guide = suffix => renderSkill([...tools, { cliName: "restore-video-v25" + suffix }]);
  const remaining = 999 - Buffer.byteLength(guide(""));
  const fits = guide("a".repeat(remaining));
  assert.equal(Buffer.byteLength(fits), 999);
  assert.doesNotMatch(fits, /--index/);
  for (const suffix of ["a".repeat(remaining + 1), "é".repeat(remaining)]) {
    const overflow = guide(suffix);
    assert.ok(Buffer.byteLength(overflow) < 1000);
    assert.match(overflow, /`tooldrawer list --json --index`/);
    assert.doesNotMatch(overflow, /restore-video-v/);
  }
});

async function json(...args) {
  let stdout = "";
  const code = await runCli(args, { stdout: { write: text => { stdout += text; } } });
  assert.equal(code, 0, stdout);
  const body = JSON.parse(stdout);
  assert.equal(stdout, JSON.stringify(body) + "\n");
  return body;
}

test("recording summaries include video inputs and the FFmpeg requirement", async () => {
  const { tools } = await json("list", "--json");
  for (const name of ["transcribe", "clean-audio"]) {
    const tool = tools.find(t => t.cliName === name);
    assert.match(tool.inputSummary, /WAV.*audio.*video.*FFmpeg/i);
    assert.equal((await json("schema", name)).inputSummary, tool.inputSummary);
  }
});

test("remove-music lists M4V input and output without replacing the schemas", async () => {
  const { tools } = await json("list", "--json");
  const tool = tools.find(t => t.cliName === "remove-music");
  const schema = await json("schema", tool.cliName);
  for (const field of ["input", "output"]) {
    assert.match(tool[field], /\bM4V\b/);
    assert.equal(tool[field + "Summary"], tool[field]);
    assert.equal(schema[field + "Summary"], tool[field]);
    assert.ok(schema[field].properties);
  }
});

test("the opt-in index points every command, including batch, at its full schema", async () => {
  const index = await json("list", "--json", "--index");
  const full = await json("list", "--json");
  assert.equal(index.count, LOCAL_TOOLS.length);
  assert.equal(index.schema, "tooldrawer schema <cliName>");
  assert.deepEqual(index.tools, LOCAL_TOOLS.map(({ cliName, summary }) => ({ cliName, summary })));
  assert.deepEqual(index.batch, { cliName: "batch", summary: full.batch.summary });
  for (const { cliName, summary } of [...index.tools, index.batch]) {
    assert.match(summary, /\S/);
    const detail = await json("schema", cliName);
    assert.equal(detail.cliName, cliName);
    assert.ok(detail.input.properties && detail.output.properties);
    assert.equal(detail.help, `tooldrawer ${cliName} --help`);
  }
  assert.deepEqual(await json("list", "--json"), full);
});

test("the index preserves search order, limits and empty results", async () => {
  for (const [query, limit] of [["pauses speech noise", "2"], ["pauses speech noise", "1"], ["clean_audio", "1"], ["zzqqzz", "1"]]) {
    const args = ["--json", "list", "--query", query, "--limit", limit];
    const full = await json(...args);
    const index = await json(...args, "--index");
    assert.equal(index.query, query);
    assert.equal(index.total, LOCAL_TOOLS.length);
    assert.equal(index.count, full.count);
    assert.deepEqual(index.tools.map(t => t.cliName), full.tools.map(t => t.cliName));
  }
});

test("the index needs --json and leaves the human list alone", async () => {
  let error = "";
  const code = await runCli(["list", "--index"], {
    stdout: { write: () => assert.fail("unexpected output") },
    stderr: { write: text => { error += text; } },
  });
  assert.equal(code, 2);
  assert.match(error, /--json/);
});

test("index size with longer command names and the longest live job hint", async t => {
  const index = await json("list", "--json", "--index");
  const tools = index.tools.filter(tool => original.includes(tool.cliName));
  const summary = tools.map(tool => tool.summary).sort((a, b) => Buffer.byteLength(b) - Buffer.byteLength(a))[0];
  for (const count of [25, 100]) {
    while (tools.length < count) tools.push({ cliName: "restore-video-v" + (tools.length + 1), summary });
    const size = bytes({ ...index, count, tools });
    t.diagnostic(`index with ${count} tools: ${size} bytes`);
    if (count === 25) assert.ok(size < 15_000);
  }
});
