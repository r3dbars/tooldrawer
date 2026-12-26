import test from "node:test";
import assert from "node:assert/strict";
import { searchFilenames } from "../src/tools/search-filenames.js";
import { searchTools } from "../src/worker/find-tool-search.js";
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";

test("local names do not add jobs to a request", () => {
  for (const file of [
    "d301.mp4", "add-captions.mp4", "./voice-over/add_captions.v2.mp4",
    "../clean-audio/remove-ums.mp4", "/tmp/translate/transcribe.mp4",
    "C:\\clips\\reframe-video.mp4", '"./New Files/Add Captions.mp4"',
    '“/drafts/voice over.mp4”', "あ/remove-music.mp4",
  ]) {
    const query = searchFilenames("Clean the hiss from " + file);
    assert.equal(query, "Clean the hiss from mp4", file);
    assert.equal(searchTools(query).liveMatches[0]?.id, "clean-audio", file);
    const picker = rankTools(query, startingTools);
    assert.equal(picker.message, "", file);
    assert.equal(picker.tools[0].id, "clean-audio", file);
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
  const first = q => searchTools(searchFilenames(q)).liveMatches[0]?.id;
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
    const q = searchFilenames(query);
    const result = searchTools(q);
    assert.deepEqual(result.liveMatches, [], query);
    assert.equal(result.boundary?.id, reason, query);
    assert.ok(rankTools(q, startingTools).message, query);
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
    const q = searchFilenames(query);
    assert.equal(q, expected);
    assert.equal(searchTools(q).liveMatches[0]?.id, "reframe-video");
  }
  const reverse = searchFilenames("captions-portrait.mp4 to landscape");
  assert.equal(reverse, "portrait mp4 to landscape");
  assert.deepEqual(searchTools(reverse).liveMatches, []);
  assert.equal(searchFilenames("Transcribe vertical.mov to text"), "Transcribe mov to text");
});
