// Pinned model assets for Identify Speakers (Nemotron-3-Diarization ONNX Q4).
// Pin files with: npm run add-model -- <repo> ... --manifest src/tools/identify-speakers/origins.json
import { fetchOriginAsset, listOriginAssets } from "../origin-assets.js";
import { modelLabels } from "../../telemetry/vocab.js";
import origins from "./origins.json" with { type: "json" };
// The website repairs saved files from the same pins.
export { origins as speakersOrigins };

export const IDENTIFY_SPEAKERS_MODEL_LABELS = modelLabels("onnx-community/Nemotron-3-Diarization-ONNX", "q4", "onnxruntime-web@1.31.1");

export const IDENTIFY_SPEAKERS_CACHE = "td-identify-speakers-v1";
export const IDENTIFY_SPEAKERS_MODEL_KEY = "Nemotron-3-Diarization-ONNX";
export const IDENTIFY_SPEAKERS_GRAPH_FILE = "onnx/model_q4.onnx";
export const IDENTIFY_SPEAKERS_WEIGHTS_FILE = "onnx/model_q4.onnx_data";

export const IDENTIFY_SPEAKERS_ASSETS = listOriginAssets(origins);
export const IDENTIFY_SPEAKERS_TOTAL_BYTES = IDENTIFY_SPEAKERS_ASSETS.reduce((sum, asset) => sum + asset.bytes, 0);

export function fetchIdentifySpeakersAsset(file, signal, progress, note) {
  return fetchOriginAsset(
    origins,
    IDENTIFY_SPEAKERS_MODEL_KEY,
    file,
    IDENTIFY_SPEAKERS_CACHE,
    { signal, progress, note, allowDownload: true },
  );
}
