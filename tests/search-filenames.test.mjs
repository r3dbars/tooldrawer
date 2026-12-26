import test from "node:test";
import assert from "node:assert/strict";
import { searchFilenames } from "../src/tools/search-filenames.js";
import { searchTools } from "../src/worker/find-tool-search.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

test("a local filename or extension alone gives no job, even in a one-tool scope", () => {
  for (const query of [
    "voice.wav", "  voice.WAV;  ", "read_aloud.wav", "cutout.png!", "remove-music.mp4", ".wav",
    "./add-captions/trim-ums.mp4", "C:\\clips\\transcribe.MOV", "あ/clean-audio.flac",
    "(voice.wav)", "[voice.wav]", "../clean-audio(1).wav",
    '"voice.wav"', "'clean-audio.mp3'", "`upscale.png`", "“./New Files/Add Captions.mp4”",
  ]) {
    for (const scope of [undefined, { transcribe: true }]) {
      const result = searchTools(query, scope);
      assert.equal(result.query, query);
      assert.deepEqual(result.liveMatches, [], query);
      assert.equal(result.boundary?.id, "no-tool", query);
      if (scope) assert.equal(result.totalLive, 1);
    }
  }
  const prefix = "voice.wav".padEnd(512);
  assert.deepEqual(searchTools(prefix + "transcribe"), searchTools(prefix));
});

test("a filename guard preserves quoted instructions, aliases and conversion direction", () => {
  for (const [query, ids] of [
    ['"Transcribe voice.wav"', ["transcribe"]],
    ["“Clean the hiss from take.wav”", ["clean-audio"]],
    ["read_aloud", ["voice"]], ["stt", ["transcribe"]], ["“Clean Up Audio”", ["clean-audio"]],
    ["Convert ./script.txt to output.wav", ["voice"]],
    ["voice.wav to notes.txt", ["transcribe"]],
    ['"./voice.wav to notes.txt"', ["transcribe"]],
    ['"voice.wav" to "notes.txt"', ["transcribe"]],
    ["Convert voice.mp4 to notes.srt then remove the music from the original video", ["transcribe", "remove-music"]],
  ]) assert.deepEqual(searchTools(query).liveMatches.map(t => t.id), ids, query);
});

test("quoted display names with extensions are files while quoted instructions still run", () => {
  for (const tool of TOOLS_CATALOG.filter(t => t.status === "live")) {
    for (const query of [`「${tool.id}.wav」`, `${tool.mcpToolName}.wav；`, `"${tool.name}.mp4"`, `『${tool.name}.MP4』;`]) {
      const r = searchTools(query);
      assert.deepEqual(r.liveMatches, [], query);
      assert.equal(r.boundary?.id, "no-tool", query);
    }
    assert.equal(searchTools(`「${tool.name}」;`).liveMatches[0]?.id, tool.id);
  }
  for (const query of ['"Transcribe audio.wav"', '「Transcribe voice.wav」', '“Transcribe this recording.wav”']) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "transcribe", query);
  }
});

test("local names do not add jobs to a request", () => {
  for (const file of [
    "d301.mp4", "add-captions.mp4", "./voice-over/add_captions.v2.mp4",
    "../clean-audio/remove-ums.mp4", "/tmp/translate/transcribe.mp4",
    "C:\\clips\\reframe-video.mp4", '"./New Files/Add Captions.mp4"',
    '“/drafts/voice over.mp4”', "あ/remove-music.mp4",
    '"Add captions.mp4"', "'Add captions.mp4'", '“Add captions.mp4”', '`remove music.mp4`',
  ]) {
    const query = "Clean the hiss from " + file;
    const result = searchTools(query);
    assert.equal(result.query, query);
    assert.equal(result.liveMatches[0]?.id, "clean-audio", file);
  }
});

test("keep each input and target format in order, including explicit extensions", () => {
  for (const [query, expected] of [
    ["Turn script.txt into exports/transcribe.WAV.", "Turn txt into WAV."],
    ["turn transcribe.wav into ./tts.txt", "turn wav into txt"],
    ["Convert noise.wav to .mp3", "Convert wav to .mp3"],
    ["make add-captions.mp4 vertical", "make mp4 vertical"],
    ["clips/voice.mp4→notes.txt", "mp4→txt"],
    ["take.webm->out.srt", "webm->srt"],
    ["(remove-ums.mov), then take-02.mp4!", "(mov), then mp4!"],
  ]) assert.equal(searchFilenames(query), expected);
  const first = q => searchTools(q).liveMatches[0]?.id;
  assert.equal(first("Turn script.txt into exports/transcribe.WAV"), "voice");
  assert.equal(first("turn tts.wav into read-aloud.txt"), "transcribe");
  assert.equal(first("make add-captions.mp4 vertical"), "reframe-video");
});

