// Tests for scalable local catalog discovery, two-stage stdio MCP mode,
// exact ID/alias precedence, direct-call compatibility, and CLI list --query parity.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BATCH, LOCAL_TOOLS } from "../src/catalog.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { searchLocalTools } from "../src/mcp-discovery.mjs";
import { gradeServer } from "../../../scripts/tool-grade/rubric.mjs";

const execFileAsync = promisify(execFile);
const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));

describe("scalable local discovery and two-stage stdio MCP", () => {
  it("ranks exact IDs ahead of legacy aliases even when names collide", () => {
    const withCropVideo = [
      ...LOCAL_TOOLS,
      {
        id: "crop-video",
        cliName: "crop-video",
        mcpName: "crop_video",
        title: "Crop Video Frame",
        model: "FFmpeg-Crop",
        approxSize: "0 MB",
        summary: "Crop a video to a custom rectangle and save an MP4.",
        inputSummary: "Local MP4, MOV or WebM file.",
        outputSummary: "Cropped MP4 file.",
        exampleCli: "tooldrawer crop-video clip.mp4 -o cropped.mp4 --json",
        jsonSchema: { input: { type: "object", properties: {} } },
      },
    ];
    // "crop video" is a legacy alias for reframe-video in OTHER_NAMES; exact live ID must win.
    assert.equal(searchLocalTools("crop_video", withCropVideo).matches[0]?.id, "crop-video");
    assert.equal(searchLocalTools("crop-video", withCropVideo).matches[0]?.id, "crop-video");
    assert.equal(searchLocalTools("CROP VIDEO", withCropVideo).matches[0]?.id, "crop-video");
    // Unrelated query still routes to reframe-video cleanly.
    assert.equal(searchLocalTools("make wide video vertical 9:16", withCropVideo).matches[0]?.id, "reframe-video");
  });

  it("bounds browse lists and uses IDF specificity cleanly across larger local catalogs", () => {
    const extra = Array.from({ length: 30 }, (_, i) => ({
      id: `synth-tool-${i + 1}`,
      cliName: `synth-tool-${i + 1}`,
      mcpName: `synth_tool_${i + 1}`,
      title: i === 12 ? "Strip EXIF Metadata" : `Synthetic Utility ${i + 1}`,
      model: "Synthetic-Tiny",
      approxSize: "5 MB",
      summary: i === 12
        ? "Remove GPS coordinates and camera EXIF metadata from photos."
        : `Process local media sample number ${i + 1} cleanly.`,
      inputSummary: "Local photo or media file.",
      outputSummary: "Processed local file.",
      exampleCli: `tooldrawer synth-tool-${i + 1} in.png --json`,
      jsonSchema: { input: { type: "object", properties: {} } },
    }));
    const large = [...LOCAL_TOOLS, ...extra];
    const browse = searchLocalTools("", large);
    assert.equal(browse.total, large.length);
    assert.equal(browse.truncated, true);
    assert.ok(browse.matches.length <= 13);

    const found = searchLocalTools("strip gps exif metadata from photo", large);
    assert.equal(found.matches[0]?.id, "synth-tool-13");
  });

  it("exposes a compact TDQS-passing two-stage stdio MCP surface while keeping direct calls working", async () => {
    const server = createMcpServer({ discoveryMode: "two-stage" });
    try {
      const listHandler = server.server._requestHandlers.get("tools/list");
      const callHandler = server.server._requestHandlers.get("tools/call");
      const { tools } = await listHandler({ method: "tools/list", params: {} }, {});
      assert.deepEqual(tools.map((t) => t.name).sort(), ["find_tool", "run_batch", "run_tool"]);
      const batch = tools.find(t => t.name === "run_batch");
      assert.deepEqual(batch.inputSchema.properties.steps.items.enum, BATCH.jsonSchema.input.properties.steps.items.enum);
      assert.match(batch.description, /run_tool/);
      assert.equal(batch.inputSchema.properties.dryRun.type, "boolean");
      const preview = await callHandler({
        method: "tools/call",
        params: { name: "run_batch", arguments: {
          inputs: [new URL("missing-preview-input.wav", import.meta.url).href],
          steps: ["clean_audio"], outputDir: new URL("private-output/", import.meta.url).href, dryRun: true,
        } },
      }, {});
      assert.doesNotMatch(JSON.stringify(preview), /file:\/\/|private-output|missing-preview-input/);
      assert.equal(preview.structuredContent.readiness.status, "no-work");
      assert.deepEqual(preview.structuredContent.items, [{ index: 1, reason: "missing_input" }]);

      const bytes = Buffer.byteLength(JSON.stringify(tools));
      assert.ok(bytes < 7_000, `two-stage tools/list should stay compact, got ${bytes} bytes`);

      const grade = gradeServer(tools);
      assert.equal(grade.summary.overlaps, 0, "two-stage tools must have zero overlaps");
      assert.ok(grade.summary.minTdqs >= 4.5, `minTdqs ${grade.summary.minTdqs} < 4.5`);

      // Stage 1: discover tool and schema.
      const found = await callHandler({
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: "remove background from photo" } },
      }, {});
      assert.ok(!found.isError);
      assert.equal(found.structuredContent.matches[0]?.tool_id, "cutout");
      assert.ok(found.structuredContent.matches[0]?.inputSchema?.properties?.inputPath);

      // Compact mode omits inputSchema when requested.
      const compact = await callHandler({
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: "remove background", includeSchema: false } },
      }, {});
      assert.equal(compact.structuredContent.matches[0]?.inputSchema, undefined);

      // Stage 2: run_tool dispatches cleanly (empty args -> browser guidance, no downloads).
      const viaRunTool = await callHandler({
        method: "tools/call",
        params: { name: "run_tool", arguments: { tool_id: "cutout", arguments: {} } },
      }, {});
      assert.ok(!viaRunTool.isError);
      assert.equal(viaRunTool.structuredContent.status, "awaiting_input");
      assert.equal(viaRunTool.structuredContent.webUrl, "https://tooldrawer.app/cutout");

      // Backwards compatibility: direct call by tool name still works in two-stage mode.
      const viaDirect = await callHandler({
        method: "tools/call",
        params: { name: "cutout", arguments: {} },
      }, {});
      assert.deepEqual(viaDirect.structuredContent, viaRunTool.structuredContent);

      // Safety: unknown tool_id fails cleanly with invalid_input.
      const bad = await callHandler({
        method: "tools/call",
        params: { name: "run_tool", arguments: { tool_id: "no-such-tool", arguments: {} } },
      }, {});
      assert.equal(bad.isError, true);
      assert.equal(bad.structuredContent.error.code, "invalid_input");
    } finally {
      await server.close();
    }
  });

  it("supports CLI list --query --json in parity with local MCP find_tool", async () => {
    const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, "list", "--query", "remove background from photo", "--json"]);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.total, LOCAL_TOOLS.length);
    assert.equal(parsed.tools[0]?.id, "cutout");
    assert.ok(parsed.count >= 1 && parsed.count <= 8);
  });
});
