// Catalog, schema and limit copy must stay aligned across website, hosted MCP
// panels, CLI and local MCP. Pixel-level result parity is docs/parity.md and
// npm run parity; this file catches silent drift in names, formats and limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCAL_TOOLS, MAX_SPEECH_CHARS } from "../packages/tooldrawer/src/catalog.mjs";
import {
  compositionFor, defaultRemoveMusicOutputExt, formatLabels, formatList, EDIT_VIDEO, IMAGES,
  MAX_AUDIO_HOURS as PACKAGE_AUDIO_HOURS, MAX_SPEECH_CHARS as PACKAGE_SPEECH_CHARS,
  MAX_UPSCALE_MB as PACKAGE_UPSCALE_MB, MAX_UPSCALE_PIXELS as PACKAGE_UPSCALE_PIXELS,
  MAX_UPSCALE_SIDE as PACKAGE_UPSCALE_SIDE, MAX_VIDEO_MINUTES as PACKAGE_VIDEO_MINUTES,
  MAX_SPEAKERS,
} from "../packages/tooldrawer/src/core/composition.mjs";
import { NUM_SPEAKERS } from "../packages/tooldrawer/src/shared/identify-speakers/core.js";
import { MAX_AUDIO_HOURS } from "../packages/tooldrawer/src/core/audio.mjs";
import { DOWNLOAD_SIZE, DRAWERS } from "../src/tools/drawers.js";
import {
  MAX_BROWSER_AUDIO_MB, MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB,
  MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES, MAX_SPEAKERS as WEB_SPEAKERS,
  MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE, MAX_VIDEO_MINUTES,
} from "../src/tools/limits.js";
import { CLEAN_MAX_SECONDS, LONG_CLEAN_SECONDS, MAX_AUDIO_FILE_BYTES } from "../src/tools/sound.js";
import { MAX_REFRAME_MINUTES } from "../src/tools/reframe-video/support.js";
import { MAX_MEDIA_FILE_BYTES } from "../src/tools/identify-speakers/player.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { ALL_TOOLS, TOOL_STATIC_NOTE } from "../src/worker/mcp.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FORMAT_TOKEN = /\b(WAV|MP3|M4A|AAC|OGG|OPUS|FLAC|MP4|M4V|MOV|WebM|MKV|PNG|JPEG|JPG|WebP|AVIF|TIFF|GIF)\b/gi;
const toExts = (label) => ({
  WAV: [".wav"], MP3: [".mp3"], M4A: [".m4a"], AAC: [".aac"], OGG: [".ogg"], OPUS: [".opus"],
  FLAC: [".flac"], MP4: [".mp4"], M4V: [".m4v"], MOV: [".mov"], WEBM: [".webm"], MKV: [".mkv"],
  PNG: [".png"], JPEG: [".jpg", ".jpeg"], JPG: [".jpg", ".jpeg"], WEBP: [".webp"], AVIF: [".avif"],
  TIFF: [".tif", ".tiff"], GIF: [".gif"],
}[label.toUpperCase()] ?? []);

const HOSTED_NAME = {
  voice: "read_aloud",
  transcribe: "transcribe_audio",
};

const webId = (cliName) => cliName === "speak" ? "voice" : cliName;
const hostedName = (cliName) => HOSTED_NAME[webId(cliName)] ?? cliName.replaceAll("-", "_");

// Website copy names the formats a <video> or file picker commonly offers.
// CLI and local MCP list every type compositionFor accepts (ffmpeg).
const WEB_FORMAT_SUBSET = {
  cutout: ["JPG", "PNG", "WebP"],
  upscale: ["JPG", "PNG", "WebP"],
  "edit-video": ["MP4", "MOV", "WebM"],
  "add-captions": ["MP4", "MOV", "WebM"],
  "reframe-video": ["MP4", "MOV", "WebM"],
  "find-moments": ["MP4", "MOV", "WebM"],
  "clean-audio": ["WAV", "MP3", "M4A"],
  "identify-speakers": ["WAV", "MP3", "M4A"],
  "remove-music": ["WAV", "MP3", "M4A"],
};

test("every package tool has a website page, a hosted call and matching titles", () => {
  assert.equal(LOCAL_TOOLS.length, 11);
  const live = TOOLS_CATALOG.filter((tool) => tool.status === "live");
  assert.equal(live.length, 11);
  for (const tool of LOCAL_TOOLS) {
    const id = webId(tool.cliName);
    const page = live.find((row) => row.id === id);
    assert.ok(page, `${tool.cliName} has no live page in TOOLS_CATALOG`);
    assert.equal(page.name, tool.title, `${id} title`);
    assert.equal(page.mcpToolName, hostedName(tool.cliName));
    assert.equal(new URL(tool.mcpEmptyInput.webUrl).pathname, `/${id}`);
    const hosted = ALL_TOOLS.find((row) => row.name === page.mcpToolName);
    assert.ok(hosted, `${page.mcpToolName} is missing from hosted ALL_TOOLS`);
    assert.equal(hosted.title, tool.title, `${page.mcpToolName} hosted title`);
    const drawer = DRAWERS.find((row) => row.id === id);
    if (drawer) assert.equal(drawer.name, tool.title, `${id} drawer name`);
  }
});

