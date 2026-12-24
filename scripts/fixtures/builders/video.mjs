// Deterministic builders for the Video fixture domain.
// Reuses cleared synthetic audio and artwork from public/examples/ and renders
// deterministic raw frames encoded with bitexact ffmpeg flags (threads=1).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sampleTrack, trimPadding } from "../../../src/tools/edit-video/sample.js";
import { resolveClearedSource } from "../catalog.mjs";
import {
  Surface,
  decodeAudioMono,
  encodeWavPcm16,
  runFfmpeg,
} from "../encoders.mjs";

const BITEXACT_H264 = [
  "-threads", "1",
  "-fflags", "+bitexact",
  "-flags:v", "+bitexact",
  "-c:v", "libx264",
  "-profile:v", "high",
  "-pix_fmt", "yuv420p",
  "-preset", "veryfast",
  "-crf", "30",
  "-g", "24",
  "-x264-params", "threads=1:deterministic=1",
];

const BITEXACT_AAC = [
  "-flags:a", "+bitexact",
  "-c:a", "aac",
  "-b:a", "96k",
  "-ar", "48000",
  "-ac", "1",
];

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "td-vid-fix-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function buildEditFillersPausesFixture(entry) {
  const speechSrc = resolveClearedSource("af_heart-draft");
  const imgSrc = resolveClearedSource("podcast-webp");
  const raw = decodeAudioMono(speechSrc.absPath, 24000);
  const { pcm, sampleRate, marks } = sampleTrack(trimPadding(raw));
  const durationSec = pcm.length / sampleRate;

  const mp4Bytes = withTempDir((dir) => {
    const wavPath = path.join(dir, "track.wav");
    const outPath = path.join(dir, "out.mp4");
    writeFileSync(wavPath, encodeWavPcm16(pcm, sampleRate));
    runFfmpeg([
      "-loop", "1", "-framerate", "24", "-i", imgSrc.absPath,
      "-i", wavPath,
      "-vf", "scale=480:270:force_original_aspect_ratio=increase,crop=480:270",
      "-t", durationSec.toFixed(4),
      ...BITEXACT_H264,
      ...BITEXACT_AAC,
      "-map_metadata", "-1",
      "-movflags", "+faststart",
      outPath,
    ]);
    return readFileSync(outPath);
  });

  const fillers = marks.filter((m) => m.name === "um");
  const pauses = [];
  for (let i = 1; i < marks.length; i++) {
    const gap = marks[i].start - marks[i - 1].end;
    if (gap >= 1.5) pauses.push({ startSec: Number(marks[i - 1].end.toFixed(3)), endSec: Number(marks[i].start.toFixed(3)) });
  }
  const truth = {
    fixtureId: entry.id,
    durationSec: Number(durationSec.toFixed(3)),
    fillers: fillers.map((m) => ({ startSec: Number(m.start.toFixed(3)), endSec: Number(m.end.toFixed(3)) })),
    pauses,
    marks: marks.map((m) => ({ name: m.name, startSec: Number(m.start.toFixed(3)), endSec: Number(m.end.toFixed(3)) })),
  };
  return {
    primary: mp4Bytes,
    companions: {
      "ground-truth-marks": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildStaticStillVideo(audioKey, imageKey, width, height) {
  const audioSrc = resolveClearedSource(audioKey);
  const imgSrc = resolveClearedSource(imageKey);
  const pcm = decodeAudioMono(audioSrc.absPath, 48000);
  const durationSec = pcm.length / 48000;
  return withTempDir((dir) => {
    const wavPath = path.join(dir, "audio.wav");
    const outPath = path.join(dir, "out.mp4");
    writeFileSync(wavPath, encodeWavPcm16(pcm, 48000));
    runFfmpeg([
      "-loop", "1", "-framerate", "24", "-i", imgSrc.absPath,
      "-i", wavPath,
      "-vf", `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
      "-t", durationSec.toFixed(4),
      ...BITEXACT_H264,
      ...BITEXACT_AAC,
      "-map_metadata", "-1",
      "-movflags", "+faststart",
      outPath,
    ]);
    return readFileSync(outPath);
  });
}

function drawReframeFrame(width, height, t, cutSec, turns) {
  const s = new Surface(width, height);
  const close = t >= cutSec;
  s.fillGradientY(close ? [72, 60, 96] : [48, 62, 90], close ? [40, 34, 58] : [28, 38, 60]);
  // Desk along bottom.
  s.fillRect(0, height - 66, width, 66, [92, 60, 38, 255]);

  const speaking = (who) => turns.some((tr) => tr.who === who && t >= tr.startSec && t < tr.endSec);
  const drawSpeaker = (cx, cy, scale, skin, shirt, active) => {
    // Shoulders
    s.fillRoundRect(cx - 58 * scale, cy + 44 * scale, 116 * scale, 90 * scale, 24 * scale, shirt);
    // Head
    s.fillEllipse(cx, cy, 34 * scale, 42 * scale, skin);
    // Eyes
    s.fillEllipse(cx - 12 * scale, cy - 8 * scale, 4 * scale, 4 * scale, [26, 22, 20, 255]);
    s.fillEllipse(cx + 12 * scale, cy - 8 * scale, 4 * scale, 4 * scale, [26, 22, 20, 255]);
    // Mouth opens rhythmically while speaking.
    const open = active ? 3 + Math.abs(Math.sin(t * 14)) * 7 : 2;
    s.fillEllipse(cx, cy + 16 * scale, 10 * scale, open * scale, [94, 30, 34, 255]);
    // Active indicator light on desk.
    s.fillEllipse(cx, height - 36, 9, 9, active ? [240, 192, 74, 255] : [80, 92, 108, 255]);
  };

  if (!close) {
    drawSpeaker(170, 160, 1.0, [228, 174, 140, 255], [47, 143, 131, 255], speaking("left"));
    drawSpeaker(470, 160, 1.0, [144, 94, 64, 255], [216, 150, 44, 255], speaking("right"));
  } else {
    drawSpeaker(360, 170, 1.45, [144, 94, 64, 255], [216, 150, 44, 255], speaking("right"));
  }
  return s.toRgbBuffer();
}

function buildReframeTwoSpeakersFixture(entry) {
  const width = 640, height = 360, fps = 8, durationSec = 8.0, cutSec = 5.5, rate = 24000;
  const turns = [
    { who: "left", sourceKey: "af_heart-draft", fromSec: 0.25, startSec: 0.2, endSec: 2.5 },
    { who: "right", sourceKey: "am_michael-draft", fromSec: 2.6, startSec: 2.8, endSec: 5.2 },
    { who: "right", sourceKey: "am_michael-draft", fromSec: 6.2, startSec: 5.7, endSec: 7.7 },
  ];
  const pcm = new Float32Array(Math.round(durationSec * rate));
  const fade = Math.round(0.015 * rate);
  for (const tr of turns) {
    const src = decodeAudioMono(resolveClearedSource(tr.sourceKey).absPath, rate);
    const s0 = Math.round(tr.fromSec * rate);
    const d0 = Math.round(tr.startSec * rate);
    const n = Math.min(Math.round((tr.endSec - tr.startSec) * rate), src.length - s0, pcm.length - d0);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / fade, (n - 1 - i) / fade);
      pcm[d0 + i] = src[s0 + i] * env;
    }
  }

  const mp4Bytes = withTempDir((dir) => {
    const rawPath = path.join(dir, "frames.rgb");
    const wavPath = path.join(dir, "talk.wav");
    const outPath = path.join(dir, "out.mp4");
    const frames = [];
    const totalFrames = Math.round(durationSec * fps);
    for (let i = 0; i < totalFrames; i++) {
      frames.push(drawReframeFrame(width, height, i / fps, cutSec, turns));
    }
    writeFileSync(rawPath, Buffer.concat(frames));
    writeFileSync(wavPath, encodeWavPcm16(pcm, rate));
    runFfmpeg([
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-r", String(fps), "-i", rawPath,
      "-i", wavPath,
      "-t", durationSec.toFixed(3),
      ...BITEXACT_H264,
      ...BITEXACT_AAC,
      "-map_metadata", "-1",
      "-movflags", "+faststart",
      outPath,
    ]);
    return readFileSync(outPath);
  });

  const truth = {
    fixtureId: entry.id,
    width,
    height,
    durationSec,
    shots: [
      { id: 0, startSec: 0, endSec: cutSec, seats: { left: { x: 170, y: 160 }, right: { x: 470, y: 160 } } },
      { id: 1, startSec: cutSec, endSec: durationSec, seats: { right: { x: 360, y: 170 } } },
    ],
    turns: turns.map(({ who, startSec, endSec }) => ({ who, startSec, endSec })),
  };
  return {
    primary: mp4Bytes,
    companions: {
      "ground-truth-layout": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function drawSceneFrame(width, height, t) {
  const s = new Surface(width, height);
  if (t < 4) {
    // Scene 0: bright red shoe/block on cream studio table.
    s.fillGradientY([246, 242, 234], [220, 212, 198]);
    s.fillEllipse(width / 2, 146, 92, 12, [60, 48, 36, 48]);
    const bob = Math.round(Math.sin(t * 3) * 4);
    s.fillRoundRect(74, 88 + bob, 172, 42, 12, [216, 36, 36, 255]);
    s.fillRoundRect(72, 124 + bob, 176, 16, 6, [252, 252, 252, 255]);
  } else if (t < 8) {
    // Scene 1: dark screen with ascending green bars.
    s.fillRect(0, 0, width, height, [14, 20, 32, 255]);
    const grow = Math.min(1, 0.5 + (t - 4) * 0.2);
    const bars = [32, 54, 78, 102, 128];
    bars.forEach((bh, i) => {
      const h = Math.round(bh * grow);
      s.fillRoundRect(48 + i * 48, 158 - h, 30, h, 4, [52, 211, 120, 255]);
    });
  } else if (t < 12) {
    // Scene 2: sunny blue sky, golden sun, turquoise ocean, warm sand.
    s.fillGradientY([36, 136, 232], [142, 212, 255]);
    s.fillEllipse(68, 46, 24, 24, [255, 224, 66, 255]);
    s.fillRect(0, 96, width, 42, [14, 158, 178, 255]);
    s.fillRect(0, 138, width, 42, [242, 206, 140, 255]);
  } else {
    // Scene 3: crisp high-contrast checkerboard.
    const shift = Math.floor((t - 12) * 8) % 24;
    for (let y = 0; y < height; y += 24) {
      for (let x = 0; x < width; x += 24) {
        const dark = (((x + shift) >> 4) + (y >> 4)) % 2 === 0;
        s.fillRect(x, y, 24, 24, dark ? [22, 24, 28, 255] : [244, 246, 248, 255]);
      }
    }
  }
  return s.toRgbBuffer();
}

function buildFourScenesFixture(entry) {
  const width = 320, height = 180, fps = 8, durationSec = 16.0, rate = 24000;
  const speech = decodeAudioMono(resolveClearedSource("af_heart-radio").absPath, rate);
  const pcm = new Float32Array(Math.round(durationSec * rate));
  // Scene 1 (4-8s): energetic rhythmic pulse; Scene 2 (8-12s): cleared speech clip.
  for (let i = Math.round(4 * rate); i < Math.round(8 * rate); i++) {
    const t = i / rate;
    const beat = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * (t - 4));
    pcm[i] = 0.35 * beat * (Math.sin(2 * Math.PI * 440 * t) * 0.6 + Math.sin(2 * Math.PI * 660 * t) * 0.4);
  }
  const sOffset = Math.round(8.2 * rate);
  const sLen = Math.min(speech.length, Math.round(3.6 * rate));
  for (let i = 0; i < sLen; i++) pcm[sOffset + i] = speech[i];

  const mp4Bytes = withTempDir((dir) => {
    const rawPath = path.join(dir, "scenes.rgb");
    const wavPath = path.join(dir, "scenes.wav");
    const outPath = path.join(dir, "out.mp4");
    const frames = [];
    for (let i = 0; i < durationSec * fps; i++) frames.push(drawSceneFrame(width, height, i / fps));
    writeFileSync(rawPath, Buffer.concat(frames));
    writeFileSync(wavPath, encodeWavPcm16(pcm, rate));
    runFfmpeg([
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-r", String(fps), "-i", rawPath,
      "-i", wavPath,
      "-t", durationSec.toFixed(3),
      ...BITEXACT_H264,
      ...BITEXACT_AAC,
      "-map_metadata", "-1",
      "-movflags", "+faststart",
      outPath,
    ]);
    return readFileSync(outPath);
  });

  const truth = {
    fixtureId: entry.id,
    durationSec,
    scenes: entry.expected.scenes,
    audioPeakWindowSec: [4.0, 8.0],
  };
  return {
    primary: mp4Bytes,
    companions: {
      "ground-truth-scenes": Buffer.from(JSON.stringify(truth, null, 2) + "\n", "utf8"),
    },
  };
}

function buildCaptionsVerticalFixture() {
  const mp4 = buildStaticStillVideo("podcast-mp3", "podcast-webp", 270, 480);
  const words = [
    ["We", 0.08, 0.24], ["started", 0.24, 0.62], ["this", 0.62, 0.84], ["podcast", 0.84, 1.38],
    ["in", 1.38, 1.54], ["a", 1.54, 1.66], ["closet.", 1.66, 2.26], ["Now", 2.74, 3.04],
    ["we", 3.04, 3.22], ["have", 3.22, 3.48], ["a", 3.48, 3.60], ["studio.", 3.60, 4.32],
  ].map(([text, start, end]) => ({ text, start, end }));
  return {
    primary: mp4,
    companions: {
      "transcript-sidecar": Buffer.from(JSON.stringify({ words }, null, 2) + "\n", "utf8"),
    },
  };
}

function buildNoAudioMp4() {
  const width = 320, height = 180, fps = 8, durationSec = 3.0;
  return withTempDir((dir) => {
    const rawPath = path.join(dir, "silent.rgb");
    const outPath = path.join(dir, "out.mp4");
    const frames = [];
    for (let i = 0; i < durationSec * fps; i++) {
      const s = new Surface(width, height);
      s.fillGradientY([30, 50, 80], [20, 32, 54]);
      const x = Math.round(40 + (i / (durationSec * fps)) * 200);
      s.fillEllipse(x, 90, 28, 28, [242, 188, 66, 255]);
      frames.push(s.toRgbBuffer());
    }
    writeFileSync(rawPath, Buffer.concat(frames));
    runFfmpeg([
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-r", String(fps), "-i", rawPath,
      "-an",
      "-t", durationSec.toFixed(3),
      ...BITEXACT_H264,
      "-map_metadata", "-1",
      "-movflags", "+faststart",
      outPath,
    ]);
    return { primary: readFileSync(outPath), companions: {} };
  });
}

function buildCorruptMp4() {
  // Valid 20-byte ISO BMFF ftyp box followed by a truncated mdat box and no moov atom.
  return {
    primary: Buffer.from([
      0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70,
      0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
      0x69, 0x73, 0x6f, 0x6d,
      0x00, 0x01, 0x00, 0x00, 0x6d, 0x64, 0x61, 0x74,
      0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88,
    ]),
    companions: {},
  };
}

export function buildVideoFixture(entry) {
  switch (entry.id) {
    case "vid-edit-fillers-pauses-standard":
      return buildEditFillersPausesFixture(entry);
    case "vid-edit-leave-alone-difficult":
      return { primary: buildStaticStillVideo("podcast-mp3", "podcast-webp", 480, 270), companions: {} };
    case "vid-reframe-two-speakers-standard":
      return buildReframeTwoSpeakersFixture(entry);
    case "vid-moments-four-scenes-difficult":
      return buildFourScenesFixture(entry);
    case "vid-captions-vertical-standard":
      return buildCaptionsVerticalFixture();
    case "vid-tiny-mov-cleared-difficult": {
      const src = resolveClearedSource("camera-clip-mov");
      return { primary: readFileSync(src.absPath), companions: {} };
    }
    case "vid-no-audio-track-failure":
      return buildNoAudioMp4();
    case "vid-corrupt-mp4-failure":
      return buildCorruptMp4();
    case "vid-empty-zero-byte-failure":
      return { primary: Buffer.alloc(0), companions: {} };
    case "vid-disguised-text-failure":
      return {
        primary: Buffer.from("Plain text disguised as an MP4 video for negative testing.\n", "utf8"),
        companions: {},
      };
    default:
      throw new Error(`No video builder for ${entry.id}`);
  }
}
