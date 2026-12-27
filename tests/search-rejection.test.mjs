import test from "node:test";
import assert from "node:assert/strict";
import { getToolById, NO_TOOL } from "../src/worker/catalog.js";
import { conversionRequest, rejectUnsupported } from "../src/worker/search-rejection.js";

// Stand-ins describe the available operations, with no tool IDs or training.
const gif = { name: "Convert video to GIF", tagline: "Export a looping GIF.", accept: "video/*" };
const reader = { name: "Scan QR codes", tagline: "Read a QR code in an image.", accept: "image/*" };
const blur = { name: "Blur faces", tagline: "Blur each face in a photo.", accept: "image/*" };
const pdf = { name: "Compress PDF", tagline: "Shrink a PDF file.", accept: "application/pdf" };
const unsupported = [{ id: "unsupported", score: 10 }];
const offer = (...liveMatches) => ({ liveMatches, strongCatalog: true });

test("format names and a strong match do not imply support for the reverse operation", () => {
  const result = offer(gif);
  assert.deepEqual(conversionRequest("convert svg logo to png"), ["svg", "png"]);
  for (const q of ["Convert a GIF into a video", "Make a movie from my GIF", "video to MKV",
    "convert svg logo to png"]) {
    assert.equal(rejectUnsupported(q, result, []), true, q);
  }
  for (const q of ["video to gif", "Make a looping GIF from my movie", "Turn my MP4 into a GIF"]) {
    assert.equal(rejectUnsupported(q, result, unsupported), false, q);
  }
  const reverse = { name: "GIF to video", tagline: "Turn a GIF into an MP4.", accept: "image/*" };
  assert.equal(rejectUnsupported("GIF to video", offer(gif, reverse), unsupported), false);
});

test("only the offered tools can satisfy an explicit creation request", () => {
  const q = "Please make a QR code for a poster";
  const writer = { name: "Generate QR code", tagline: "Create a code for a link." };
  assert.equal(rejectUnsupported(q, offer(reader), []), true);
  assert.equal(rejectUnsupported(q, offer(writer, reader), unsupported), false);
  assert.equal(rejectUnsupported("Read this QR code", offer(reader), unsupported), false);
  assert.equal(rejectUnsupported("Add echo to my recording", offer(getToolById("clean-audio")), []), true);
});

test("a matching action needs the right object and input", () => {
  for (const q of ["Blur faces in my video", "Blur the image background", "Swap faces in my photo"]) {
    assert.equal(rejectUnsupported(q, offer(blur), []), true, q);
  }
  assert.equal(rejectUnsupported("Blur a face in the photo", offer(blur), unsupported), false);
  assert.equal(rejectUnsupported("Merge my PDF files", offer(pdf), []), true);
  assert.equal(rejectUnsupported("Compress this photo", offer(pdf), unsupported), true);
  assert.equal(rejectUnsupported("Compress a PDF", offer(pdf), unsupported), false);
  const proofread = { name: "Check spelling", tagline: "Find typos in a draft." };
  assert.equal(rejectUnsupported("Write a cover letter", offer(proofread), unsupported), true);
});

test("preserve browse, existing boundaries, exclusions and requests about spoken content", () => {
  assert.equal(rejectUnsupported("GIF to video", { boundary: NO_TOOL, liveMatches: [] }, []), false);
  for (const [q, id] of [
    ["", "voice"], ["What tools are available?", "voice"], ["Text to Speech", "voice"],
    ["Add echo reduction to my audio", "clean-audio"], ["Clean my audio, do not add echo", "clean-audio"],
    ["Make a QR code bigger", "upscale"], ["Transcribe the part where I say add echo", "transcribe"],
    ["Enlarge this picture without a face swap", "upscale"],
  ]) assert.equal(rejectUnsupported(q, offer(getToolById(id)), unsupported), false, q);
});