test("limit constants are the single source for enforcement and copy", () => {
  assert.equal(MAX_REFRAME_MINUTES, MAX_VIDEO_MINUTES);
  assert.equal(MAX_MEDIA_FILE_BYTES, MAX_FILE_MB * 1024 * 1024);
  assert.equal(MAX_AUDIO_FILE_BYTES, MAX_BROWSER_AUDIO_MB * 1024 * 1024);
  assert.equal(LONG_CLEAN_SECONDS, MAX_CLEAN_AUDIO_HOURS * 3600);
  assert.equal(CLEAN_MAX_SECONDS, 600);
  assert.equal(MAX_REMOVE_MUSIC_PHONE_MINUTES * 60, 300);
  assert.equal(MAX_REMOVE_MUSIC_MINUTES * 60, 900);
  assert.equal(PACKAGE_AUDIO_HOURS, MAX_AUDIO_HOURS);
  assert.equal(PACKAGE_VIDEO_MINUTES, MAX_VIDEO_MINUTES);
  assert.equal(PACKAGE_SPEECH_CHARS, MAX_SPEECH_CHARS);
  assert.equal(PACKAGE_UPSCALE_MB, MAX_UPSCALE_MB);
  assert.equal(PACKAGE_UPSCALE_SIDE, MAX_UPSCALE_SIDE);
  assert.equal(PACKAGE_UPSCALE_PIXELS, MAX_UPSCALE_PIXELS);
  assert.equal(MAX_SPEAKERS, WEB_SPEAKERS);
  assert.equal(NUM_SPEAKERS, WEB_SPEAKERS);
  const addCaptions = LOCAL_TOOLS.find((tool) => tool.cliName === "add-captions").jsonSchema.input.properties;
  assert.equal(addCaptions.maxWords.default, 5);
  assert.equal(addCaptions.maxLines.default, 2);
  assert.equal(addCaptions.previewStart.maximum, MAX_VIDEO_MINUTES * 60);
  assert.equal(LOCAL_TOOLS.find((tool) => tool.cliName === "find-moments").jsonSchema.input.properties.endSec.exclusiveMinimum, 0);
  assert.equal(LOCAL_TOOLS.find((tool) => tool.cliName === "speak").jsonSchema.input.properties.text.maxLength, MAX_SPEECH_CHARS);
});

test("hosted panel descriptions name the website limits, not the CLI ones", () => {
  const byName = Object.fromEntries(ALL_TOOLS.map((tool) => [tool.name, tool.description]));
  assert.match(byName.transcribe_audio, new RegExp(`Up to ${MAX_FILE_MB} MB`));
  assert.doesNotMatch(byName.transcribe_audio, /12 hours/);
  assert.match(byName.clean_audio, new RegExp(`Up to ${MAX_CLEAN_AUDIO_HOURS} hours`));
  assert.match(byName.remove_music, new RegExp(`Up to ${MAX_REMOVE_MUSIC_MINUTES} min`));
  assert.doesNotMatch(byName.remove_music, /12 hours/);
  for (const name of ["edit_video", "add_captions", "reframe_video", "find_moments"]) {
    assert.match(byName[name], new RegExp(String(MAX_VIDEO_MINUTES)));
  }
  assert.doesNotMatch(byName.read_aloud, new RegExp(String(MAX_SPEECH_CHARS)));
  assert.match(byName.identify_speakers, new RegExp(`Up to ${MAX_FILE_MB} MB and ${MAX_SPEAKERS} speakers`));
  assert.match(byName.cutout, /Accepts JPG, PNG, WebP or HEIC/);
  for (const name of ["edit_video", "add_captions", "reframe_video", "find_moments"]) {
    assert.match(byName[name], /MP4, MOV or WebM/);
  }
  assert.match(byName.upscale, new RegExp(`up to ${MAX_UPSCALE_PIXELS / 1e6} megapixels`));
  assert.match(byName.upscale, new RegExp(`${MAX_UPSCALE_SIDE.toLocaleString("en-US")} px per side`));
});

