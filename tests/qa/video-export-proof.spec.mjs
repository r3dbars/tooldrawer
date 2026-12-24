// End-to-end proof for real saved website video exports (Add Captions and Reframe Video).
// Reopens each downloaded file independently with ffprobe, ffmpeg, browser <video>,
// OfflineAudioContext and Mediabunny, checks frames at meaningful times, caption presence
// vs wrong (silent) times, subject position, duration, audio stream, A/V sync and blank or
// frozen output, then proves the same verifier rejects real ffmpeg-corrupted exports.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, expect, download } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, videoStats } from "./helpers/video.mjs";
import { REFRAME_SAVE, VERTICAL_NAME, reframeReady, rememberSample } from "./helpers/reframe.mjs";

const run = promisify(execFile);
const STORY_CLIP = "public/examples/story.mp4";
const ENVELOPE_RATE = 16_000;
const ENVELOPE_HOP = 0.02; // 20 ms RMS windows
const ENVELOPE_STEP = Math.round(ENVELOPE_RATE * ENVELOPE_HOP);

// Subject shirt colors from src/tools/reframe-video/sample.js.
const TEAL = [47, 143, 131];
const AMBER = [217, 150, 43];
// Fixed sample/file terms that must never appear in basic website reports.
const LEAKS = ["story.mp4", "sample video", "sample-video", "podcast", "closet", "studio", "friday", "tuesday", "blob:"];

async function captureAuditReports(page) {
  const events = [], bodies = [];
  await page.route(/\/api\/events$/, route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    bodies.push(req.postData() || "");
    events.push(...req.postDataJSON());
    return route.fulfill({ status: 202, headers: { "x-accepted-events": String(req.postDataJSON().length) } });
  });
  return { events, bodies };
}

function checkNoReportLeaks(bodies, extra = []) {
  const sent = bodies.join("\n").toLowerCase();
  for (const term of [...LEAKS, ...extra]) expect(sent, "report leaked " + term).not.toContain(term);
}

// Serve Mediabunny locally so reopened frame decoding stays offline and self-contained.
const serveReader = page => page.route("**/qa-video-export-reader.mjs", async route => route.fulfill({
  contentType: "text/javascript",
  body: await readFile("node_modules/mediabunny/dist/bundles/mediabunny.min.mjs"),
}));

// Compute a 20 ms mono RMS envelope from any video/audio file using ffmpeg.
async function audioEnvelope(file) {
  const { stdout } = await run("ffmpeg", [
    "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(ENVELOPE_RATE), "-f", "f32le", "-",
  ], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
  const bins = [];
  for (let i = 0; i + ENVELOPE_STEP <= pcm.length; i += ENVELOPE_STEP) {
    let sum = 0;
    for (let j = i; j < i + ENVELOPE_STEP; j++) sum += pcm[j] * pcm[j];
    bins.push(Math.sqrt(sum / ENVELOPE_STEP));
  }
  return { bins, duration: pcm.length / ENVELOPE_RATE };
}

function meanWindowRms(bins, start, end) {
  const a = Math.max(0, Math.floor(start / ENVELOPE_HOP));
  const b = Math.min(bins.length, Math.ceil(end / ENVELOPE_HOP));
  if (b <= a) return 0;
  let sum = 0;
  for (let i = a; i < b; i++) sum += bins[i];
  return sum / (b - a);
}

// Cross-correlate an exported audio envelope against the source reference envelope to
// measure A/V lag in seconds (positive = exported audio is delayed relative to reference).
function envelopeSync(refBins, outBins, maxLagSec = 1.5) {
  const maxLag = Math.round(maxLagSec / ENVELOPE_HOP);
  let bestLag = 0, bestCorr = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const start = Math.max(0, -lag), end = Math.min(refBins.length, outBins.length - lag);
    if (end - start < 20) continue;
    let sumA = 0, sumB = 0;
    for (let i = start; i < end; i++) { sumA += refBins[i]; sumB += outBins[i + lag]; }
    const n = end - start, meanA = sumA / n, meanB = sumB / n;
    let dot = 0, varA = 0, varB = 0;
    for (let i = start; i < end; i++) {
      const da = refBins[i] - meanA, db = outBins[i + lag] - meanB;
      dot += da * db;
      varA += da * da;
      varB += db * db;
    }
    const corr = varA > 1e-12 && varB > 1e-12 ? dot / Math.sqrt(varA * varB) : 0;
    if (corr > bestCorr) { bestCorr = corr; bestLag = lag * ENVELOPE_HOP; }
  }
  return { lagSec: Number(bestLag.toFixed(3)), corr: Number(bestCorr.toFixed(4)) };
}

