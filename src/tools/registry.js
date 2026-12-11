import { createVoiceTool } from "./voice.js";
import { createTranscribeTool } from "./transcribe.js";

/**
 * Pluggable tool registry.
 * Adding a new local-GPU superpower (e.g., Background Remover, Privacy Blur, Upscaler)
 * is one file in src/tools/ plus one entry here.
 */
export const TOOL_REGISTRY = [
  {
    id: "voice",
    mcpToolName: "read_aloud",
    label: "Kokoro Voice",
    shortDesc: "Read any text aloud in a natural voice (~92 MB)",
    mount: createVoiceTool,
  },
  {
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    label: "Transcribe Audio",
    shortDesc: "Transcribe audio files privately on your device (~50 MB)",
    mount: createTranscribeTool,
  },
];
