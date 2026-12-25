// The website's tools run on the paired physical iPhone in Safari against production, each
// from a real tap through to its saved file, and each saved file is checked: decoded PCM,
// PNG pixels, transcript words, video tracks and cuts. scripts/qa-iphone-six.mjs drives the phone and measures;
// this file judges. The voice WAV is also transcribed on this Mac with the local CLI, so the
// proof hears the words, not just a level.
//
// Needs: QA_IPHONE_UDID for the paired, unlocked iPhone (Web Inspector and Remote Automation
// on), and packages/tooldrawer's dependencies (npm ci --prefix packages/tooldrawer, or a link
// to a checkout that has them). A dedicated safaridriver starts on port 51963 unless
// QA_SAFARIDRIVER_URL names one already running.
import { spawn } from "node:child_process";
import { writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { check } from "../contract.mjs";
import { MUTATIONS, REFRAME_LOOKS, TOOLS, VOICE_TEXT, wer } from "../../qa-iphone-six.mjs";

function run(cmd, args, { cwd, env, timeoutMs }) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", fail);
    child.on("close", code => { clearTimeout(timer); done({ code, out, err }); });
  });
}

const within = (v, lo, hi) => typeof v === "number" && v >= lo && v <= hi;

// Checks per tool, from the receipt row. Each returns a list of checks.
export const JUDGE = {
  voice: (r, extra) => [
    check("voice: WAV header", r.wav && !r.wav.problems.length && r.wav.format === 1 && r.wav.bits === 16 && r.wav.channels === 1 && r.wav.sample_rate === 24000,
      "16-bit PCM mono 24000 Hz", r.wav && [r.wav.problems.join("+") || "ok", r.wav.bits + "-bit", r.wav.channels + " ch", r.wav.sample_rate + " Hz"].join(" ")),
    check("voice: duration fits the script", within(r.wav?.duration_s, 0.15 * r.words, 0.8 * r.words),
      `${(0.15 * r.words).toFixed(1)}-${(0.8 * r.words).toFixed(1)} s for ${r.words} words`, r.wav?.duration_s),
    check("voice: audible, not silent", r.wav?.rms_dbfs > -35 && r.wav?.peak_dbfs > -15 && r.wav?.nonzero_fraction >= 0.5,
      "rms > -35 dBFS, peak > -15 dBFS, >= 50% nonzero samples", r.wav && `rms ${r.wav.rms_dbfs}, peak ${r.wav.peak_dbfs}, nonzero ${r.wav.nonzero_fraction}`),
    check("voice: speaks the script (local transcription WER)", extra.wer !== null && extra.wer <= 0.2, "<= 0.2", extra.wer ?? extra.error),
  ],
  transcribe: r => [
    check("transcribe: saved TXT", r.text?.name_ok, "*-transcript.txt", r.text ? "saved" : null),
    check("transcribe: sample transcript WER (saved file)", r.text?.wer_file <= 0.15, "<= 0.15", r.text?.wer_file),
    check("transcribe: sample transcript WER (on screen)", r.text?.wer_screen <= 0.15, "<= 0.15", r.text?.wer_screen),
  ],
  cutout: r => {
    const i = r.image;
    return [
      check("cutout: PNG keeps the photo size", i && i.width === i.input_width && i.height === i.input_height,
        i ? i.input_width + "x" + i.input_height : "input size", i && i.width + "x" + i.height),
      check("cutout: transparent background corners", i?.transparent_corners >= 3, ">= 3 of 4", i?.transparent_corners),
      check("cutout: foreground fraction plausible", within(i?.solid_fraction, 0.2, 0.85) && within(i?.clear_fraction, 0.15, 0.8),
        "solid 0.2-0.85, clear 0.15-0.8", i && `solid ${i.solid_fraction}, clear ${i.clear_fraction}`),
      check("cutout: backdrop removed from the subject", i?.backdrop_in_subject <= 0.02, "<= 2% of solid pixels", i?.backdrop_in_subject),
      check("cutout: subject keeps its colors", !!i?.subject_rgb && i.subject_rgb[0] - i.subject_rgb[2] >= 60,
        "orange drawer: red exceeds blue by >= 60", i?.subject_rgb),
    ];
  },
  "clean-audio": r => {
    const c = r.clean, o = r.original;
    return [
      check("clean-audio: WAV header", c && !c.problems.length && c.format === 1 && c.bits === 16 && c.sample_rate === 48000,
        "16-bit PCM 48000 Hz", c && `${c.problems.join("+") || "ok"} ${c.bits}-bit ${c.sample_rate} Hz`),
      check("clean-audio: same length as the input", c && o && Math.abs(c.duration_s - o.duration_s) <= 0.01, o?.duration_s, c?.duration_s),
      check("clean-audio: output not silent", c?.rms_dbfs > -40 && c?.nonzero_fraction >= 0.2,
        "rms > -40 dBFS, >= 20% nonzero samples", c && `rms ${c.rms_dbfs}, nonzero ${c.nonzero_fraction}`),
      check("clean-audio: speech level kept", c?.speech_dbfs != null && o?.speech_dbfs != null && c.speech_dbfs >= o.speech_dbfs - 6,
        o?.speech_dbfs == null ? ">= input - 6 dB" : ">= " + (o.speech_dbfs - 6).toFixed(1) + " dBFS", c?.speech_dbfs),
      check("clean-audio: noise floor lowered", c?.noise_floor_dbfs != null && o?.noise_floor_dbfs != null && o.noise_floor_dbfs - c.noise_floor_dbfs >= 10,
        ">= 10 dB below the input", c && o && c.noise_floor_dbfs != null && o.noise_floor_dbfs != null
          ? `${(o.noise_floor_dbfs - c.noise_floor_dbfs).toFixed(1)} dB (${o.noise_floor_dbfs} -> ${c.noise_floor_dbfs})` : null),
    ];
  },
  upscale: r => {
    const i = r.image;
    return [
      check("upscale: 4x the input size", i && i.width === i.expected_width && i.height === i.expected_height && i.name_ok,
        i ? i.expected_width + "x" + i.expected_height + " *-upscaled.png" : "4x", i && i.width + "x" + i.height + (i.name_ok ? "" : " (name)")),
      check("upscale: shrunk back, matches the input", i?.psnr_db >= 30 && i?.input_stddev >= 20,
        "PSNR >= 30 dB on a detailed input", i && `${i.psnr_db} dB, input stddev ${i.input_stddev}`),
    ];
  },
  // The sample has two "ums" and a two-second pause. The bars for lines and ums were set on the
  // sample itself, cut at its known marks on a Mac: a whole line matches at 0.92 or more and an um
  // that is still there at 0.98 or more. With both ums gone, the closest other sound reaches 0.66.
  "add-captions": r => [
    check("add-captions: captioned MP4 with sound", !!r.video?.name_ok && r.video.mp4 && r.video.audio === "aac" &&
      r.video.video === "avc" && within(r.video.video_s, 4.4, 4.8) && Math.abs(r.video.video_s - r.video.audio_s) < 0.15, "4.6 s MP4", r.video),
    check("add-captions: gold highlight in saved picture", r.gold > 100, "over 100 gold pixels", r.gold),
  ],
  "edit-video": r => {
    const v = r.video, a = r.sound, f = r.after_fillers, p = r.after_pauses;
    return [
      check("edit-video: transcript WER (on screen, without the ums)", r.text?.wer_screen <= 0.15, "<= 0.15", r.text?.wer_screen),
      check("edit-video: Remove fillers cuts both ums and no other word", f?.fillers === 2 && f.cut_fillers === 2 && f.cut_words === 0 && f.cut_pauses === 0,
        "2 of 2 fillers, 0 words, 0 pauses", f && `${f.cut_fillers} of ${f.fillers} fillers, ${f.cut_words} words, ${f.cut_pauses} pauses`),
      check("edit-video: Shorten pauses adds a pause and no word", p?.cut_pauses >= 1 && p.cut_fillers === 2 && p.cut_words === 0,
        ">= 1 pause, 2 fillers, 0 words", p && `${p.cut_pauses} pauses, ${p.cut_fillers} fillers, ${p.cut_words} words`),
      check("edit-video: preview plays the edit to its end", r.preview?.total_s > 0 && r.preview.total_s === Math.floor(r.shown_s) && r.preview.at_s >= r.preview.total_s - 1,
        `ends at ${r.shown_s} s`, r.preview && `${r.preview.at_s} of ${r.preview.total_s} s`),
      check("edit-video: saved MP4 with picture and sound", !!v?.name_ok && v.mp4 && v.video === "avc" && v.audio === "aac" && Math.min(v.width, v.height) > 100 && v.frames > 24,
        "*-edited.mp4, avc + aac", v && `${v.mp4 ? "mp4" : "not mp4"}, ${v.video} + ${v.audio}, ${v.width}x${v.height}, ${v.frames} frames`),
      check("edit-video: picture is not blank", r.picture?.contrast > 5, "gray level spread > 5", r.picture?.contrast),
      check("edit-video: picture and sound end together", within(v?.video_s, 3, 60) && Math.abs(v.video_s - v.audio_s) <= 0.25,
        "within 0.25 s", v && `${v.video_s} and ${v.audio_s} s`),
      // Older panels showed whole seconds. Use the tighter tolerance for tenths.
      check("edit-video: as long as the panel says", within(v?.video_s - r.shown_s, -0.25, r.shown_tenths ? 0.35 : 1.25), `${r.shown_s} s`, v?.video_s),
      check("edit-video: shorter than the original", a?.duration_s <= a?.original_s - 1.5, "at least 1.5 s shorter", a && `${a.original_s} -> ${a.duration_s} s`),
      check("edit-video: long pause gone from the file", within(a?.longest_quiet_s, 0, 1.5), "< 1.5 s of quiet", a?.longest_quiet_s),
      check("edit-video: ums gone from the file", within(a?.strongest_um, 0, 0.8), "match <= 0.8", a?.strongest_um),
      check("edit-video: every spoken line is whole", a?.weakest_line >= 0.85, "match >= 0.85", a?.weakest_line),
    ];
  },
  // The sample is ten drawn seconds of two people. Nothing is cut, so the length stays.
  "reframe-video": r => {
    const v = r.video, a = r.sound;
    return [
      check("reframe-video: a tapped face is followed", r.picked, "the first scene follows the person on the right", r.picked),
      check("reframe-video: preview plays to its end", r.preview?.total_s === 10 && r.preview.at_s >= 9, "ends at 10 s", r.preview && `${r.preview.at_s} of ${r.preview.total_s} s`),
      check("reframe-video: saved MP4 with picture and sound", !!v?.name_ok && v.mp4 && v.video === "avc" && v.audio === "aac" && v.frames >= 200,
        "*-vertical.mp4, avc + aac, >= 200 frames", v && `${v.mp4 ? "mp4" : "not mp4"}, ${v.video} + ${v.audio}, ${v.frames} frames`),
      check("reframe-video: vertical 720 x 1280", v?.width === 720 && v.height === 1280, "720x1280", v && `${v.width}x${v.height}`),
      check("reframe-video: the whole length, picture and sound", within(v?.video_s, 9.8, 10.2) && Math.abs(v.video_s - v.audio_s) <= 0.25,
        "10 s, within 0.25 s", v && `${v.video_s} and ${v.audio_s} s`),
      check("reframe-video: the voices are audible", a?.rms_dbfs > -40 && a.nonzero_fraction >= 0.2, "rms > -40 dBFS", a && `rms ${a.rms_dbfs}, nonzero ${a.nonzero_fraction}`),
      ...REFRAME_LOOKS.map(([t, who]) => check(`reframe-video: shows only the person on the ${who} at ${t} s`, r.shows?.[t] === who, who, r.shows?.[t])),
    ];
  },
  "find-moments": r => [
    check("find-moments: saved JSON with ranked moments", !!r.json?.ok && r.json.count >= 1, "at least 1 ranked moment", r.json),
  ],
  "identify-speakers": r => [
    check("identify-speakers: saved JSON with speakers and turns", !!r.json?.ok && r.json.speakers >= 1 && r.json.turns >= 1, "speakers and turns", r.json),
  ],
  "remove-music": r => {
    const c = r.voice;
    return [
      check("remove-music: stereo 44100 Hz WAV", c && !c.problems.length && c.format === 1 && c.bits === 16 && c.sample_rate === 44100, "16-bit PCM 44100 Hz", c),
      check("remove-music: output not silent", c?.rms_dbfs > -45 && c?.nonzero_fraction >= 0.1, "audible voice WAV", c),
    ];
  },
};