// Reopen a video in the browser with Mediabunny and sample exact decoded frames at every timestamp.
async function decodeFramesInBrowser(page, bytes, times, motionPairs) {
  await serveReader(page);
  return page.evaluate(async ({ data, times, motionPairs, teal, amber }) => {
    const m = await import("/qa-video-export-reader.mjs");
    const raw = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const input = new m.Input({ source: new m.BufferSource(raw), formats: m.ALL_FORMATS });
    try {
      const tracks = await input.getTracks();
      const video = await input.getPrimaryVideoTrack();
      const audio = await input.getPrimaryAudioTrack();
      const width = await video.getDisplayWidth(), height = await video.getDisplayHeight();
      const sink = new m.CanvasSink(video);
      // Sample frames at a consistent analysis resolution for fast, deterministic pixel metrics.
      const scale = Math.min(1, 360 / Math.max(width, height));
      const sw = Math.max(32, Math.round(width * scale)), sh = Math.max(32, Math.round(height * scale));
      const fullCanvas = new OffscreenCanvas(width, height), fg = fullCanvas.getContext("2d", { willReadFrequently: true });
      const smallCanvas = new OffscreenCanvas(sw, sh), sg = smallCanvas.getContext("2d", { willReadFrequently: true });
      const sampled = new Map();
      const frames = [];

      for (const t of times) {
        const frame = await sink.getCanvas(t);
        fg.clearRect(0, 0, width, height);
        fg.drawImage(frame.canvas, 0, 0, width, height);
        const fullPx = fg.getImageData(0, 0, width, height).data;

        sg.clearRect(0, 0, sw, sh);
        sg.drawImage(frame.canvas, 0, 0, sw, sh);
        const smallPx = sg.getImageData(0, 0, sw, sh).data;
        sampled.set(t, { fullPx, smallPx });

        // Overall luminance mean and contrast (detects blank/solid frames).
        const total = sw * sh;
        let lumaSum = 0;
        const luma = new Float32Array(total);
        for (let i = 0, p = 0; p < total; i += 4, p++) {
          const y = 0.299 * smallPx[i] + 0.587 * smallPx[i + 1] + 0.114 * smallPx[i + 2];
          luma[p] = y;
          lumaSum += y;
        }
        const mean = lumaSum / total;
        let variance = 0;
        for (let p = 0; p < total; p++) variance += (luma[p] - mean) ** 2;
        const contrast = Math.sqrt(variance / total);

        // Full-res caption band (Highlight + Mint) and landmark/subject positions.
        const bandTop = Math.floor(height * 0.56), bandBot = Math.floor(height * 0.92);
        let mintBandPixels = 0;
        let orangeN = 0, orangeX = 0, orangeY = 0;
        let tealN = 0, tealX = 0, tealY = 0;
        let amberN = 0, amberX = 0, amberY = 0;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            const r = fullPx[idx], g = fullPx[idx + 1], b = fullPx[idx + 2];
            if (y >= bandTop && y < bandBot && r < 170 && g > 224 && b < 215) mintBandPixels++;
            if (r > 190 && g > 50 && g < 140 && b < 40) { orangeN++; orangeX += x; orangeY += y; }
            if (Math.hypot(r - teal[0], g - teal[1], b - teal[2]) < 40) { tealN++; tealX += x; tealY += y; }
            if (Math.hypot(r - amber[0], g - amber[1], b - amber[2]) < 40) { amberN++; amberX += x; amberY += y; }
          }
        }
        const area = width * height;
        frames.push({
          t,
          mean: Number(mean.toFixed(2)),
          contrast: Number(contrast.toFixed(2)),
          mintBandPixels,
          orange: {
            coverage: Number((orangeN / area).toFixed(5)),
            centroidX: orangeN ? Number((orangeX / orangeN / width).toFixed(3)) : null,
            centroidY: orangeN ? Number((orangeY / orangeN / height).toFixed(3)) : null,
          },
          teal: {
            coverage: Number((tealN / area).toFixed(5)),
            centroidX: tealN ? Number((tealX / tealN / width).toFixed(3)) : null,
            centroidY: tealN ? Number((tealY / tealN / height).toFixed(3)) : null,
          },
          amber: {
            coverage: Number((amberN / area).toFixed(5)),
            centroidX: amberN ? Number((amberX / amberN / width).toFixed(3)) : null,
            centroidY: amberN ? Number((amberY / amberN / height).toFixed(3)) : null,
          },
        });
      }

      // Compute whole-frame and caption-band mean absolute RGB differences for motion pairs.
      const diffs = motionPairs.map(([t1, t2]) => {
        const a = sampled.get(t1), b = sampled.get(t2);
        let fullDiff = 0;
        for (let i = 0; i < a.smallPx.length; i += 4) {
          fullDiff += Math.abs(a.smallPx[i] - b.smallPx[i]) +
            Math.abs(a.smallPx[i + 1] - b.smallPx[i + 1]) +
            Math.abs(a.smallPx[i + 2] - b.smallPx[i + 2]);
        }
        const mad = fullDiff / (a.smallPx.length / 4 * 3);
        const bandTop = Math.floor(height * 0.56), bandBot = Math.floor(height * 0.92);
        let bandDiff = 0, bandCount = 0;
        for (let y = bandTop; y < bandBot; y++) {
          for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            bandDiff += Math.abs(a.fullPx[idx] - b.fullPx[idx]) +
              Math.abs(a.fullPx[idx + 1] - b.fullPx[idx + 1]) +
              Math.abs(a.fullPx[idx + 2] - b.fullPx[idx + 2]);
            bandCount++;
          }
        }
        return {
          pair: [t1, t2],
          mad: Number(mad.toFixed(3)),
          captionBandMad: Number((bandDiff / (bandCount * 3)).toFixed(3)),
        };
      });

      return {
        kinds: tracks.map(tr => tr.type).sort(),
        size: [width, height],
        videoCodec: await video.getCodec(),
        audioCodec: audio ? await audio.getCodec() : null,
        videoEnd: await video.computeDuration(),
        audioEnd: audio ? await audio.computeDuration() : null,
        packetCount: (await video.computePacketStats()).packetCount,
        frames,
        diffs,
      };
    } finally {
      input.dispose();
    }
  }, { data: bytes.toString("base64"), times, motionPairs, teal: TEAL, amber: AMBER });
}