test("a filename cannot hide an unsupported conversion", () => {
  for (const [query, reason] of [
    ["Convert ./speech-to-text/sample.wav to read-aloud.mp3", "media-format"],
    ["Convert ./upscale/headshot.jpg to cutout.png", "image-format"],
    ["Turn remove-noise.pdf into exports/transcribe.docx", "word-file"],
  ]) {
    const result = searchTools(query);
    assert.deepEqual(result.liveMatches, [], query);
    assert.equal(result.boundary?.id, reason, query);
    assert.equal(result.query, query);
  }
});

test("leave ordinary prose, tool names, web addresses and unknown extensions alone", () => {
  for (const query of [
    "Remove background music. Keep the voice.", "speech-to-text", "read_aloud",
    "I need 1.5 seconds between clips.", "Keep .mp3 or .wav", "file.mp4.exe",
    "My script is in the remove-background folder.", "read 'text-to-speech' aloud",
    "https://example.com/remove-ums.mp4?out=voice.txt", 'Read "www.example.com/script.txt"',
    "Transcribe https://example.com/remove-music.mp4", "Contact editor@example.com",
    "", undefined, null,
  ]) assert.equal(searchFilenames(query), query);
});

test("an explicit target shape can use a source shape without importing the filename's action", () => {
  for (const [query, expected] of [
    ["transcribe-wide.mov to 9:16", "wide mov to 9:16"],
    ["./mix/clean-audio_1920x1080.webm to vertical", "1920x1080 webm to vertical"],
    ["./transcribe/voice-over-landscape.mp4 to portrait", "landscape mp4 to portrait"],
  ]) {
    assert.equal(searchFilenames(query), expected);
    assert.equal(searchTools(query).liveMatches[0]?.id, "reframe-video");
  }
  const reverse = "captions-portrait.mp4 to landscape";
  assert.equal(searchFilenames(reverse), "portrait mp4 to landscape");
  assert.deepEqual(searchTools(reverse).liveMatches, []);
  assert.equal(searchFilenames("Transcribe vertical.mov to text"), "Transcribe mov to text");
});

test("raw requests distinguish local paths, web addresses and output formats", () => {
  for (const query of [
    'Transcribe "https://example.com/add-captions.mp4"',
    "Transcribe https://example.com/voice-over.mp3?source=audio.mp3",
    "Transcribe www.example.com/remove-music.mp4",
  ]) assert.equal(searchTools(query).boundary?.id, "web-media");
  assert.equal(searchTools('Convert "text to speech.mp3" to "read aloud.wav"').boundary?.id, "media-format");
  assert.equal(searchTools("Transcribe add-captions.mp4 and export as .mp3").boundary?.id, "file-format");
  assert.equal(searchTools("Read 'clean up audio.txt' aloud").liveMatches[0]?.id, "voice");
  assert.equal(searchTools("Remove background music. Keep the voice.").liveMatches[0]?.id, "remove-music");
});

test("limit the raw request before masking or echoing it", () => {
  const prefix = 'Clean the hiss from "Add captions.mp4"'.padEnd(512, " ");
  const result = searchTools(prefix + "translate this private-suffix".repeat(500));
  assert.equal(result.query, prefix);
  assert.deepEqual(result, searchTools(prefix));
  assert.equal(result.liveMatches[0]?.id, "clean-audio");
  for (const path of [
    "/add-captions/" + "p".repeat(800) + ".mp4",
    '"remove music ' + "p".repeat(800) + '.mp4"',
    "C:\\add-captions\\" + "p".repeat(800) + ".mp4",
    "./" + "p".repeat(430) + "/add-captions.mp4",
  ]) {
    const query = "Clean the hiss from " + path;
    const found = searchTools(query);
    assert.equal(found.query, query.slice(0, 512));
    assert.equal(found.liveMatches[0]?.id, "clean-audio");
  }
});

test("scope, exact lookups and browse keep the catalog contract", () => {
  const scope = { "clean-audio": true, "add-captions": true };
  const query = "  Clean the hiss from ./add-captions.mp4  ";
  const found = searchTools(query, scope);
  assert.equal(found.query, query);
  assert.equal(found.liveMatches[0].id, "clean-audio");
  assert.equal(found.totalLive, 2);
  assert.equal(found.totalCatalog, 2);
  assert.ok(searchTools(query, { transcribe: true }).liveMatches.every(t => t.id === "transcribe"));
  for (const tool of TOOLS_CATALOG.filter(t => t.status === "live")) {
    const exact = "  " + tool.mcpToolName.toUpperCase() + "  ";
    const result = searchTools(exact);
    assert.deepEqual(result.liveMatches, [tool]);
    assert.equal(result.query, exact);
  }
  for (const input of [undefined, null, "", "  ", "what tools are available"]) {
    const result = searchTools(input, scope);
    assert.equal(result.query, input ?? "");
    assert.deepEqual(result.liveMatches.map(t => t.id).sort(), Object.keys(scope).sort());
  }
});
