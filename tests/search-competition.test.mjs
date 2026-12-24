import test from "node:test";
import assert from "node:assert/strict";
import { searchWith, searchTools } from "../src/worker/find-tool-search.js";
import { modelRanker } from "../src/tools/search-model.js";
import { buildModel, TRAINING_SETS } from "../scripts/build-search-model.mjs";

test("an image without a background means cutout, while background noise means audio cleanup", () => {
  for (const query of ["photo without background", "product image without a background", "logo without the background"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "cutout", query);
  }
  for (const query of ["a recording without background noise", "a voice memo without a background hum"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "clean-audio", query);
  }
  assert.equal(searchTools("a job without background checks").liveMatches.length, 0);
});

test("a competing catalog result can win without training on its request", () => {
  const rank = modelRanker(buildModel(TRAINING_SETS.filter(s => s !== "dev-4")));
  const q = "Remove the background from my headshot photo";
  assert.equal(searchWith(rank)(q).liveMatches[0].id, "cutout");
});

test("a weak model lead cannot turn a file name into a supported action", () => {
  const q = "Recreate this screenshot";
  const search = (lead) => searchWith(() => [
    { id: "cutout", score: lead },
    { id: "upscale", score: 0 },
    { id: "unsupported", score: -10 },
  ])(q);
  assert.equal(search(0.5).boundary.id, "no-tool");
  assert.equal(search(2).liveMatches[0].id, "cutout");
  assert.equal(searchTools(q).liveMatches.length, 0);
});

test("paired conversion terms distinguish spoken output from written output", () => {
  for (const [query, expected] of [
    ["Generate a narration from my short script", "voice"],
    ["Give me an audio file of somebody reading the safety notice", "voice"],
    ["Convert the voice track to text", "transcribe"],
    ["Pull text from an MP3", "transcribe"],
    ["Improve clarity in an old speech recording", "clean-audio"],
    ["Increase pixel count on a small jpeg", "upscale"],
  ]) assert.equal(searchTools(query).liveMatches[0]?.id, expected, query);
  assert.equal(searchTools("Turn this audio into a Word document").boundary?.id, "word-file");
  assert.equal(searchTools("Render the guitar tab into a recording").liveMatches.length, 0);
});

test("a spoken topic needs timed text while a visible subject needs video search", () => {
  for (const query of [
    "Locate the moment they discuss costs in this video",
    "Find the timestamps where the host mentioned rent in this podcast",
    "Find the moment in this video when she said hello",
  ]) {
    const ids = searchTools(query).liveMatches.map(t => t.id);
    assert.equal(ids[0], "transcribe", query);
    assert.ok(!ids.includes("find-moments"), query);
  }
  for (const query of [
    "Find the timestamp where the sign says stop",
    "Search frames of my MP4 for a zebra",
    "Find all frames matching this photo in my video",
  ]) assert.equal(searchTools(query).liveMatches[0]?.id, "find-moments", query);
  assert.equal(searchTools("Export every frame of my video").boundary?.id, "media-edit");
});

test("a noise source disambiguates a dropped final e", () => {
  for (const query of ["fan nois in a voice memo", "background nois in my voice clip"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "clean-audio", query);
  }
});

test("background cleanup depends on what is being removed", () => {
  for (const noise of ["hiss", "chatter", "static", "buzz"]) {
    assert.equal(searchTools("remove background " + noise).liveMatches[0]?.id, "clean-audio", noise);
  }
  assert.equal(searchTools("remove background music from my clip").liveMatches[0]?.id, "remove-music");
  assert.equal(searchTools("remove background from a photo").liveMatches[0]?.id, "cutout");
});

test("playable written notes point to speech synthesis", () => {
  assert.equal(searchTools("notes I can play in the car").liveMatches[0]?.id, "voice");
  assert.equal(searchTools("notes we can listen to").liveMatches[0]?.id, "voice");
});

test("speaker changes need a speaker timeline even when the input is video", () => {
  for (const query of [
    "Find timestamps where a new person starts talking in this recording",
    "Find the moments when the speaker changes in my video",
  ]) assert.deepEqual(searchTools(query).liveMatches.map(t => t.id), ["identify-speakers"], query);
});

test("taking music off existing narration is separation", () => {
  for (const query of ["take the backing track off my narration", "take the piano track out of my voiceover",
    "take the music off my narration", "remove the guitar track from my narration"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "remove-music", query);
  }
});

test("transcription and speaker labels keep both jobs in the requested order", () => {
  for (const query of ["Transcribe this interview and label each speaker", "Transcribe the recording with speaker labels"]) {
    assert.deepEqual(searchTools(query).liveMatches.slice(0, 2).map(t => t.id), ["transcribe", "identify-speakers"], query);
  }
  for (const query of ["Label each speaker then transcribe the recording", "Do not transcribe this, just label each speaker"]) {
    assert.equal(searchTools(query).liveMatches[0]?.id, "identify-speakers", query);
  }
});
