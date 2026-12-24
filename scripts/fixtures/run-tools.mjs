// Usage: node scripts/fixtures/run-tools.mjs [--dir <dir>] [--tool <id>] [--audit-run <id>] [--json]
//
// Runs materialized fixtures against the local ToolDrawer CLI offline using the
// existing model cache (no downloads, no new audio generation) with audit
// diagnostics enabled, and verifies independent expected outcomes on real outputs.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isMain, readArgs } from "../args.mjs";
import { DEFAULT_OUT_DIR, ROOT } from "./catalog.mjs";
import { computeRms, parsePng, parseWavPcm16 } from "./encoders.mjs";

const CLI = path.join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs");

function runCli(args, { auditRun, timeoutMs = 120_000 } = {}) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 32 << 20,
    env: {
      ...process.env,
      TOOLDRAWER_DIAGNOSTICS: "audit",
      TOOLDRAWER_QA_RUN: auditRun,
    },
  });
  let json = null;
  try {
    json = JSON.parse((res.stdout || "").trim());
  } catch {}
  return {
    exitCode: res.status ?? -1,
    ms: Date.now() - started,
    json,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function maskMetrics(outPng, refMaskPng) {
  if (outPng.width !== refMaskPng.width || outPng.height !== refMaskPng.height || !outPng.pixels || !refMaskPng.pixels) {
    return null;
  }
  let inter = 0, union = 0, absErr = 0;
  const total = outPng.width * outPng.height;
  for (let i = 0; i < total; i++) {
    const predA = outPng.pixels[i * outPng.channels + (outPng.channels - 1)];
    const refA = refMaskPng.pixels[i * refMaskPng.channels];
    const pFg = predA >= 128;
    const rFg = refA >= 128;
    if (pFg && rFg) inter++;
    if (pFg || rFg) union++;
    absErr += Math.abs(predA - refA) / 255;
  }
  return {
    iou: union ? inter / union : 1,
    alphaMae: absErr / total,
  };
}

function lumaPsnrDb(outPng, refPng) {
  if (outPng.width !== refPng.width || outPng.height !== refPng.height || !outPng.pixels || !refPng.pixels) {
    return null;
  }
  const border = 3;
  let mse = 0, count = 0;
  for (let y = border; y < outPng.height - border; y++) {
    for (let x = border; x < outPng.width - border; x++) {
      const oi = (y * outPng.width + x) * outPng.channels;
      const ri = (y * refPng.width + x) * refPng.channels;
      const oy = 0.299 * outPng.pixels[oi] + 0.587 * outPng.pixels[oi + 1] + 0.114 * outPng.pixels[oi + 2];
      const ry = 0.299 * refPng.pixels[ri] + 0.587 * refPng.pixels[ri + 1] + 0.114 * refPng.pixels[ri + 2];
      const d = oy - ry;
      mse += d * d;
      count++;
    }
  }
  if (!count) return null;
  const meanSq = mse / count;
  return meanSq === 0 ? 99 : 10 * Math.log10((255 * 255) / meanSq);
}

function wordErrorRate(reference, hypothesis) {
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9\s]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const a = norm(reference), b = norm(hypothesis);
  if (!a.length) return b.length ? 1 : 0;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const cur = dp[i];
      dp[i] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[i], dp[i - 1]);
      prev = cur;
    }
  }
  return dp[a.length] / a.length;
}

