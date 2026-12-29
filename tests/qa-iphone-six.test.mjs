import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import { BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output } from "mediabunny";
import { websiteApps } from "../src/website.js";
import { FLOWS, HOOKS, MUTATIONS, REFRAME_LOOKS, TOOLS, VIDEO_WORDS, decodePng, decodeSound, editStats, videoSample, videoTracks, wavStats, wer, words, cutoutStats, upscaleStats } from "../scripts/qa-iphone-six.mjs";
import { sampleTrack } from "../src/tools/edit-video/sample.js";
import { JUDGE, proof, savedCheck } from "../scripts/proof/proofs/iphone-six.mjs";

function png(width, height, pixel, filter = 0) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const line = Buffer.alloc(1 + width * 4);
    line[0] = filter;
    for (let x = 0; x < width; x++) {
      const px = pixel(x, y);
      for (let c = 0; c < 4; c++) {
        // Sub filter: store the difference from the pixel to the left.
        const left = filter === 1 && x ? pixel(x - 1, y)[c] : 0;
        line[1 + x * 4 + c] = (px[c] - left) & 255;
      }
    }
    rows.push(line);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "ascii");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

function wav(samples, rate = 24000) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("every homepage tool has a flow and a mutation that breaks its output", () => {
  assert.deepEqual(TOOLS, Object.keys(websiteApps));
  assert.deepEqual(Object.keys(FLOWS).sort(), [...TOOLS].sort());
  assert.deepEqual(Object.keys(JUDGE).sort(), [...TOOLS].sort());
  for (const m of Object.values(MUTATIONS)) assert.doesNotThrow(() => new vm.Script(HOOKS[m.kind]), m.kind);
  assert.deepEqual(Object.values(MUTATIONS).map(m => m.tool).sort(), [...TOOLS].sort());
  assert.deepEqual(new Set(Object.values(MUTATIONS).map(m => m.kind)), new Set(["audio", "image", "text", "video"]));
  assert.deepEqual(proof.needs, ["iphone", "production", "network"]);
  assert.deepEqual(proof.mutations.map(m => m.env.IPHONE_SIX_MUTATION), Object.keys(MUTATIONS));
});

