// Four homepage tools on the paired physical iPhone in Safari against production, each given a
// synthetic file the way a chosen file arrives, not the tool's built-in sample. Each input is
// made with a known right answer, so each saved result is scored against it: Speech to Text by
// WER against the sentence that was spoken, Background Remover by alpha IoU against the
// subject mask, Clean Up Audio by noise floor and correlation with the clean speech under the
// noise, Image Upscaler by exact size and PSNR when shrunk back. scripts/qa-iphone-files.mjs
// makes the inputs, drives the phone and measures; this file judges.
//
// Needs: QA_IPHONE_UDID for the paired, unlocked iPhone (Web Inspector and Remote Automation
// on), and packages/tooldrawer's dependencies for the local speech that makes the audio inputs.
// A dedicated safaridriver starts on port 51964 unless QA_SAFARIDRIVER_URL names one.
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check } from "../contract.mjs";
import { MUTATIONS, TOOLS } from "../../qa-iphone-files.mjs";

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

const n = v => typeof v === "number" && Number.isFinite(v);

// Checks per tool, from the receipt row and the input it was given.
export const JUDGE = {
  transcribe: (r, input) => [
    check("transcribe file: saved TXT", r.text?.name_ok, "*-transcript.txt", r.text ? "saved" : null),
    check("transcribe file: WER against the spoken sentence (saved file)", n(r.text?.wer_file) && r.text.wer_file <= 0.15,
      "<= 0.15 over " + (input?.words ?? "?") + " words", r.text?.wer_file),
    check("transcribe file: WER against the spoken sentence (on screen)", n(r.text?.wer_screen) && r.text.wer_screen <= 0.15, "<= 0.15", r.text?.wer_screen),
  ],
  cutout: r => {
    const i = r.image;
    return [
      check("cutout file: PNG keeps the picture size", i && i.width === i.input_width && i.height === i.input_height,
        i ? i.input_width + "x" + i.input_height : "input size", i && i.width + "x" + i.height),
      check("cutout file: alpha IoU with the known subject mask", n(i?.iou) && i.iou >= 0.9, ">= 0.9", i?.iou),
      check("cutout file: backdrop removed, subject kept", n(i?.backdrop_kept) && i.backdrop_kept <= 0.03 && i.subject_lost <= 0.05,
        "<= 3% of backdrop kept, <= 5% of subject lost", i && `backdrop kept ${i.backdrop_kept}, subject lost ${i.subject_lost}`),
    ];
  },
  "clean-audio": (r, input) => {
    const c = r.clean, m = r.compare;
    const drop = m && n(m.noise_floor_in_dbfs) && n(m.noise_floor_out_dbfs) ? Math.round((m.noise_floor_in_dbfs - m.noise_floor_out_dbfs) * 10) / 10 : null;
    return [
      check("clean-audio file: WAV header", c && !c.problems.length && c.format === 1 && c.bits === 16 && c.sample_rate === 48000,
        "16-bit PCM 48000 Hz", c && `${c.problems.join("+") || "ok"} ${c.bits}-bit ${c.sample_rate} Hz`),
      check("clean-audio file: same length as the input", m && n(m.samples) && Math.abs(m.samples - m.input_samples) <= 480,
        (input?.seconds ?? "?") + " s (+-10 ms)", m && n(m.samples) ? Math.round(m.samples / 48) / 1000 + " s" : m?.rate ? m.rate + " Hz" : null),
      check("clean-audio file: noise floor drops in the noise-only room", n(drop) && drop >= 15,
        ">= 15 dB below the " + (input?.noise_dbfs ?? "?") + " dBFS noise", n(drop) ? `${drop} dB (${m.noise_floor_in_dbfs} -> ${m.noise_floor_out_dbfs})` : null),
      check("clean-audio file: follows the clean speech", n(m?.corr_clean_out) && m.corr_clean_out >= 0.9 && m.corr_clean_out >= m.corr_clean_in,
        ">= 0.9 and >= the noisy input's " + (m?.corr_clean_in ?? "?"), m && n(m.corr_clean_out) ? `${m.corr_clean_out} at ${m.lag_ms} ms` : null),
      check("clean-audio file: speech level kept", n(m?.speech_out_dbfs) && m.speech_out_dbfs >= m.speech_in_dbfs - 6,
        m && n(m.speech_in_dbfs) ? ">= " + (m.speech_in_dbfs - 6).toFixed(1) + " dBFS" : ">= input - 6 dB", m?.speech_out_dbfs),
    ];
  },
  upscale: r => {
    const i = r.image;
    return [
      check("upscale file: exactly 4x the odd-sized input", i && i.width === i.expected_width && i.height === i.expected_height && i.name_ok,
        i ? i.expected_width + "x" + i.expected_height + " *-upscaled.png" : "4x", i && i.width + "x" + i.height + (i.name_ok ? "" : " (name)")),
      check("upscale file: shrunk back, matches the input", n(i?.psnr_db) && i.psnr_db >= 30 && i.input_stddev >= 20,
        "PSNR >= 30 dB on a detailed input", i && `${i.psnr_db} dB, input stddev ${i.input_stddev}`),
    ];
  },
};

export const proof = {
  id: "iphone-files",
  title: "Four homepage tools on a physical iPhone with chosen synthetic files",
  needs: ["iphone", "production", "network"],
  mutations: Object.entries(MUTATIONS).map(([id, m]) => ({ id, describe: m.describe, env: { IPHONE_FILES_MUTATION: id } })),
  async run(ctx) {
    if (!ctx.env.QA_IPHONE_UDID) throw Error("Set QA_IPHONE_UDID for the paired, unlocked iPhone");
    if (!existsSync(join(ctx.root, "packages/tooldrawer/node_modules/onnxruntime-node")))
      throw Error("packages/tooldrawer has no dependencies: run npm ci --prefix packages/tooldrawer");
    const outDir = resolve(ctx.outDir);
    let receipt;
    if (ctx.candidate) receipt = await ctx.measure();
    else {
      const env = { ...ctx.env, IPHONE_FILES_OUT: outDir };
      if (!ctx.mutation) delete env.IPHONE_FILES_MUTATION;
      ctx.log("driving the iPhone with chosen files" + (ctx.mutation ? " and mutation " + ctx.mutation.id : ""));
      const res = await run("node", ["scripts/qa-iphone-files.mjs"], { cwd: ctx.root, env, timeoutMs: 40 * 60000 });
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
      checks.push(check(tool + " file: result saved on the phone", r?.ok, "saved file",
        r ? (r.ok ? "saved in " + r.ms + " ms" : "failed at " + r.step + ": " + r.error + (r.notice ? " (panel: " + r.notice + ")" : "")) : "not run"));
      if (r?.ok) checks.push(...JUDGE[tool](r, receipt.inputs?.[tool]));
    }
    const evidence = {
      receipt: join(outDir, "receipt.json"), release: receipt.release_before, ios: receipt.device?.ios, safari: receipt.device?.safari,
      qa_run: receipt.qa_run, detailed_reports: receipt.audit?.detailed, reports_accepted: reports.accepted, inputs: receipt.inputs,
      tools: Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, { ok: r.ok, ms: r.ms, backend: r.backend, step: r.step, error: r.error || null, file: r.file || null }])),
    };
    return { checks, evidence };
  },
};
