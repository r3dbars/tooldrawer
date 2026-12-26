import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TOOLS_CATALOG, getToolById, searchCatalog } from "../src/worker/catalog.js";
import { searchTools } from "../src/worker/find-tool-search.js";
import { rankTools } from "../src/tools/intent.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoPath = (rel) => path.join(root, rel);
const repoUrl = (rel) => pathToFileURL(repoPath(rel)).href;

// Load a synthetic copy of catalog.js + drawers.js in memory with extra colliding
// live tools, without touching the real modules or any repository files.
async function loadSyntheticCatalog(extraDrawersSource) {
  const tag = `?synth=${Math.random().toString(36).slice(2)}`;
  const drawersBase = repoUrl("src/tools/drawers.js");
  const catalogBase = repoUrl("src/worker/catalog.js");
  const findBase = repoUrl("src/worker/find-tool-search.js");
  const drawersTagged = drawersBase + tag;
  const catalogTagged = catalogBase + tag;
  const findTagged = findBase + tag;

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === catalogTagged && specifier === "../tools/drawers.js") {
        return { url: drawersTagged, shortCircuit: true };
      }
      if (context.parentURL === findTagged && specifier === "./catalog.js") {
        return { url: catalogTagged, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === drawersTagged) {
        const src = fs
          .readFileSync(repoPath("src/tools/drawers.js"), "utf8")
          .replace(/\n\];\s*$/, `\n${extraDrawersSource}\n];\n`);
        return { format: "module", source: src, shortCircuit: true };
      }
      if (url === catalogTagged) {
        return { format: "module", source: fs.readFileSync(repoPath("src/worker/catalog.js"), "utf8"), shortCircuit: true };
      }
      if (url === findTagged) {
        return { format: "module", source: fs.readFileSync(repoPath("src/worker/find-tool-search.js"), "utf8"), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });

  try {
    const catalog = await import(catalogTagged);
    const find = await import(findTagged);
    return { ...catalog, ...find };
  } finally {
    hook.deregister();
  }
}

