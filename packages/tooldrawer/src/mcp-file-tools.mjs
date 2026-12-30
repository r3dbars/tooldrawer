import { z } from "zod";
import { LOCAL_PATH, OUTPUT_FILE } from "./mcp-paths.mjs";
import { compositionFor, formatList, IMAGES, MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./core/composition.mjs";

export function registerFileTools(server, { FULL_RESULT, WRITE_LOCAL_ANNOTATIONS, measured, enqueueInference, toolReply, jobs }) {
  // upscale (Real-ESRGAN general v3)
  server.registerTool(
    "upscale",
    {
      title: "Image Upscaler",
      _meta: { "tooldrawer.app/composition": compositionFor("upscale") },
      description:
        "Enlarge a small local still image to 4x its width and height by default and save a PNG that preserves transparency. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        `Use it to sharpen small logos, icons, product thumbnails or screenshots up to ${MAX_UPSCALE_MB} MB, ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} pixels per side and ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels total. ` +
        "Not for generating images, large photos, format conversion or shrinking images, or removing backgrounds (use cutout). For a smaller result, set width in pixels. Check lettering against the original because estimated detail can change edges. " +
        "Downloads Real-ESRGAN once and runs offline. The image stays on this device. " +
        "Writes <name>-upscaled.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width and height. The PNG can go to cutout next.",
      inputSchema: z.strictObject({
        inputPath: LOCAL_PATH.optional().describe(`Absolute path to a local still image (${formatList(IMAGES)}), up to ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} px per side. HEIC needs ffmpeg.`),
        outputPath: OUTPUT_FILE.optional().describe("Optional absolute destination PNG path. Default: <name>-upscaled.png beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z.boolean().optional().describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        width: z.number().int().min(1).max(4096).optional().describe("Target output width in pixels, up to 4x the original width (default 4x)."),
        detail: z.number().int().min(0).max(100).optional().describe("Strength of added super-resolution detail from 0 to 100 (default 50)."),
        offline: z.boolean().optional().describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("upscale", async ({ full, ...args }, { signal, onProgress }) => {
      return enqueueInference(async () => toolReply("upscale", await jobs.run("upscale", args, { signal, onProgress }), "image/png", { full, signal }), signal);
    }),
  );
}
