// Package the editor with the local command. Only the page entry differs from
// the website. The installed command needs neither this checkout nor a build.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runtimeFiles, bundleWorker, writeRuntime } from "./edit-video-runtime.mjs";

const root = new URL("../", import.meta.url);
const [files, agent] = await Promise.all([
  runtimeFiles(), bundleWorker(fileURLToPath(new URL("src/tools/edit-video/agent.js", root))),
]);
files["agent.js"] = agent;
for (const name of ["edit-video", "clarity", "nvidia-open-model-license", "onnxruntime-web-third-party", "kokoro"]) {
  files[name + ".txt"] = readFileSync(new URL("public/licenses/" + name + ".txt", root));
}
files["mediabunny.txt"] = readFileSync(new URL("node_modules/mediabunny/LICENSE", root));
writeRuntime(files, fileURLToPath(new URL("packages/tooldrawer/src/video-runtime/", root)));
