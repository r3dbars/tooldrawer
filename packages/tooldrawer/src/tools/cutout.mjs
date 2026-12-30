import { isAlphaSilhouette, restoreInterior } from "../shared/cutout-interior.js";
import { cleanEdges } from "../shared/cutout-edges.js";
import { solidArtwork } from "../shared/cutout-flat.js";
import ort from "../core/ort.mjs";
import { step as stageStep } from "../core/stage.mjs";
import sharp from "sharp";
import { fetchAsset } from "../core/assets.mjs";
import { inputError } from "../core/errors.mjs";
import { enlargeRgba, openStillRgba } from "../core/still-image.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "../shared/cutout-holes.js";

const MODEL_KEY = "ormbg-ONNX";
const MODEL_FILE = "onnx/model_quantized.onnx";
const MODEL_SIZE = 1024;
const PLANE_SIZE = MODEL_SIZE * MODEL_SIZE;
const INV_255 = 1 / 255;
const TRIM_ALPHA_THRESHOLD = 8;
const MAX_SQUARE_SIZE = 4096;
const SQUARE_MARGIN_RATIO = 0.08;

export const NAMED_BACKGROUNDS = Object.freeze({
  white: Object.freeze({ r: 255, g: 255, b: 255 }),
  dark: Object.freeze({ r: 34, g: 34, b: 34 }), // #222, the website's Dark
});

let cachedSession = null;
let sessionPromise = null;
let secondPromise = null;
// Cutout's second model (manifest key and file), loaded only when a cutout has
// a hole inside the subject. Without it, offline runs keep OR-MBG's mask.
const SECOND_OPINION = ["IS-Net", "onnx/model.onnx"];

function parseBackground(background) {
  if (typeof background !== "string") {
    throw inputError(
      `Invalid background: ${String(background)}.`,
      'Use "transparent", "white", "dark", or a CSS hex color like #ffffff or #fff.',
      { background },
    );
  }
  const trimmed = background.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "transparent") {
    return { label: "transparent", flatten: null };
  }
  if (Object.prototype.hasOwnProperty.call(NAMED_BACKGROUNDS, lower)) {
    return { label: lower, flatten: NAMED_BACKGROUNDS[lower] };
  }
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return {
      label: lower,
      flatten: {
        r: parseInt(trimmed[1] + trimmed[1], 16),
        g: parseInt(trimmed[2] + trimmed[2], 16),
        b: parseInt(trimmed[3] + trimmed[3], 16),
      },
    };
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return {
      label: lower,
      flatten: {
        r: parseInt(trimmed.slice(1, 3), 16),
        g: parseInt(trimmed.slice(3, 5), 16),
        b: parseInt(trimmed.slice(5, 7), 16),
      },
    };
  }
  throw inputError(
    `Invalid background: ${JSON.stringify(background)}.`,
    'Use "transparent", "white", "dark", or a CSS hex color like #ffffff or #fff.',
    { background },
  );
}

function parseSquare(square) {
  if (square === undefined || square === null || square === false) {
    return null;
  }
  if (
    typeof square !== "number" ||
    !Number.isInteger(square) ||
    square < 1 ||
    square > MAX_SQUARE_SIZE
  ) {
    throw inputError(
      `Invalid square size: ${String(square)}.`,
      `Use a positive integer between 1 and ${MAX_SQUARE_SIZE} pixels.`,
      { square },
    );
  }
  return square;
}

function emitProgress(onProgress, event) {
  if (typeof onProgress === "function") {
    onProgress(event);
  }
}

