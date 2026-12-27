import test from "node:test";
import assert from "node:assert/strict";
import { DRAWERS } from "../src/tools/drawers.js";

// Build an independent catalog in this test process before the Worker takes
// its frozen copy. Leave the real word model unchanged.
const additions = [
  ["Steady Camera", "Video", "Correct handheld jitter in a movie.", "stabilize shaky jitter"],
  ["Reduce Document Size", "PDF", "Downsample embedded images in a PDF.", "shrink compress smaller"],
  ["Remove Scenery", "Video", "Erase the background behind a person in a video.", "background remove"],
  ["Restore Detail", "Images", "Correct motion blur in a photo.", "shaky blur stabilize"],
  ["Filter Microphone Pops", "Audio", "Suppress plosive bursts in audio.", "pops plosive microphone"],
  ["Remux AVI to MP4", "Video", "Convert AVI to MP4 video.", "avi mp4 convert video remux"],
  ["Remux MP4 to AVI", "Video", "Convert MP4 to AVI video.", "avi mp4 convert video remux"],
  ["Remux AVI to MOV", "Video", "Convert AVI to MOV.", "avi mov convert video remux"],
  ["Turn Pages", "PDF", "Rotate PDF pages clockwise.", "rotate orientation"],
  ["Prune Pages", "PDF", "Delete pages from a PDF.", "delete pages remove"],
  ["Shift Cues", "Text", "Shift SRT subtitle timings forward or back.", "shift cues srt subtitle", ".vtt,.srt"],
  ["Format JSON", "Text", "Pretty-print and validate JSON locally.", "json validate pretty lint", undefined,
    { examplePrompt: "Validate and pretty-print this messy API payload locally" }],
  ["Trim Dead Air", "Audio", "Cut silent gaps from an audio clip.", "silence dead air gaps trim pause audio"],
  ["Detect Tempo", "Audio", "Measure the beats per minute and musical key of an audio track.", "bpm tempo key beat music detect"],
  ["Identify Language", "Audio", "Detect which language is spoken in an audio clip.", "language spoken detect identify audio clip"],
  ["Trace Image to SVG", "Images", "Trace a raster logo into SVG paths.", "vectorize svg trace logo png icon"],
  ["Remove Unwanted Object", "Images", "Paint over a stray person, wire or blemish in a photo.", "erase object remove inpaint person photo"],
  ["Denoise Low-Light Photo", "Images", "Reduce grain in high-ISO night photos.", "denoise grain iso night noisy low-light"],
  ["Replace Video Sound", "Video", "Swap the audio track on a video.", "replace audio mux sync dub soundtrack video mp4"],
].map(([name, category, tagline, tags, accept, extra]) => ({
  id: name.toLowerCase().replaceAll(" ", "-"), mcpToolName: name.toLowerCase().replaceAll(" ", "_"),
  name, category, tagline, accept, tags: tags.split(" "), status: "live",
  ...extra,
}));
DRAWERS.push(...additions);
const { searchTools, searchWith } = await import("../src/worker/find-tool-search.js");
DRAWERS.splice(-additions.length);
const [steady, reduce, scenery, detail, filter, toMP4, toAVI, toMOV, rotate, prune, shift,
  formatJson, trimDeadAir, detectTempo, identifyLanguage, vectorize, eraseObject, nightPhoto, replaceSound] = additions;

test("an operation in the listing's tags can retire a stale rule only in scope", () => {
  const query = "Stabilize my shaky video";
  const scope = { [steady.id]: true, [detail.id]: true };
  assert.equal(searchTools(query, scope).liveMatches[0]?.id, steady.id);
  delete scope[steady.id];
  assert.equal(searchTools(query, scope).boundary?.id, "media-edit");
  assert.equal(searchTools(query).liveMatches[0]?.id, steady.id);
});

test("the requested medium and any other refusal still matter", () => {
  assert.equal(searchTools("Shrink a PDF for me").liveMatches[0]?.id, reduce.id);
  for (const q of ["Shrink my MP4", "Shrink this PDF and translate it", "Compress the PDF and unlock it"]) {
    assert.deepEqual(searchTools(q).liveMatches, [], q);
  }
});