test("conversions need the right input and a scoped tool for each subsequent target", () => {
  const toAvi = { name: "Video converter", tagline: "Convert MP4 to AVI." };
  const toMov = { name: "AVI to MOV", tagline: "Export a movie." };
  assert.deepEqual(conversionRequest("Please convert MP4 to AVI then to MOV"), ["mp4", "avi"]);
  assert.equal(conversionRequest("Remove noise then convert WAV to MP3"), null);
  const first = offer(toAvi);
  const both = [toMov, toAvi];
  for (const q of ["MP4 to AVI then MOV", "MP4 to AVI then to MOV for editing", "Turn an MP4 into AVI then to MOV",
    "Convert MP4 to AVI and then convert it to MOV", "MP4 to AVI then AVI to MOV"]) {
    assert.equal(rejectUnsupported(q, first, []), true, q);
    assert.equal(rejectUnsupported(q, first, [], both), false, q);
    assert.equal(rejectUnsupported(q, offer(toMov), [], both), true, q);
  }
  for (const q of ["MP4 to AVI", "MP4 to AVI or MOV", "MP4 to MOV or AVI",
    "Convert MP4 to AVI then send it to the editor", "MP4 to AVI and optionally to MOV"]) {
    assert.equal(rejectUnsupported(q, first, []), false, q);
  }
  assert.equal(rejectUnsupported("Convert MKV to AVI", first, []), true);
  const audio = { name: "Convert WAV to FLAC", tagline: "Save an audio file." };
  assert.equal(rejectUnsupported("MP4 to AVI then convert WAV to FLAC", first, [], [toAvi, audio]), false);
  assert.equal(rejectUnsupported("MP4 to AVI then MOV then WEBM", first, [], both), true);
});

test("an audio and video transcriber cannot convert images to timed subtitles", () => {
  const transcription = offer(getToolById("transcribe"));
  for (const source of ["PNG", "image", "JPG", "PDF", "photo"]) {
    assert.equal(rejectUnsupported(`Convert ${source} to SRT`, transcription, []), true, source);
  }
  for (const source of ["MP4", "audio", "WAV", "video"]) {
    assert.equal(rejectUnsupported(`Convert ${source} to VTT`, transcription, []), false, source);
  }
});

test("viewing metadata and stripping metadata require separate capabilities", () => {
  const strip = { name: "Photo privacy", tagline: "Strip GPS metadata from a photo." };
  const view = { name: "Show EXIF", tagline: "Read GPS coordinates from an image." };
  for (const [q, expected, wrong] of [
    ["Show me the GPS metadata in this picture", view, strip],
    ["Read the EXIF data from my photo", view, strip],
    ["Remove GPS metadata from this photo", strip, view],
  ]) {
    assert.equal(rejectUnsupported(q, offer(wrong), []), true, q);
    assert.equal(rejectUnsupported(q, offer(expected), unsupported), false, q);
  }
  assert.equal(rejectUnsupported("Strip GPS metadata from my PDF", offer(strip), []), true);
});

test("a PDF editor must cover the requested actions in order, alone or together", () => {
  const rotate = { name: "Page turner", tagline: "Rotate PDF pages clockwise." };
  const remove = { name: "Page remover", tagline: "Delete pages from a PDF." };
  const both = [rotate, remove];
  for (const q of ["Rotate the PDF and delete pages", "Rotate this PDF then remove the last page"]) {
    assert.equal(rejectUnsupported(q, offer(rotate), []), true, q);
    assert.equal(rejectUnsupported(q, offer(rotate), [], both), false, q);
    assert.equal(rejectUnsupported(q, offer(remove), [], both), true, q);
  }
  assert.equal(rejectUnsupported("Delete pages and rotate the PDF", offer(remove), [], both), false);
  assert.equal(rejectUnsupported("Rotate the PDF and archive my source file", offer(rotate), []), false);
  assert.equal(rejectUnsupported("Compress my PDF and sign it", offer(pdf), []), true);
  assert.equal(rejectUnsupported("Rotate my PDF and compress my audio", offer(rotate, pdf), []), true);
  assert.equal(rejectUnsupported("Shrink my PDF and crop an image", offer(pdf), []), true);
  const crop = { name: "Crop a photo", tagline: "Crop an image into a square." };
  assert.equal(rejectUnsupported("Shrink my PDF and crop an image", offer(pdf), [], [pdf, crop]), false);
});

test("making an existing image transparent or larger is different from creating its subject", () => {
  for (const q of ["Make my signature transparent", "Make the barcode sticker transparent from this picture"]) {
    assert.equal(rejectUnsupported(q, offer(getToolById("cutout")), []), false, q);
  }
  assert.equal(rejectUnsupported("Make the QR code twice as big in this image", offer(getToolById("upscale")), []), false);
  for (const q of ["Make a QR code for a menu", "Make a barcode from numbers with a transparent background"]) {
    assert.equal(rejectUnsupported(q, offer(getToolById("upscale")), []), true);
  }
});