async function getSession({ offline = false, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  if (cachedSession) {
    return { session: cachedSession, cachedModel: true };
  }
  if (sessionPromise) {
    const result = await sessionPromise;
    signal?.throwIfAborted();
    return { session: result.session, cachedModel: true };
  }

  const pending = (async () => {
    const asset = await fetchAsset(MODEL_KEY, MODEL_FILE, {
      offline,
      signal,
      onProgress:
        typeof onProgress === "function"
          ? (event) => {
              const { loaded, total, modelKey, fileName } = event;
              if (loaded === undefined) return onProgress(event);
              const frac = total > 0 ? Math.min(1, loaded / total) : 0;
              onProgress({
                stage: "model",
                message: "Downloading background removal model",
                modelKey,
                fileName,
                loaded,
                total,
                progress: 0.05 + frac * 0.3,
              });
            }
          : undefined,
    });
    signal?.throwIfAborted();
    emitProgress(onProgress, {
      stage: "session",
      message: "Initializing background removal model",
      progress: 0.4,
    });
    const session = await stageStep("model_session", () => ort.InferenceSession.create(asset.path ?? asset.bytes, {
      executionProviders: ["cpu"],
      logSeverityLevel: 3,
    }));
    cachedSession = session;
    return { session, cachedModel: Boolean(asset.cached) };
  })();

  sessionPromise = pending;
  try {
    const result = await pending;
    signal?.throwIfAborted();
    return result;
  } catch (err) {
    if (sessionPromise === pending) {
      sessionPromise = null;
    }
    throw err;
  }
}

// IS-Net, the second opinion for holes inside the subject: loaded once, only
// when a cutout has such a hole. The compact file is preferred, then the original.
function getSecondSession({ offline, signal, onProgress }) {
  secondPromise ??= (async () => {
    const [key, file] = SECOND_OPINION;
    const asset = await fetchAsset(key, file, {
      offline,
      signal,
      preferCompact: true,
      onProgress:
        typeof onProgress === "function"
          ? (event) => {
              const { loaded, total, modelKey, fileName } = event;
              if (loaded === undefined) return onProgress(event);
              onProgress({
                stage: "second-model",
                message: "Downloading a second model to double-check",
                modelKey,
                fileName,
                loaded,
                total,
                progress: 0.6 + (total > 0 ? Math.min(1, loaded / total) : 0) * 0.15,
              });
            }
          : undefined,
    });
    // Without the arena the FP32 run peaks about 0.6 GB lower, at the same speed.
    return ort.InferenceSession.create(asset.path, { executionProviders: ["cpu"], logSeverityLevel: 3, enableCpuMemArena: false });
  })().catch((err) => {
    secondPromise = null;
    throw err;
  });
  return secondPromise;
}

// Fill holes OR-MBG cut through the subject where IS-Net sees subject
// (src/tools/cutout-holes.js, shared with the website). Any failure keeps
// OR-MBG's mask unchanged.
async function secondOpinion(mask1024, pixels, { offline, signal, onProgress }) {
  const holes = cutoutHoles(mask1024, MODEL_SIZE, MODEL_SIZE);
  if (!holes.length) return { holes: 0, filled: 0 };
  emitProgress(onProgress, { stage: "second-model", message: "Double-checking with a second model", progress: 0.6 });
  try {
    const session = await getSecondSession({ offline, signal, onProgress });
    signal?.throwIfAborted();
    const input = new ort.Tensor("float32", secondInput(pixels), [1, 3, MODEL_SIZE, MODEL_SIZE]);
    const outputs = await session.run({ [session.inputNames[0]]: input });
    const second = secondMask(outputs[session.outputNames[0]].data, PLANE_SIZE);
    return { holes: holes.length, filled: fillHoles(mask1024, second, holes, MODEL_SIZE) };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { holes: holes.length, filled: 0 };
  }
}

function buildInputTensor(rgba1024) {
  const tensorData = new Float32Array(3 * PLANE_SIZE);
  for (let i = 0, p = 0; i < PLANE_SIZE; i++, p += 4) {
    // A native-size PNG skips resampling, so hidden RGB can survive decoding.
    // Leave clear pixels black for both models and keep soft edges in color.
    if (rgba1024[p + 3] === 0) continue;
    tensorData[i] = rgba1024[p] * INV_255;
    tensorData[PLANE_SIZE + i] = rgba1024[p + 1] * INV_255;
    tensorData[2 * PLANE_SIZE + i] = rgba1024[p + 2] * INV_255;
  }
  return new ort.Tensor("float32", tensorData, [1, 3, MODEL_SIZE, MODEL_SIZE]);
}

function alphasToUint8Mask(alphaFloat) {
  const mask = new Uint8Array(PLANE_SIZE);
  for (let i = 0; i < PLANE_SIZE; i++) {
    const v = alphaFloat[i];
    if (!(v > 0)) {
      mask[i] = 0;
    } else if (v >= 1) {
      mask[i] = 255;
    } else {
      mask[i] = Math.round(v * 255);
    }
  }
  return mask;
}

// For flat artwork a logo inside the product can look like the entire subject.
// Flood from the outside only, leaving even matching colors inside an outline.
function outerMask(rgba, width, height) {
  const count = width * height;
  const similar = (i) => {
    const at = i * 4;
    return rgba[at + 3] === 255 && Math.max(
      Math.abs(rgba[at] - rgba[0]), Math.abs(rgba[at + 1] - rgba[1]), Math.abs(rgba[at + 2] - rgba[2]),
    ) <= 16;
  };
  if (![0, width - 1, count - width, count - 1].every(similar)) {
    throw inputError("The corners need the same solid background.", "Use regular cutout for photos or keep existing transparency.");
  }
  const mask = new Uint8Array(count).fill(255);
  const queue = new Uint32Array(count);
  let end = 0;
  function visit(i) {
    if (mask[i] && similar(i)) {
      mask[i] = 0;
      queue[end++] = i;
    }
  }
  for (let x = 0; x < width; x++) { visit(x); visit(count - width + x); }
  for (let y = 0; y < count; y += width) { visit(y); visit(y + width - 1); }
  for (let j = 0; j < end; j++) {
    const i = queue[j];
    if (i % width) visit(i - 1);
    if (i % width !== width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < count) visit(i + width);
  }
  if (end === count) throw inputError("No distinct outline was found.", "Try regular cutout.");
  return mask;
}

async function subjectMask(origRgba, width, height, { offline, signal, onProgress }) {
  const [{ session, cachedModel }, rgba1024] = await Promise.all([
    getSession({ offline, signal, onProgress }),
    sharp(origRgba, { raw: { width, height, channels: 4 } })
      .resize(MODEL_SIZE, MODEL_SIZE, { fit: "fill", kernel: "cubic" })
      .raw()
      .toBuffer(),
  ]);
  signal?.throwIfAborted();

  emitProgress(onProgress, {
    stage: "infer",
    message: "Separating subject from background",
    progress: 0.55,
  });

  const inputName = session.inputNames[0] || "pixel_values";
  const outputName = session.outputNames[0] || "alphas";
  const inputTensor = buildInputTensor(rgba1024);
  const outputs = await stageStep("model_infer", () => session.run({ [inputName]: inputTensor }));
  signal?.throwIfAborted();

  const alphaTensor = outputs[outputName];
  if (!alphaTensor?.data || alphaTensor.data.length < PLANE_SIZE) {
    throw new Error("Unexpected background-removal model output tensor.");
  }

  const mask1024 = alphasToUint8Mask(alphaTensor.data);
  const { holes, filled } = await secondOpinion(mask1024, inputTensor.data, { offline, signal, onProgress });
  signal?.throwIfAborted();
  const maskFull =
    width === MODEL_SIZE && height === MODEL_SIZE
      ? mask1024
      : await sharp(mask1024, {
          raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 },
        })
          .resize(width, height, { fit: "fill" })
          .extractChannel(0)
          .raw()
          .toBuffer();
  if (maskFull.length !== width * height) {
    throw new Error(`Unexpected resized alpha mask byte length: ${maskFull.length}`);
  }
  return { maskFull, cachedModel, holes, filled };
}