// The video mutations leave the run able to finish, so a run that stops early (no release yet, a
// phone out of memory) is a failed run and never counts as catching it.
export function savedCheck(tool, r, mutation = null) {
  const saved = check(tool + ": result saved on the phone", r?.ok, "saved file", r ? (r.ok ? "saved in " + r.ms + " ms" : "failed at " + r.step + ": " + r.error) : "not run");
  return mutation && ["edit-video", "add-captions", "reframe-video"].includes(tool) ? { ...saved, infra: true } : saved;
}

export const proof = {
  id: "iphone-six",
  title: "The website's tools on a physical iPhone against production",
  needs: ["iphone", "production", "network"],
  mutations: Object.entries(MUTATIONS).map(([id, m]) => ({ id, describe: m.describe, env: { IPHONE_SIX_MUTATION: id } })),
  async run(ctx) {
    if (!ctx.env.QA_IPHONE_UDID) throw Error("Set QA_IPHONE_UDID for the paired, unlocked iPhone");
    const cli = join(ctx.root, "packages/tooldrawer/bin/tooldrawer.mjs");
    if (!existsSync(join(ctx.root, "packages/tooldrawer/node_modules/onnxruntime-node")))
      throw Error("packages/tooldrawer has no dependencies: run npm ci --prefix packages/tooldrawer");
    const outDir = resolve(ctx.outDir);
    let receipt;
    if (ctx.candidate) receipt = await ctx.measure();
    else {
      const env = { ...ctx.env, IPHONE_SIX_OUT: outDir };
      if (!ctx.mutation) delete env.IPHONE_SIX_MUTATION;
      ctx.log("driving the iPhone" + (ctx.mutation ? " with mutation " + ctx.mutation.id : ""));
      const res = await run("node", ["scripts/qa-iphone-six.mjs"], { cwd: ctx.root, env, timeoutMs: 75 * 60000 });
      if (res.code !== 0) throw Error("phone run failed: " + (res.err.trim().split("\n").at(-1) || "exit " + res.code));
      receipt = JSON.parse(res.out);
    }
    writeFileSync(join(outDir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");

    const rows = receipt.tools;
    const expected = ctx.mutation ? [MUTATIONS[ctx.mutation.id].tool] : TOOLS;
    const reports = Object.values(rows).reduce((a, r) => ({ unmarked: a.unmarked + (r.reports?.unmarked || 0),
      accepted: a.accepted + (r.reports?.accepted || 0) }), { unmarked: 0, accepted: 0 });
    const checks = [
      { ...check("physical iPhone Safari", receipt.device?.physical && receipt.device?.kind === "iPhone" && receipt.audit?.iphone,
        "physical iPhone", receipt.device && `${receipt.device.physical ? "physical" : "simulator"} ${receipt.device.kind}`), infra: true },
      { ...check(ctx.candidate ? "private candidate unchanged" : "production release unchanged during the run", receipt.release_before === receipt.release_after,
        receipt.release_before?.slice(0, 12), receipt.release_after?.slice(0, 12)), infra: true },
      { ...check("reports marked as an audit probe", receipt.audit?.marked && reports.unmarked === 0,
        "td_probe=audit with this run id, 0 unmarked", `marked ${!!receipt.audit?.marked}, unmarked ${reports.unmarked}, accepted ${reports.accepted}`), infra: true },
    ];
    for (const tool of expected) {
      const r = rows[tool];
      checks.push(savedCheck(tool, r, ctx.mutation));
      if (!r?.ok) continue;
      let extra = {};
      if (tool === "voice") {
        const t = await run("node", [cli, "transcribe", r.file, "--json", "--quiet"], { cwd: ctx.root, env: ctx.env, timeoutMs: 5 * 60000 });
        try { extra = { wer: wer(VOICE_TEXT, JSON.parse(t.out).text) }; } catch { extra = { wer: null, error: "transcription failed" }; }
      }
      checks.push(...JUDGE[tool](r, extra));
    }
    const evidence = {
      receipt: join(outDir, "receipt.json"), release: receipt.release_before, ios: receipt.device?.ios, safari: receipt.device?.safari,
      qa_run: receipt.qa_run, detailed_reports: receipt.audit?.detailed, reports_accepted: reports.accepted,
      tools: Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, { ok: r.ok, ms: r.ms, backend: r.backend, step: r.step, error: r.error || null, file: r.file || null }])),
    };
    return { checks, evidence };
  },
};
