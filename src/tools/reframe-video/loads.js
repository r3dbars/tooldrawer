// The models of Reframe Video's analysis worker, as load reports name them.
import { modelLabels } from "../../telemetry/vocab.js";
import { watchLoads } from "../edit-video/loads.js";

const ORT = "onnxruntime-web@1.31.1";
// The worker's name for each model, and what reports call it.
export const MODEL_OF = { leanscene: "leanscene", yunet: "yunet", dfine: "dfine", "lr-asd": "lr-asd", silero: "silero_vad" };
export const LABELS_OF = {
  leanscene: modelLabels("lucasjacks0n/LeanScene", "fp32", ORT),
  yunet: modelLabels("pollen-robotics/face_detection_yunet_2026may", "fp32", ORT),
  dfine: modelLabels("onnx-community/dfine-nano-coco-ONNX", "fp32", ORT),
  "lr-asd": modelLabels("saracen9/lr-asd-talkset", "fp32", ORT),
  silero: modelLabels("istupakov/silero-vad-onnx", "fp32", ORT),
};

export const watchReframeLoads = () => watchLoads("reframe-video", { main: "dfine", models: MODEL_OF, labels: LABELS_OF });