export async function cutout({
  inputPath,
  outputPath,
  background = "transparent",
  trim = false,
  solidBackground = false,
  square,
  offline = false,
  overwrite = false,
  signal,
  onProgress,
} = {}) {
  signal?.throwIfAborted();

  const bg = parseBackground(background);
  const squareSize = parseSquare(square);
  const shouldTrim = Boolean(trim);
  const absInput = await ensureReadableFile(inputPath);
  const targetPath = await assertOutputPathAllowed(resolveOutputPath(absInput, outputPath, "png", "-cutout"), {
    overwrite,
    inputPaths: [absInput],
  });
  signal?.throwIfAborted();

  emitProgress(onProgress, {
    stage: "decode",
    message: "Reading image",
    progress: 0.05,
  });

  const { data: origRgba, width, height } = await stageStep("input_read", () => openStillRgba(absInput, { signal }));
  signal?.throwIfAborted();

  if (!(width > 0 && height > 0)) {
    throw inputError("Input image has empty dimensions.", "Provide a non-empty image file.");
  }

  const { maskFull, cachedModel, holes = 0, filled = 0 } = solidBackground
    ? { maskFull: outerMask(origRgba, width, height), cachedModel: false }
    : await subjectMask(origRgba, width, height, { offline, signal, onProgress });
  signal?.throwIfAborted();

  emitProgress(onProgress, {
    stage: "compose",
    message: "Rendering cutout PNG",
    progress: 0.85,
  });

  const totalPixels = width * height;
  if (!solidBackground && isAlphaSilhouette([origRgba]) && !maskFull.some(a => a >= 128)) {
    maskFull.fill(255);
  }
  // Keep the background RGB available until the same interior check as
  // the CPU worker has run. Source transparency always takes precedence.
  let opaque = true;
  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4 + 3;
    const alpha = origRgba[p];
    if (alpha !== 255) opaque = false;
    const predicted = maskFull[i] < 5 ? 0 : maskFull[i] > 250 ? 255 : maskFull[i];
    origRgba[p] = alpha === 255 ? predicted : Math.round((alpha * predicted) / 255);
  }
  // The same last steps, in the same order, as src/tools/last-steps.js.
  // Mixed colors can land outside 0 to 255, so write through a clamped view.
  const clamped = new Uint8ClampedArray(origRgba.buffer, origRgba.byteOffset, origRgba.length);
  if (opaque && !solidBackground && !solidArtwork(clamped, width, height)) {
    restoreInterior(clamped, width, height);
    cleanEdges(clamped, width, height);
  }

  let transparentCount = 0;
  let strictMinX = width;
  let strictMinY = height;
  let strictMaxX = -1;
  let strictMaxY = -1;
  let anyMinX = width;
  let anyMinY = height;
  let anyMaxX = -1;
  let anyMaxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const i = rowOffset + x;
      const p = i * 4;
      const combinedAlpha = origRgba[p + 3];
      if (combinedAlpha === 0) {
        origRgba[p] = 0;
        origRgba[p + 1] = 0;
        origRgba[p + 2] = 0;
      }
      if (combinedAlpha < 128) {
        transparentCount++;
      }
      if (combinedAlpha > 0) {
        if (x < anyMinX) anyMinX = x;
        if (x > anyMaxX) anyMaxX = x;
        if (y < anyMinY) anyMinY = y;
        if (y > anyMaxY) anyMaxY = y;
        if (combinedAlpha > TRIM_ALPHA_THRESHOLD) {
          if (x < strictMinX) strictMinX = x;
          if (x > strictMaxX) strictMaxX = x;
          if (y < strictMinY) strictMinY = y;
          if (y > strictMaxY) strictMaxY = y;
        }
      }
    }
  }

  const transparentRatio = Number((transparentCount / totalPixels).toFixed(4));
  const cropBox =
    strictMaxX >= strictMinX
      ? {
          left: strictMinX,
          top: strictMinY,
          width: strictMaxX - strictMinX + 1,
          height: strictMaxY - strictMinY + 1,
        }
      : anyMaxX >= anyMinX
        ? {
            left: anyMinX,
            top: anyMinY,
            width: anyMaxX - anyMinX + 1,
            height: anyMaxY - anyMinY + 1,
          }
        : null;

  const needsCrop =
    cropBox !== null &&
    (cropBox.left > 0 || cropBox.top > 0 || cropBox.width < width || cropBox.height < height);

  let pngBuf;
  let outWidth;
  let outHeight;

  if (squareSize !== null) {
    const margin = Math.min(
      Math.floor((squareSize - 1) / 2),
      Math.round(squareSize * SQUARE_MARGIN_RATIO),
    );
    const innerSize = Math.max(1, squareSize - margin * 2);

    let subjectPipe = sharp(origRgba, { raw: { width, height, channels: 4 } });
    if (needsCrop) {
      subjectPipe = subjectPipe.extract(cropBox);
    }
    const subject = cropBox ?? { width, height };
    const scale = innerSize / Math.max(subject.width, subject.height);
    const { data: resizedData, info: resizedInfo } = scale > 1
      ? await enlargeRgba(subjectPipe, subject, Math.round(subject.width * scale), Math.round(subject.height * scale))
      : await subjectPipe.resize(innerSize, innerSize, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
    signal?.throwIfAborted();

    const left = Math.floor((squareSize - resizedInfo.width) / 2);
    const top = Math.floor((squareSize - resizedInfo.height) / 2);

    let canvasPipe = bg.flatten
      ? sharp({
          create: {
            width: squareSize,
            height: squareSize,
            channels: 3,
            background: bg.flatten,
          },
        }).composite([
          {
            input: resizedData,
            raw: {
              width: resizedInfo.width,
              height: resizedInfo.height,
              channels: resizedInfo.channels,
            },
            left,
            top,
          },
        ]).removeAlpha()
      : sharp({
          create: {
            width: squareSize,
            height: squareSize,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          },
        }).composite([
          {
            input: resizedData,
            raw: {
              width: resizedInfo.width,
              height: resizedInfo.height,
              channels: resizedInfo.channels,
            },
            left,
            top,
          },
        ]);

    const rendered = await canvasPipe.png().toBuffer({ resolveWithObject: true });
    pngBuf = rendered.data;
    outWidth = rendered.info.width;
    outHeight = rendered.info.height;
  } else {
    let outPipe = sharp(origRgba, { raw: { width, height, channels: 4 } });
    if (shouldTrim && needsCrop) {
      outPipe = outPipe.extract(cropBox);
    }
    if (bg.flatten) {
      outPipe = outPipe.flatten({ background: bg.flatten });
    }
    const rendered = await outPipe.png().toBuffer({ resolveWithObject: true });
    pngBuf = rendered.data;
    outWidth = rendered.info.width;
    outHeight = rendered.info.height;
  }

  signal?.throwIfAborted();

  const outPath = await writeOutputFile(targetPath, pngBuf, { overwrite, inputPaths: [absInput], signal });

  emitProgress(onProgress, {
    stage: "done",
    message: "Cutout saved",
    progress: 1,
  });

  return {
    tool: "cutout",
    inputPath: absInput,
    path: outPath,
    width: outWidth,
    height: outHeight,
    originalWidth: width,
    originalHeight: height,
    background: bg.label,
    transparentRatio,
    trimmed: shouldTrim,
    square: squareSize,
    bytes: pngBuf.length,
    sha256: sha256(pngBuf),
    cachedModel,
    holesFound: holes,
    holesFilled: filled,
  };
}
