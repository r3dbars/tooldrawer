// Focused precision and recall tests for local CLI `list --query` and two-stage stdio `find_tool`.
// Ensures common file/media words and unsupported jobs never offer a tool merely by lexical overlap,
// while preserving exact IDs, aliases, misspellings, single-tool jobs, and supported multi-step flows.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { runCli } from "../src/cli.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { enableTwoStageDiscovery, searchLocalTools } from "../src/mcp-discovery.mjs";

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

  it("says how to see every tool when a search finds none", async () => {
    let shown = "";
    assert.equal(await runCli(["list", "--query", "zzzz"], { stdout: { write: (text) => { shown += text; } }, stderr: { write() {} } }), 0);
    assert.equal(shown, `No tool matched “zzzz”. Run \`tooldrawer list\` to see all ${LOCAL_TOOLS.length}.\n`);
  });

  it("takes everyday words only as the whole query", () => {
    for (const query of ["cut", "words", "talking", "cut video to 30 seconds", "silence in my photo", "who is talking in this photo"]) {
      assert.deepEqual(searchLocalTools(query).matches, [], query);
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
    const installedCannotDo = [
      "Convert my PDF resume into an editable Word document.",
      "Translate a three page English rental contract into German for my landlord.",
      "My phone video is 2 GB. Compress it so it's small enough to email.",
      "Write a 300 word essay on why small teams should try remote work.",
      "Fix the bug in this JavaScript: function total(items) { let sum; for (const i of items) sum += i.price; return sum; }",
      "Design a brand new logo image for my bakery from scratch, with a croissant in it.",
      "Trim my video so it only keeps the first 30 seconds.",
      "Summarize the main idea of draft.txt in one sentence.",
      "Write a SQL query that lists customers who placed more than three orders last month.",
      "Plan a three day trip to Lisbon for two people who love food and museums.",
      "Turn my Word document into a PDF.",
      "Make an animated GIF from a 5 second clip of my video.",
      "Compose a short piano melody for my wedding video.",
      "Rotate the second page of my PDF by 90 degrees.",
      "Merge two Excel workbooks into one sheet, matching rows by customer ID.",
      "Shift my recording down three semitones so my voice sounds deeper.",
      "Clone my own voice from a recording so it can read my emails in my voice.",
      "Draft a polite email declining a meeting next Tuesday.",
      "Change my video from 60 frames per second to 24.",
      "Write an Excel formula that adds up column B only where column A says paid.",
    ];
    for (const query of [...unsupportedQueries, ...installedCannotDo]) {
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
      // Everyday words for a job
      ["filler words", "edit-video"],
      ["silence", "edit-video"],
      ["cut video", "edit-video"],
      ["who is talking", "identify-speakers"],
      ["reels", "reframe-video"],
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
      ["turn this paragraph into a recording I can play back", "speak"],
      ["get the words into my notes from a voice memo", "transcribe"],
      ["desk fan is louder than I thought in my podcast intro", "clean-audio"],
      ["give a product photo a transparent background", "cutout"],
      ["bigger version of a tiny PNG logo that keeps the transparent parts", "upscale"],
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

  it("finds the requested result in free how-to questions without guessing from the input alone", () => {
    for (const [query, expected] of [
      ["How can I listen to my English notes for free?", "speak"],
      ["Can I make the background of my product photo transparent for free?", "cutout"],
      ["How can I make a tiny logo twice as big for free?", "upscale"],
      ["Can I find the scene with a bicycle in my video for free?", "find-moments"],
      ["How can I put subtitles directly on my video for free?", "add-captions"],
      ["Can I get a separate subtitle file from my video for free?", "transcribe"],
      ["Add subtitles to my video as a separate SRT file", "transcribe"],
      ["Can I get subtitles for my audio clip?", "transcribe"],
      ["Enlarge the logo and keep the background of the logo transparent", "upscale"],
      ["How can I make a new logo for free?", undefined],
      ["Generate a logo twice as big as this one", undefined],
      ["How can I listen to my voice notes for free?", undefined],
      ["How can I put subtitles on a photo for free?", undefined],
    ]) assert.equal(searchLocalTools(query).matches[0]?.cliName, expected, query);
  });

  it("sends a request to cut chosen words from a video to edit-video, and nothing near it", () => {
    for (const query of [
      "remove my false starts from this video", "remove a flubbed line from video.mp4", "cut chosen words from a video",
      "delete the repeated take in my talking head video", "cut out the part where I say sorry in the video",
    ]) assert.equal(searchLocalTools(query).matches[0]?.cliName, "edit-video", query);
    for (const query of [
      "cut a sentence from an mp3", "delete a sentence from my essay", "remove words from a photo",
      "trim first 10 seconds of video", "cut the first take of my song",
    ]) assert.ok(!searchLocalTools(query).matches.some((tool) => tool.cliName === "edit-video"), query);
  });

  it("distinguishes supported capability boundaries from near-miss unsupported pairs", async () => {
    const pairs = [
      // Wide-to-portrait dimensions vs expanding portrait to widescreen
      ["convert wide interview.mov into a 1080x1920 vertical clip following the speaker", "reframe-video"],
      ["turn horizontal demo.mp4 into a 720x1280 portrait video", "reframe-video"],
      ["expand portrait 9:16 video into widescreen 16:9", null],
      ["stretch vertical clip into 16:9 landscape video", null],
      // Speech/music removal with modifiers vs multi-stem instrument splitting
      ["strip the loud background music out of my spoken podcast mp4", "remove-music"],
      ["separate narration speech from background music in interview clip", "remove-music"],
      ["split a band recording into separate drums, bass, and guitar stems", null],
      ["separate piano track and drum stems from a rock song", null],
      // Preserving transparency on upscale vs cutout vs watermark overlay
      ["enlarge small icon.png while preserving its transparent background", "upscale"],
      ["make background transparent on product photo", "cutout"],
      ["overlay a transparent watermark logo onto demo.mp4", null],
      // Spoken-input transcription vs TTS vs voice cloning
      ["write out spoken words from english recording into a text file", "transcribe"],
      ["convert lecture audio file into clean searchable english text", "transcribe"],
      ["clone a speaker voice from a short wav and generate new speech", null],
      ["read this english paragraph aloud as wav", "speak"],
      // Burned-in subtitles onto video vs removing subtitles
      ["add burned-in subtitles to walkthrough.mov using captions.json", "add-captions"],
      ["hardcode subtitles onto lecture.mp4", "add-captions"],
      ["remove burned-in subtitles from video", null],
      // English vs non-English TTS/voiceover
      ["synthesize a french voiceover for this script", null],
      ["narrate spanish script aloud", null],
      ["narrate english script aloud", "speak"],
      // Image generation vs upscaling
      ["generate a high-resolution oil painting of a mountain lake", null],
      ["upscale low-resolution photo of a mountain lake", "upscale"],
      // Audio layering/ducking vs denoising
      ["layer voiceover on top of ambient rain soundscape and duck volume", null],
      ["denoise voiceover recorded with rain noise", "clean-audio"],
      // Standout clip discovery
      ["locate the best standout clips in a long seminar recording", "find-moments"],
      ["spot top viral moments in stream footage", "find-moments"],
    ];

    const server = createMcpServer({ discoveryMode: "two-stage" });
    try {
      const callHandler = server.server._requestHandlers.get("tools/call");
      for (const [query, expected] of pairs) {
        const direct = searchLocalTools(query).matches.map((m) => m.cliName);
        const cli = (await cliJson("list", "--query", query, "--json")).tools.map((t) => t.cliName);
        const mcp = (await callHandler({
          method: "tools/call",
          params: { name: "find_tool", arguments: { query, includeSchema: false } },
        }, {})).structuredContent.matches.map((m) => m.tool_id);
        assert.deepEqual(cli, direct, `CLI mismatch for ${JSON.stringify(query)}`);
        assert.deepEqual(mcp, direct, `MCP mismatch for ${JSON.stringify(query)}`);
        if (expected === null) {
          assert.deepEqual(direct, [], `expected refusal for ${JSON.stringify(query)}, got ${JSON.stringify(direct)}`);
        } else {
          assert.equal(direct[0], expected, `expected ${expected} for ${JSON.stringify(query)}, got ${JSON.stringify(direct)}`);
        }
      }
    } finally {
      await server.close();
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
        ["Can I cut the ums from my video and then put captions on it for free?", ["edit-video", "add-captions"]],
        ["How do I cut ums out of my video then put subtitles on it?", ["edit-video", "add-captions"]],
        ["Can I burn an SRT file into a video for free?", ["add-captions"]],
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

describe("empty-query limit and custom two-stage tool subset", () => {
  it("honors explicit limit on empty queries in CLI and two-stage MCP while preserving default browse", async () => {
    // Direct searchLocalTools API
    const defaultBrowse = searchLocalTools("", LOCAL_TOOLS);
    assert.equal(defaultBrowse.matches.length, LOCAL_TOOLS.length);
    assert.equal(defaultBrowse.truncated, false);

    const limitedEmpty = searchLocalTools("", LOCAL_TOOLS, { limit: 1 });
    assert.equal(limitedEmpty.matches.length, 1);
    assert.equal(limitedEmpty.total, LOCAL_TOOLS.length);
    assert.equal(limitedEmpty.truncated, true);

    const limitedStopwords = searchLocalTools("list all tools", LOCAL_TOOLS, { limit: 1 });
    assert.equal(limitedStopwords.matches.length, 1);
    assert.equal(limitedStopwords.truncated, true);

    // Default browse on larger catalog still caps at MAX_DIRECT_LOCAL_TOOLS (13),
    // while explicit limit caps to the requested number.
    const large = [
      ...LOCAL_TOOLS,
      ...Array.from({ length: 10 }, (_, i) => ({
        ...LOCAL_TOOLS[0],
        id: `extra-${i + 1}`,
        cliName: `extra-${i + 1}`,
        mcpName: `extra_${i + 1}`,
        title: `Extra Tool ${i + 1}`,
      })),
    ];
    const largeDefault = searchLocalTools("", large);
    assert.equal(largeDefault.truncated, true);
    assert.equal(largeDefault.matches.length, 13);
    const largeLimited = searchLocalTools("", large, { limit: 2 });
    assert.equal(largeLimited.truncated, true);
    assert.equal(largeLimited.matches.length, 2);

    // CLI parity: default browse returns all tools; explicit --limit 1 returns 1 tool
    const cliDefault = await cliJson("list", "--json");
    assert.equal(cliDefault.count, LOCAL_TOOLS.length);
    assert.equal(cliDefault.tools.length, LOCAL_TOOLS.length);

    const cliEmptyDefault = await cliJson("list", "--query", "", "--json");
    assert.equal(cliEmptyDefault.count, LOCAL_TOOLS.length);
    assert.equal(cliEmptyDefault.tools.length, LOCAL_TOOLS.length);

    const cliEmptyLimited = await cliJson("list", "--query", "", "--limit", "1", "--json");
    assert.equal(cliEmptyLimited.count, 1);
    assert.equal(cliEmptyLimited.total, LOCAL_TOOLS.length);
    assert.equal(cliEmptyLimited.tools.length, 1);

    const cliBareLimited = await cliJson("list", "--limit", "1", "--json");
    assert.equal(cliBareLimited.count, 1);
    assert.equal(cliBareLimited.total, LOCAL_TOOLS.length);
    assert.equal(cliBareLimited.tools.length, 1);

    const cliIndexLimited = await cliJson("list", "--query", "", "--limit", "1", "--json", "--index");
    assert.equal(cliIndexLimited.count, 1);
    assert.equal(cliIndexLimited.total, LOCAL_TOOLS.length);
    assert.equal(cliIndexLimited.tools.length, 1);

    let humanOut = "";
    assert.equal(await runCli(["list", "--query", "", "--limit", "1"], {
      stdout: { write: (text) => { humanOut += text; } },
      stderr: { write: () => {} },
    }), 0);
    assert.equal(humanOut.trim().split("\n").length, 1);

    // Two-stage MCP parity: omitted limit keeps default browse; explicit limit:1 returns 1 match
    const server = createMcpServer({ discoveryMode: "two-stage" });
    try {
      const callHandler = server.server._requestHandlers.get("tools/call");
      const mcpDefault = await callHandler({
        method: "tools/call",
        params: { name: "find_tool", arguments: { includeSchema: false } },
      }, {});
      assert.ok(!mcpDefault.isError);
      assert.equal(mcpDefault.structuredContent.matches.length, LOCAL_TOOLS.length);

      const mcpEmptyLimit1 = await callHandler({
        method: "tools/call",
        params: { name: "find_tool", arguments: { query: "", limit: 1, includeSchema: false } },
      }, {});
      assert.ok(!mcpEmptyLimit1.isError);
      assert.equal(mcpEmptyLimit1.structuredContent.matches.length, 1);
      assert.equal(mcpEmptyLimit1.structuredContent.total, LOCAL_TOOLS.length);
      assert.match(mcpEmptyLimit1.structuredContent.note, /^Showing 1 of 11 local tools\./);

      const mcpOmittedQueryLimit1 = await callHandler({
        method: "tools/call",
        params: { name: "find_tool", arguments: { limit: 1, includeSchema: false } },
      }, {});
      assert.ok(!mcpOmittedQueryLimit1.isError);
      assert.equal(mcpOmittedQueryLimit1.structuredContent.matches.length, 1);
    } finally {
      await server.close();
    }
  });

  it("scopes enableTwoStageDiscovery({ tools: subset }) run_tool strictly to the subset with zero dispatch for excluded tools and aliases", async () => {
    const subset = LOCAL_TOOLS.filter((t) => t.cliName === "speak" || t.cliName === "cutout");
    assert.equal(subset.length, 2);

    const dispatched = [];
    const handlers = new Map();
    const registered = new Map();
    const nativeCall = async (req) => {
      dispatched.push(req.params.name);
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, dispatched: req.params.name } };
    };
    const nativeList = async () => ({
      tools: [
        ...LOCAL_TOOLS.map((t) => ({ name: t.mcpName })),
        { name: "run_batch" },
        ...[...registered.keys()].map((name) => ({ name })),
      ],
    });
    handlers.set("tools/call", nativeCall);
    handlers.set("tools/list", nativeList);

    const fakeServer = {
      registerTool(name, _meta, fn) {
        registered.set(name, fn);
      },
      server: {
        _requestHandlers: handlers,
        setRequestHandler(_schema, fn) {
          handlers.set("override", fn);
        },
      },
    };
    const failedCall = (err) => ({
      isError: true,
      structuredContent: { ok: false, error: { code: err.code ?? "error", message: err.message, hint: err.hint ?? "" } },
      content: [{ type: "text", text: err.message }],
    });

    enableTwoStageDiscovery(fakeServer, { tools: subset, failedCall });
    const findToolHandler = registered.get("find_tool");
    const runToolHandler = registered.get("run_tool");

    // find_tool only discovers tools inside the subset
    const browse = await findToolHandler({ includeSchema: false });
    assert.deepEqual(browse.structuredContent.matches.map((m) => m.tool_id), ["speak", "cutout"]);
    assert.equal(browse.structuredContent.total, 2);
    assert.deepEqual((await findToolHandler({ query: "transcribe", includeSchema: false })).structuredContent.matches, []);
    assert.deepEqual((await findToolHandler({ query: "stt", includeSchema: false })).structuredContent.matches, []);
    assert.deepEqual((await findToolHandler({ query: "clean_audio", includeSchema: false })).structuredContent.matches, []);

    // Excluded tools (by id, cliName, mcpName) and their aliases/typos must fail with zero dispatch
    // and must never suggest an excluded tool in hint.
    const excludedInputs = [
      "transcribe",
      "clean-audio",
      "clean_audio",
      "remove-music",
      "remove_music",
      "edit_video",
      "reframe-video",
      "stt",
      "speech-to-text",
      "denoise",
      "transcibe",
      "strip music",
      "diarize",
    ];
    for (const toolId of excludedInputs) {
      const res = await runToolHandler({ tool_id: toolId, arguments: {} }, {});
      assert.equal(res.isError, true, `expected error for excluded tool_id ${JSON.stringify(toolId)}`);
      assert.equal(res.structuredContent.error.code, "invalid_input");
      assert.equal(res.structuredContent.error.hint, "Call find_tool to search available local tools.");
    }
    assert.deepEqual(dispatched, [], "excluded tools and aliases must never dispatch");

    // Aliases of INCLUDED tools still fail with invalid_input + zero dispatch, but may suggest the allowed tool
    for (const [alias, expected] of [["voice", "speak"], ["remove_bg", "cutout"]]) {
      const res = await runToolHandler({ tool_id: alias, arguments: {} }, {});
      assert.equal(res.isError, true);
      assert.equal(res.structuredContent.error.code, "invalid_input");
      assert.match(res.structuredContent.error.hint, new RegExp(`tool_id "${expected}"`));
    }
    assert.deepEqual(dispatched, [], "aliases must never dispatch directly");

    // Included tools dispatch cleanly
    const okSpeak = await runToolHandler({ tool_id: "speak", arguments: {} }, {});
    const okCutout = await runToolHandler({ tool_id: "cutout", arguments: {} }, {});
    assert.ok(!okSpeak.isError);
    assert.ok(!okCutout.isError);
    assert.deepEqual(dispatched, ["speak", "cutout"]);

    // Stock server still passes all tools and dispatches any local tool cleanly
    const stockServer = createMcpServer({ discoveryMode: "two-stage" });
    try {
      const callHandler = stockServer.server._requestHandlers.get("tools/call");
      const res = await callHandler({
        method: "tools/call",
        params: { name: "run_tool", arguments: { tool_id: "clean_audio", arguments: {} } },
      }, {});
      assert.ok(!res.isError);
      assert.equal(res.structuredContent.webUrl, "https://tooldrawer.app/clean-audio");
    } finally {
      await stockServer.close();
    }
  });
});