test("harmless trailing punctuation and dash variants recover exact live tools across surfaces", () => {
  const live = TOOLS_CATALOG.filter((t) => t.status === "live");
  for (const entry of live) {
    for (const suffix of ["!", "?", ".", ",", "...", "?!", "…", " !"]) {
      const byId = entry.id + suffix;
      const byMcp = entry.mcpToolName + suffix;
      for (const query of [byId, byMcp]) {
        assert.equal(getToolById(query)?.id, entry.id, `getToolById(${JSON.stringify(query)})`);
        assert.deepEqual(searchCatalog(query).liveMatches.map((t) => t.id), [entry.id], `searchCatalog(${JSON.stringify(query)})`);
        assert.equal(searchCatalog(query).clear, true, `clear for ${JSON.stringify(query)}`);
        assert.deepEqual(searchTools(query).liveMatches.map((t) => t.id), [entry.id], `searchTools(${JSON.stringify(query)})`);
        const ranked = rankTools(query, TOOLS_CATALOG);
        assert.equal(ranked.tools[0]?.id, entry.id, `rankTools(${JSON.stringify(query)})`);
        assert.equal(ranked.message, "", `rankTools message for ${JSON.stringify(query)}`);
      }
    }
  }

  for (const [query, expected] of [
    ["clean\u2010audio", "clean-audio"],
    ["clean\u2011audio", "clean-audio"],
    ["clean\u2012audio", "clean-audio"],
    ["clean\u2013audio", "clean-audio"],
    ["clean\u2014audio", "clean-audio"],
    ["clean\u2212audio", "clean-audio"],
    ["clean--audio", "clean-audio"],
    ["clean - audio", "clean-audio"],
    ["clean\u00a0audio", "clean-audio"],
    ["clean\u3000audio", "clean-audio"],
    ["edit\u2013video", "edit-video"],
    ["remove\u2013music", "remove-music"],
    ["find\u2013moments!", "find-moments"],
    ["Remove Fillers & Pauses!", "edit-video"],
    ["Remove Fillers & Pauses:", "edit-video"],
    ["Remove Fillers & Pauses;", "edit-video"],
    ["\u00abRemove Fillers & Pauses\u00bb", "edit-video"],
    ["\u00abRemove Fillers & Pauses\u00bb:", "edit-video"],
    ["\u300cRemove Fillers & Pauses\u300d", "edit-video"],
    ["\u300cRemove Fillers & Pauses\u300d;", "edit-video"],
    ["\u300cRemove Fillers & Pauses;\u300d", "edit-video"],
    ["\u300eRemove Fillers & Pauses\u300f", "edit-video"],
    ["Remove Fillers&Pauses", "edit-video"],
    ["Remove Fillers& Pauses", "edit-video"],
    ["Remove Fillers &Pauses", "edit-video"],
    ["Remove Fillers&Pauses!", "edit-video"],
    ["Remove Fillers \uff06 Pauses", "edit-video"],
    ["Remove Fillers\uff06Pauses", "edit-video"],
    ["Remove Fillers\uff06 Pauses", "edit-video"],
    ["Remove Fillers \uff06Pauses", "edit-video"],
    ["Remove Fillers + Pauses", "edit-video"],
    ["Remove Fillers+Pauses", "edit-video"],
    ["Remove Fillers+ Pauses", "edit-video"],
    ["Remove Fillers +Pauses", "edit-video"],
    ["Remove Fillers \uff0b Pauses", "edit-video"],
    ["\u201cRemove Fillers \uff06 Pauses\u201d", "edit-video"],
    ["\u201cRemove Fillers + Pauses\u201d!", "edit-video"],
    ["Remove  Fillers  &  Pauses", "edit-video"],
    ["Remove_Fillers_&_Pauses", "edit-video"],
    ["Remove Fillers and Pauses?", "edit-video"],
    ["Remove background music\u3002", "remove-music"],
    ["Remove Background Music:", "remove-music"],
    ["Remove Background Music\uff1a", "remove-music"],
    ["Remove Background Music;", "remove-music"],
    ["Remove Background Music\uff1b", "remove-music"],
    ["\u300cRemove Background Music\u300d", "remove-music"],
    ["\u300cRemove Background Music\u300d;", "remove-music"],
    ["\u300eRemove Background Music\u300f", "remove-music"],
    ["clean-audio\uff01", "clean-audio"],
    ["find-moments\uff1f", "find-moments"],
    ["edit-video\uff0e", "edit-video"],
    ["cutout\u3001", "cutout"],
    ["9:16 video", "reframe-video"],
    ["9:16 video!", "reframe-video"],
    ["9 : 16 video", "reframe-video"],
    ["9 \u00d7 16 video", "reframe-video"],
    ["9\u00d716 video", "reframe-video"],
    ["9 x 16 video", "reframe-video"],
    ["9x16 video", "reframe-video"],
    ["9\u223616 video", "reframe-video"],
    ["9\uff1a16 video", "reframe-video"],
    ["crop to 9:16", "reframe-video"],
    ["crop to 9 : 16", "reframe-video"],
    ["crop to 9 \u00d7 16", "reframe-video"],
    ["crop to 9\u00d716", "reframe-video"],
    ["crop to 9 x 16", "reframe-video"],
    ["crop to 9x16", "reframe-video"],
    ["crop to 9\u223616", "reframe-video"],
    ["crop to 9\uff1a16", "reframe-video"],
    ["\u201ccrop video\u201d", "reframe-video"],
    ['"crop video"', "reframe-video"],
    ["'crop video'", "reframe-video"],
    ["\u2018crop video\u2019", "reframe-video"],
    ["\u201ccrop video\u201d!", "reframe-video"],
    ["\u201ccrop video!\u201d", "reframe-video"],
    ["\u201ctranscription\u201d", "transcribe"],
    ["\u201cRemove background music\u201d\u3002", "remove-music"],
    ["burn in captions", "add-captions"],
    ["\u201cburn in captions\u201d", "add-captions"],
    ["burn captions", "add-captions"],
    ["video captions", "add-captions"],
    ["caption video", "add-captions"],
    ["cleanaudio", "clean-audio"],
    ["removemusic", "remove-music"],
    ["findmoments", "find-moments"],
  ]) {
    assert.equal(getToolById(query)?.id, expected, `getToolById(${JSON.stringify(query)})`);
    assert.deepEqual(searchCatalog(query).liveMatches.map((t) => t.id), [expected], `searchCatalog(${JSON.stringify(query)})`);
    assert.deepEqual(searchTools(query).liveMatches.map((t) => t.id), [expected], `searchTools(${JSON.stringify(query)})`);
  }
});

