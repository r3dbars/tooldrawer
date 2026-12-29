import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { BATCH } from "../src/catalog.mjs";
import { planBatch } from "../src/core/batch-plan.mjs";

describe("batch plan", () => {
  let dir, media, outputDir;
  const add = async (name, data = name) => {
    const file = path.join(media, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
    return file;
  };
  const plan = (options) => planBatch({ outputDir, ...options });
  const refuses = (options, message) => assert.rejects(plan(options), { code: "invalid_input", message });
  const last = (item) => item.steps.at(-1).outputPath;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-batch-"));
    media = path.join(dir, "media");
    outputDir = path.join(dir, "out");
    await mkdir(media);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("lists one folder level in order and writes nothing", async () => {
    for (const name of ["b.WAV", "a.wav", "notes.pdf", "._a.wav", "nested/c.wav", "folder.wav/d.wav"]) await add(name);
    const result = await plan({ inputs: [media], steps: ["clean-audio"] });
    assert.deepEqual(result.map((item) => path.basename(item.inputPath)), ["a.wav", "b.WAV"]);
    assert.deepEqual(Object.keys(result[0].steps[0]), ["tool", "outputPath"]);
    assert.deepEqual((await readdir(dir)).sort(), ["media"]);
  });

  it("gives every tool its own file type", async () => {
    const files = { wav: await add("a.wav"), mp4: await add("a.mp4"), png: await add("a.png"), txt: await add("a.txt") };
    for (const [tool, input, ext] of [
      ["speak", "txt", ".wav"], ["transcribe", "wav", ".txt"], ["clean-audio", "wav", ".wav"],
      ["cutout", "png", ".png"], ["upscale", "png", ".png"], ["edit-video", "mp4", ".mp4"],
      ["add-captions", "mp4", ".mp4"], ["reframe-video", "mp4", ".mp4"],
      ["find-moments", "mp4", ".json"], ["identify-speakers", "wav", ".json"], ["remove-music", "wav", ".wav"],
    ]) {
      const [item] = await plan({ inputs: [files[input]], steps: [tool] });
      assert.equal(path.extname(last(item)), ext, tool);
      assert.equal(path.dirname(last(item)), outputDir);
    }
  });
  it("applies format to the last transcript and keeps earlier ones as text", async () => {
    const input = await add("talk.mp4");
    const [item] = await plan({ inputs: [input], steps: ["edit-video", "transcribe", "speak", "transcribe"], format: "srt" });
    assert.deepEqual(item.steps.map((s) => [s.tool, path.extname(s.outputPath), s.format]), [
      ["edit-video", ".mp4", undefined], ["transcribe", ".txt", "text"], ["speak", ".wav", undefined], ["transcribe", ".srt", "srt"],
    ]);
    const [plain] = await plan({ inputs: [input], steps: ["transcribe"] });
    assert.equal(plain.steps[0].format, "text");
  });

  it("keeps same-named files apart and names stable as the batch changes", async () => {
    const one = await add("mon/talk.wav"), two = await add("tue/talk.wav"), mp3 = await add("mon/talk.mp3");
    const steps = ["clean-audio", "clean-audio", "transcribe"];
    const all = await plan({ inputs: [one, two, mp3], steps });
    const outputs = all.flatMap((item) => item.steps.map((s) => s.outputPath));
    assert.equal(new Set(outputs.map((p) => p.toLowerCase())).size, 9);
    assert.deepEqual(await plan({ inputs: [two], steps }), [all[1]]);
    // Finished outputs do not change the plan, so a run can resume.
    await mkdir(outputDir);
    for (const output of outputs) await writeFile(output, "done");
    assert.deepEqual(await plan({ inputs: [one, two, mp3], steps }), all);
  });

  it("never gives two recipes the same result path", async () => {
    const input = await add("talk.mp4");
    const paths = [];
    for (const steps of [["transcribe"], ["clean-audio", "transcribe"], ["edit-video", "transcribe"]]) {
      paths.push(last((await plan({ inputs: [input], steps }))[0]));
    }
    assert.equal(new Set(paths).size, 3);
  });

  it("pairs media with subtitles and separates different settings on resume", async () => {
    const scripts = { inputs: [await add("part 1.txt")], steps: ["speak", "transcribe"], format: "srt" };
    const [emma] = await plan({ ...scripts, voice: "Emma" });
    assert.equal(emma.steps[0].voice, "bf_emma");
    assert.equal(last(emma), emma.steps[0].outputPath.replace(/\.wav$/, ".srt"));
    assert.equal(last(emma), last((await plan({ ...scripts, voice: "bf_emma" }))[0]));
    assert.notEqual(last(emma), last((await plan(scripts))[0]));
    const videos = { inputs: [await add("clip.mp4")], steps: ["edit-video", "transcribe"], format: "vtt" };
    const [held] = await plan({ ...videos, keepPauses: true });
    assert.equal(last(held), held.steps[0].outputPath.replace(/\.mp4$/, ".vtt"));
    assert.notEqual(last(held), last((await plan(videos))[0]));
    const photos = { inputs: [await add("tile.png")], steps: ["cutout", "upscale"], solidBackground: true };
    const [small] = await plan({ ...photos, width: 720 });
    const [large] = await plan(photos);
    assert.equal(small.steps[0].outputPath, large.steps[0].outputPath);
    assert.notEqual(last(small), last(large));
    assert.notEqual(last(large), last((await plan({ ...photos, solidBackground: false }))[0]));
    await refuses({ ...videos, width: 720 }, /upscale/);
    await refuses({ ...scripts, keepPauses: true }, /edit-video/);
    await refuses({ ...videos, voice: "Emma" }, /speak/);
    await refuses({ ...scripts, solidBackground: true }, /cutout/);
  });

  it("never reuses a result made with another setting", async () => {
    const samples = {
      voice: ["a.txt", "speak", "Emma"], width: ["a.png", "upscale", 720], keepPauses: ["a.mp4", "edit-video", true],
      solidBackground: ["a.png", "cutout", true], format: ["a.wav", "transcribe", "srt"],
    };
    const settings = Object.keys(BATCH.jsonSchema.input.properties).filter((name) => !["inputs", "steps", "outputDir", "offline", "failFast", "dryRun"].includes(name));
    assert.deepEqual(Object.keys(samples).sort(), settings.sort(), "Add a new setting to SETTINGS in core/batch-plan.mjs, and here.");
    for (const [name, [file, tool, value]] of Object.entries(samples)) {
      const job = { inputs: [await add(file)], steps: [tool] };
      assert.notEqual(last((await plan({ ...job, [name]: value }))[0]), last((await plan(job))[0]), name);
    }
    await refuses({ inputs: [await add("a.txt")], steps: ["speak"], pitch: 2 }, /Unknown setting: pitch/);
  });

  it("keeps long names within file system limits", async () => {
    const input = await add(`${"é".repeat(120)}.wav`);
    const [item] = await plan({ inputs: [input], steps: Array(20).fill("clean-audio") });
    const names = item.steps.map((s) => path.basename(s.outputPath));
    assert.equal(new Set(names).size, 20);
    for (const name of names) assert.ok(Buffer.byteLength(name) <= 200, name);
  });

  it("runs a file once when it is listed twice or through a link", async () => {
    const input = await add("a.wav");
    await symlink(input, path.join(dir, "alias.wav"));
    const result = await plan({ inputs: [media, input, path.join(dir, "alias.wav")], steps: ["transcribe"] });
    assert.equal(result.length, 1);
  });

  it("deduplicates Unicode aliases only when they name the same file and keeps matching stems distinct", async () => {
    const stem = "Café 🎙️ " + "海".repeat(30);
    const first = await add(path.join("one", stem + ".wav"));
    const second = await add(path.join("two", stem + ".wav"));
    const alternate = first.normalize("NFD");
    const distinct = await writeFile(alternate, "another", { flag: "wx" }).then(() => true, err => {
      if (err.code !== "EEXIST") throw err;
      return false;
    });
    const inputs = [first, alternate, pathToFileURL(first).href, second];
    const outputs = async files => (await plan({ inputs: files, steps: ["clean-audio"] })).map(last);
    const names = await outputs(inputs);
    assert.equal(names.length, distinct ? 3 : 2);
    assert.equal(new Set(names).size, names.length);
    assert.deepEqual((await outputs(inputs.reverse())).sort(), names.sort());
  });

  it("counts exclusions only once when a folder and its aliases are repeated", async () => {
    const input = await add("a.wav");
    await add("notes.csv");
    await add("nested/b.wav");
    const alias = path.join(dir, "alias");
    await symlink(media, alias, "junction");
    const omitted = { files: 0, folders: 0 };
    const result = await planBatch({ inputs: [media, alias, media, input], outputDir, steps: ["clean-audio"] }, omitted);
    assert.deepEqual(result.map(item => item.inputPath), [input]);
    assert.deepEqual(omitted, { files: 1, folders: 1 });
  });

  it("leaves a broken file in a folder for its own run to report", async () => {
    await add("a.wav");
    await symlink(path.join(dir, "gone.wav"), path.join(media, "b.wav"));
    assert.equal((await plan({ inputs: [media], steps: ["transcribe"] })).length, 2);
  });

  it("keeps a missing or unsupported file in the plan so the rest can still run", async () => {
    const wav = await add("ok.wav");
    const png = await add("notes.png");
    const gone = path.join(media, "gone.wav");
    const mixed = await plan({ inputs: [wav, gone, png], steps: ["transcribe"] });
    assert.deepEqual(mixed.map((item) => [path.basename(item.inputPath), item.issue ?? null]), [
      ["ok.wav", null], ["gone.wav", "missing_input"], ["notes.png", "unsupported_type"],
    ]);
    assert.equal(new Set(mixed.flatMap((item) => item.steps.map((step) => step.outputPath))).size, 3);
  });

  it("refuses an output that is an input", async () => {
    const input = await add("a.wav"), steps = ["clean-audio"];
    await refuses({ inputs: [media], steps, outputDir: media }, /also an input folder/);
    const [item] = await plan({ inputs: [input], steps });
    await mkdir(outputDir);
    for (const make of [link, symlink]) {
      await make(input, last(item));
      await refuses({ inputs: [input], steps }, /replace an input/);
      await rm(last(item));
    }
    await mkdir(last(item));
    await refuses({ inputs: [input], steps }, /is a directory/);
  });

  it("refuses steps that do not fit together", async () => {
    const wav = await add("a.wav"), png = await add("a.png");
    await refuses({ inputs: [wav], steps: ["transcribe", "clean-audio"] }, /clean-audio cannot open the \.txt/);
    await refuses({ inputs: [png], steps: ["cutout", "transcribe"] }, /transcribe cannot open the \.png/);
  });

  it("refuses malformed requests", async () => {
    const wav = await add("a.wav");
    await assert.rejects(planBatch(), { code: "invalid_input" });
    for (const inputs of [undefined, [], "a.wav", [""], [1]]) await refuses({ inputs, steps: ["transcribe"] }, /inputs must be/);
    for (const steps of [undefined, [], "transcribe"]) await refuses({ inputs: [wav], steps }, /steps must be/);
    for (const step of ["clean_audio", "toString", null, {}]) await refuses({ inputs: [wav], steps: [step] }, /Unknown step/);
    const [txtAlias] = await plan({ inputs: [wav], steps: ["transcribe"], format: "txt" });
    assert.equal(txtAlias.steps[0].format, "text");
    assert.equal(path.extname(last(txtAlias)), ".txt");
    await refuses({ inputs: [wav], steps: ["transcribe"], format: "docx" }, /Unknown transcript format/);
    await refuses({ inputs: [wav], steps: ["transcribe", "speak"], format: "srt" }, /last step/);
    await refuses({ inputs: [wav], steps: ["transcribe"], outputDir: " " }, /outputDir must be/);
    await refuses({ inputs: [wav], steps: ["transcribe"], outputDir: wav }, /Cannot save/);
    await refuses({ inputs: [media], steps: ["cutout"] }, /No supported files/);
  });

  it("chains remove-music video outputs into reframe-video and add-captions while keeping wav for audio", async () => {
    const mp4 = await add("clip.mp4");
    const mov = await add("clip.mov");
    const wav = await add("memo.wav");
    const [videoChain] = await plan({ inputs: [mp4], steps: ["remove-music", "reframe-video", "add-captions"] });
    assert.deepEqual(videoChain.steps.map((s) => [s.tool, path.extname(s.outputPath)]), [
      ["remove-music", ".mp4"], ["reframe-video", ".mp4"], ["add-captions", ".mp4"],
    ]);
    const [movOnly] = await plan({ inputs: [mov], steps: ["remove-music"] });
    assert.equal(path.extname(movOnly.steps[0].outputPath), ".mp4");
    const mkv = await add("clip.mkv");
    const [mkvOnly] = await plan({ inputs: [mkv], steps: ["remove-music"] });
    assert.equal(path.extname(mkvOnly.steps[0].outputPath), ".mkv");
    const [audioOnly] = await plan({ inputs: [wav], steps: ["remove-music"] });
    assert.equal(path.extname(audioOnly.steps[0].outputPath), ".wav");
    const [blocked] = await plan({ inputs: [wav], steps: ["remove-music", "reframe-video"] });
    assert.equal(blocked.issue, "unsupported_type");
  });

  it("supports format for identify-speakers as the final step", async () => {
    const wav = await add("interview.wav");
    for (const [format, ext, normalized] of [
      ["json", ".json", "json"], ["srt", ".srt", "srt"], ["vtt", ".vtt", "vtt"], ["txt", ".txt", "txt"], ["text", ".txt", "txt"],
    ]) {
      const [item] = await plan({ inputs: [wav], steps: ["remove-music", "identify-speakers"], format });
      assert.equal(path.extname(last(item)), ext, format);
      assert.equal(item.steps.at(-1).format, normalized, format);
    }
    await refuses({ inputs: [wav], steps: ["identify-speakers"], format: "docx" }, /Unknown speaker format/);
  });
});
