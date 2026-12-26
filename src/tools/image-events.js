import imageControls from "../telemetry/controls/image.js";
import { control } from "../ui/metrics.js";
import { imageGenerator } from "./image-generator-meta.js";

// No payload, even on failure. Never coerce input or forward worker messages.
export function imageEvent(label) {
  if (typeof label !== "string") return;
  const action = "image." + label;
  if (imageControls.includes(action)) control(action, { tool: imageGenerator.id });
}
