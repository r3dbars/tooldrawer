// Focused precision and recall tests for local CLI `list --query` and two-stage stdio `find_tool`.
// Ensures common file/media words and unsupported jobs never offer a tool merely by lexical overlap,
// while preserving exact IDs, aliases, misspellings, single-tool jobs, and supported multi-step flows.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { runCli } from "../src/cli.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { searchLocalTools } from "../src/mcp-discovery.mjs";

async function cliJson(...args) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    stdout: { write: (text) => { stdout += text; } },
    stderr: { write: (text) => { stderr += text; } },
  });
  assert.equal(code, 0, stderr || stdout);
  return JSON.parse(stdout);
}

describe("local discovery precision and recall", () => {
  it("refuses common file, media, format, and generic action words without a real job", () => {
    const genericQueries = [
      "video", "audio", "photo", "image", "picture", "file", "document", "pdf", "text",
      "mp4", "mp3", "wav", "m4a", "mov", "webm", "png", "jpg", "jpeg", "webp", "mkv", "gif", "json", "csv",
      "clip", "footage", "movie", "film", "sound", "recording", "podcast", "interview", "meeting", "memo",
      "music", "song", "scene", "stream", "track", "background", "output", "input", "result",
      "size", "format", "speed", "clear", "cut", "edit", "add", "remove", "find", "scale",
      "my audio file", "local video clip", "mp4 file", "wav recording", "photo image",
      "english text file", "save video locally", "export photo file", "clip.mp4", "memo.wav", "photo.jpg", "song.mp3",
    ];
    for (const query of genericQueries) {
      const { matches } = searchLocalTools(query);
      assert.deepEqual(
        matches.map((m) => m.cliName),
        [],
        `expected no tool for generic query ${JSON.stringify(query)}`,
      );
    }
  });

  it("refuses unsupported file and media jobs instead of offering loosely related tools", () => {
    const unsupportedQueries = [
      "convert png to jpg",
      "convert heic to jpg",
      "convert wav to mp3",
      "convert mp4 to gif",
      "convert pdf to word",
      "save photo as jpeg",
      "export audio as mp3",
      "compress video",
      "compress pdf",
      "shrink video file size",
      "reduce pdf file size",
      "resize photo to 800x600",
      "crop photo to square",
      "crop image to 4:5",
      "rotate photo 90 degrees",
      "flip image horizontally",
      "make video square 1:1",
      "make video horizontal 16:9",
      "convert vertical video to landscape 16:9",
      "crop video to 4:5",
      "remove watermark from image",
      "remove object from photo",
      "remove text from image",
      "add watermark to photo",
      "add watermark to video",
      "blur background of photo",
      "blur faces in video",
      "trim first 10 seconds of video",
      "cut mp3 into ringtone",
      "extract audio from video",
      "change video playback speed",
      "speed up video",
      "add background music to video",
      "overlay music on video",
      "generate background music",
      "fade out music at end of video",
      "remove captions from video",
      "strip subtitles from mp4",
      "cut filler words from mp3 audio",
      "translate subtitles to french",
      "transcribe spanish audio",
      "put subtitles on photo",
      "write captions for instagram post",
      "read text from image",
      "edit pdf text",
      "merge pdf files",
      "format json file",
      "generate sql query",
      "share photo online",
      "rename video",
      "view photo metadata",
      "edit mp3 metadata",
      "日本語の音声",
    ];
    for (const query of unsupportedQueries) {
      const { matches } = searchLocalTools(query);
      assert.deepEqual(
        matches.map((m) => m.cliName),
        [],
        `expected no tool for unsupported query ${JSON.stringify(query)}`,
      );
    }
  });

  it("preserves exact IDs, CLI names, MCP names, titles, aliases, and misspellings", () => {
    for (const tool of LOCAL_TOOLS) {
      assert.equal(searchLocalTools(tool.cliName).matches[0]?.cliName, tool.cliName);
      assert.equal(searchLocalTools(tool.mcpName).matches[0]?.cliName, tool.cliName);
      assert.equal(searchLocalTools(tool.title).matches[0]?.cliName, tool.cliName);
    }

    const aliasesAndTypos = [
      // Aliases
      ["tts", "speak"],
      ["stt", "transcribe"],
      ["voice", "speak"],
      ["read aloud", "speak"],
      ["text to speech", "speak"],
      ["speech to text", "transcribe"],
      ["bg remover", "cutout"],
      ["remove bg", "cutout"],
      ["denoise", "clean-audio"],
      ["clean up audio", "clean-audio"],
      ["captions", "add-captions"],
      ["remove fillers", "edit-video"],
      ["vertical video", "reframe-video"],
      ["9:16 video", "reframe-video"],
      ["find highlights", "find-moments"],
      ["diarize", "identify-speakers"],
      ["who spoke when", "identify-speakers"],
      ["strip music", "remove-music"],
      ["vocal isolation", "remove-music"],
      ["super resolution", "upscale"],
      ["subtitles", "transcribe"],
      // Single-word and short misspellings
      ["transcibe", "transcribe"],
      ["transcirbe", "transcribe"],
      ["backgroud remover", "cutout"],
      ["upsclae", "upscale"],
      ["cutot", "cutout"],
      ["diarzie", "identify-speakers"],
      ["denoies", "clean-audio"],
      ["captins", "add-captions"],
      ["refram", "reframe-video"],
      ["speek", "speak"],
      ["remove-musc", "remove-music"],
      ["edit-vidoe", "edit-video"],
      ["add-captins", "add-captions"],
      ["find-momnts", "find-moments"],
      ["identfy-speakers", "identify-speakers"],
      // Misspelled words inside full task queries
      ["transcibe my audio recording", "transcribe"],
      ["remove backgroud from photo", "cutout"],
      ["burn captins into video", "add-captions"],
      ["enlrage this small photo", "upscale"],
      ["denoies noisy voice recording", "clean-audio"],
      ["diarzie this meeting recording", "identify-speakers"],
      ["subtitels for audio file", "transcribe"],
      ["voiceovr from script", "speak"],
      ["remove fillrs and pauses from video", "edit-video"],
      ["refrane wide video to vertical", "reframe-video"],
      ["find highlghts in video", "find-moments"],
      ["strip soundtrck from clip", "remove-music"],
      ["remove musci from video", "remove-music"],
      ["identfy speakers in podcast", "identify-speakers"],
    ];
    for (const [query, expected] of aliasesAndTypos) {
      const got = searchLocalTools(query).matches.map((m) => m.cliName);
      assert.equal(got[0], expected, `query ${JSON.stringify(query)} returned ${JSON.stringify(got)}`);
    }
  });

  it("ranks plain-English single-tool jobs and preserves supported multi-step combinations", () => {
    const singleTool = [
      ["read this script aloud and save wav", "speak"],
      ["turn text into spoken wav", "speak"],
      ["speech to text for meeting wav", "transcribe"],
      ["transcribe voice memo to srt", "transcribe"],
      ["remove background from photo", "cutout"],
      ["isolate subject from photo backdrop", "cutout"],
      ["clean up my voice recording", "clean-audio"],
      ["remove background noise from voice recording", "clean-audio"],
      ["enlarge small low res image 3x", "upscale"],
      ["clean up ums and uhs in vlog", "edit-video"],
      ["caption my talking head mp4", "add-captions"],
      ["burn existing srt file into video", "add-captions"],
      ["convert landscape video to vertical 9:16", "reframe-video"],
      ["search video for whiteboard diagram", "find-moments"],
      ["identify who spoke when in meeting recording", "identify-speakers"],
      ["remove background music from vlog video", "remove-music"],
      ["remove music from video", "remove-music"],
    ];
    for (const [query, expected] of singleTool) {
      const got = searchLocalTools(query).matches.map((m) => m.cliName);
      assert.equal(got[0], expected, `query ${JSON.stringify(query)} returned ${JSON.stringify(got)}`);
    }

    const multiStep = [
      ["remove fillers and transcribe video to srt", ["edit-video", "transcribe"]],
      ["reframe wide video to vertical and burn captions", ["reframe-video", "add-captions"]],
      ["clean up noisy audio then transcribe", ["clean-audio", "transcribe"]],
      ["remove background music from video then identify speakers", ["remove-music", "identify-speakers"]],
      ["find highlight clips and reframe to vertical 9:16", ["find-moments", "reframe-video"]],
      ["remove background from photo and upscale it", ["cutout", "upscale"]],
      ["transcribe interview and label speakers", ["transcribe", "identify-speakers"]],
      ["speak text aloud and transcribe to srt", ["speak", "transcribe"]],
      ["add captions and remove background music from video", ["add-captions", "remove-music"]],
    ];
    for (const [query, expectedTools] of multiStep) {
      const got = searchLocalTools(query).matches.map((m) => m.cliName);
      for (const expected of expectedTools) {
        assert.ok(got.includes(expected), `multi-step ${JSON.stringify(query)} missing ${expected} in ${JSON.stringify(got)}`);
      }
    }
  });

  it("retires local boundaries automatically when a catalog tool covers the job and scales cleanly", () => {
    const withCompressor = [
      ...LOCAL_TOOLS,
      {
        id: "compress-video",
        cliName: "compress-video",
        mcpName: "compress_video",
        title: "Compress Video",
        model: "FFmpeg-CRF",
        approxSize: "0 MB",
        summary: "Compress a local video to reduce file size and save a smaller MP4.",
        inputSummary: "Local MP4, MOV or WebM file.",
        outputSummary: "Smaller MP4 file.",
        exampleCli: "tooldrawer compress-video clip.mp4 -o small.mp4 --json",
        jsonSchema: { input: { type: "object", properties: {} } },
      },
      ...Array.from({ length: 25 }, (_, i) => ({
        id: `synth-media-${i + 1}`,
        cliName: `synth-media-${i + 1}`,
        mcpName: `synth_media_${i + 1}`,
        title: `Synthetic Media Utility ${i + 1}`,
        model: "Synthetic-Tiny",
        approxSize: "5 MB",
        summary: `Process local video and audio file sample ${i + 1}.`,
        inputSummary: "Local mp4 or wav file.",
        outputSummary: "Processed local file.",
        exampleCli: `tooldrawer synth-media-${i + 1} in.mp4 --json`,
        jsonSchema: { input: { type: "object", properties: {} } },
      })),
    ];
    assert.equal(searchLocalTools("compress video", withCompressor).matches[0]?.cliName, "compress-video");
    assert.deepEqual(searchLocalTools("video", withCompressor).matches, []);
    assert.deepEqual(searchLocalTools("mp4 file", withCompressor).matches, []);
    assert.deepEqual(searchLocalTools("convert png to jpg", withCompressor).matches, []);
  });

  it("keeps CLI list --query and two-stage stdio MCP find_tool in parity on negatives and positives", async () => {
    const server = createMcpServer({ discoveryMode: "two-stage" });
    try {
      const callHandler = server.server._requestHandlers.get("tools/call");
      const checkCases = [
        ["audio", []],
        ["image", []],
        ["mp4 file", []],
        ["remove watermark from image", []],
        ["add background music to video", []],
        ["transcibe my audio recording", ["transcribe"]],
        ["reframe wide video to vertical and burn captions", ["reframe-video", "add-captions"]],
      ];
      for (const [query, required] of checkCases) {
        const cli = await cliJson("list", "--query", query, "--json");
        const cliIndex = await cliJson("list", "--query", query, "--json", "--index");
        const mcp = await callHandler({
          method: "tools/call",
          params: { name: "find_tool", arguments: { query, includeSchema: false } },
        }, {});
        assert.ok(!mcp.isError);
        const cliIds = cli.tools.map((t) => t.cliName);
        const indexIds = cliIndex.tools.map((t) => t.cliName);
        const mcpIds = mcp.structuredContent.matches.map((m) => m.tool_id);
        assert.deepEqual(cliIds, mcpIds, `CLI/MCP mismatch for ${JSON.stringify(query)}`);
        assert.deepEqual(indexIds, mcpIds, `CLI --index/MCP mismatch for ${JSON.stringify(query)}`);
        if (!required.length) {
          assert.deepEqual(mcpIds, [], `expected 0 matches for ${JSON.stringify(query)}`);
          assert.match(mcp.structuredContent.note, /^No local tool matched /);
        } else {
          for (const id of required) assert.ok(mcpIds.includes(id), `expected ${id} for ${JSON.stringify(query)}`);
        }
      }
    } finally {
      await server.close();
    }
  });
});