test("plainCaptions ambiguity and scoped exclusions are preserved", () => {
  for (const query of ["captions", "captions!", "auto captions", "caption generator"]) {
    assert.deepEqual(searchCatalog(query).liveMatches.map((t) => t.id), ["add-captions", "transcribe"], query);
  }
  for (const query of ["add-captions!", "burn in captions", "burn captions", "video captions", "caption video"]) {
    assert.deepEqual(searchCatalog(query).liveMatches.map((t) => t.id), ["add-captions"], query);
    assert.equal(searchCatalog(query).lead, undefined, `direct match for ${query}`);
  }
  assert.equal(getToolById("captions")?.id, "add-captions");

  const withoutRemoveMusic = Object.fromEntries(TOOLS_CATALOG.filter((t) => t.id !== "remove-music").map((t) => [t.id, t]));
  for (const query of [
    "remove-music!",
    "Remove Background Music;",
    "Remove Background Music\uff1b",
    "\u300cRemove Background Music\u300d",
    "\u300cRemove Background Music\u300d;",
    "\u300eRemove Background Music\u300f",
  ]) {
    assert.equal(getToolById(query)?.id, "remove-music", `full-catalog exact key for ${JSON.stringify(query)}`);
    assert.ok(!searchCatalog(query, withoutRemoveMusic).liveMatches.some((t) => t.id === "remove-music"), query);
  }

  const withoutCleanAudio = Object.fromEntries(TOOLS_CATALOG.filter((t) => t.id !== "clean-audio").map((t) => [t.id, t]));
  assert.ok(!searchCatalog("clean-audio!", withoutCleanAudio).liveMatches.some((t) => t.id === "clean-audio"));
  assert.ok(!searchCatalog("clean up audio", withoutCleanAudio).liveMatches.some((t) => t.id === "clean-audio"));
});