test("an incidental subject in the listing is not an edit target", () => {
  assert.equal(searchTools("Remove the background from my video").liveMatches[0]?.id, scenery.id);
  assert.deepEqual(searchTools("Remove a person from my video").liveMatches, []);
  assert.deepEqual(searchTools("Blur the background in a video").liveMatches, []);
});

test("two specific job terms can outweigh a broad model choice", () => {
  const search = searchWith(() => [{ id: "clean-audio", score: 50 }, { id: filter.id, score: 0 }]);
  const result = search("Filter the microphone pops from my audio");
  assert.equal(result.liveMatches[0]?.id, filter.id);
  assert.equal(result.liveMatches.filter(t => t.id === filter.id).length, 1);
});

test("browse, exact names and no available tools retain the catalog result", () => {
  const search = searchWith(() => assert.fail("unnecessary model call"));
  assert.equal(search(steady.name).liveMatches[0].id, steady.id);
  assert.equal(search("", { [detail.id]: true }).liveMatches[0].id, detail.id);
  assert.deepEqual(search("what tools are available", {}).liveMatches, []);
});

test("only the runner-up can provide the requested conversion direction", () => {
  let calls = 0;
  const search = searchWith(() => {
    calls++;
    return [{ id: toMP4.id, score: 50 }, { id: toAVI.id, score: 0 }];
  });
  assert.equal(search("Convert MP4 to AVI").liveMatches[0]?.id, toAVI.id);
  assert.equal(calls, 1);
  assert.deepEqual(search("Convert AVI to MP4").liveMatches.map(t => t.id), [toMP4.id]);
  assert.deepEqual(search("Convert MP4 to AVI", { [toMP4.id]: true }).liveMatches, []);
  assert.deepEqual(search("Convert AVI to MP4 and translate it").liveMatches, []);
  assert.equal(calls, 4);
});

test("the first action and its input must both belong to the same job", () => {
  for (const mode of ["agrees", "disagrees", "missing"]) {
    const search = searchWith(() => {
      const other = { id: "unsupported", score: 1 };
      const newer = { id: reduce.id, score: mode === "agrees" ? 10 : 0 };
      return mode === "missing" ? [other] : [other, newer].sort((a, b) => b.score - a.score);
    });
    assert.equal(search("Compress a PDF").liveMatches[0]?.id, reduce.id);
    for (const q of ["Compress an MP3 referenced in a PDF", "Rotate the PDF and compress my audio"]) {
      assert.deepEqual(search(q).liveMatches, [], q);
    }
  }
});

test("a shared target cannot reverse the requested edit", () => {
  const scope = { [scenery.id]: true };
  assert.equal(searchTools("remove the background from my video", scope).liveMatches[0]?.id, scenery.id);
  assert.deepEqual(searchTools("add a background to my video", scope).liveMatches, []);
});

test("a conversion and an independent edit of the source retain both tools in order", () => {
  for (const [query, follow] of [
    ["Convert video to SRT then remove the humming noise", "clean-audio"],
    ["Make VTT from my MP4 then remove the ums", "edit-video"],
    ["Make SRT from my audio then remove the backing music", "remove-music"],
  ]) {
    const result = searchTools(query);
    assert.equal(result.query, query);
    assert.deepEqual(result.liveMatches.map(t => t.id), ["transcribe", follow], query);
    assert.deepEqual(searchTools(query, { transcribe: true, cutout: true }).liveMatches, []);
    assert.deepEqual(searchTools(query, { [follow]: true }).liveMatches, []);
  }
  for (const query of [
    "Convert a PNG to SRT then clean up the audio",
    "Make VTT from my video then translate it",
    "Convert an AVI to MP4 then to MOV",
    "Convert audio to SRT then find visual moments",
  ]) assert.deepEqual(searchTools(query).liveMatches, [], query);
});

test("a subsequent format change uses the result as its input", () => {
  const result = searchTools("Convert AVI to MP4 then back to AVI");
  assert.deepEqual(result.liveMatches.map(t => t.id), [toMP4.id, toAVI.id]);
});

