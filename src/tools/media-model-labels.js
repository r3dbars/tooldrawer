// Telemetry labels of the media tools' models, apart from the file lists in
// each tool's assets.js, so reporting a load does not pull in those lists.
import { modelLabels } from "../telemetry/vocab.js";

export const FIND_MOMENTS_MODEL_LABELS = modelLabels("onnx-community/TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX", "q8", "onnxruntime-web@1.31.1");
export const IDENTIFY_SPEAKERS_MODEL_LABELS = modelLabels("onnx-community/Nemotron-3-Diarization-ONNX", "q4", "onnxruntime-web@1.31.1");
export const REMOVE_MUSIC_MODEL_LABELS = modelLabels("rostrumstudios/scnet", "fp32", "onnxruntime-web@1.31.1");
