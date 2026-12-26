// Keep the detailed catalog for search and human help. The JSON index and
// schema share these shorter descriptions. Options live in schema <command>,
// file types, limits and next steps in composition. New tools use their
// catalog copy unless a shorter version is needed.
import { compositionFor } from "./core/composition.mjs";

const recordingInput = "PCM WAV, or audio and video via FFmpeg.";

const descriptions = {
  speak: {
    summary: "Read English text aloud.",
    inputSummary: "Text, file or stdin, voice and speed (0.5–2.0).",
    outputSummary: "24 kHz mono WAV.",
  },
  transcribe: {
    summary: "Transcribe English speech.",
    inputSummary: recordingInput,
    outputSummary: "Text or subtitles. -o returns a receipt unless --full.",
  },
  cutout: {
    summary: "Remove a photo background.",
    inputSummary: "Photo, optional fill or trim.",
    outputSummary: "Transparent or filled PNG.",
  },
  "clean-audio": {
    summary: "Denoise speech, optionally trim pauses.",
    inputSummary: recordingInput,
    outputSummary: "48 kHz mono WAV and stats.",
  },
  upscale: {
    summary: "Enlarge an image up to 4×.",
    inputSummary: "Small still image.",
    outputSummary: "PNG preserving transparency.",
  },
  "edit-video": {
    summary: "Cut fillers, pauses or chosen words.",
    inputSummary: "English video. Chrome, or FFmpeg with ffprobe up to 5 min and 4,096 px per side.",
    outputSummary: "H.264/AAC MP4 and cut counts, or a numbered transcript.",
  },
  "add-captions": {
    summary: "Burn in timed captions.",
    inputSummary: "English video up to 30 minutes. Chrome by default, FFmpeg for previews.",
    outputSummary: "Captioned MP4 and word count.",
  },
  "reframe-video": {
    summary: "Crop to follow the speaker.",
    inputSummary: "Wide video. FFmpeg or Chrome.",
    outputSummary: "9:16 MP4 or scene analysis only.",
  },
  "find-moments": {
    summary: "Find video moments.",
    input: "Video and text, photo or highlights. FFmpeg.",
    output: "Ranked times, clips or thumbnails.",
  },
  "identify-speakers": {
    summary: "Label speaker turns.",
    input: "WAV or FFmpeg, optional transcript.",
    output: "Timed turns and overlaps.",
  },
  "remove-music": {
    summary: "Separate speech and music.",
    input: "PCM WAV, or media including M4V via FFmpeg.",
    output: "Stereo WAV or remuxed video including M4V.",
  },
};

export function aboutTool({ jsonSchema, ...tool }) {
  const entry = { ...tool, ...descriptions[tool.cliName] };
  // Some media entries originally used input/output for the summaries.
  // Keep those strings in list. In schema, input/output are the schemas.
  return {
    ...entry,
    inputSummary: entry.inputSummary ?? entry.input,
    outputSummary: entry.outputSummary ?? entry.output,
    help: `tooldrawer ${entry.cliName} --help`,
    composition: compositionFor(entry.cliName) ?? undefined,
  };
}