test("visual search uses an image as a reference for matching video scenes", () => {
  const moments = offer(getToolById("find-moments"));
  for (const q of [
    "Photo to video visual search",
    "Image-to-video matching with timestamps",
    "Image to MP4 search for frames matching this example",
    "Image to video: locate scenes like my reference picture",
  ]) {
    assert.equal(conversionRequest(q), null, q);
    assert.equal(rejectUnsupported(q, moments, unsupported), false, q);
    assert.equal(rejectUnsupported(q, offer(getToolById("upscale"), getToolById("edit-video")), []), true, q);
  }
  for (const q of [
    "Make a video from this photo",
    "Image to video generation for an advertisement",
    "Convert an image to video then search it for highlights",
    "Image to SRT",
  ]) {
    assert.ok(conversionRequest(q), q);
    assert.equal(rejectUnsupported(q, moments, unsupported), true, q);
  }
});

test("editing a document cannot also delete the original file", () => {
  const rotate = { name: "Page turner", tagline: "Rotate PDF pages clockwise." };
  const prune = { name: "Page remover", tagline: "Delete selected PDF pages." };
  for (const q of [
    "Rotate a PDF and delete the source file",
    "Delete the source file and rotate my PDF",
    "Rotate this PDF then please delete the original",
    "Discard my original document after rotating the PDF",
    "Delete the original PDF and then rotate the copy",
    "Rotate a PDF and delete the source file from disk",
  ]) assert.equal(rejectUnsupported(q, offer(rotate, prune), []), true, q);

  for (const q of [
    "Rotate the PDF and do not delete the original",
    "Don't delete the original file and rotate the PDF",
    "Rotate a PDF without deleting the source file",
    "Rotate my PDF then delete pages from the original file",
    "Delete the original PDF pages and rotate my PDF",
  ]) assert.equal(rejectUnsupported(q, offer(rotate, prune), []), false, q);
});

test("source deletion is distinct from deleting content in an original recording or photo", () => {
  const mute = offer({ name: "Mute video", tagline: "Remove the audio track from a video." });
  assert.equal(rejectUnsupported("Trim the video and remove the original audio", mute, []), false);
  assert.equal(rejectUnsupported("Trim the video and remove the original audio file", mute, []), true);
  for (const [id, edit] of [
    ["clean-audio", "Delete silence from the original recording"],
    ["cutout", "Remove the original image background"],
    ["remove-music", "Delete the music from my original video"],
    ["edit-video", "Delete filler words in the source video"],
  ]) {
    const result = offer(getToolById(id));
    assert.equal(rejectUnsupported(edit, result, []), false, edit);
    assert.equal(rejectUnsupported(edit + " and never delete the source file", result, []), false, edit);
    assert.equal(rejectUnsupported(edit + " then delete the input file", result, []), true, edit);
  }
});

test("a separate deletion instruction can name the recording, its extension or its storage", () => {
  const result = offer(getToolById("transcribe"));
  for (const q of [
    "Transcribe the meeting; discard the input .m4a file",
    "Transcribe the meeting, permanently erase the original WAV",
    "Transcribe the webinar, then delete the original recording",
    "Transcribe my recording then delete the recording",
    "Transcribe this interview. Delete it from disk.",
    "Transcribe the interview and delete the original from my computer",
    "Transcribe this recording\nPlease delete the source MOV file",
    "Convert the video to VTT then remove filler words and delete the original MP4",
    "Delete my original JPEG; remove the background from the photo",
  ]) assert.equal(rejectUnsupported(q, result, []), true, q);
});

test("punctuation and media types do not turn content edits or preservation into deletion", () => {
  const cutout = offer(getToolById("cutout"));
  assert.equal(rejectUnsupported("Remove the original, distracting background from my photo", cutout, []), false);
  const result = offer(getToolById("clean-audio"));
  for (const q of [
    "Clean the audio; do not permanently delete the original WAV file",
    "Clean the WAV, never discard the source recording",
    "Clean the WAV, then don't delete it from disk",
    "Clean the WAV; keep the input file",
    "Delete the original WAV file's background noise",
    "Clean the audio; remove the original recording noise",
    "Clean the recording, remove it from the video",
    "Clean the video; remove the original audio",
    "Clean the audio, delete silence from the source WAV file",
    "Clean my recording".padEnd(512) + "; delete the original WAV",
  ]) assert.equal(rejectUnsupported(q, result, []), false, q);
});
