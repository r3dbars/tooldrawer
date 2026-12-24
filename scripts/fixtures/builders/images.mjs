// Deterministic pure-Node builders for the Images fixture domain.
// Produces standard, difficult, and failure fixtures plus independent ground-truth
// companion masks, 3x high-res references, and depth maps.
import { readFileSync } from "node:fs";
import { resolveClearedSource } from "../catalog.mjs";
import {
  Surface,
  downsampleBox,
  drawBitmapText,
  encodePng,
  mulberry32,
} from "../encoders.mjs";

function buildMugFixture() {
  const w = 512, h = 512;
  const fg = new Surface(w, h);
  // Open handle ring on the right (center hole stays transparent in the mask).
  fg.strokeRing(348, 248, 66, 28, [168, 56, 22, 255], -Math.PI * 0.55, Math.PI * 0.55);
  // Mug body with deterministic horizontal shading.
  fg.fillRoundRect(112, 124, 240, 272, 34, [192, 68, 26, 255]);
  for (let y = 132; y < 388; y++) {
    for (let x = 136; x < 210; x++) {
      const idx = (y * w + x) * 4;
      if (fg.data[idx + 3] > 200) {
        const highlight = Math.exp(-(((x - 168) / 28) ** 2)) * 42;
        fg.data[idx] = Math.min(255, Math.round(fg.data[idx] + highlight));
        fg.data[idx + 1] = Math.min(255, Math.round(fg.data[idx + 1] + highlight * 0.7));
        fg.data[idx + 2] = Math.min(255, Math.round(fg.data[idx + 2] + highlight * 0.3));
      }
    }
  }
  // Rim and dark coffee interior.
  fg.fillEllipse(232, 128, 118, 20, [118, 42, 18, 255]);
  fg.fillEllipse(232, 128, 102, 13, [58, 32, 20, 255]);

  const bg = new Surface(w, h);
  bg.fillGradientY([232, 242, 248], [210, 226, 236]);
  const composite = fg.compositeOver(bg);
  return {
    primary: composite.toPng(),
    companions: {
      "ground-truth-mask": fg.extractAlphaPng(),
    },
  };
}

function buildHairBusyFixture(seed) {
  const size = 512;
  const fg = new Surface(size, size);
  const hairColor = [54, 34, 22, 255];
  fg.fillEllipse(256, 278, 116, 136, hairColor);
  const rand = mulberry32(seed);
  for (let i = 0; i < 180; i++) {
    const a = rand() * Math.PI * 2;
    const len = 42 + rand() * 52;
    const bend = (rand() * 2 - 1) * 0.55;
    const x0 = 256 + Math.cos(a) * 108;
    const y0 = 278 + Math.sin(a) * 124;
    const qx = x0 + Math.cos(a) * len * 0.58;
    const qy = y0 + Math.sin(a) * len * 0.58;
    const x1 = x0 + Math.cos(a + bend) * len;
    const y1 = y0 + Math.sin(a + bend) * len;
    fg.drawQuadCurve(x0, y0, qx, qy, x1, y1, 1.1 + rand() * 1.9, hairColor, 10);
  }
  const bg = new Surface(size, size);
  for (let y = 0; y < size; y += 32) {
    for (let x = 0; x < size; x += 32) {
      const dark = ((x >> 5) + (y >> 5)) % 2 === 1;
      bg.fillRect(x, y, 32, 32, dark ? [136, 158, 120, 255] : [188, 202, 168, 255]);
    }
  }
  return {
    primary: fg.compositeOver(bg).toPng(),
    companions: {
      "ground-truth-mask": fg.extractAlphaPng(),
    },
  };
}

function buildPetEyesFixture() {
  const size = 512;
  const fg = new Surface(size, size);
  const body = [217, 163, 92, 255];
  const head = [224, 173, 104, 255];
  const ear = [176, 122, 60, 255];
  const dark = [20, 14, 10, 255];

  // Silhouette (body, ears, head).
  fg.fillEllipse(256, 336, 120, 128, body);
  fg.fillEllipse(158, 212, 34, 72, ear);
  fg.fillEllipse(354, 212, 34, 72, ear);
  fg.fillEllipse(256, 200, 104, 94, head);
  // Capture full silhouette mask BEFORE drawing dark eyes/nose (they belong to foreground!).
  const maskPng = fg.extractAlphaPng();
  fg.fillEllipse(218, 190, 14, 14, dark);
  fg.fillEllipse(294, 190, 14, 14, dark);
  fg.fillEllipse(256, 238, 22, 15, dark);

  const bg = new Surface(size, size, [233, 237, 240, 255]);
  return {
    primary: fg.compositeOver(bg).toPng(),
    companions: {
      "ground-truth-mask": maskPng,
    },
  };
}

