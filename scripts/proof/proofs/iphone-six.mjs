// The six homepage tools run on the paired physical iPhone in Safari against production, each
// from a real tap through to its saved file, and each saved file is checked: decoded PCM,
// PNG pixels, transcript words. scripts/qa-iphone-six.mjs drives the phone and measures;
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
import { MUTATIONS, TOOLS, VOICE_TEXT, wer } from "../../qa-iphone-six.mjs";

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
const JUDGE = {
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
      check("upscale: 3x the input size", i && i.width === i.expected_width && i.height === i.expected_height && i.name_3x,
        i ? i.expected_width + "x" + i.expected_height + " *3x.png" : "3x", i && i.width + "x" + i.height),
      check("upscale: shrunk back, matches the input", i?.psnr_db >= 30 && i?.input_stddev >= 20,
        "PSNR >= 30 dB on a detailed input", i && `${i.psnr_db} dB, input stddev ${i.input_stddev}`),
    ];
  },
  youtube: r => [
    check("youtube: saved TXT", r.text?.name_ok, "*-transcript.txt", r.text ? "saved" : null),
    check("youtube: expected phrases", r.text?.phrases_found === r.text?.phrases && r.text?.phrases > 0,
      "all " + (r.text?.phrases ?? 3), r.text?.phrases_found),
    check("youtube: whole video covered", r.text?.lines >= 30 && r.text?.last_stamp_s >= 180,
      ">= 30 lines, last line after 3:00", r.text && `${r.text.lines} lines, last at ${r.text.last_stamp_s} s`),
  ],
};

export const proof = {
  id: "iphone-six",
  title: "Six homepage tools on a physical iPhone against production",
  needs: ["iphone", "production", "network"],
  mutations: Object.entries(MUTATIONS).map(([id, m]) => ({ id, describe: m.describe, env: { IPHONE_SIX_MUTATION: id } })),
  async run(ctx) {
    if (!ctx.env.QA_IPHONE_UDID) throw Error("Set QA_IPHONE_UDID for the paired, unlocked iPhone");
    const cli = join(ctx.root, "packages/tooldrawer/bin/tooldrawer.mjs");
    if (!existsSync(join(ctx.root, "packages/tooldrawer/node_modules/onnxruntime-node")))
      throw Error("packages/tooldrawer has no dependencies: run npm ci --prefix packages/tooldrawer");
    const outDir = resolve(ctx.outDir);
    const env = { ...ctx.env, IPHONE_SIX_OUT: outDir };
    if (!ctx.mutation) delete env.IPHONE_SIX_MUTATION;
    ctx.log("driving the iPhone" + (ctx.mutation ? " with mutation " + ctx.mutation.id : ""));
    const res = await run("node", ["scripts/qa-iphone-six.mjs"], { cwd: ctx.root, env, timeoutMs: 50 * 60000 });
    if (res.code !== 0) throw Error("phone run failed: " + (res.err.trim().split("\n").at(-1) || "exit " + res.code));
    const receipt = JSON.parse(res.out);
    writeFileSync(join(outDir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");

    const rows = receipt.tools;
    const expected = ctx.mutation ? [MUTATIONS[ctx.mutation.id].tool] : TOOLS;
    const reports = Object.values(rows).reduce((a, r) => ({ unmarked: a.unmarked + (r.reports?.unmarked || 0),
      accepted: a.accepted + (r.reports?.accepted || 0) }), { unmarked: 0, accepted: 0 });
    const checks = [
      { ...check("physical iPhone Safari", receipt.device?.physical && receipt.device?.kind === "iPhone" && receipt.audit?.iphone,
        "physical iPhone", receipt.device && `${receipt.device.physical ? "physical" : "simulator"} ${receipt.device.kind}`), infra: true },
      { ...check("production release unchanged during the run", receipt.release_before === receipt.release_after,
        receipt.release_before?.slice(0, 12), receipt.release_after?.slice(0, 12)), infra: true },
      { ...check("reports marked as an audit probe", receipt.audit?.marked && reports.unmarked === 0,
        "td_probe=audit with this run id, 0 unmarked", `marked ${!!receipt.audit?.marked}, unmarked ${reports.unmarked}, accepted ${reports.accepted}`), infra: true },
    ];
    for (const tool of expected) {
      const r = rows[tool];
      checks.push(check(tool + ": result saved on the phone", r?.ok, "saved file", r ? (r.ok ? "saved in " + r.ms + " ms" : "failed at " + r.step + ": " + r.error) : "not run"));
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
