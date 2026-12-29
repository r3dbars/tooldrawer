// Package both video tools with the local command. Only the page entries differ
// from the website: runtimeFiles() brings both workers and their libraries. The installed command needs neither this checkout nor a build.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readArgs } from "./args.mjs";
import { runtimeFiles, bundleWorker, writeRuntime } from "./edit-video-runtime.mjs";

readArgs("build:video-cli", `Usage: npm run build:video-cli

Builds what the local command needs to edit video into packages/tooldrawer/src/video-runtime. build:ui runs it too.`);

const root = new URL("../", import.meta.url);
const page = tool => bundleWorker(fileURLToPath(new URL(`src/tools/${tool}/agent.js`, root)));
const [files, agent, reframe] = await Promise.all([runtimeFiles(), page("edit-video"), page("reframe-video")]);
files["agent.js"] = agent;
for (const name of ["inter.woff2", "Inter-OFL.txt"]) files[name] = readFileSync(new URL("public/fonts/" + name, root));
files["reframe-agent.js"] = reframe;
files["reframe-native.js"] = await bundleWorker(fileURLToPath(new URL("scripts/reframe-native-entry.mjs", root)));
for (const name of ["edit-video", "reframe-video", "clarity", "nvidia-open-model-license", "onnxruntime-web-third-party", "kokoro"]) {
  files[name + ".txt"] = readFileSync(new URL("public/licenses/" + name + ".txt", root));
}
files["mediabunny.txt"] = readFileSync(new URL("node_modules/mediabunny/LICENSE", root));
// Find Video Moments reads some pictures from the file. On the website that code comes with the page.
files["moments-pictures.js"] = await bundleWorker(fileURLToPath(new URL("src/tools/find-moments/pictures.js", root)));
writeRuntime(files, fileURLToPath(new URL("packages/tooldrawer/src/video-runtime/", root)));