function buildUpscaleTextShapesFixture(seed) {
  const W = 720, H = 540;
  const hi = new Surface(W, H);
  hi.fillGradientY([246, 244, 236], [228, 234, 240]);
  const rand = mulberry32(seed);
  const palette = [
    [42, 127, 98, 255],
    [194, 65, 42, 255],
    [38, 92, 166, 255],
    [214, 148, 36, 255],
  ];
  for (let i = 0; i < 8; i++) {
    const c = palette[i % palette.length];
    const x = 40 + Math.floor(rand() * (W - 140));
    const y = 30 + Math.floor(rand() * (H - 120));
    const r = 24 + Math.floor(rand() * 38);
    if (i % 2 === 0) hi.fillEllipse(x + r, y + r, r, r, c);
    else hi.fillRoundRect(x, y, r * 2.1, r * 1.2, 8, c);
  }
  // Fine horizontal stripes for high-frequency detail scoring.
  for (let k = 0; k < 8; k++) {
    hi.fillRect(460, 48 + k * 14, 210, 5, [30, 38, 48, 255]);
  }
  // Crisp bitmap text lines at 3x scale.
  hi.fillRoundRect(36, 276, 648, 228, 12, [252, 252, 250, 242]);
  drawBitmapText(hi, "HARBOR 204", 60, 306, 6, [24, 30, 38, 255]);
  drawBitmapText(hi, "MAPLE LANTERN", 60, 372, 6, [24, 30, 38, 255]);
  drawBitmapText(hi, "NORTHWIND 89", 60, 438, 6, [42, 127, 98, 255]);

  const small = downsampleBox(hi, 3);
  return {
    primary: small.toPng(),
    companions: {
      "ground-truth-hires": hi.toPng(),
    },
  };
}

function buildAlphaBadgeFixture() {
  const s = new Surface(128, 128, [0, 0, 0, 0]);
  s.strokeRing(64, 64, 52, 10, [42, 127, 98, 160]);
  s.fillEllipse(64, 64, 42, 42, [34, 118, 92, 255]);
  drawBitmapText(s, "GO", 41, 50, 4, [255, 255, 255, 255]);
  return { primary: s.toPng(), companions: {} };
}

function buildBannerPng(width, height, label, accent) {
  const s = new Surface(width, height);
  s.fillGradientY([236, 241, 246], [208, 218, 228]);
  s.fillRoundRect(24, 24, width - 48, height - 48, 16, [252, 253, 254, 255]);
  s.fillRect(24, 24, 18, height - 48, accent);
  drawBitmapText(s, label, 64, Math.max(48, Math.floor(height / 2) - 24), 4, [28, 36, 46, 255]);
  return { primary: s.toPng(), companions: {} };
}

function buildDepthLayeredSceneFixture() {
  const w = 512, h = 384;
  const img = new Surface(w, h);
  const depth = new Uint8Array(w * h);
  // Far background sky & horizon (depth = 20).
  img.fillGradientY([126, 178, 224], [218, 236, 248]);
  depth.fill(20);
  // Midground arch & wall (depth = 130).
  img.fillRect(230, 120, 200, 264, [158, 146, 134, 255]);
  img.fillEllipse(330, 120, 100, 60, [158, 146, 134, 255]);
  for (let y = 60; y < h; y++) {
    for (let x = 230; x < 430; x++) {
      const inRect = y >= 120;
      const inArch = Math.hypot((x - 330) / 100, (y - 120) / 60) <= 1;
      if (inRect || inArch) depth[y * w + x] = 130;
    }
  }
  // Near foreground pillar (depth = 240).
  img.fillRoundRect(82, 86, 116, 298, 12, [196, 74, 44, 255]);
  for (let y = 86; y < h; y++) {
    for (let x = 82; x < 198; x++) depth[y * w + x] = 240;
  }
  return {
    primary: img.toPng(),
    companions: {
      "ground-truth-depth": encodePng(w, h, depth, 0),
    },
  };
}

function buildCorruptPng() {
  const valid = new Surface(32, 32, [120, 160, 200, 255]).toPng();
  // Keep PNG signature + IHDR, then truncate midway through IDAT with corrupt tail bytes.
  const truncated = Buffer.concat([valid.subarray(0, 45), Buffer.from([0xde, 0xad, 0xbe, 0xef])]);
  return { primary: truncated, companions: {} };
}

export function buildImageFixture(entry) {
  switch (entry.id) {
    case "img-cutout-mug-standard":
      return buildMugFixture();
    case "img-cutout-hair-busy-difficult":
      return buildHairBusyFixture(entry.seed);
    case "img-cutout-pet-eyes-difficult":
      return buildPetEyesFixture();
    case "img-upscale-text-shapes-standard":
      return buildUpscaleTextShapesFixture(entry.seed);
    case "img-upscale-alpha-badge-difficult":
      return buildAlphaBadgeFixture();
    case "img-upscale-boundary-limit-difficult":
      return buildBannerPng(1024, 584, "LIMIT 1024X584 OK", [42, 127, 98, 255]);
    case "img-depth-layered-scene-standard":
      return buildDepthLayeredSceneFixture();
    case "img-photo-cleared-daisy-standard": {
      const src = resolveClearedSource("daisy-png");
      return { primary: readFileSync(src.absPath), companions: {} };
    }
    case "img-upscale-over-side-failure":
      return buildBannerPng(1025, 400, "OVER SIDE 1025", [196, 48, 48, 255]);
    case "img-upscale-over-pixels-failure":
      return buildBannerPng(800, 800, "OVER PIXELS 640K", [196, 48, 48, 255]);
    case "img-corrupt-truncated-failure":
      return buildCorruptPng();
    case "img-empty-zero-byte-failure":
      return { primary: Buffer.alloc(0), companions: {} };
    case "img-disguised-text-failure":
      return {
        primary: Buffer.from("This is plain text disguised as a JPEG image for negative testing.\n", "utf8"),
        companions: {},
      };
    default:
      throw new Error(`No image builder for ${entry.id}`);
  }
}