function buildChecks(dir, workDir) {
  const f = (rel) => path.join(dir, rel);
  const o = (name) => path.join(workDir, name);

  return [
    {
      name: "cutout:standard-mug",
      tool: "cutout",
      fixtureId: "img-cutout-mug-standard",
      args: ["cutout", f("images/cutout-mug-standard.png"), "-o", o("mug-cutout.png"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parsePng(readFileSync(o("mug-cutout.png")));
        const mask = parsePng(readFileSync(f("images/cutout-mug-standard.mask.png")));
        const m = maskMetrics(out, mask);
        const ok = out.width === 512 && out.height === 512 && m && m.iou >= 0.9 && m.alphaMae <= 0.05;
        return { ok, detail: `IoU=${m?.iou.toFixed(4)}, alphaMAE=${m?.alphaMae.toFixed(4)}` };
      },
    },
    {
      name: "cutout:difficult-hair-busy",
      tool: "cutout",
      fixtureId: "img-cutout-hair-busy-difficult",
      args: ["cutout", f("images/cutout-hair-busy-difficult.png"), "-o", o("hair-cutout.png"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parsePng(readFileSync(o("hair-cutout.png")));
        const mask = parsePng(readFileSync(f("images/cutout-hair-busy-difficult.mask.png")));
        const m = maskMetrics(out, mask);
        const ok = Boolean(m && m.iou >= 0.78 && m.alphaMae <= 0.08);
        return { ok, detail: `IoU=${m?.iou.toFixed(4)}, alphaMAE=${m?.alphaMae.toFixed(4)}` };
      },
    },
    {
      name: "cutout:difficult-pet-eyes",
      tool: "cutout",
      fixtureId: "img-cutout-pet-eyes-difficult",
      args: ["cutout", f("images/cutout-pet-eyes-difficult.png"), "-o", o("pet-cutout.png"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parsePng(readFileSync(o("pet-cutout.png")));
        const mask = parsePng(readFileSync(f("images/cutout-pet-eyes-difficult.mask.png")));
        const m = maskMetrics(out, mask);
        const eyeA = out.pixels[(190 * out.width + 218) * 4 + 3];
        const noseA = out.pixels[(238 * out.width + 256) * 4 + 3];
        const ok = Boolean(m && m.iou >= 0.9 && eyeA > 200 && noseA > 200);
        return { ok, detail: `IoU=${m?.iou.toFixed(4)}, eyeA=${eyeA}, noseA=${noseA}` };
      },
    },
    {
      name: "cutout:failure-corrupt-png",
      tool: "cutout",
      fixtureId: "img-corrupt-truncated-failure",
      args: ["cutout", f("images/corrupt-truncated-failure.png"), "-o", o("never-cutout.png"), "--offline", "--json"],
      verify(res) {
        const ok = res.exitCode !== 0 && !existsSync(o("never-cutout.png"));
        return { ok, detail: `exit=${res.exitCode}, code=${res.json?.error?.code ?? "none"}` };
      },
    },
    {
      name: "upscale:standard-text-shapes",
      tool: "upscale",
      fixtureId: "img-upscale-text-shapes-standard",
      args: ["upscale", f("images/upscale-text-shapes-standard.png"), "-o", o("upscaled.png"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parsePng(readFileSync(o("upscaled.png")));
        const ref = parsePng(readFileSync(f("images/upscale-text-shapes-standard.ref3x.png")));
        const psnr = lumaPsnrDb(out, ref);
        const ok = out.width === 720 && out.height === 540 && psnr !== null && psnr >= 20;
        return { ok, detail: `${out.width}x${out.height}, lumaPSNR=${psnr?.toFixed(2)} dB` };
      },
    },
    {
      name: "upscale:difficult-boundary-limit",
      tool: "upscale",
      fixtureId: "img-upscale-boundary-limit-difficult",
      args: ["upscale", f("images/upscale-boundary-limit-difficult.png"), "--width", "2048", "-o", o("boundary-2x.png"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parsePng(readFileSync(o("boundary-2x.png")));
        const ok = out.width === 2048 && out.height === 1168;
        return { ok, detail: `${out.width}x${out.height} (accepted at 1024x584 boundary)` };
      },
    },
    {
      name: "upscale:difficult-alpha-badge",
      tool: "upscale",
      fixtureId: "img-upscale-alpha-badge-difficult",
      args: ["upscale", f("images/upscale-alpha-badge-difficult.png"), "-o", o("badge-3x.png"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parsePng(readFileSync(o("badge-3x.png")));
        const cornerA = out.pixels[(4 * out.width + 4) * out.channels + (out.channels - 1)];
        const centerA = out.pixels[(192 * out.width + 192) * out.channels + (out.channels - 1)];
        const ok = out.width === 384 && out.height === 384 && out.hasAlpha && cornerA < 16 && centerA > 240;
        return { ok, detail: `${out.width}x${out.height}, cornerA=${cornerA}, centerA=${centerA}` };
      },
    },
    {
      name: "upscale:failure-over-side",
      tool: "upscale",
      fixtureId: "img-upscale-over-side-failure",
      args: ["upscale", f("images/upscale-over-side-failure.png"), "-o", o("never-side.png"), "--offline", "--json"],
      verify(res) {
        const ok = res.exitCode === 2 && res.json?.error?.code === "invalid_input" && !existsSync(o("never-side.png"));
        return { ok, detail: `exit=${res.exitCode}, code=${res.json?.error?.code}` };
      },
    },
    {
      name: "upscale:failure-over-pixels",
      tool: "upscale",
      fixtureId: "img-upscale-over-pixels-failure",
      args: ["upscale", f("images/upscale-over-pixels-failure.png"), "-o", o("never-px.png"), "--offline", "--json"],
      verify(res) {
        const ok = res.exitCode === 2 && res.json?.error?.code === "invalid_input" && !existsSync(o("never-px.png"));
        return { ok, detail: `exit=${res.exitCode}, code=${res.json?.error?.code}` };
      },
    },
    {
      name: "transcribe:standard-clean-wav",
      tool: "transcribe",
      fixtureId: "aud-speech-clean-standard",
      args: ["transcribe", f("audio/speech-clean-standard.wav"), "--offline", "--full", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const ref = "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.";
        const wer = wordErrorRate(ref, res.json.text || "");
        const compact = (res.json.text || "").toLowerCase().replace(/\s+/g, "");
        const needed = ["radio", "windowsill", "morning", "seven", "sea"];
        const hits = needed.filter((w) => compact.includes(w));
        return { ok: wer <= 0.12 && hits.length === needed.length, detail: `WER=${(wer * 100).toFixed(1)}%, matched ${hits.length}/${needed.length}: "${res.json.text}"` };
      },
    },
    {
      name: "transcribe:standard-podcast-mp3",
      tool: "transcribe",
      fixtureId: "aud-speech-podcast-mp3-standard",
      args: ["transcribe", f("audio/speech-podcast-standard.mp3"), "--offline", "--full", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const ref = "We started this podcast in a closet. Now we have a studio.";
        const wer = wordErrorRate(ref, res.json.text || "");
        return { ok: wer <= 0.15, detail: `WER=${(wer * 100).toFixed(1)}%: "${res.json.text}"` };
      },
    },
    {
      name: "transcribe:failure-silence-only",
      tool: "transcribe",
      fixtureId: "aud-silence-only-failure",
      args: ["transcribe", f("audio/silence-only-failure.wav"), "--offline", "--full", "--json"],
      verify(res) {
        const text = (res.json?.text || "").trim();
        const ok = res.exitCode === 0 && res.json?.ok === true && text.length === 0;
        return { ok, detail: `exit=${res.exitCode}, textLen=${text.length}, msg="${res.json?.message ?? ""}"` };
      },
    },
    {
      name: "transcribe:failure-corrupt-wav",
      tool: "transcribe",
      fixtureId: "aud-corrupt-header-failure",
      args: ["transcribe", f("audio/corrupt-header-failure.wav"), "--offline", "--json"],
      verify(res) {
        return { ok: res.exitCode !== 0, detail: `exit=${res.exitCode}, code=${res.json?.error?.code ?? "none"}` };
      },
    },
    {
      name: "clean-audio:standard-noisy-10db",
      tool: "clean-audio",
      fixtureId: "aud-clean-noisy-10db-standard",
      args: ["clean-audio", f("audio/clean-noisy-10db-standard.wav"), "-o", o("clean-10db.wav"), "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const noisy = parseWavPcm16(readFileSync(f("audio/clean-noisy-10db-standard.wav")));
        const clean = parseWavPcm16(readFileSync(o("clean-10db.wav")));
        const qBefore = computeRms(noisy.mono, 0.15 * 48000, 0.85 * 48000);
        const qAfter = computeRms(clean.mono, 0.15 * 48000, 0.85 * 48000);
        const sBefore = computeRms(noisy.mono, 1.2 * 48000, 4.2 * 48000);
        const sAfter = computeRms(clean.mono, 1.2 * 48000, 4.2 * 48000);
        const noiseRatio = qAfter / (qBefore || 1);
        const speechRatio = sAfter / (sBefore || 1);
        const ok = clean.frames === noisy.frames && noiseRatio < 0.4 && speechRatio > 0.5;
        return { ok, detail: `frames=${clean.frames}/${noisy.frames}, noiseKept=${noiseRatio.toFixed(3)}, speechKept=${speechRatio.toFixed(3)}` };
      },
    },
    {
      name: "clean-audio:difficult-noisy-0db",
      tool: "clean-audio",
      fixtureId: "aud-clean-noisy-0db-difficult",
      args: ["clean-audio", f("audio/clean-noisy-0db-difficult.wav"), "-o", o("clean-0db.wav"), "--shorten-pauses", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const noisy = parseWavPcm16(readFileSync(f("audio/clean-noisy-0db-difficult.wav")));
        const out = parseWavPcm16(readFileSync(o("clean-0db.wav")));
        const ok = res.json.pauseCuts >= 1 && res.json.removedSec > 0.3 && out.frames < noisy.frames;
        return { ok, detail: `pauseCuts=${res.json.pauseCuts}, removedSec=${res.json.removedSec}` };
      },
    },
    {
      name: "clean-audio:failure-zero-byte",
      tool: "clean-audio",
      fixtureId: "aud-empty-zero-byte-failure",
      args: ["clean-audio", f("audio/empty-zero-byte-failure.wav"), "-o", o("never-clean.wav"), "--json"],
      verify(res) {
        return { ok: res.exitCode !== 0 && !existsSync(o("never-clean.wav")), detail: `exit=${res.exitCode}, code=${res.json?.error?.code ?? "none"}` };
      },
    },
    {
      name: "identify-speakers:standard-two-turns",
      tool: "identify-speakers",
      fixtureId: "aud-speakers-two-turns-standard",
      args: ["identify-speakers", f("audio/speakers-two-turns-standard.wav"), "-o", o("speakers-2.json"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const n = res.json.speakerCount;
        const ok = typeof n === "number" && n >= 2 && n <= 3;
        return { ok, detail: `speakerCount=${n}` };
      },
    },
    {
      name: "identify-speakers:difficult-four-overlap",
      tool: "identify-speakers",
      fixtureId: "aud-speakers-four-overlap-difficult",
      args: ["identify-speakers", f("audio/speakers-four-overlap-difficult.wav"), "-o", o("speakers-4.json"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const n = res.json.speakerCount;
        return { ok: typeof n === "number" && n >= 2, detail: `speakerCount=${n}` };
      },
    },
    {
      name: "remove-music:standard-0db",
      tool: "remove-music",
      fixtureId: "aud-music-voice-0db-standard",
      args: ["remove-music", f("audio/music-voice-0db-standard.wav"), "-o", o("voice-only.wav"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parseWavPcm16(readFileSync(o("voice-only.wav")));
        const introRms = computeRms(out.mono, 0.1 * out.sampleRate, 0.75 * out.sampleRate);
        const speechRms = computeRms(out.mono, 1.0 * out.sampleRate, 6.8 * out.sampleRate);
        const ok = Math.abs(out.durationSec - 8.5) < 0.25 && speechRms > introRms * 2;
        return { ok, detail: `dur=${out.durationSec.toFixed(2)}s, introRms=${introRms.toFixed(4)}, speechRms=${speechRms.toFixed(4)}` };
      },
    },
    {
      name: "remove-music:difficult-neg3db",
      tool: "remove-music",
      fixtureId: "aud-music-voice-neg3db-difficult",
      args: ["remove-music", f("audio/music-voice-neg3db-difficult.wav"), "-o", o("voice-neg3db.wav"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const out = parseWavPcm16(readFileSync(o("voice-neg3db.wav")));
        const introRms = computeRms(out.mono, 0.1 * out.sampleRate, 0.75 * out.sampleRate);
        const speechRms = computeRms(out.mono, 1.0 * out.sampleRate, 6.8 * out.sampleRate);
        const ok = Math.abs(out.durationSec - 8.5) < 0.25 && speechRms > introRms * 2;
        return { ok, detail: `dur=${out.durationSec.toFixed(2)}s, introRms=${introRms.toFixed(4)}, speechRms=${speechRms.toFixed(4)}` };
      },
    },
    {
      name: "find-moments:difficult-four-scenes",
      tool: "find-moments",
      fixtureId: "vid-moments-four-scenes-difficult",
      args: ["find-moments", f("video/moments-four-scenes-difficult.mp4"), "--highlights", "-o", o("moments.json"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        const ok = res.json.matchCount >= 1;
        return { ok, detail: `matchCount=${res.json.matchCount}` };
      },
    },
    {
      name: "find-moments:video-only-no-audio",
      tool: "find-moments",
      fixtureId: "vid-no-audio-track-failure",
      args: ["find-moments", f("video/no-audio-track-failure.mp4"), "--highlights", "-o", o("moments-silent.json"), "--offline", "--json"],
      verify(res) {
        if (res.exitCode !== 0 || !res.json?.ok) return { ok: false, detail: `exit=${res.exitCode}` };
        return { ok: res.json.matchCount >= 1, detail: `matchCount=${res.json.matchCount}` };
      },
    },
    {
      name: "transcribe:failure-video-no-audio",
      tool: "transcribe",
      fixtureId: "vid-no-audio-track-failure",
      args: ["transcribe", f("video/no-audio-track-failure.mp4"), "--offline", "--json"],
      verify(res) {
        return { ok: res.exitCode !== 0, detail: `exit=${res.exitCode}, code=${res.json?.error?.code ?? "none"}` };
      },
    },
    // Note: speak is tested strictly on input-validation failure cases (no new audio generation).
    {
      name: "speak:failure-over-30k-limit",
      tool: "speak",
      fixtureId: "doc-tts-over-limit-failure",
      args: ["speak", "--file", f("documents/tts-over-limit-failure.txt"), "-o", o("never-speak.wav"), "--offline", "--json"],
      verify(res) {
        const ok = res.exitCode === 2 && res.json?.error?.code === "invalid_input" && !existsSync(o("never-speak.wav"));
        return { ok, detail: `exit=${res.exitCode}, code=${res.json?.error?.code}` };
      },
    },
    {
      name: "speak:failure-whitespace-only",
      tool: "speak",
      fixtureId: "doc-empty-whitespace-failure",
      args: ["speak", "--file", f("documents/empty-whitespace-failure.txt"), "-o", o("never-empty.wav"), "--offline", "--json"],
      verify(res) {
        const ok = res.exitCode === 2 && res.json?.error?.code === "invalid_input" && !existsSync(o("never-empty.wav"));
        return { ok, detail: `exit=${res.exitCode}, code=${res.json?.error?.code}` };
      },
    },
  ];
}

export function runFixtureTools({
  dir = DEFAULT_OUT_DIR,
  tool,
  auditRun = `fixture-suite-audit-${Date.now()}`,
} = {}) {
  const workDir = mkdtempSync(path.join(tmpdir(), "td-fix-run-"));
  try {
    const checks = buildChecks(dir, workDir).filter((c) => !tool || c.tool === tool);
    const results = [];
    for (const check of checks) {
      const res = runCli(check.args, { auditRun });
      const verdict = check.verify(res);
      results.push({
        name: check.name,
        tool: check.tool,
        fixtureId: check.fixtureId,
        ok: verdict.ok,
        ms: res.ms,
        detail: verdict.detail,
      });
    }
    const passed = results.filter((r) => r.ok).length;
    return {
      ok: passed === results.length,
      auditRun,
      dir,
      passed,
      total: results.length,
      results,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, {
    dir: { type: "string" },
    tool: { type: "string" },
    "audit-run": { type: "string" },
    json: { type: "boolean", default: false },
  });
  const report = runFixtureTools({
    dir: args.dir ? path.resolve(args.dir) : DEFAULT_OUT_DIR,
    tool: args.tool,
    auditRun: args["audit-run"] || `fixture-suite-audit-${Date.now()}`,
  });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.ok ? "PASS" : "FAIL"}: ${report.passed}/${report.total} live CLI fixture checks (auditRun=${report.auditRun})`);
    for (const r of report.results) {
      console.log(`  ${r.ok ? "PASS" : "FAIL"} ${r.name} (${r.ms} ms) — ${r.detail}`);
    }
  }
  if (!report.ok) process.exit(1);
}