test("CLI and local MCP catalog copy names the package limits", () => {
  const transcribe = LOCAL_TOOLS.find((tool) => tool.cliName === "transcribe");
  const clean = LOCAL_TOOLS.find((tool) => tool.cliName === "clean-audio");
  const speak = LOCAL_TOOLS.find((tool) => tool.cliName === "speak");
  assert.match(transcribe.jsonSchema.input.properties.inputPath.description, new RegExp(`${MAX_AUDIO_HOURS} hours`));
  assert.match(clean.jsonSchema.input.properties.inputPath.description, new RegExp(`${MAX_AUDIO_HOURS} hours`));
  const speakers = LOCAL_TOOLS.find((tool) => tool.cliName === "identify-speakers");
  assert.match(speakers.jsonSchema.input.properties.inputPath.description, new RegExp(`${MAX_AUDIO_HOURS} hours`));
  assert.match(speak.jsonSchema.input.properties.text.description, /English script/);
  assert.equal(speak.jsonSchema.input.properties.text.maxLength, MAX_SPEECH_CHARS);
  for (const name of ["edit-video", "add-captions", "reframe-video"]) {
    const tool = LOCAL_TOOLS.find((row) => row.cliName === name);
    assert.match(tool.inputSummary, new RegExp(`${MAX_VIDEO_MINUTES} minutes`));
  }
  const upscale = LOCAL_TOOLS.find((tool) => tool.cliName === "upscale");
  assert.match(upscale.inputSummary, new RegExp(`${MAX_UPSCALE_MB} MB`));
  assert.match(upscale.inputSummary, new RegExp(MAX_UPSCALE_SIDE.toLocaleString("en-US")));
  assert.match(upscale.inputSummary, new RegExp(MAX_UPSCALE_PIXELS.toLocaleString("en-US")));
});

