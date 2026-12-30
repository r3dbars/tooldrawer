// Builds code a chat panel needs only after a choice as hashed
// /tool-local-<hash>.js files: the unfinished-recording and damaged-photo
// checks, the sound rescue for camera videos, the last steps on a photo, its
// before and after view, the HEIC decoder, the recorded voice examples, help with a script of the person's
// own and the diagnostics log viewer. A panel is one HTML file with a size
// limit, so it fetches each with verifiedImport (pinned SHA-256) when it needs
// it. The website loads the same modules as chunks.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// Module in src, and the modules in src/tools or beside it that load it with import().
const ON_DEMAND = {
  "tools/audio-copy.js": ["wav-input.js", "studio.js"],
  "tools/image-copy.js": ["local-vision.js", "studio.js"],
  "tools/mp4-audio.js": ["wav-input.js"],
  "tools/last-steps.js": ["inference.js"],
  "ui/components/image-compare.js": ["local-vision.js"],
  "tools/heic-decode.js": ["local-vision.js", "heic-lazy.js"],
  "tools/voice-words.js": ["voice.js"],
  "ui/diagnostics-view.js": ["metrics.js"],
};

async function bundle(options, name) {
  const result = await Bun.build({ target: "browser", minify: true, write: false, ...options });
  if (!result.success) throw new AggregateError(result.logs, `Build failed (${name})`);
  const code = await result.outputs[0].text();
  const sha256 = crypto.createHash("sha256").update(code).digest("hex");
  const file = "/tool-local-" + sha256.slice(0, 12) + ".js";
  return { code, file, load: `verifiedImport(${JSON.stringify("https://tooldrawer.app" + file)}, ${JSON.stringify(sha256)})` };
}

// The recordings live on tooldrawer.app, so the code that plays them can too.
// Its error reports go back through the page's own metrics.
function bundleSamples(root) {
  const entry = path.join(root, "voice-samples-local.js");
  return bundle({
    entrypoints: [entry],
    plugins: [{
      name: "voice-samples-asset",
      setup(build) {
        build.onResolve({ filter: /voice-samples-local\.js$/ }, () => ({ path: entry, namespace: "voice-samples" }));
        build.onResolve({ filter: /\/ui\/metrics\.js$/ }, () => ({ path: "metrics", namespace: "voice-samples" }));
        build.onLoad({ filter: /.*/, namespace: "voice-samples" }, ({ path: id }) => ({
          contents: id === "metrics" ? "export let reportError; export const reportTo = report => { reportError = report; };"
            : `import { reportTo } from "x/ui/metrics.js";
import { recordedSpeech as play } from ${JSON.stringify(path.join(root, "src/tools/voice-samples.js"))};
export function recordedSpeech(report, ...args) { reportTo(report); return play(...args); }`,
          loader: "js",
        }));
      },
    }],
  }, "voice-samples.js");
}

export async function buildCopyChecks({ root }) {
  const chunks = {}, edits = new Map();
  for (const [module, importers] of Object.entries(ON_DEMAND)) {
    const { code, file, load: whole } = await bundle({ entrypoints: [path.join(root, "src", module)] }, module);
    // Shorter than the wait in load-check.js, so a stalled check is asked for again.
    // A photo can do without its last steps and its view, so it waits for them less.
    const limit = /-(?:copy|audio)\.js$/.test(module) ? 30000 : /-(?:steps|compare)\.js$/.test(module) ? 10000 : 0;
    const load = limit ? whole.replace(/\)$/, `,${limit})`) : whole;
    chunks[file] = code;
    for (const importer of importers) edits.set(importer, [...(edits.get(importer) ?? []), [`import("${module.includes("components/") ? "../" + module : "./" + path.basename(module)}")`, load]]);
  }
  const verified = path.join(root, "src/tools/verified-import.js");
  const samples = await bundleSamples(root);
  chunks[samples.file] = samples.code;
  const plugin = {
    name: "on-demand-download",
    setup(build) {
      // Swap the import itself, so the wait in load-check.js covers the download.
      build.onLoad({ filter: /\/src\/(?:tools\/(?:wav-input|local-vision|studio|heic-lazy|inference|voice)|ui\/metrics)\.js$/ }, async ({ path: file }) => {
        let source = await fs.promises.readFile(file, "utf8");
        for (const [from, to] of edits.get(path.basename(file))) {
          if (!source.includes(from)) throw Error(`copy-check-asset: ${file} no longer contains ${from}.`);
          source = source.replace(from, () => to);
        }
        return { contents: `import { verifiedImport } from ${JSON.stringify(verified)};\n` + source, loader: "js" };
      });
      // A recording that cannot load in time leaves the script to the voice model.
      build.onLoad({ filter: /\/src\/tools\/voice-samples\.js$/ }, () => ({
        contents: `import { verifiedImport } from "./verified-import.js";
import { reportError } from "../ui/metrics.js";
export async function recordedSpeech(...args) {
  let timer;
  try {
    const { recordedSpeech } = await Promise.race([${samples.load}, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(Error("Recorded sample timed out"), { name: "TimeoutError", code: "timeout" })), 1800);
    })]);
    return recordedSpeech(reportError, ...args);
  } catch (error) {
    if (!args[3].signal.aborted) reportError("network", error, { tool: "voice" });
  } finally {
    clearTimeout(timer);
  }
}`,
        loader: "js",
      }));
    },
  };
  return { chunks, plugin };
}