test("the second format may have a purpose, a polite ending or an alternative", () => {
  for (const suffix of ["to MOV please", "to MOV for editing", "to MOV or MKV", "to MKV or MOV"]) {
    const q = "Convert MP4 to AVI then " + suffix;
    assert.deepEqual(searchTools(q).liveMatches.map(t => t.id), [toAVI.id, toMOV.id], q);
    assert.deepEqual(searchTools(q, { [toAVI.id]: true }).liveMatches, [], q);
    assert.deepEqual(searchTools(q, { [toMOV.id]: true }).liveMatches, [], q);
  }
  for (const suffix of ["to MKV for editing", "to MOV and MKV", "to MOV then to MKV", "to MOV and translate it"]) {
    assert.deepEqual(searchTools("Convert MP4 to AVI then " + suffix).liveMatches, [], suffix);
  }
});

test("two PDF operations each need a scoped tool, in the requested order", () => {
  for (const [q, ids] of [
    ["Delete pages and rotate the PDF", [prune.id, rotate.id]],
    ["Rotate my PDF and delete pages", [rotate.id, prune.id]],
  ]) {
    assert.deepEqual(searchTools(q).liveMatches.map(t => t.id), ids);
    for (const id of ids) assert.deepEqual(searchTools(q, { [id]: true }).liveMatches, []);
  }
  assert.deepEqual(searchTools("Rotate my PDF and save it").liveMatches.map(t => t.id), [rotate.id]);
});

test("an optional transcript cannot substitute for a required recording", () => {
  const prefix = "Convert my video to SRT then ";
  for (const action of ["shorten pauses", "remove the background music", "identify speakers"]) {
    const result = searchTools(prefix + action + " in the resulting subtitle file only");
    assert.deepEqual(result.liveMatches, [], action);
  }
  assert.deepEqual(searchTools(prefix + "shift cues in the resulting SRT file").liveMatches.map(t => t.id),
    ["transcribe", shift.id]);
});

test("mentioning a protected subtitle does not change the media being edited", () => {
  const prefix = "Convert my MP4 to VTT then remove the background music ";
  for (const action of [
    "from my original video, not the resulting VTT",
    "from the MP4 without changing the generated subtitle file",
    "from my recording and leave the output alone",
    "from the original video with the exported VTT as a reference",
    "from the video, leaving the generated VTT untouched",
  ]) {
    const q = prefix + action;
    assert.deepEqual(searchTools(q).liveMatches.map(t => t.id), ["transcribe", "remove-music"], q);
    assert.deepEqual(searchTools(q, { transcribe: true, "clean-audio": true }).liveMatches, [], q);
  }
});

test("a reference to the recording or its audio keeps the original video format", () => {
  const prefix = "Convert my MP4 to SRT then shorten pauses ";
  for (const q of ["in the recording", "from the audio and leave the generated SRT alone"]) {
    assert.deepEqual(searchTools(prefix + q).liveMatches.map(t => t.id), ["transcribe", "edit-video"]);
    assert.deepEqual(searchTools(prefix + q, { transcribe: true, "clean-audio": true }).liveMatches, []);
  }
});

test("a protected file cannot supply a missing editor or cancel another request", () => {
  const q = "Convert my MP4 to VTT then identify speakers in the original video (keep the generated VTT untouched)";
  assert.deepEqual(searchTools(q, { transcribe: true, cutout: true }).liveMatches, []);
  assert.deepEqual(searchTools(q).liveMatches.map(t => t.id), ["transcribe", "identify-speakers"]);
  assert.deepEqual(searchTools(q + " and translate it").liveMatches, []);
});

test("an explicit subtitle edit needs a tool that can operate on that file alone", () => {
  const prefix = "Convert my video to SRT then ";
  for (const target of [
    "only on my saved SRT", "from the .SRT alone", "in the exported subtitle file",
    "not on the video, only on the saved SRT", "from the SRT, not the original video", "exclusively in that subtitle track",
  ]) {
    const q = prefix + "remove background music " + target;
    assert.deepEqual(searchTools(q).liveMatches, [], q);
  }
  const edit = prefix + "shift cues in the saved SRT only";
  assert.deepEqual(searchTools(edit).liveMatches.map(t => t.id), ["transcribe", shift.id]);
  assert.deepEqual(searchTools(edit, { transcribe: true, "identify-speakers": true }).liveMatches, []);
});