// The flows find buttons by their words. The fake phones below press whatever they are told, so
// only this test notices when a panel's button gets another name.
test("every button the flows press is still in the panels", () => {
  const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const pressed = new Set([...read("scripts/qa-iphone-six.mjs").matchAll(/tapButton\(s, "[\w-]+", "([^"]+)"/g)].map(m => m[1]));
  const panels = ["studio", "sound", "photos", "local-vision", "edit-video", "reframe-video", "find-moments", "identify-speakers", "remove-music"].map(name => read(`src/tools/${name}.js`)).join("\n");
  assert.ok(pressed.size >= 10, "found the buttons");
  // Image Upscaler names its key after the file it saves. The phone's sample is a WebP, so the key says PNG.
  assert.ok(pressed.delete("Save PNG") && /lossy && !alpha \? \[.*"JPG"\] : \[.*"PNG"\]/.test(panels) && panels.includes('button("Save " + kind'), "Image Upscaler saves its sample as a PNG");
  for (const words of pressed) {
    const made = /^Save (clean|original) WAV$/.test(words) ? ['"Save " + name + " WAV"'] : [`button("${words}"`, `actionKey("${words}"`, `exportKey(download, "${words}"`, `makeStem("voice", "${words}"`];
    assert.ok(made.some(code => panels.includes(code)), `no panel has a button that says ${words}`);
  }
});

test("decodePng reads RGBA through None and Sub filters", () => {
  const pixel = (x, y) => [x * 40, y * 50, 200, x === 0 ? 0 : 255];
  for (const filter of [0, 1]) {
    const { width, height, rgba } = decodePng(png(4, 3, pixel, filter));
    assert.equal(width, 4);
    assert.equal(height, 3);
    assert.deepEqual([...rgba.subarray((2 * 4 + 3) * 4, (2 * 4 + 3) * 4 + 4)], [120, 100, 200, 255]);
  }
  assert.throws(() => decodePng(Buffer.from("not a png")), /not a PNG/);
});

test("wavStats tells speech with noise from silence and finds the noise floor", () => {
  const rate = 24000, n = rate * 2;
  const noisy = Array.from({ length: n }, (_, i) => (i < n / 2 ? 0.3 * Math.sin(i / 7) : 0) + 0.003 * Math.sin(i * 1.3));
  const s = wavStats(wav(noisy, rate));
  assert.equal(s.sample_rate, rate);
  assert.equal(s.duration_s, 2);
  assert(s.rms_dbfs > -20 && s.peak_dbfs > -12);
  assert(s.noise_floor_dbfs < -45 && s.noise_floor_dbfs > -60);
  assert(s.speech_dbfs > -15);
  const silent = wavStats(wav(new Array(n).fill(0), rate));
  assert.equal(silent.nonzero_fraction, 0);
  assert.equal(silent.silent_window_fraction, 1);
  assert.equal(silent.noise_floor_dbfs, null);
  assert.deepEqual(wavStats(Buffer.from("RIFF")).problems, ["not_riff_wave"]);
});

test("wer counts word edits and ignores case, punctuation and timestamps", () => {
  assert.equal(wer("Ask not what your country can do", "[00:01] ask NOT, what your country can do."), 0);
  assert.equal(wer("one two three four", "one three four"), 0.25);
  assert.equal(wer("one two three four", "one"), 0.75);
  assert.deepEqual(words("Don't stop [01:05] now!"), ["dont", "stop", "now"]);
});

test("cutoutStats separates a clear backdrop from a solid subject", () => {
  const cut = decodePng(png(40, 30, (x, y) => (x > 10 && x < 30 && y > 5 && y < 25 ? [200, 90, 40, 255] : [0, 0, 0, 0])));
  const s = cutoutStats(cut);
  assert.equal(s.transparent_corners, 4);
  assert(s.solid_fraction > 0.2 && s.clear_fraction > 0.5);
  assert.equal(s.backdrop_in_subject, 0);
  assert.deepEqual(s.subject_rgb, [200, 90, 40]);
  const blank = cutoutStats(decodePng(png(40, 30, () => [0, 0, 0, 0])));
  assert.equal(blank.solid_fraction, 0);
  assert.equal(blank.subject_rgb, null);
});

test("upscaleStats checks the website's 4x size and the shrunk match with the input", () => {
  const input = decodePng(png(8, 6, (x, y) => [x * 30, y * 40, (x * y * 9) & 255, 255]));
  const good = decodePng(png(32, 24, (x, y) => [(x >> 2) * 30, (y >> 2) * 40, ((x >> 2) * (y >> 2) * 9) & 255, 255]));
  const s = upscaleStats(good, input);
  assert.equal(s.psnr_db, 99);
  assert(s.input_stddev > 20);
  const blank = upscaleStats(decodePng(png(32, 24, () => [0, 0, 0, 0])), input);
  assert(blank.psnr_db < 15);
  assert.equal(upscaleStats(input, input).psnr_db, null);
});

// ---- Edit Video

const RATE = 24000;
const joined = (pcm, ranges) => Float32Array.from(ranges.flatMap(([a, b]) => [...pcm.subarray(Math.round(a * RATE), Math.round(b * RATE))]));
// What Remove fillers and Shorten pauses keep: both ums go, and a short breath stays of the pause.
const cleaned = ({ pcm, marks: [, , um, days, late, question] }) =>
  joined(pcm, [[0, um.start], [um.end, days.end + 0.15], [late.start - 0.15, late.start], [late.end, pcm.length / RATE]]);
// A stand-in for the recording in which no two stretches sound alike.
function noise(length) {
  let seed = 7, low = 0;
  return Float32Array.from({ length }, () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    low += 0.05 * (seed / 2147483648 - low);
    return 4 * low;
  });
}

test("editStats tells an edited video's sound from the original, a leftover um and a damaged line", () => {
  const truth = sampleTrack(noise(308400)), { pcm, marks: [, , um, days, late] } = truth, end = pcm.length / RATE;
  const original = editStats(pcm, truth);
  assert(original.weakest_line > 0.9 && original.strongest_um > 0.9 && original.longest_quiet_s > 1.9, JSON.stringify(original));
  const edited = editStats(cleaned(truth), truth);
  assert(edited.weakest_line > 0.9, "lines are whole: " + edited.weakest_line);
  assert(edited.strongest_um < 0.8, "ums are gone: " + edited.strongest_um);
  assert(edited.longest_quiet_s < 1.5 && edited.duration_s < edited.original_s - 1.5);
  const oneUm = editStats(joined(pcm, [[0, days.end + 0.15], [late.end, end]]), truth);
  assert(oneUm.strongest_um > 0.9, "one um is enough to fail: " + oneUm.strongest_um);
  const damaged = editStats(joined(pcm, [[0, um.start], [days.start + 0.6, days.end + 0.15], [late.end, end]]), truth);
  assert(damaged.weakest_line < 0.85, "a clipped line is caught: " + damaged.weakest_line);
  const silent = editStats(new Float32Array(8 * RATE), truth);
  assert.equal(silent.weakest_line, 0);
});

test("the Edit Video mutation saves the opened video in place of the edited one and touches nothing else", () => {
  const given = [], page = vm.createContext({ Blob, File, URL: { createObjectURL: b => (given.push(b), "blob:" + given.length) } });
  vm.runInContext(HOOKS.video, page);
  const make = page.URL.createObjectURL;
  const worker = new Blob(["import 1"], { type: "text/javascript" }), early = new Blob(["early"], { type: "video/mp4" });
  const opened = new File(["original"], "Sample video.mp4", { type: "video/mp4" }), edited = new Blob(["edit"], { type: "video/mp4" });
  assert.equal(make(worker), "blob:1");
  for (const b of [early, opened, edited, worker]) make(b);
  assert.deepEqual([given[0], given[1], given[2], given[4]], [worker, early, opened, worker]);
  assert.notEqual(given[3], edited);
  assert.equal(given[3].size, opened.size);
  assert.equal(given[3].type, "video/mp4");
});

// AAC written by the Mac's own encoder, beside a picture track that only has the right shape.
async function sampleMp4(pcm, [codedWidth, codedHeight] = [960, 540]) {
  const dir = mkdtempSync(join(tmpdir(), "six-test-"));
  try {
    writeFileSync(join(dir, "a.wav"), wav(Array.from(pcm), RATE));
    execFileSync("afconvert", ["-f", "m4af", "-d", "aac@48000", "-b", "96000", join(dir, "a.wav"), join(dir, "a.m4a")], { stdio: "pipe" });
    const input = new Input({ source: new BufferSource(readFileSync(join(dir, "a.m4a"))), formats: [MP4] });
    const track = await input.getPrimaryAudioTrack(), sound = { decoderConfig: await track.getDecoderConfig() };
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const pictures = new EncodedVideoPacketSource("avc"), sounds = new EncodedAudioPacketSource("aac");
    output.addVideoTrack(pictures);
    output.addAudioTrack(sounds);
    await output.start();
    const picture = { decoderConfig: { codec: "avc1.42c00a", codedWidth, codedHeight,
      description: Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex")) } };
    for (let i = 0; i < Math.round(pcm.length / RATE * 24); i++)
      await pictures.add(new EncodedPacket(Uint8Array.of(0, 0, 0, 4, i % 48 ? 0x41 : 0x65, 0, i, 128), i % 48 ? "delta" : "key", i / 24, 1 / 24), picture);
    for await (const packet of new EncodedPacketSink(track).packets()) if (packet.timestamp >= 0) await sounds.add(packet, sound);
    await output.finalize();
    input.dispose();
    return Buffer.from(output.target.buffer);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Answers the flow's page scripts from a list, and compiles each one so a typo cannot wait for a phone.
function fakePhone(bytes, shown, { stopped } = {}) {
  const taps = [], clock = "0:0" + Math.floor(shown);
  const answers = [
    [/reloaded:/, () => ({ reloaded: false, ready: !stopped, says: stopped || "" })],
    [/cut_fillers:/, () => ({ fillers: 2, cut_fillers: 2, cut_words: 0, cut_pauses: taps.includes("Shorten pauses") ? 1 : 0 })],
    [/\.join\(" "\)/, () => VIDEO_WORDS],
    [/timecode/, () => clock + " / " + clock],
    [/ev-note/, () => "Saved. Your video is 0:0" + shown + " long."],
    [/e\.name, type/, () => ({ name: "Sample-video-edited.mp4", type: "video/mp4", size: bytes.length })],
    [/dataset\.backend/, () => null],
  ];
  const compile = script => new Function("done", script);
  return { taps,
    async navigate() {}, async click(selector) { if (/ev-player/.test(selector)) taps.push("Play"); },
    async until(expression) { compile("return !!(" + expression + ")"); },
    async js(script) {
      compile(script);
      const label = script.match(/textContent\.trim\(\)\.startsWith\("([^"]+)"\)/)?.[1];
      if (label) return void taps.push(label);
      return answers.find(([test]) => test.test(script))?.[1]();
    },
    async jsAsync(script, args) {
      compile(script);
      return /readAsDataURL/.test(script) ? bytes.subarray(args[0], args[0] + args[1]).toString("base64") : { contrast: 40 };
    } };
}
const judged = row => JUDGE["edit-video"](row).filter(c => !c.pass).map(c => c.name.replace("edit-video: ", ""));
const flow = async (s, row = {}) => { await FLOWS["edit-video"]({ s, row, qaRun: "test", outDir: null, hook: HOOKS.video }); return row; };

test("the Edit Video flow passes a cleaned sample and fails the unedited one", { skip: process.platform !== "darwin" && "needs macOS afconvert" }, async () => {
  const truth = videoSample(), edit = cleaned(truth), shown = Math.floor(edit.length / RATE);
  const good = await sampleMp4(edit), phone = fakePhone(good, shown), row = await flow(phone);
  const tenths = await flow(fakePhone(good, (Math.floor(edit.length * 10 / RATE) / 10).toFixed(1)));
  assert.equal(tenths.shown_tenths, true);
  assert.deepEqual(judged(tenths), []);
  assert.ok(judged({ ...tenths, shown_s: tenths.shown_s - 0.6 }).includes("as long as the panel says"));
  assert.deepEqual(phone.taps, ["Try a sample", "Remove fillers", "Shorten pauses", "Play", "Save video"]);
  assert.deepEqual(judged(row), []);
  assert.equal(row.text.wer_screen, 0);

  // What the mutation saves: the same clicks and the same name, with nothing cut from the file.
  const unedited = await flow(fakePhone(await sampleMp4(truth.pcm), shown));
  assert.deepEqual(judged(unedited), ["as long as the panel says", "shorter than the original", "long pause gone from the file", "ums gone from the file"]);

  assert.deepEqual(await videoTracks(good), row.video && (({ name_ok, ...tracks }) => tracks)(row.video));
  assert.throws(() => decodeSound(Buffer.from("not a video"), "mp4"));
});

test("the Edit Video flow stops with the panel's own message, and its checks fail without a result", async () => {
  await assert.rejects(flow(fakePhone(Buffer.alloc(0), 8, { stopped: "This device ran out of memory. Close other tabs or try a shorter video." })), /the panel stopped: This device ran out of memory/);
  assert.equal(judged({}).length, JUDGE["edit-video"]({}).length);
  // A phone that never saves fails the proof, but must not pass for a caught mutation.
  const stopped = { ok: false, step: "transcript", error: "the page reloaded during the analysis" };
  assert.deepEqual([savedCheck("edit-video", stopped).pass, savedCheck("edit-video", stopped).infra], [false, undefined]);
  assert.equal(savedCheck("edit-video", stopped, { id: "edit-video-unedited-save" }).infra, true);
  assert.equal(savedCheck("voice", stopped, { id: "voice-silent-wav" }).infra, undefined);
});

// ---- Reframe Video

// The share of each shirt a right result shows, by time: amber on the right, teal on the left.
const SHIRT = { left: { teal: 0.12, amber: 0 }, right: { teal: 0, amber: 0.12 }, both: { teal: 0.06, amber: 0.06 } };
function framingPhone(bytes, { shows = REFRAME_LOOKS.map(([, who]) => who), stopped, picked = true } = {}) {
  const taps = [], times = REFRAME_LOOKS.map(([t]) => t);
  const answers = [
    [/reloaded:/, () => ({ reloaded: false, ready: !stopped, says: stopped || "" })],
    [/rf-note/, () => picked],
    [/timecode/, () => "0:10 / 0:10"],
    [/e\.name, type/, () => ({ name: "Sample-video-vertical.mp4", type: "video/mp4", size: bytes.length })],
    [/dataset\.backend/, () => null],
  ];
  const compile = script => new Function("done", script);
  return { taps,
    async navigate() {}, async click(selector) { if (/rf-people/.test(selector)) taps.push("face"); else if (/td-keys/.test(selector)) taps.push("Play"); },
    async until(expression) { compile("return !!(" + expression + ")"); },
    async js(script) {
      compile(script);
      const label = script.match(/textContent\.trim\(\)\.startsWith\("([^"]+)"\)/)?.[1];
      if (label) return void taps.push(label);
      return answers.find(([test]) => test.test(script))?.[1]();
    },
    async jsAsync(script, args) {
      compile(script);
      if (/readAsDataURL/.test(script)) return bytes.subarray(args[0], args[0] + args[1]).toString("base64");
      assert.deepEqual(args[0], times);
      return { looks: times.map((t, i) => ({ t, ...SHIRT[shows[i]] })) };
    } };
}
const reframeJudged = row => JUDGE["reframe-video"](row).filter(c => !c.pass).map(c => c.name.replace("reframe-video: ", ""));
const reframeFlow = async (s, row = {}) => { await FLOWS["reframe-video"]({ s, row, qaRun: "test", outDir: null, hook: HOOKS.video }); return row; };

test("the Reframe Video flow passes a vertical sample and fails the original wide one", { skip: process.platform !== "darwin" && "needs macOS afconvert" }, async () => {
  const talk = videoSample().pcm.subarray(0, 10 * RATE);
  const phone = framingPhone(await sampleMp4(talk, [720, 1280])), row = await reframeFlow(phone);
  assert.deepEqual(phone.taps, ["Try a sample", "Framing", "face", "Preview", "Play", "Save video"]);
  assert.deepEqual(reframeJudged(row), []);

  // What the mutation saves: the same taps and name around the wide picture, with both people in it.
  const wide = await reframeFlow(framingPhone(await sampleMp4(talk, [1280, 720]), { shows: ["both", "both", "right"] }));
  assert.deepEqual(reframeJudged(wide), ["vertical 720 x 1280", "shows only the person on the right at 1 s", "shows only the person on the left at 6.8 s"]);

  // A tap that changed nothing leaves the first scene on the person on the left.
  const ignored = await reframeFlow(framingPhone(await sampleMp4(talk, [720, 1280]), { shows: ["left", "left", "right"], picked: false }));
  assert.deepEqual(reframeJudged(ignored), ["a tapped face is followed", "shows only the person on the right at 1 s"]);
});

test("the Reframe Video flow stops with the panel's own message, and its checks fail without a result", async () => {
  await assert.rejects(reframeFlow(framingPhone(Buffer.alloc(0), { stopped: "This browser can't save video." })), /the panel stopped: This browser can't save video/);
  assert.equal(reframeJudged({}).length, JUDGE["reframe-video"]({}).length);
  const stopped = { ok: false, step: "sample", error: "the page reloaded" };
  assert.equal(savedCheck("reframe-video", stopped, { id: "reframe-video-original-save" }).infra, true);
});
