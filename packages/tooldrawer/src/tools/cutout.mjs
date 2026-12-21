import ort from "onnxruntime-node";
import { step as stageStep } from "../core/stage.mjs";
import sharp from "sharp";
import { fetchAsset } from "../core/assets.mjs";
import { inputError, unsupportedError } from "../core/errors.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";
import { cutoutHoles, fillHoles, secondInput, secondMask } from "../shared/cutout-holes.js";

const HEIC_HINT = "HEIC needs a codec this package does not bundle. Export the photo as JPEG first (on a Mac: Preview → File → Export) and use that file.";
const HEIC_BRANDS = /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/;
function heicError(err, absInput, head) {
  const message = String(err?.message || err);
  if ((head && HEIC_BRANDS.test(head.toString("latin1", 4, 12))) || /heif|heic|not been built in/i.test(message))
    return unsupportedError("HEIC/HEIF photos cannot be decoded here.", HEIC_HINT, { path: absInput });
  return null;
}

const MODEL_KEY = "ormbg-ONNX";
const MODEL_FILE = "onnx/model_quantized.onnx";
const MODEL_SIZE = 1024;
const PLANE_SIZE = MODEL_SIZE * MODEL_SIZE;
const INV_255 = 1 / 255;
const TRIM_ALPHA_THRESHOLD = 8;
const MAX_SQUARE_SIZE = 4096;
const SQUARE_MARGIN_RATIO = 0.08;

const NAMED_BACKGROUNDS = Object.freeze({
  white: Object.freeze({ r: 255, g: 255, b: 255 }),
  dark: Object.freeze({ r: 17, g: 18, b: 22 }),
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
          ? ({ loaded, total }) => {
              const frac = total > 0 ? Math.min(1, loaded / total) : 0;
              onProgress({
                stage: "model",
                message: "Downloading background removal model",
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
    const session = await stageStep("model_session", () => ort.InferenceSession.create(asset.path, {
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
          ? ({ loaded, total }) =>
              onProgress({
                stage: "second-model",
                message: "Downloading a second model to double-check",
                loaded,
                total,
                progress: 0.6 + (total > 0 ? Math.min(1, loaded / total) : 0) * 0.15,
              })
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

function buildInputTensor(rgb1024) {
  const tensorData = new Float32Array(3 * PLANE_SIZE);
  for (let i = 0, p = 0; i < PLANE_SIZE; i++, p += 3) {
    tensorData[i] = rgb1024[p] * INV_255;
    tensorData[PLANE_SIZE + i] = rgb1024[p + 1] * INV_255;
    tensorData[2 * PLANE_SIZE + i] = rgb1024[p + 2] * INV_255;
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

export async function cutout({
  inputPath,
  outputPath,
  background = "transparent",
  trim = false,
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

  let origRgba;
  let width;
  let height;
  try {
    const decoded = await sharp(absInput, { failOn: "error" })
      .rotate()
      .toColorspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    origRgba = decoded.data;
    width = decoded.info.width;
    height = decoded.info.height;
  } catch (err) {
    if (signal?.aborted) throw err;
    const heic = heicError(err, absInput);
    if (heic) throw heic;
    throw inputError(
      `Could not decode image: ${err?.message || err}`,
      "Provide a valid PNG, JPEG, WebP, AVIF, TIFF, or GIF image.",
      { path: absInput },
    );
  }
  signal?.throwIfAborted();

  if (!(width > 0 && height > 0)) {
    throw inputError("Input image has empty dimensions.", "Provide a non-empty image file.", {
      path: absInput,
    });
  }

  const [{ session, cachedModel }, rgb1024] = await Promise.all([
    getSession({ offline, signal, onProgress }),
    sharp(origRgba, { raw: { width, height, channels: 4 } })
      .removeAlpha()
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
  const inputTensor = buildInputTensor(rgb1024);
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
  signal?.throwIfAborted();

  emitProgress(onProgress, {
    stage: "compose",
    message: "Rendering cutout PNG",
    progress: 0.85,
  });

  const totalPixels = width * height;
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
      const origAlpha = origRgba[p + 3];
      // Match the web app: a faint 1 to 4 becomes clear and 251 to 254 solid.
      const predAlpha = maskFull[i] < 5 ? 0 : maskFull[i] > 250 ? 255 : maskFull[i];
      const combinedAlpha =
        origAlpha === 255 ? predAlpha : Math.round((origAlpha * predAlpha) / 255);
      origRgba[p + 3] = combinedAlpha;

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
    const { data: resizedData, info: resizedInfo } = await subjectPipe
      .resize(innerSize, innerSize, { fit: "inside" })
      .raw()
      .toBuffer({ resolveWithObject: true });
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

  const outPath = await writeOutputFile(targetPath, pngBuf, { overwrite, inputPaths: [absInput] });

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
