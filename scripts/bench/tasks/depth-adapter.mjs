import { createDepthWorker, depthInput, normalizeDepth, upsampleDepth } from "/depth-map.js";

export function depthAdapter() {
  const worker = createDepthWorker();
  return async canvas => {
    const input = depthInput(canvas);
    const { width, height, values } = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.load || data.fail) return;
        if (data.error) reject(Error(data.error));
        else resolve(data);
      };
      worker.onerror = worker.onmessageerror = () => reject(Error("Depth worker failed"));
      worker.postMessage(input, [input.pixels.buffer]);
    });
    if (width !== input.width || height !== input.height || values?.length !== width * height ||
        !values.every(Number.isFinite)) throw Error("Invalid depth prediction");
    return upsampleDepth(normalizeDepth(values).bytes, width, height, canvas.width, canvas.height).map;
  };
}