// Reopen a video file independently with ffprobe, ffmpeg, browser <video>, and Mediabunny.
async function inspectExportedVideo(page, bytes, { times, motionPairs, refEnvelope }) {
  const folder = await mkdtemp(join(tmpdir(), "td-video-proof-"));
  try {
    const file = join(folder, "export.mp4");
    await writeFile(file, bytes);
    const { stdout: probeRaw } = await run("ffprobe", [
      "-v", "error",
      "-show_entries", "format=format_name,duration,start_time,size:stream=index,codec_type,codec_name,width,height,duration,start_time,sample_rate,channels",
      "-of", "json", file,
    ]);
    const probe = JSON.parse(probeRaw);
    const videoStream = probe.streams.find(s => s.codec_type === "video") || null;
    const audioStream = probe.streams.find(s => s.codec_type === "audio") || null;
    const { stderr: decodeErrors } = await run("ffmpeg", ["-v", "error", "-i", file, "-f", "null", "-"]);

    let audio = null;
    if (audioStream) {
      const env = await audioEnvelope(file);
      audio = {
        codec: audioStream.codec_name,
        sampleRate: Number(audioStream.sample_rate),
        channels: Number(audioStream.channels),
        duration: Number(audioStream.duration ?? env.duration),
        startTime: Number(audioStream.start_time ?? 0),
        bins: env.bins,
        speechSec: Number((env.bins.filter(v => v >= 0.005).length * ENVELOPE_HOP).toFixed(2)),
        sync: refEnvelope ? envelopeSync(refEnvelope.bins, env.bins) : null,
      };
    }

    let browser = null;
    if (audioStream) browser = await videoStats(page, bytes);
    const decoded = await decodeFramesInBrowser(page, bytes, times, motionPairs);
    return {
      bytes: bytes.length,
      format: {
        name: probe.format.format_name,
        duration: Number(probe.format.duration),
        startTime: Number(probe.format.start_time ?? 0),
      },
      video: videoStream ? {
        codec: videoStream.codec_name,
        width: Number(videoStream.width),
        height: Number(videoStream.height),
        duration: Number(videoStream.duration ?? probe.format.duration),
        startTime: Number(videoStream.start_time ?? 0),
      } : null,
      audio,
      decodeErrors: decodeErrors.trim(),
      browser,
      decoded,
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// Pure verifier shared by both the real export proof and the deliberate failure mutations.
function verifyVideoProof(report, spec) {
  const failures = [];
  const fail = (code, detail) => failures.push({ code, detail });

  if (report.decodeErrors) fail("decode_error", report.decodeErrors);
  if (!report.video) fail("missing_video", "no video stream in container");
  if (!report.audio) fail("missing_audio", "no audio stream in container");
  if (report.decoded.kinds.join(",") !== "audio,video") {
    fail("missing_audio", `tracks=${report.decoded.kinds.join(",")}`);
  }
  if (report.video && (report.video.width !== spec.size[0] || report.video.height !== spec.size[1])) {
    fail("wrong_dimensions", `${report.video.width}x${report.video.height} != ${spec.size.join("x")}`);
  }
  if (report.decoded.size[0] !== spec.size[0] || report.decoded.size[1] !== spec.size[1]) {
    fail("wrong_dimensions", `decoded ${report.decoded.size.join("x")} != ${spec.size.join("x")}`);
  }
  if (spec.minPackets && report.decoded.packetCount < spec.minPackets) {
    fail("truncated_packets", `packets=${report.decoded.packetCount} < ${spec.minPackets}`);
  }

  // Duration and A/V stream alignment.
  const durations = [
    ["format", report.format.duration],
    ["video", report.video?.duration],
    ["audio", report.audio?.duration],
    ["browser", report.browser?.duration],
    ["mediabunny_video", report.decoded.videoEnd],
    ["mediabunny_audio", report.decoded.audioEnd],
  ].filter(([, v]) => Number.isFinite(v));
  for (const [label, sec] of durations) {
    if (Math.abs(sec - spec.duration) > spec.durationTol) {
      fail("duration_mismatch", `${label}=${sec.toFixed(3)}s expected ${spec.duration}s±${spec.durationTol}s`);
    }
  }
  if (report.video && report.audio) {
    if (Math.abs(report.video.duration - report.audio.duration) > 0.2) {
      fail("av_duration_drift", `video=${report.video.duration.toFixed(3)}s audio=${report.audio.duration.toFixed(3)}s`);
    }
    if (Math.abs(report.video.startTime - report.audio.startTime) > 0.1) {
      fail("av_start_offset", `video=${report.video.startTime}s audio=${report.audio.startTime}s`);
    }
  }

  // Audio speech/silence windows and envelope A/V sync lag.
  if (report.audio) {
    if (report.audio.speechSec < spec.minSpeechSec) {
      fail("silent_audio", `speech=${report.audio.speechSec}s < ${spec.minSpeechSec}s`);
    }
    for (const [start, end] of spec.loudAudioWindows || []) {
      const rms = meanWindowRms(report.audio.bins, start, end);
      if (rms < 0.015) fail("audio_missing_at_speech", `[${start},${end}]s rms=${rms.toFixed(4)}`);
    }
    for (const [start, end] of spec.quietAudioWindows || []) {
      const rms = meanWindowRms(report.audio.bins, start, end);
      if (rms > 0.008) fail("audio_unexpected_in_silence", `[${start},${end}]s rms=${rms.toFixed(4)}`);
    }
    if (report.audio.sync) {
      const { lagSec, corr } = report.audio.sync;
      if (Math.abs(lagSec) > spec.maxSyncLag || corr < spec.minSyncCorr) {
        fail("av_sync_lag", `lag=${lagSec}s corr=${corr}`);
      }
    }
  }

  // Blank-frame detection across every sampled meaningful timestamp.
  const byTime = new Map(report.decoded.frames.map(f => [f.t, f]));
  for (const f of report.decoded.frames) {
    if (f.mean <= 15 || f.contrast <= 8) {
      fail("blank_frame", `t=${f.t}s mean=${f.mean} contrast=${f.contrast}`);
    }
  }

  // Frozen-output detection across expected motion or update pairs.
  const diffMap = new Map(report.decoded.diffs.map(d => [d.pair.join("->"), d]));
  for (const rule of spec.motionChecks || []) {
    const d = diffMap.get(rule.pair.join("->"));
    const value = rule.band === "caption" ? d?.captionBandMad : d?.mad;
    if (!Number.isFinite(value) || value < rule.minMad) {
      fail("frozen_output", `${rule.pair.join("->")} ${rule.band || "frame"} mad=${value} < ${rule.minMad}`);
    }
  }

  // Caption presence during speech vs absence at wrong (silent) times.
  for (const t of spec.captionPresentAt || []) {
    const f = byTime.get(t);
    if (!f || f.mintBandPixels < 350) {
      fail("caption_missing", `t=${t}s mintPixels=${f?.mintBandPixels ?? "none"}`);
    }
  }
  for (const t of spec.captionAbsentAt || []) {
    const f = byTime.get(t);
    if (!f || f.mintBandPixels > 60) {
      fail("caption_wrong_time", `t=${t}s mintPixels=${f?.mintBandPixels ?? "none"}`);
    }
  }

  // Subject identity and normalized position checks.
  for (const check of spec.subjectChecks || []) {
    const f = byTime.get(check.t);
    const subj = f?.[check.color];
    if (!subj || subj.coverage < check.minCoverage) {
      fail("subject_missing", `t=${check.t}s ${check.color} coverage=${subj?.coverage ?? "none"}`);
      continue;
    }
    if (check.absentColor && f[check.absentColor].coverage > check.maxAbsent) {
      fail("wrong_subject", `t=${check.t}s unexpected ${check.absentColor} coverage=${f[check.absentColor].coverage}`);
    }
    if (subj.centroidX < check.xRange[0] || subj.centroidX > check.xRange[1] ||
        subj.centroidY < check.yRange[0] || subj.centroidY > check.yRange[1]) {
      fail("subject_position", `t=${check.t}s ${check.color} centroid=(${subj.centroidX},${subj.centroidY}) outside x:${check.xRange} y:${check.yRange}`);
    }
  }

  return { ok: failures.length === 0, failures };
}

// Helper to run ffmpeg mutations on real exported video bytes (copying/delaying/stripping
// existing audio only — never synthesizing speech, music or audio).
async function mutateVideoBytes(bytes, makeArgs) {
  const folder = await mkdtemp(join(tmpdir(), "td-video-mutate-"));
  try {
    const src = join(folder, "in.mp4"), dst = join(folder, "out.mp4");
    await writeFile(src, bytes);
    await run("ffmpeg", makeArgs(src, dst), { maxBuffer: 64 * 1024 * 1024 });
    return await readFile(dst);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function summaryReport(report, verdict) {
  return {
    bytes: report.bytes,
    format: report.format,
    video: report.video,
    audio: report.audio ? {
      codec: report.audio.codec,
      sampleRate: report.audio.sampleRate,
      channels: report.audio.channels,
      duration: report.audio.duration,
      startTime: report.audio.startTime,
      speechSec: report.audio.speechSec,
      sync: report.audio.sync,
    } : null,
    decodeErrors: report.decodeErrors,
    packetCount: report.decoded.packetCount,
    frames: report.decoded.frames,
    diffs: report.decoded.diffs,
    verdict,
  };
}

async function writeEvidence(name, payload) {
  const dir = process.env.PROOF_EVIDENCE_DIR;
  if (!dir) return;
  await writeFile(join(dir, name), JSON.stringify(payload, null, 2) + "\n");
}

test("@add-captions @video-export-proof website: reopened captioned export passes frame, caption timing, subject, audio and A/V sync proof, and rejects deliberate failures", async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 180_000);
  const { bodies } = await captureAuditReports(page);
  const refEnvelope = await audioEnvelope(STORY_CLIP);

  await page.goto("/add-captions?td_probe=audit");
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();

  // Real saved video file through the website picker -> real local transcription -> Highlight + Mint -> Save video.
  await panel.locator('input[type="file"]').setInputFiles(STORY_CLIP);
  await expect(button("One word")).toHaveAttribute("aria-pressed", "true", { timeout: EDIT_VIDEO_READY });
  await button("Highlight").click();
  await expect(button("Highlight")).toHaveAttribute("aria-pressed", "true");
  await button("Mint").click();
  await button("Edit text").click();
  const transcript = await panel.locator(".cc-transcript textarea").evaluateAll(items => items.map(x => x.value).join(" "));
  expect(transcript.trim().length, "real local transcript produced").toBeGreaterThan(10);

  const exportedBytes = await download(page, button("Save video"), /story-captioned\.(mp4|webm)$/);
  checkNoReportLeaks(bodies, transcript.toLowerCase().split(/\s+/).filter(w => w.length >= 6));

  // Meaningful spoken times (0.55, 1.45, 3.45) vs wrong silent times (0.08, 2.60, 4.55).
  const times = [0.08, 0.55, 1.45, 2.60, 3.45, 4.55];
  const motionPairs = [[0.55, 1.45], [0.55, 2.60], [3.45, 4.55]];
  const spec = {
    size: [800, 450],
    duration: 4.75,
    durationTol: 0.25,
    minPackets: 95,
    minSpeechSec: 2.0,
    maxSyncLag: 0.12,
    minSyncCorr: 0.85,
    loudAudioWindows: [[0.35, 1.90], [3.00, 3.95]],
    quietAudioWindows: [[0.00, 0.22], [2.20, 2.80], [4.25, 4.65]],
    motionChecks: [
      { pair: [0.55, 1.45], band: "caption", minMad: 0.5 },
      { pair: [0.55, 2.60], band: "caption", minMad: 1.5 },
      { pair: [3.45, 4.55], band: "caption", minMad: 1.5 },
    ],
    captionPresentAt: [0.55, 1.45, 3.45],
    captionAbsentAt: [0.08, 2.60, 4.55],
    // The radio's orange dial in story.mp4 stays in place and uncropped after caption burn-in.
    subjectChecks: [
      { t: 0.55, color: "orange", minCoverage: 0.005, xRange: [0.52, 0.64], yRange: [0.38, 0.50] },
      { t: 3.45, color: "orange", minCoverage: 0.005, xRange: [0.52, 0.64], yRange: [0.38, 0.50] },
    ],
  };

  let realSummary;
  await test.step("reopened captioned export passes all real proof checks", async () => {
    const report = await inspectExportedVideo(page, exportedBytes, { times, motionPairs, refEnvelope });
    const verdict = verifyVideoProof(report, spec);
    realSummary = summaryReport(report, verdict);
    await test.info().attach("captioned-export-proof.json", { contentType: "application/json", body: JSON.stringify(realSummary, null, 2) });
    expect(verdict.failures, JSON.stringify(realSummary, null, 2)).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  const mutationEvidence = {};
  await test.step("deliberate failure mutations are caught by the same verifier", async () => {
    // 1. Missing captions: uncaptioned original story.mp4 fails caption_missing + frozen caption band.
    const uncaptioned = await inspectExportedVideo(page, await readFile(STORY_CLIP), { times, motionPairs, refEnvelope });
    const uncaptionedVerdict = verifyVideoProof(uncaptioned, spec);
    mutationEvidence.uncaptioned = uncaptionedVerdict;
    expect(uncaptionedVerdict.ok, "uncaptioned video must fail").toBe(false);
    expect(uncaptionedVerdict.failures.map(f => f.code)).toContain("caption_missing");

    // 2. Captions at wrong times: delay video frames by +1.15s so captions appear during the silent gap.
    const wrongTimeBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-i", src,
      "-vf", "tpad=start_duration=1.15:start_mode=clone,trim=duration=4.75,setpts=PTS-STARTPTS",
      "-map", "0:v", "-map", "0:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", dst,
    ]);
    const wrongTime = await inspectExportedVideo(page, wrongTimeBytes, { times, motionPairs, refEnvelope });
    const wrongTimeVerdict = verifyVideoProof(wrongTime, spec);
    mutationEvidence.wrongCaptionTime = wrongTimeVerdict;
    expect(wrongTimeVerdict.ok, "wrong-time captions must fail").toBe(false);
    expect(wrongTimeVerdict.failures.map(f => f.code)).toContain("caption_wrong_time");

    // 3. A/V desync: delay audio by +0.80s (copying existing audio, no synthesis).
    const desyncBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-i", src,
      "-af", "adelay=800|800,atrim=duration=4.75",
      "-c:v", "copy", "-c:a", "aac", dst,
    ]);
    const desync = await inspectExportedVideo(page, desyncBytes, { times, motionPairs, refEnvelope });
    const desyncVerdict = verifyVideoProof(desync, spec);
    mutationEvidence.avDesync = desyncVerdict;
    expect(desyncVerdict.ok, "desynced audio must fail").toBe(false);
    expect(desyncVerdict.failures.map(f => f.code)).toContain("av_sync_lag");

    // 4. Blank output: black video frames with original audio copied.
    const blankBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=800x450:r=24:d=4.75", "-i", src,
      "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest", dst,
    ]);
    const blank = await inspectExportedVideo(page, blankBytes, { times, motionPairs, refEnvelope });
    const blankVerdict = verifyVideoProof(blank, spec);
    mutationEvidence.blankVideo = blankVerdict;
    expect(blankVerdict.ok, "blank video must fail").toBe(false);
    expect(blankVerdict.failures.map(f => f.code)).toContain("blank_frame");

    // 5. Missing audio stream: strip audio from the captioned export.
    const noAudioBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-i", src, "-an", "-c:v", "copy", dst,
    ]);
    const noAudio = await inspectExportedVideo(page, noAudioBytes, { times, motionPairs, refEnvelope });
    const noAudioVerdict = verifyVideoProof(noAudio, spec);
    mutationEvidence.missingAudio = noAudioVerdict;
    expect(noAudioVerdict.ok, "video without audio must fail").toBe(false);
    expect(noAudioVerdict.failures.map(f => f.code)).toContain("missing_audio");

    await test.info().attach("captioned-mutations.json", { contentType: "application/json", body: JSON.stringify(mutationEvidence, null, 2) });
  });

  await writeEvidence("captioned-export-proof.json", { real: realSummary, mutations: mutationEvidence });
});