test("package catalog format lists match composition, and website lists are documented subsets", () => {
  for (const tool of LOCAL_TOOLS) {
    const accepts = compositionFor(tool.cliName).accepts;
    const advertised = [
      tool.inputSummary, tool.input, tool.jsonSchema.input.properties.inputPath?.description,
    ].filter(Boolean).join("\n");
    const promised = advertised.match(FORMAT_TOKEN) ?? [];
    for (const type of promised) {
      const accepted = toExts(type).some((ext) => accepts.includes(ext));
      if (!accepted && type.toUpperCase() === "AAC" && !accepts.includes(".aac")) continue;
      assert.ok(accepted, `${tool.cliName} catalog advertises ${type}`);
    }
    if (promised.length) {
      for (const label of formatLabels(accepts)) {
        assert.match(advertised, new RegExp(`\\b${label}\\b`, "i"), `${tool.cliName} catalog omits ${label}`);
      }
    }
    const drawer = DRAWERS.find((row) => row.id === webId(tool.cliName));
    if (!drawer?.formats) continue;
    const webTypes = drawer.formats.match(FORMAT_TOKEN) ?? [];
    for (const type of webTypes) {
      assert.ok(toExts(type).some((ext) => accepts.includes(ext)), `${drawer.id} website advertises ${type}`);
    }
    const allowed = WEB_FORMAT_SUBSET[tool.cliName];
    if (allowed) {
      for (const type of webTypes) {
        assert.ok(
          allowed.some((name) => name.toUpperCase() === type.toUpperCase() || (name === "JPG" && type.toUpperCase() === "JPEG")),
          `${drawer.id} website lists ${type}, which is not in the documented web subset`,
        );
      }
    }
  }
  const findMoments = DRAWERS.find((row) => row.id === "find-moments");
  assert.doesNotMatch(findMoments.formats, /MKV|M4V/);
  assert.match(findMoments.formats, new RegExp(`${MAX_VIDEO_MINUTES} minutes`));
  const removeMusic = DRAWERS.find((row) => row.id === "remove-music");
  assert.match(removeMusic.formats, new RegExp(`${MAX_REMOVE_MUSIC_MINUTES} min`));
  const speakers = DRAWERS.find((row) => row.id === "identify-speakers");
  assert.match(speakers.formats, new RegExp(`${MAX_FILE_MB} MB`));
  for (const name of ["edit-video", "reframe-video"]) {
    const tool = LOCAL_TOOLS.find((row) => row.cliName === name);
    assert.match(tool.jsonSchema.input.properties.inputPath.description, new RegExp(formatList(EDIT_VIDEO).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("docs/parity.md records the intentional surface differences this test allows", () => {
  const docs = readFileSync(fileURLToPath(new URL("../docs/parity.md", import.meta.url)), "utf8");
  for (const needle of [
    "Surface contracts",
    "4×",
    "Real-ESRGAN general v3",
    "30,000",
    "12 hours",
    `${MAX_FILE_MB} MB`,
    `${MAX_REMOVE_MUSIC_MINUTES} min`,
    "M4V",
    "pad",
    "JPEG thumbnails",
    "5 minutes",
  ]) {
    assert.match(docs, new RegExp(needle.replace(/[×]/g, "×")));
  }
});

test("hosted panel notes interpolate website limits and download sizes", () => {
  assert.match(TOOL_STATIC_NOTE.get("edit-video"), new RegExp(`${MAX_VIDEO_MINUTES} minutes`));
  assert.match(TOOL_STATIC_NOTE.get("edit-video"), new RegExp(DOWNLOAD_SIZE["edit-video"]));
  assert.match(TOOL_STATIC_NOTE.get("add-captions"), new RegExp(DOWNLOAD_SIZE["add-captions"]));
  assert.match(TOOL_STATIC_NOTE.get("identify-speakers"), new RegExp(`${MAX_FILE_MB} MB`));
  assert.match(TOOL_STATIC_NOTE.get("identify-speakers"), new RegExp(`${MAX_SPEAKERS} speakers`));
  assert.match(TOOL_STATIC_NOTE.get("identify-speakers"), new RegExp(DOWNLOAD_SIZE["identify-speakers"]));
});

test("schema bounds for chunkSec, fps and minTurnSec match the catalog", () => {
  const transcribe = LOCAL_TOOLS.find((tool) => tool.cliName === "transcribe").jsonSchema.input.properties.chunkSec;
  assert.equal(transcribe.minimum, 5);
  assert.equal(transcribe.maximum, 30);
  const fps = LOCAL_TOOLS.find((tool) => tool.cliName === "find-moments").jsonSchema.input.properties.fps;
  assert.equal(fps.minimum, 0.1);
  assert.equal(fps.maximum, 2.0);
  const minTurn = LOCAL_TOOLS.find((tool) => tool.cliName === "identify-speakers").jsonSchema.input.properties.minTurnSec;
  assert.equal(minTurn.minimum, 0.05);
  assert.equal(minTurn.maximum, 30);
  const speakers = LOCAL_TOOLS.find((tool) => tool.cliName === "identify-speakers").jsonSchema.input.properties;
  assert.equal(speakers.maxSpeakers.maximum, MAX_SPEAKERS);
  assert.equal(speakers.maxSpeakers.default, MAX_SPEAKERS);
  assert.equal(speakers.speakerNames.maxItems, MAX_SPEAKERS);
  assert.equal(NUM_SPEAKERS, MAX_SPEAKERS);
});

test("website decode errors name MOV beside the other website video types", () => {
  const transcribe = readFileSync(fileURLToPath(new URL("../src/tools/transcribe.js", import.meta.url)), "utf8");
  assert.match(transcribe, /Try MP3, WAV, M4A, MP4, MOV or WebM/);
  const speakers = readFileSync(fileURLToPath(new URL("../src/tools/identify-speakers/player.js", import.meta.url)), "utf8");
  assert.match(speakers, /Try WAV, MP3, M4A, MP4, MOV or WebM/);
  const scan = readFileSync(fileURLToPath(new URL("../src/tools/find-moments/scan.js", import.meta.url)), "utf8");
  assert.match(scan, /Try an MP4, MOV or WebM file/);
});

test("remove-music batch defaults match the CLI remux rule", () => {
  assert.equal(defaultRemoveMusicOutputExt(".mov"), ".mp4");
  assert.equal(defaultRemoveMusicOutputExt(".m4v"), ".mp4");
  assert.equal(defaultRemoveMusicOutputExt(".mkv"), ".mkv");
  assert.equal(defaultRemoveMusicOutputExt(".webm"), ".webm");
  assert.equal(defaultRemoveMusicOutputExt(".mp4"), ".mp4");
  assert.equal(defaultRemoveMusicOutputExt(".wav"), ".wav");
});

test("local MCP upscale inputPath lists every composition image type", () => {
  const listed = formatList(IMAGES);
  const source = readFileSync(fileURLToPath(new URL("../packages/tooldrawer/src/mcp-file-tools.mjs", import.meta.url)), "utf8");
  assert.match(source, /formatList\(IMAGES\)/);
  assert.match(source, /MAX_UPSCALE_MB/);
  assert.match(source, /MAX_UPSCALE_PIXELS/);
  assert.ok(listed.includes("AVIF") && listed.includes("TIFF") && listed.includes("GIF"));
});

test("CLI help interpolates package duration and speaker limits", () => {
  const cli = readFileSync(fileURLToPath(new URL("../packages/tooldrawer/src/cli.mjs", import.meta.url)), "utf8");
  assert.match(cli, /MAX_AUDIO_HOURS/);
  assert.match(cli, /MAX_SPEAKERS/);
  assert.match(cli, /MAX_VIDEO_MINUTES/);
  assert.match(cli, /txt is an alias for/);
});