test("inferring the source of an edit must not hide a request to discard that source", () => {
  for (const format of ["SRT", "VTT"]) {
    const prefix = "Convert my video to " + format + " then ";
    for (const [edit, deletion, id] of [
      ["remove the backing music", "erase the source", "remove-music"],
      ["remove the ums", "trash the original file", "edit-video"],
      ["remove the humming noise", "delete the input file", "clean-audio"],
    ]) {
      for (const q of [prefix + deletion, prefix + edit + " and " + deletion]) {
        const result = searchTools(q);
        assert.deepEqual(result.liveMatches, [], q);
        assert.ok(result.boundary, q);
      }
      const keep = prefix + edit + " and do not " + deletion;
      assert.deepEqual(searchTools(keep).liveMatches.map(t => t.id), ["transcribe", id], keep);
    }
    const content = prefix + "delete the music from my original video";
    assert.deepEqual(searchTools(content).liveMatches.map(t => t.id), ["transcribe", "remove-music"]);
  }
});

test("a listing that shares a job-class word does not retire a different job", () => {
  assert.equal(formatJson.examplePrompt.includes("API"), true);
  assert.equal(searchTools("regex to validate an email address").boundary?.id, "code");
  assert.equal(searchTools("identify the name of the song playing in this audio clip").boundary?.id, "make-audio");
  assert.equal(searchTools("change my recorded voice to sound like a deep robot voice changer").boundary?.id, "make-audio");
  assert.ok(!searchTools("regex to validate an email address").liveMatches.some((t) => t.id === formatJson.id));
  assert.ok(!searchTools("identify the name of the song playing in this audio clip").liveMatches.some((t) => t.id === identifyLanguage.id));
});

test("the words of this request must still describe the job a listing retires", () => {
  assert.equal(searchTools("detect the BPM and musical key of a track").liveMatches[0]?.id, detectTempo.id);
  assert.equal(searchTools("remove dead air between sentences in a wav").liveMatches[0]?.id, trimDeadAir.id);
  assert.equal(searchTools("remove a photobomber from my vacation picture").liveMatches[0]?.id, eraseObject.id);
  assert.equal(searchTools("erase power lines from a sunset photo").liveMatches[0]?.id, eraseObject.id);
  assert.equal(searchTools("take a sentence out of my voice note").boundary?.id, "audio-words");
});

test("a conversion through a labeled file still needs the requested direction", () => {
  assert.deepEqual(searchTools("convert svg logo to png at 512x512").liveMatches, []);
  assert.equal(searchTools("convert a png logo into vector svg").liveMatches[0]?.id, vectorize.id);
});

test("general questions stay refused when no file is in the request", () => {
  assert.equal(searchTools("give me a vegetarian lasagna recipe for 6 people").boundary?.id, "question");
  assert.equal(searchTools("usd to eur exchange rate today").boundary?.id, "question");
  assert.equal(searchTools("what's the pound to yen fx quote this afternoon").boundary?.id, "question");
});

test("a proofreading listing does not cover composing a letter", () => {
  assert.equal(searchTools("write a cover letter for a museum internship").boundary?.id, "writing");
  assert.equal(searchTools("draft a thank-you letter after an interview").boundary?.id, "writing");
});

test("a rare tag word is not a job match for an unrelated request", () => {
  assert.equal(nightPhoto.tags.includes("night"), true);
  const hotel = searchTools("find a hotel near the convention center under $150/night");
  assert.deepEqual(hotel.liveMatches, []);
  assert.ok(hotel.boundary);
  assert.ok(!hotel.liveMatches.some((t) => t.id === nightPhoto.id));
});

test("dubbing into another language stays translation, while replacing a track does not", () => {
  assert.equal(searchTools("dub an English training video into German with lip sync").boundary?.id, "translate");
  assert.equal(searchTools("dub a new voiceover wav onto an mp4 video").liveMatches[0]?.id, replaceSound.id);
});