test("@reframe-video @video-export-proof website: reopened reframed vertical export passes subject position, motion, duration, audio and A/V sync proof, and rejects deliberate failures", async ({ page }) => {
  test.setTimeout(REFRAME_SAVE + 240_000);
  const { bodies } = await captureAuditReports(page);
  await rememberSample(page);

  await page.goto("/reframe-video?td_probe=audit");
  const panel = page.locator('main[data-panel="reframe-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();

  // Real website flow: open the sample built from saved speech recordings, then save the vertical export.
  await button("Try a sample").click();
  await reframeReady(panel, 60_000);
  await expect(panel.locator(".rf-size")).toHaveText("720 × 1280");
  await expect(panel.locator(".rf-seg")).toHaveCount(4);

  // Extract the input sample's reference audio envelope before exporting so A/V lag is measured directly.
  const sampleBase64 = await page.evaluate(async () => {
    const buf = new Uint8Array(await window.sampleVideo.file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  const refFolder = await mkdtemp(join(tmpdir(), "td-reframe-ref-"));
  let refEnvelope;
  try {
    const refFile = join(refFolder, "sample-in.mp4");
    await writeFile(refFile, Buffer.from(sampleBase64, "base64"));
    refEnvelope = await audioEnvelope(refFile);
  } finally {
    await rm(refFolder, { recursive: true, force: true });
  }

  const exportedBytes = await download(page, button("Save video"), VERTICAL_NAME);
  checkNoReportLeaks(bodies);

  // Meaningful frames inside all 4 sections + tightly bracketing all 3 speaker/camera transitions.
  const times = [0.80, 1.50, 3.20, 3.65, 4.20, 5.00, 5.65, 6.10, 6.60, 7.30, 7.65, 8.15, 8.60, 9.30];
  const motionPairs = [
    // Within-shot motion (head sway, mouth speech animation, mic level bars -> catches frozen output).
    [0.80, 1.50], [4.20, 5.00], [6.60, 7.30], [8.60, 9.30],
    // Across speaker/camera transitions (3.44s, 5.88s, 7.92s).
    [3.20, 3.65], [5.65, 6.10], [7.65, 8.15],
  ];
  const spec = {
    size: [720, 1280],
    duration: 10.0,
    durationTol: 0.25,
    minPackets: 200,
    minSpeechSec: 5.0,
    maxSyncLag: 0.12,
    minSyncCorr: 0.85,
    loudAudioWindows: [[0.35, 1.60], [1.95, 3.10], [3.65, 5.55], [6.10, 7.50], [8.25, 9.60]],
    quietAudioWindows: [[0.00, 0.20], [3.28, 3.50], [5.74, 5.94], [7.72, 8.08], [9.78, 9.96]],
    motionChecks: [
      { pair: [0.80, 1.50], minMad: 0.6 },
      { pair: [4.20, 5.00], minMad: 0.6 },
      { pair: [6.60, 7.30], minMad: 0.6 },
      { pair: [8.60, 9.30], minMad: 0.6 },
      { pair: [3.20, 3.65], minMad: 15 },
      { pair: [5.65, 6.10], minMad: 15 },
      { pair: [7.65, 8.15], minMad: 15 },
    ],
    // Subject identity and centered horizontal/vertical framing across all 4 sections and transitions.
    subjectChecks: [
      { t: 0.80, color: "teal", absentColor: "amber", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 3.20, color: "teal", absentColor: "amber", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 3.65, color: "amber", absentColor: "teal", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 5.65, color: "amber", absentColor: "teal", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 6.10, color: "teal", absentColor: "amber", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 7.65, color: "teal", absentColor: "amber", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 8.15, color: "amber", absentColor: "teal", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
      { t: 9.30, color: "amber", absentColor: "teal", minCoverage: 0.05, maxAbsent: 0.01, xRange: [0.35, 0.65], yRange: [0.55, 0.96] },
    ],
  };

  let realSummary;
  await test.step("reopened reframed vertical export passes all real proof checks", async () => {
    const report = await inspectExportedVideo(page, exportedBytes, { times, motionPairs, refEnvelope });
    const verdict = verifyVideoProof(report, spec);
    realSummary = summaryReport(report, verdict);
    await test.info().attach("reframed-export-proof.json", { contentType: "application/json", body: JSON.stringify(realSummary, null, 2) });
    expect(verdict.failures, JSON.stringify(realSummary, null, 2)).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  const mutationEvidence = {};
  await test.step("deliberate failure mutations are caught by the same verifier", async () => {
    // 1. Frozen output: hold a single real frame (t=0.80s) for all 10s with original audio copied.
    const frozenBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-i", src,
      "-vf", "trim=start=0.80:end=0.84,tpad=stop_mode=clone:stop_duration=10,fps=25,trim=duration=10,setpts=PTS-STARTPTS",
      "-map", "0:v", "-map", "0:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest", dst,
    ]);
    const frozen = await inspectExportedVideo(page, frozenBytes, { times, motionPairs, refEnvelope });
    const frozenVerdict = verifyVideoProof(frozen, spec);
    mutationEvidence.frozenVideo = frozenVerdict;
    expect(frozenVerdict.ok, "frozen video must fail").toBe(false);
    expect(frozenVerdict.failures.map(f => f.code)).toContain("frozen_output");

    // 2. Blank output: solid black 720x1280 video with original audio copied.
    const blankBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=720x1280:r=25:d=10", "-i", src,
      "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", "-shortest", dst,
    ]);
    const blank = await inspectExportedVideo(page, blankBytes, { times, motionPairs, refEnvelope });
    const blankVerdict = verifyVideoProof(blank, spec);
    mutationEvidence.blankVideo = blankVerdict;
    expect(blankVerdict.ok, "blank video must fail").toBe(false);
    expect(blankVerdict.failures.map(f => f.code)).toContain("blank_frame");

    // 3. Off-center subject position: shift crop horizontally so the subject sits near the right edge.
    const offCenterBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-i", src,
      "-vf", "scale=420:1280,pad=720:1280:300:0:color=0x1f2a40",
      "-map", "0:v", "-map", "0:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", dst,
    ]);
    const offCenter = await inspectExportedVideo(page, offCenterBytes, { times, motionPairs, refEnvelope });
    const offCenterVerdict = verifyVideoProof(offCenter, spec);
    mutationEvidence.offCenterSubject = offCenterVerdict;
    expect(offCenterVerdict.ok, "off-center subject must fail").toBe(false);
    expect(offCenterVerdict.failures.map(f => f.code)).toContain("subject_position");

    // 4. A/V desync: delay audio by +0.80s (copying existing audio, no synthesis).
    const desyncBytes = await mutateVideoBytes(exportedBytes, (src, dst) => [
      "-v", "error", "-y", "-i", src,
      "-af", "adelay=800|800,atrim=duration=10",
      "-c:v", "copy", "-c:a", "aac", dst,
    ]);
    const desync = await inspectExportedVideo(page, desyncBytes, { times, motionPairs, refEnvelope });
    const desyncVerdict = verifyVideoProof(desync, spec);
    mutationEvidence.avDesync = desyncVerdict;
    expect(desyncVerdict.ok, "desynced audio must fail").toBe(false);
    expect(desyncVerdict.failures.map(f => f.code)).toContain("av_sync_lag");

    await test.info().attach("reframed-mutations.json", { contentType: "application/json", body: JSON.stringify(mutationEvidence, null, 2) });
  });

  await writeEvidence("reframed-export-proof.json", { real: realSummary, mutations: mutationEvidence });
});