test("URLs, filenames, paths, flags, code and unrelated punctuation never resolve as direct tool names", () => {
  const nonNames = [
    // URLs
    "https://tooldrawer.app/cutout",
    "https://tooldrawer.app/voice?",
    "https://example.com/speak",
    "https\uff1a//example.com/voice",
    "tooldrawer.app/cutout",
    // Filenames and paths
    "cutout.png",
    "cutout.png.",
    "cutout.png\u3002",
    '"cutout.png"',
    "voice.wav",
    "clean-audio.mp3",
    "edit_video.mp4",
    "speak.txt",
    "video.editor",
    "bg.remove",
    "crop.video",
    "no.bg",
    "text.to.speech",
    "/speak",
    '"/speak"',
    "/cutout",
    "./clean-audio",
    "read/aloud",
    "C:\\tools\\speak",
    // Code, flags, quotes, ratios, symbols and edge inputs
    "speak()",
    '"speak()"',
    "\u00abspeak()\u00bb",
    "\u300cspeak()\u300d",
    "speak();",
    "cutout()",
    "cutout();",
    "read_aloud()",
    "clean()",
    "speak;;",
    "cutout;;",
    "voice; ls",
    "\u300cRemove Fillers & Pauses;;\u300d",
    "\u300cRemove Fillers & Pauses\u300d;;",
    "\u300cRemove Background Music\u300d;;",
    "Remove Fillers & Pauses.;",
    "Remove Fillers & Pauses;.",
    "https://example.com/speak:",
    "https://example.com/speak;",
    "/speak:",
    "/speak;",
    "cutout.png:",
    "cutout.png;",
    "\u00ab/speak\u00bb",
    "\u300c/speak\u300d",
    "\u00abcutout.png\u00bb",
    "\u300ccutout.png\u300d",
    "\u00ab\u00abvoice\u00bb\u00bb",
    "\u300c\u300cvoice\u300d\u300d",
    '\u00abvoice"',
    '\u300cvoice"',
    ";",
    ";;",
    "91:6 video",
    "91 : 6 video",
    "91 \u00d7 6 video",
    "916 video",
    "crop to 91:6",
    "crop to 916",
    "--speak",
    "--cutout",
    "-clean",
    "clean-audio-",
    "clean-audio-!",
    "$speak",
    "@voice",
    "#cutout",
    "`read_aloud`",
    '\'speak"',
    '""speak""',
    'tool("speak")',
    '"a" + "b"',
    "a&b",
    "a && b",
    "a&&b",
    "a ++ b",
    "c++",
    "+voice",
    "voice+",
    "clean+audio",
    "clean + audio",
    "clean & audio",
    "crop+video",
    "read+aloud",
    "&voice",
    "voice&",
    "!!!",
    "???",
    "---",
    "\u3002\u3002\u3002",
    "\u201c...\u201d",
    "",
    "   ",
    "constructor",
    "__proto__",
    "toString",
  ];

  for (const input of nonNames) {
    assert.equal(getToolById(input), null, `getToolById(${JSON.stringify(input)}) must be null`);
  }
  assert.equal(getToolById(null), null);
  assert.equal(getToolById(undefined), null);

  // Verify alias-collision traps do not bypass normal search via findDirectMatch -> toolIdForName.
  // Direct matches return { liveMatches: [one], clear: true } with no `lead` or `boundary`;
  // non-direct inputs must either miss/boundary or go through normal ranking (setting `lead`).
  for (const trap of [
    "https://example.com/speak",
    "https://tooldrawer.app/cutout",
    "video.editor",
    "bg.remove",
    "crop.video",
    "no.bg",
    "/speak",
    "speak()",
    "read_aloud()",
    "--speak",
    "--clean",
    "speak();",
    "speak;;",
    "voice; ls",
    "cutout.png",
    "voice.wav",
    "read/aloud",
    "clean+audio",
    "crop+video",
    "read+aloud",
    "clean & audio",
    "91:6 video",
    "crop to 91:6",
    "916 video",
  ]) {
    assert.equal(getToolById(trap), null, `trap getToolById(${JSON.stringify(trap)})`);
    const res = searchTools(trap);
    assert.ok(
      Boolean(res.boundary) || typeof res.lead === "number",
      `trap searchTools(${JSON.stringify(trap)}) must not take direct-match shortcut`,
    );
  }
  assert.equal(searchTools("https://example.com/speak").liveMatches.length, 0);
  assert.equal(searchTools("voice.wav").liveMatches.length, 0);
  assert.equal(searchTools("crop.video").liveMatches.length, 0);
  assert.ok(searchCatalog("video.editor").liveMatches.length > 1);
  assert.ok(searchCatalog("/speak").liveMatches.length > 1);
  assert.ok(searchCatalog("speak()").liveMatches.length > 1);
  assert.ok(searchCatalog("--speak").liveMatches.length > 1);
  assert.ok(searchCatalog("speak();").liveMatches.length > 1);
  assert.ok(searchCatalog("speak;;").liveMatches.length > 1);
});

