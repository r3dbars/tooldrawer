import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { DRAWERS, FORMER_NAMES } from "../src/tools/drawers.js";
import { TOOLS_CATALOG, getToolById } from "../src/worker/catalog.js";
import { OTHER_NAMES, retiredTool } from "../src/tools/tool-names.js";
import { LOCAL_CLI_EXAMPLES } from "../src/connectors.js";
import { suggestCommand } from "../packages/tooldrawer/src/suggest.mjs";
import { directoryIds } from "../src/edition.js";
import { TOOLS, directoryTools } from "../src/worker/mcp.js";
import { NOT_ON_NPM } from "../src/worker/install-md.js";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";

const listedCalls = (path) => (path === "/mcp" ? TOOLS : directoryTools).map((t) => t.name).filter((name) => !["find_tool", "open_tool"].includes(name)).sort();
const ALL = TOOLS_CATALOG.map((t) => t.id);
async function call(name, args, path = "/mcp") {
  const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }), {}, { waitUntil() {}, passThroughOnException() {} });
  const { result, error } = await res.json();
  return { error, ...result?.structuredContent };
}
const find = (query, path) => call("find_tool", { query }, path);
const open = (tool_id, path) => call("open_tool", { tool_id }, path);

test("an explicit action or export can rule out a keyword match on either surface", async () => {
  for (const [id, supported, unsupported] of [
    ["transcribe", "Save an MP3 file as text", "Save an MP3 file as PDF"],
    ["transcribe", "Transcribe and save an MP3 file as text", "Transcribe and save an MP3 file as a PDF file"],
    ["cutout", "Save a JPEG file as a transparent PNG", "Save a JPEG file as a transparent WebP"],
    ["cutout", "Remove the background and save a JPEG file as a transparent PNG", "Remove the background and save a JPEG file as a WebP file"],
    ["voice", "Read my welcome script aloud and export a WAV", "Read my welcome script aloud and export an MP3"],
    ["transcribe", "Transcribe an MP3 interview and save as TXT", "Transcribe an MP3 interview and save as PDF"],
    ["clean-audio", "Remove background noise from the lecture recording", "Add background noise to the lecture recording"],
    ["cutout", "Remove the background from this JPG and save a PNG", "Remove the background from this JPG and save a WebP"],
    ["upscale", "Upscale my WebP logo and export as PNG", "Upscale my WebP logo and export as JPEG"],
    ["edit-video", "Cut long pauses from the video and save an MP4", "Insert long pauses into the video and save an MP4"],
    ["add-captions", "Add captions to my video and export as MP4", "Add captions to my video and export as MOV"],
    ["reframe-video", "Make this wide clip vertical and save as MP4", "Make this wide clip vertical and save as AVI"],
    ["find-moments", "Find highlights in the video and save clips as MP4", "Find highlights in the video and save clips as GIF"],
    ["identify-speakers", "Label each speaker in this interview and export JSON", "Label each speaker in this interview and export CSV"],
    ["remove-music", "Remove a soundtrack from the interview", "Add a soundtrack to the interview"],
    ["remove-music", "Remove the background music and export voice as WAV", "Remove the background music and export voice as FLAC"],
    ["clean-audio", "Clean up a noisy MP3 and save it as WAV", "Clean up a noisy MP3 and save it as OGG"],
    ["add-captions", "Add captions and remove music from this video", "Add captions and add music to this video"],
    ["transcribe", "Transcribe this call and label each speaker", "Transcribe this call and label each speaker then export to XLSX"],
  ]) {
    const good = rankTools(supported, startingTools);
    assert.equal(good.message, "", supported);
    assert.equal(good.tools[0].id, id, supported);
    const bad = rankTools(unsupported, startingTools);
    assert.equal(bad.matched, 0, unsupported);
    assert.deepEqual(bad.tools, startingTools, unsupported);
    assert.match(bad.message, /^ToolDrawer can't /, unsupported);
    for (const path of ["/mcp", "/mcp/claude"]) {
      const hit = await find(supported, path);
      if (path === "/mcp" || directoryIds.includes(id)) assert.equal(hit.readyNow[0]?.id, id, supported);
      else assert.ok(!hit.readyNow.some(t => t.id === id), `${path} must not offer ${id} for ${supported}`);
      const reply = await find(unsupported, path);
      assert.deepEqual(reply.readyNow, [], unsupported);
      assert.ok(reply.unsupported, unsupported);
      assert.ok(reply.note.startsWith(bad.message), unsupported);
    }
  }
});

test("the full speech panel can carry the script in the browser link", async () => {
  const args = { text: "The kite is on the hill.", voice: "bf_emma" };
  assert.equal((await call("read_aloud", args, "/mcp/claude")).error?.code, -32602);
  const regular = await call("read_aloud", args);
  assert.doesNotMatch(regular.note, /paste the script again/i);
  assert.equal(new URLSearchParams(new URL(regular.webUrl).hash.slice(1)).get("text"), args.text);
});

for (const path of ["/mcp", "/mcp/claude"]) {
  test(`${path}: distinguish an English transcript from speaker labels or other languages`, async () => {
    for (const [query, reason] of [
      ["transcribe Japanese audio", "english-only"],
    ]) {
      const { readyNow, unsupported, note } = await find(query, path);
      assert.deepEqual(readyNow, [], query);
      assert.equal(unsupported, reason, query);
      assert.doesNotMatch(note, /ready tools? for this/i);
    }
    if (path === "/mcp") {
      for (const query of ["label who is speaking in a meeting recording", "make a transcript with speaker names"]) {
        const speakers = await find(query, path);
        assert.equal(speakers.readyNow[0]?.id, "identify-speakers", query);
      }
    } else {
      for (const query of ["label who is speaking in a meeting recording", "make a transcript with speaker names"]) {
        const speakers = await find(query, path);
        assert.ok(!speakers.readyNow.some(t => t.id === "identify-speakers"), query);
      }
    }
  });

  test(`${path}: no clear match is not a refusal and lists what every tool makes`, async () => {
    for (const query of ["recreate this antique lamp", "quitar el fondo de una foto", "zqxj", "landscape to portrait", "pdf landscape to portrait"]) {
      const { readyNow, unsupported, instead, note } = await find(query, path);
      assert.deepEqual(readyNow, [], query);
      assert.equal(unsupported, "no-tool", query);
      const served = path === "/mcp" ? ALL : directoryIds;
      // Past twelve tools the answer names the ones a chat can call directly and says there are more.
      if (served.length <= 12) assert.deepEqual(instead.map((t) => t.id).sort(), [...served].sort(), query);
      else {
        assert.deepEqual(instead.map((t) => t.mcpToolName).sort(), listedCalls(path), query);
        assert.match(note, new RegExp(`Showing ${instead.length} of ${served.length} tools`), query);
      }
      assert.ok(instead.every((t) => t.mcpToolName && t.makes), query);
      assert.match(note, /^No clear match/);
      assert.doesNotMatch(note, /Tell the user ToolDrawer can't do it/);
    }
  });

  test(`${path}: a subtitle request gets Speech to Text, its limit and the command that works`, async () => {
    for (const query of ["make subtitles for my video file", "create an SRT file from a recording", "generate captions from audio"]) {
      const { readyNow, unsupported, note } = await find(query, path);
      assert.equal(readyNow[0]?.id, "transcribe", query);
      assert.equal(unsupported, undefined, query);
      assert.match(readyNow[0].localCli, /tooldrawer transcribe .*--format srt -o captions\.srt --json$/);
      assert.match(note, /panel saves plain text.*https:\/\/tooldrawer\.app\/local-subtitles/);
    }
    for (const query of ["transcribe an interview, no subtitles", "transcribe audio without timestamps or subtitles"]) {
      const plain = await find(query, path);
      assert.match(plain.readyNow[0].localCli, /--format text/, query);
      assert.doesNotMatch(plain.note, /SRT/, query);
    }
  });

  test(`${path}: a caption file still routes to Speech to Text`, async () => {
    for (const query of ["caption file", "download captions", "captions for my podcast"]) {
      const { readyNow, note } = await find(query, path);
      assert.equal(readyNow[0].id, "transcribe", query);
      assert.doesNotMatch(note, /add_captions/, query);
    }
  });

  if (path === "/mcp") test(`${path}: Image Upscaler is the answer for making a small icon bigger`, async () => {
    const [match] = (await find("make this icon 4x bigger", path)).readyNow;
    assert.equal(match.id, "upscale");
    assert.equal(match.webUrl, "https://tooldrawer.app/upscale");
    assert.match(match.howToOpen, /open_tool.*"tool_id":"upscale"/);
    for (const { note } of [await call("upscale", {}, path), await open("upscale", path)]) {
      assert.match(note, /4×/, note);
    }
  });
}

test("/mcp: captions are words on a video or a file of them, so both tools are listed", async () => {
  for (const query of ["captions", "caption generator", "auto captions", "captions for instagram", "caption my clip", "captoins for a clip", "I need captions"]) {
    const { readyNow, note } = await find(query, "/mcp");
    assert.deepEqual(readyNow.map((t) => t.id), ["add-captions", "transcribe"], query);
    assert.match(readyNow[1].localCli, /--format srt -o captions\.srt --json$/, query);
    assert.match(note, /^For words shown on the video open add_captions\. .*For an SRT file run localCli/, query);
  }
  for (const [query, id] of [["turn captions into speech", "voice"], ["read my captions aloud", "voice"]]) {
    const { readyNow, note } = await find(query, "/mcp");
    assert.equal(readyNow[0].id, id, query);
    assert.doesNotMatch(note, /add_captions/, query);
  }
});

test("/mcp/claude: catalog search never offers tools outside the edition", async () => {
  for (const query of ["captions", "make a voiceover", "remove a photo background", "label who is speaking"]) {
    const { readyNow, instead } = await find(query, "/mcp/claude");
    for (const hit of [...readyNow, ...(instead ?? [])]) {
      assert.ok(directoryIds.includes(hit.id), `${query} offered ${hit.id}`);
    }
  }
});

test("find_tool keeps the video edit before the captions that depend on it", async () => {
  const query = "Can I cut the ums from my video and then put captions on it for free?";
  const result = await find(query);
  assert.deepEqual(result.readyNow.map(t => t.id), ["edit-video", "add-captions"]);
  assert.deepEqual((await find(query, "/mcp/claude")).readyNow, []);
  for (const onlyCaptions of ["Can I put subtitles directly on my video for free?",
    "Don't cut the ums in my video, then add captions"]) {
    const captions = await find(onlyCaptions);
    assert.equal(captions.readyNow[0].id, "add-captions");
    assert.ok(!captions.readyNow.some(t => t.id === "edit-video"));
  }
  const unsupported = await find("Cut the ums in my video then add captions and save as MOV");
  assert.deepEqual(unsupported.readyNow, []);
  assert.equal(unsupported.unsupported, "file-format");
});

test("existing subtitles cannot be imported into the hosted panel", async () => {
  for (const path of ["/mcp", "/mcp/claude"]) {
    const reply = await find("Can I burn an SRT file into a video for free?", path);
    assert.equal(reply.unsupported, "import-subtitles");
    assert.deepEqual(reply.readyNow, []);
    assert.match(reply.note, /panel/i);
    assert.doesNotMatch(reply.note, /No ToolDrawer tool makes/);
    if (path === "/mcp") assert.match(reply.note, /wordsPath.*timeline/);
    else assert.doesNotMatch(reply.note, /add_captions|wordsPath/);
  }
});

test("translating and retiming subtitles stay unsupported", async () => {
  for (const [query, id] of [["translate an srt file into French", "translate"], ["shift my subtitles two seconds later", "subtitle-timing"]]) {
    const { readyNow, unsupported, note } = await find(query);
    assert.deepEqual([readyNow, unsupported], [[], id], query);
    assert.match(note, /^ToolDrawer can't .*Tell the user ToolDrawer can't do it/);
  }
});

test("Remove Fillers & Pauses answers cuts to what was said, on find_tool and in the site search", async () => {
  const first = async (query) => [(await find(query)).readyNow[0]?.id, rankTools(query, startingTools).tools[0].id];
  for (const query of ["Remove Fillers & Pauses", "remove fillers and pauses", "Edit Video", "remove the ums from my video", "shorten the pauses in my screen recording", "edit my video by deleting words from the transcript",
    "I say um a lot in this video. Can you cut those?", "video editor", "remove fillers", "remove um", "remove-ums", "text based editing"]) {
    assert.deepEqual(await first(query), ["edit-video", "edit-video"], query);
  }
  assert.equal((await find("jump cuts")).readyNow[0]?.id, "edit-video");
  // The same words about sound alone, or for another result, keep their tool.
  for (const [query, id] of [["shorten the pauses in my podcast", "clean-audio"], ["remove background noise from my video", "clean-audio"],
    ["get the words from my video", "transcribe"], ["make subtitles for my mp4", "transcribe"], ["burn subtitles into my video", "add-captions"]]) {
    assert.deepEqual(await first(query), [id, id], query);
  }
});

test("words and ums in sound alone are not sent to the video-only tool", async () => {
  for (const query of ["remove filler words from a voice memo", "cut the ums out of my audio recording", "delete the uhs in interview.mp3",
    "take a sentence out of my voice note", "filler word remover for audio", "cut the ums from this audio clip",
    "remove ums from my podcast", "remove fillers from talk.mp3"]) {
    const { readyNow, unsupported, instead } = await find(query);
    assert.deepEqual([readyNow, unsupported, instead.map((t) => t.id)], [[], "audio-words", ["clean-audio"]], query);
    const site = rankTools(query, startingTools);
    assert.deepEqual([site.matched, site.message], [0, "ToolDrawer can't cut words or ums out of an audio recording."], query);
  }
  // A recording that is a video, and a transcript of sound, keep their tools.
  for (const [query, id] of [["cut the ums from my screen recording", "edit-video"], ["remove the filler words from this mp4 recording", "edit-video"],
    ["remove filler words", "edit-video"], ["transcribe my podcast without filler words", "transcribe"]]) {
    assert.equal((await find(query)).readyNow[0]?.id, id, query);
    assert.equal(rankTools(query, startingTools).tools[0].id, id, query);
  }
});

test("a video job no tool does is not sent to Edit Video", async () => {
  for (const [query, id] of [["add a title to my video", "video-overlay"], ["remove a person from my video", "video-object"],
    ["blur faces in my footage", "video-object"], ["record a video with my webcam", "video-record"], ["cut the last minute off this video", "video-trim"],
    ["play my video backwards", "media-edit"], ["add music to my vlog", "media-edit"], ["delete a sentence from my word document", "document-edit"],
    ["cut a line from my essay", "document-edit"]]) {
    const { readyNow, unsupported } = await find(query);
    assert.deepEqual([readyNow, unsupported], [[], id], query);
  }
  assert.match(rankTools("add music to my vlog", startingTools).message, /^ToolDrawer can't add music/);
  // The site search has fewer rules. It must not call an input match a clear one.
  for (const query of ["stabilize my footage", "make my video black and white", "rotate my mp4"]) {
    assert.match(rankTools(query, startingTools).message, /^No clear match/, query);
  }
});

test("a request with no English words is not presented as a match for everything", async () => {
  for (const query of ["画像の背景を透明にする", "удалить фон с фотографии"]) {
    const { readyNow, unsupported, note } = await find(query);
    assert.deepEqual([readyNow, unsupported], [[], "no-tool"], query);
    assert.match(note, /Search reads English/);
  }
  // Asking what there is still lists everything.
  for (const query of ["", "what tools do you have"]) {
    const all = await find(query);
    assert.equal(all.readyNow.length, ALL.length, query);
    assert.doesNotMatch(all.note, /for this/);
  }
});

test("open_tool accepts the other names people use for a tool", async () => {
  const names = {
    voice: ["Text to Speech", "text-to-speech", "text_to_speech", "tts", "speak", "read-aloud"],
    transcribe: ["speech-to-text", "speech_to_text", "stt", "transcribe-audio"],
    cutout: ["background-remover", "background_remover", "remove-background"],
    "clean-audio": ["clean-up-audio", "clean_up_audio", "denoise", "audio-enhancer"],
    upscale: ["image-upscaler", "photo-upscaler", "image_upscaler"],
    "add-captions": ["add-captions", "video captions", "caption-video"],
    "edit-video": ["video-editor", "video_editor", "edit-by-transcript", "remove-fillers", "remove-um", "remove-ums"],
    "reframe-video": ["auto-reframe", "video_reframer", "vertical-video"],
    "find-moments": ["find-video-moments", "video-search", "highlight-finder"],
    "identify-speakers": ["speaker-diarization", "diarize", "who-spoke-when"],
    "remove-music": ["remove-background-music", "strip-music", "isolate-voice"],
  };
  for (const [id, list] of Object.entries(names)) for (const name of list) assert.equal((await open(name)).tab, id, name);
  // Every display, former and call name, in any spelling, on this server and in the CLI's hints.
  for (const { id, name, mcpToolName } of TOOLS_CATALOG) {
    for (const known of [name, mcpToolName, ...(FORMER_NAMES[id] ?? [])]) {
      for (const spelled of [known, known.replace(/[ _]/g, "-"), known.replace(/[ -]/g, "_").toLowerCase()]) {
        assert.equal(getToolById(spelled)?.id, id, spelled);
      }
    }
  }
  // The published package has the eight released tools and still lacks the three development-only commands.
  assert.deepEqual(ALL.filter((id) => !LOCAL_CLI_EXAMPLES[id]).sort(), [...NOT_ON_NPM].sort());
  for (const id of Object.keys(names)) assert.ok(ALL.includes(id), id);
  for (const { id, name, mcpToolName } of TOOLS_CATALOG) {
    for (const known of [id, name, mcpToolName, ...(FORMER_NAMES[id] ?? []), ...(names[id] ?? []), ...(OTHER_NAMES[id] ?? [])]) {
      assert.equal(getToolById(known)?.id, id, `server: ${known}`);
      const hint = suggestCommand(known, { toolsOnly: true });
      assert.equal(getToolById(hint)?.id, id, `CLI: ${known}`);
    }
  }
});

test("a retired tool is explained and never swapped for an unrelated panel", async () => {
  for (const name of ["redact", "extract", "youtube_transcript", "Split Any Song"]) {
    const { status, message, suggestions } = await open(name);
    assert.equal(status, "not_found", name);
    assert.match(message, /^ToolDrawer no longer has /, name);
    assert.deepEqual(suggestions, [], name);
  }
  for (const [name, nearest] of [["audiobook", "voice"], ["caption", "transcribe"], ["grab", "cutout"]]) {
    const { status, message, suggestions } = await open(name);
    assert.equal(status, "not_found", name);
    assert.match(message, /^ToolDrawer no longer has .*Open it only if/, name);
    assert.deepEqual(suggestions.map((s) => s.id), [nearest], name);
  }
  assert.match((await open("caption")).message, /words on a video, use Add Captions\. Speech to Text .*SRT/);
  for (const { id, name, mcpToolName } of [...DRAWERS, ...TOOLS_CATALOG]) {
    for (const known of [id, name, mcpToolName]) assert.equal(retiredTool(known), null, `${known} is live`);
  }
});

test("an unknown tool ID gets the IDs to open instead, the same on both servers", async () => {
  const unknown = await open("canary");
  assert.equal(unknown.status, "not_found");
  assert.match(unknown.message, /suggested IDs, or call find_tool/);
  assert.ok(!JSON.stringify(unknown).includes("canary"));
  assert.deepEqual(unknown.suggestions, TOOLS_CATALOG.map(({ id, mcpToolName }) => ({ id, mcpToolName })));
  assert.deepEqual((await open("canary", "/mcp/claude")).suggestions.map((s) => s.id).sort(), [...directoryIds].sort());
  assert.deepEqual((await open("photo")).suggestions.map((s) => s.id), ["cutout", "upscale"], "near matches come alone");
  for (const id of ["canary", "photo"]) {
    const all = await open(id);
    assert.deepEqual(await open(id, "/mcp/claude"), { ...all, suggestions: all.suggestions.filter((s) => directoryIds.includes(s.id)),
      drawerUrl: "https://tooldrawer.app/claude/home" }, id);
  }
  const redact = await open("redact", "/mcp/claude");
  assert.equal(redact.status, "not_found");
  assert.equal(redact.message, "This tool is unavailable here. Call find_tool to search this directory.");
  assert.deepEqual(redact.suggestions, []);
  assert.ok(!JSON.stringify(redact).includes("Redact"));
});

test("a call by its name on the local server says which call works here", async () => {
  for (const [name, right] of [["speak", "read_aloud"], ["transcribe", "transcribe_audio"], ["clean-audio", "clean_audio"]]) {
    const { error } = await call(name, { inputPath: "/private/canary.wav" });
    assert.equal(error.code, -32602);
    assert.match(error.message, new RegExp(`^Unknown tool\\. On this server the call is ${right}\\.`));
    assert.ok(!error.message.includes("canary"));
  }
  assert.match((await call("transcribe", {})).error.message, /takes no file path.*npx -y tooldrawer transcribe/);
  // The hosted server has no batch. Name the version that does, without repeating a path.
  const { error } = await call("run_batch", { inputs: ["/private/canary"], steps: ["transcribe"], outputDir: "/private/out" });
  assert.equal(error.code, -32602);
  assert.match(error.message, /local server only, in tooldrawer 0\.9\.0 or later\. .*npx -y tooldrawer batch /);
  assert.ok(!error.message.includes("canary"));
  assert.equal((await call("nope", {})).error.message, "Unknown tool. Call tools/list for the tool names.");
});
