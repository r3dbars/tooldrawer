import { createPreview } from "./preview.mjs";
import { calibrate } from "./calibrate.mjs";

// A dedicated local worker per job, always retain:false. Never modify the served
// engine, warm path, shader arithmetic, RNG, decoder or PNG encoder.
export function instrument(source) {
  function change(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw Error("Unexpected FLUX worker version");
    source = source.replace(anchor, () => replacement);
  }
  const files = source.includes("const compactPin = ") ? "model" : "files";
  change(`await generate(prompt, ${files}, a, grid, limit, picture);`,
    `await generate(prompt, ${files}, a, grid, limit, picture,
      request.delivery === "local" && allowDownload === false && request.retain === false &&
      !reference && !picture ? request.preview : undefined);`);
  change("async function generate(input, files, a, grid, limit, picture) {",
    `async function generate(input, files, a, grid, limit, picture, options) {
      const preview = createPreview({ ...grid, enabled: options?.enabled,
        job: options?.job, projection: options?.projection });
      let calibrationInput;`);
  const check = 'if (!ar.every(Number.isFinite)) throw Error("non-finite");';
  change(check, `${check}
      preview.sample(i + 1, ar, sigmas[i], sigmas[i + 1]);
      if (i === 3 && options?.calibrate === true) calibrationInput = ar;`);
  const rgb = 'if (!x.every(Number.isFinite)) throw Error("non-finite RGB");';
  change(rgb, `${rgb}
    if (calibrationInput) {
      try {
        const projection = calibrate(calibrationInput, x, gridWidth, gridHeight);
        postMessage({ type: "flux-calibration", job: options.job, projection }, [projection.buffer]);
      } catch {}
    }`);
  return source + "\n" + createPreview.toString() + "\n" + calibrate.toString();
}