test("live IDs and display names beat former aliases and legacy synonyms while preserving strict IDs and intentional collisions", async () => {
  const synth = await loadSyntheticCatalog(`
  drawer({
    id: "crop-video",
    name: "Crop Video",
    category: "Video",
    model: "Synthetic-Crop",
    tagline: "Crop a video to custom dimensions and save an MP4.",
    keywords: "crop video rectangle custom trim frame mp4",
    examplePrompt: "Crop my video to a custom rectangle",
    accept: "video/*",
    pick: "Choose a video",
    formats: "MP4, MOV or WebM",
  }),
  drawer({
    id: "sound-enhancer",
    name: "Audio Enhancer",
    category: "Audio",
    model: "Synthetic-SE",
    tagline: "Enhance studio audio dynamics and EQ.",
    keywords: "audio enhancer dynamics eq studio",
    examplePrompt: "Enhance my studio audio EQ",
    accept: "audio/*",
    pick: "Choose audio",
    formats: "WAV",
  }),
  drawer({
    id: "clip-studio",
    name: "Video Editor",
    category: "Video",
    model: "Synthetic-Studio",
    tagline: "Assemble video clips into one sequence.",
    keywords: "assemble sequence studio clips",
    examplePrompt: "Assemble video clips into a sequence",
    accept: "video/*",
    pick: "Choose a video",
    formats: "MP4, MOV or WebM",
  }),
  drawer({
    id: "timeline-editor",
    name: "Edit Video",
    category: "Video",
    model: "Synthetic-Edit",
    tagline: "Splice and rearrange video scenes on a timeline.",
    keywords: "timeline splice rearrange scenes",
    examplePrompt: "Splice two video scenes together",
    accept: "video/*",
    pick: "Choose a video",
    formats: "MP4, MOV or WebM",
  }),
  drawer({
    id: "audio-trim",
    name: "Audio Trim",
    category: "Audio",
    model: "Synthetic-AT",
    tagline: "Trim silence from audio ends.",
    keywords: "audio trim ends",
    examplePrompt: "Trim audio ends",
    accept: "audio/*",
    pick: "Choose audio",
    formats: "WAV",
  }),
  drawer({
    id: "audiotrim",
    name: "AudioTrim Pro",
    category: "Audio",
    model: "Synthetic-ATP",
    tagline: "Precision audio trimming utility.",
    keywords: "audiotrim precision",
    examplePrompt: "Run audiotrim precision",
    accept: "audio/*",
    pick: "Choose audio",
    formats: "WAV",
  }),
  {
    ...drawer({
      id: "foo-bar",
      name: "Foo Bar",
      category: "Audio",
      model: "Synthetic-FB",
      tagline: "First tool.",
      keywords: "foobar alpha",
      examplePrompt: "Run foo bar",
      accept: "audio/*",
      pick: "Choose file",
      formats: "WAV",
    }),
    mcpToolName: "foo_bar",
  },
  {
    ...drawer({
      id: "foo_bar",
      name: "Foo Bar Exact",
      category: "Audio",
      model: "Synthetic-FB2",
      tagline: "Second tool with underscored canonical id.",
      keywords: "foobar beta",
      examplePrompt: "Run foo bar exact",
      accept: "audio/*",
      pick: "Choose file",
      formats: "WAV",
    }),
    mcpToolName: "foo_bar_2",
  },
  drawer({
    id: "trim-split",
    name: "Trim & Split",
    category: "Audio",
    model: "Synthetic-TS",
    tagline: "Trim and split audio.",
    keywords: "trim split",
    examplePrompt: "Trim and split audio",
    accept: "audio/*",
    pick: "Choose audio",
    formats: "WAV",
  }),
  drawer({
    id: "trim-and-split-alt",
    name: "Trim and Split",
    category: "Audio",
    model: "Synthetic-TSA",
    tagline: "Alternate trim and split tool.",
    keywords: "trim split alternate",
    examplePrompt: "Run alternate trim and split",
    accept: "audio/*",
    pick: "Choose audio",
    formats: "WAV",
  }),
  drawer({
    id: "mix-master",
    name: "Mix & Master",
    category: "Audio",
    model: "Synthetic-MM",
    tagline: "Mix and master audio stems.",
    keywords: "mix master stems",
    examplePrompt: "Mix and master audio",
    accept: "audio/*",
    pick: "Choose audio",
    formats: "WAV",
  }),
`);

  // 1. Live ID beats legacy OTHER_NAMES alias across punctuation, dashes, quotes, and folding.
  for (const q of [
    "crop-video", "crop_video", "crop video", "crop-video!", "crop_video?",
    "crop--video", "crop - video", "crop\u2010video", "crop\u2013video", "crop\u2014video",
    "\u201ccrop video\u201d", '"crop video"', "'crop video'", "\u201ccrop video\u201d!",
    "cropvideo", "cropvideo!",
  ]) {
    assert.equal(synth.getToolById(q)?.id, "crop-video", `getToolById(${JSON.stringify(q)})`);
    assert.deepEqual(synth.searchCatalog(q).liveMatches.map((t) => t.id), ["crop-video"], `searchCatalog(${JSON.stringify(q)})`);
    assert.deepEqual(synth.searchTools(q).liveMatches.map((t) => t.id), ["crop-video"], `searchTools(${JSON.stringify(q)})`);
  }
  // Code/path/filename forms are never hijacked to reframe-video.
  for (const trap of ["/crop-video", "crop.video", "crop-video()", "--crop-video"]) {
    assert.equal(synth.getToolById(trap), null, `getToolById(${JSON.stringify(trap)})`);
  }
  // Excluding crop-video from scope still allows reframe-video's alias to work.
  const withoutCropVideo = Object.fromEntries(synth.TOOLS_CATALOG.filter((t) => t.id !== "crop-video").map((t) => [t.id, t]));
  assert.deepEqual(synth.searchCatalog("crop video", withoutCropVideo).liveMatches.map((t) => t.id), ["reframe-video"]);

  // 2. Live display name beats former alias (FORMER_NAMES) and legacy synonym (OTHER_NAMES).
  for (const q of ["Audio Enhancer", "Audio  Enhancer", "Audio_Enhancer", "audio-enhancer", "Audio Enhancer!", "audioenhancer"]) {
    assert.equal(synth.getToolById(q)?.id, "sound-enhancer", `getToolById(${JSON.stringify(q)})`);
    assert.deepEqual(synth.searchCatalog(q).liveMatches.map((t) => t.id), ["sound-enhancer"], `searchCatalog(${JSON.stringify(q)})`);
  }
  for (const q of ["Video Editor", "Video  Editor", "Video_Editor", "video-editor", "Video Editor!", "videoeditor"]) {
    assert.equal(synth.getToolById(q)?.id, "clip-studio", `getToolById(${JSON.stringify(q)})`);
    assert.deepEqual(synth.searchCatalog(q).liveMatches.map((t) => t.id), ["clip-studio"], `searchCatalog(${JSON.stringify(q)})`);
  }

  // 3. Canonical ID beats display name.
  for (const q of ["edit-video", "edit_video", "Edit Video", "Edit  Video!"]) {
    assert.equal(synth.getToolById(q)?.id, "edit-video", `getToolById(${JSON.stringify(q)})`);
    assert.deepEqual(synth.searchCatalog(q).liveMatches.map((t) => t.id), ["edit-video"], `searchCatalog(${JSON.stringify(q)})`);
  }

  // 4. Strict exact IDs and intentional collisions are preserved.
  assert.equal(synth.getToolById("audio-trim")?.id, "audio-trim");
  assert.equal(synth.getToolById("audio_trim")?.id, "audio-trim");
  assert.equal(synth.getToolById("audio\u2013trim!")?.id, "audio-trim");
  assert.equal(synth.getToolById("audiotrim")?.id, "audiotrim");
  assert.equal(synth.getToolById("audiotrim!")?.id, "audiotrim");
  assert.deepEqual(synth.searchCatalog("audio-trim").liveMatches.map((t) => t.id), ["audio-trim"]);
  assert.deepEqual(synth.searchCatalog("audiotrim").liveMatches.map((t) => t.id), ["audiotrim"]);

  assert.equal(synth.getToolById("foo_bar")?.id, "foo_bar");
  assert.equal(synth.getToolById("foo-bar")?.id, "foo-bar");
  assert.equal(synth.getToolById("foo_bar_2")?.id, "foo_bar");
  assert.deepEqual(synth.searchCatalog("foo_bar").liveMatches.map((t) => t.id), ["foo_bar"]);
  assert.deepEqual(synth.searchCatalog("foo-bar").liveMatches.map((t) => t.id), ["foo-bar"]);

  // 5. "&" vs "and" display names: literal name wins on collision; conjunction equivalents stay limited to actual "&" names.
  assert.equal(synth.getToolById("Trim & Split")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim&Split")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim& Split")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim &Split")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim \uff06 Split")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim + Split")?.id, "trim-split");
  assert.equal(synth.getToolById("\u00abTrim & Split\u00bb:")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim  &  Split!")?.id, "trim-split");
  assert.equal(synth.getToolById("Trim and Split")?.id, "trim-and-split-alt");
  assert.equal(synth.getToolById("Trim and Split!")?.id, "trim-and-split-alt");
  // Tools without "&" do not accept "+" or "&" as word separators.
  assert.equal(synth.getToolById("crop + video"), null);
  assert.equal(synth.getToolById("crop & video"), null);
  assert.equal(synth.getToolById("audio + trim"), null);
  assert.equal(synth.getToolById("audio & trim"), null);
  for (const q of ["Mix & Master", "Mix&Master", "Mix \uff06 Master", "Mix + Master", "Mix and Master", "mix-and-master", "Mix and Master!"]) {
    assert.equal(synth.getToolById(q)?.id, "mix-master", `getToolById(${JSON.stringify(q)})`);
    assert.deepEqual(synth.searchCatalog(q).liveMatches.map((t) => t.id), ["mix-master"], `searchCatalog(${JSON.stringify(q)})`);
  }
});
