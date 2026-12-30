// Builds the chat panels, the website's tool pages and their hashed code into public/ and
// src/worker/html.generated.js. Pass --force directly (or TOOLDRAWER_FORCE_BUILD=1 with
// `npm run build:ui`) to bypass the verified content-hash skip. Run it with `npm run build:ui`: it needs Bun.
import {
  atomicWriteFile, canSkipBuild, cleanStaleTempFiles, computeBuildState, fluxBetaAssets, fluxBetaEnabled, fluxCompactEnabled,
  isCacheDisabled, isForceBuild, readBuildManifest, removeBuildManifest,
  retryFreshBuild, syncOutputMtimeOnSkip, trustedBrotliMap, withBuildLock, writeBuildManifest, writeStaticOutput,
} from "./build-cache.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { deepStrictEqual } from "node:assert";
import { Worker } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, readArgs } from "./args.mjs";
import { libraryVersion } from "./edit-video-runtime.mjs";
import { buildOfflineWorker } from "./build-offline-worker.mjs";
import { siteOutcomes } from "./site-outcomes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// Lossless tokenizer-based CSS minifier. Preserves quoted strings, data URIs,
// calc()/min()/max()/clamp() spacing, custom properties, selector descendant
// spaces before pseudo-classes/elements, and @media/@container/@supports syntax.
export function minifyCss(css) {
  const out = [];
  const stack = [];
  const parenFns = [];
  let i = 0;
  const n = css.length;
  let pendingSpace = false;
  let lastCh = "";
  let prelude = "";
  let lastWord = "";
  let inCustomProp = false;

  const isWord = c => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "-";
  const isSpace = c => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
  const emit = s => {
    if (!s) return;
    out.push(s);
    lastCh = s[s.length - 1];
  };
  const inDecl = () => stack.length > 0 && stack[stack.length - 1] === "decl";
  const inAtGroupPrelude = () => !inDecl() && /^@(?:media|supports|container|keyframes|-[a-z]+-keyframes|layer|scope|document|starting-style)\b/i.test(prelude.trimStart());
  const inAtParenPrelude = () => !inDecl() && /^@(?:media|supports|container)\b/i.test(prelude.trimStart());
  const flushSpace = () => {
    if (pendingSpace && out.length > 0 &&
        lastCh !== "{" && lastCh !== "}" && lastCh !== ";" && lastCh !== "," && lastCh !== "(" &&
        !(lastCh === ":" && (inDecl() || (parenFns.length > 0 && inAtParenPrelude()))) &&
        !(lastCh === "/" && inDecl() && !inCustomProp)) {
      emit(" ");
    }
    pendingSpace = false;
  };

  while (i < n) {
    const c = css[i];

    if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      pendingSpace = true;
      continue;
    }

    if (c === "\"" || c === "'") {
      flushSpace();
      let j = i + 1;
      while (j < n && css[j] !== c) {
        if (css[j] === "\\") j++;
        j++;
      }
      const str = css.slice(i, j < n ? j + 1 : n);
      emit(str);
      if (!inDecl()) prelude += str;
      lastWord = "";
      i = j < n ? j + 1 : n;
      continue;
    }

    if (isSpace(c)) {
      pendingSpace = true;
      i++;
      while (i < n && isSpace(css[i])) i++;
      continue;
    }

    if ((c === "u" || c === "U") && !isWord(lastCh) && /^url\(/i.test(css.slice(i, i + 4))) {
      flushSpace();
      let j = i + 4;
      while (j < n && isSpace(css[j])) j++;
      if (css[j] === "\"" || css[j] === "'") {
        const q = css[j++];
        const sStart = j - 1;
        while (j < n && css[j] !== q) {
          if (css[j] === "\\") j++;
          j++;
        }
        const str = css.slice(sStart, j < n ? j + 1 : n);
        if (j < n) j++;
        while (j < n && isSpace(css[j])) j++;
        if (css[j] === ")") j++;
        emit("url(" + str + ")");
      } else {
        const uStart = j;
        while (j < n && css[j] !== ")") {
          if (css[j] === "\\") j++;
          j++;
        }
        const u = css.slice(uStart, j).trim();
        if (j < n) j++;
        emit("url(" + u + ")");
      }
      lastWord = "";
      i = j;
      continue;
    }

    if (c === "{") {
      pendingSpace = false;
      const isGroup = inAtGroupPrelude();
      emit("{");
      stack.push(isGroup ? "group" : "decl");
      prelude = "";
      inCustomProp = false;
      lastWord = "";
      i++;
      continue;
    }
    if (c === "}") {
      pendingSpace = false;
      if (out.length > 0 && out[out.length - 1] === ";") out.pop();
      emit("}");
      stack.pop();
      prelude = "";
      inCustomProp = false;
      lastWord = "";
      i++;
      continue;
    }
    if (c === ";") {
      pendingSpace = false;
      emit(";");
      prelude = "";
      inCustomProp = false;
      lastWord = "";
      i++;
      continue;
    }
    if (c === ",") {
      pendingSpace = false;
      emit(",");
      if (!inDecl()) prelude += ",";
      lastWord = "";
      i++;
      continue;
    }

    if (c === ":") {
      if (inDecl() || (parenFns.length > 0 && inAtParenPrelude())) {
        pendingSpace = false;
        emit(":");
        if (inDecl() && lastWord.startsWith("--")) inCustomProp = true;
        lastWord = "";
        i++;
        continue;
      }
      flushSpace();
      emit(":");
      prelude += ":";
      lastWord = "";
      i++;
      continue;
    }

    if (c === "(") {
      const dropBefore = !pendingSpace || lastCh === "{" || lastCh === "}" || lastCh === ";" ||
        lastCh === "," || lastCh === ":" || lastCh === "(" || lastCh === ">" || lastCh === "+" || lastCh === "~" ||
        /^(?:@media|@supports)$/i.test(lastWord);
      if (!dropBefore) flushSpace();
      else pendingSpace = false;
      emit("(");
      parenFns.push(lastWord.toLowerCase());
      if (!inDecl()) prelude += "(";
      lastWord = "";
      i++;
      continue;
    }
    if (c === ")") {
      pendingSpace = false;
      emit(")");
      parenFns.pop();
      if (!inDecl()) prelude += ")";
      lastWord = "";
      i++;
      continue;
    }

    if (!inDecl() && !inAtGroupPrelude() && (c === ">" || c === "+" || (c === "~" && css[i + 1] !== "="))) {
      const topFn = parenFns.length ? parenFns[parenFns.length - 1] : "";
      if (!topFn.startsWith("nth-")) {
        pendingSpace = false;
        emit(c);
        prelude += c;
        lastWord = "";
        i++;
        while (i < n && isSpace(css[i])) i++;
        continue;
      }
    }

    if (c === "/" && inDecl() && !inCustomProp) {
      pendingSpace = false;
      emit("/");
      lastWord = "";
      i++;
      continue;
    }

    if (c === "!" && inDecl() && /^!important\b/i.test(css.slice(i, i + 10))) {
      pendingSpace = false;
      emit("!important");
      lastWord = "";
      i += 10;
      continue;
    }

    if (c === "0" && css[i + 1] === "." && css[i + 2] >= "0" && css[i + 2] <= "9" &&
        (inDecl() || parenFns.length > 0) &&
        (pendingSpace || (!isWord(lastCh) && lastCh !== "."))) {
      flushSpace();
      emit(".");
      lastWord = "";
      i += 2;
      continue;
    }

    const hadSpace = pendingSpace;
    flushSpace();
    if (c === "@" || isWord(c)) {
      let j = i + 1;
      while (j < n && isWord(css[j])) j++;
      const word = css.slice(i, j);
      if (word === "-0" && css[j] === "." && css[j + 1] >= "0" && css[j + 1] <= "9" &&
          (inDecl() || parenFns.length > 0)) {
        emit("-.");
        lastWord = "";
        i = j + 1;
        continue;
      }
      emit(word);
      if (!inDecl()) prelude += (hadSpace && prelude ? " " : "") + word;
      lastWord = word;
      i = j;
      continue;
    }

    if (c === "#" && inDecl() && !inCustomProp) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-F]/.test(css[j])) j++;
      let hex = css.slice(i, j);
      if (hex.length === 7 && hex[1].toLowerCase() === hex[2].toLowerCase() &&
          hex[3].toLowerCase() === hex[4].toLowerCase() && hex[5].toLowerCase() === hex[6].toLowerCase()) {
        hex = "#" + hex[1] + hex[3] + hex[5];
      } else if (hex.length === 9 && hex[1].toLowerCase() === hex[2].toLowerCase() &&
          hex[3].toLowerCase() === hex[4].toLowerCase() && hex[5].toLowerCase() === hex[6].toLowerCase() &&
          hex[7].toLowerCase() === hex[8].toLowerCase()) {
        hex = "#" + hex[1] + hex[3] + hex[5] + hex[7];
      }
      emit(hex);
      lastWord = "";
      i = j;
      continue;
    }

    emit(c);
    if (!inDecl()) prelude += c;
    lastWord = "";
    i++;
  }

  return out.join("");
}

// Strip indentation and newlines between structural/SVG elements without
// altering horizontal inline whitespace or template placeholders.
export const compactHtml = html => html
  .replace(/\n[ \t]+(?=<)/g, "\n")
  .replace(/>[ \t]*\n[ \t]*(?=<\/?(?:!doctype|html|head|meta|link|title|style|script|body|nav|header|footer|main|section|article|aside|div|h[1-6]|p|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|th|td|form|dialog|details|summary|defs|symbol|g|path|rect|circle|line|polygon|polyline|text|use|audio|video|noscript)\b)/gi, ">")
  .replace(/(<\/?(?:!doctype|html|head|meta|link|title|style|script|body|nav|header|footer|main|section|article|aside|div|ul|ol|li|dl|table|thead|tbody|tfoot|tr|form|dialog|details|defs|symbol|g)\b[^>]*>)[ \t]*\n[ \t]*(?=<)/gi, "$1")
  .replace(/[ \t]*\n[ \t]*(?=<\/(?:button|a|h[1-6]|p|li|td|th|dt|dd|summary|div|section|header|footer|nav|dialog|form|svg|g|defs|symbol)\b)/gi, "")
  .trim();

// Remove indentation before markup in multiline UI templates. Keep the
// whitespace separating inline elements and hash exactly what we serve.
export const compactMarkup = text => text.replace(/\n[ \t]+(?=<)/g, "\n");

// The worker thread runs Terser + compactChat on secondary bundles.
const compactChatUrl = pathToFileURL(path.join(__dirname, "compact-chat.mjs")).href;
const workerScript = `
import { parentPort } from "node:worker_threads";
import { minify } from "terser";
import { compactChat, chatIdentifiers } from ${JSON.stringify(compactChatUrl)};
parentPort.on("message", async (jobs) => {
  try {
    const results = [];
    for (const job of jobs) {
      const opts = job.sdkRegex
        ? {
            ...job.options,
            mangle: job.chatIds
              ? { nth_identifier: chatIdentifiers, properties: { regex: new RegExp(job.sdkRegex), nth_identifier: chatIdentifiers } }
              : { properties: { regex: new RegExp(job.sdkRegex) } },
          }
        : job.options;
      let code = (await minify(job.code, opts)).code;
      if (job.keepSmaller && code.length >= job.code.length) code = job.code;
      if (job.compact) code = compactChat(code, job.compact);
      results.push({ id: job.id, code });
    }
    parentPort.postMessage({ ok: true, results });
  } catch (err) {
    parentPort.postMessage({ ok: false, message: err?.stack || String(err) });
  }
});
`;

// Static files the build writes into public/. Bun names chunks by content hash,
// so public/_headers can mark them immutable. Versioned scripts and styles go
// under public/static/<version>/, where the Worker reads them through ASSETS to
// answer /tools.js?v=… and friends. Both are git-ignored and rewritten each build.
// No build writes panel-*.js any more. The name stays so old copies get deleted, not deployed.
export const GENERATED_CHUNK = /^(?:chunk|panel|voice-engine|kokoro-local|moonshine-local|clean-local|edit-video-local|media-tools-local|tool-local)-[\w-]+\.js$/;
export const STATIC_DIR = "static";

export function writeStaticFiles({ chunks, design, versioned, extraStatic = {} }, publicDir = path.join(root, "public"), options = {}) {
  return writeStaticOutput({
    chunks, design, versioned, extraStatic, publicDir,
    generatedChunkRe: GENERATED_CHUNK, staticDir: STATIC_DIR, ...options,
  });
}

async function runBuild({ force = false } = {}) {
  const bypass = isForceBuild({ force });
  const cacheDisabled = isCacheDisabled();
  // The entry point and its static imports are already loaded when a waiter starts.
  const bootstrap = () => ["build-html", "build-cache", "ui-sources", "args"].map(name =>
    crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, name + ".mjs"))).digest("hex")
  ).join("");
  const loaded = bootstrap();
  const outcome = await withBuildLock(root, async () => {
    cleanStaleTempFiles(root);
    const state = computeBuildState(root);
    if (loaded !== bootstrap()) return { changedDuringBuild: true };
    const { appBuild, key, statKey, runtime, platform } = state;
    if (!bypass) {
      const cached = canSkipBuild({ root, appBuild, key, runtime, platform, generatedChunkRe: GENERATED_CHUNK, staticDir: STATIC_DIR });
      if (cached) {
        syncOutputMtimeOnSkip(root);
        // An editor can save while the output hashes are being checked.
        if (computeBuildState(root).key !== key) return { changedDuringBuild: true };
        console.log(`ToolDrawer UI bundle up to date: ${cached.htmlKb} KB (hash: ${cached.hash})`);
        return { skipped: true };
      }
    }
    const fluxAssets = fluxBetaAssets(root, process.env);
    const trustedBrotli = bypass ? null : trustedBrotliMap(readBuildManifest(root), { runtime, platform });

    // Defer app/build ESM imports until after acquiring the lock and hashing inputs so a
    // fast cache hit skips loading terser/esbuild/acorn and startup ESM imports can never
    // be older than the input fingerprint (closes H06r).
    const [
      { toolSwitch, soundSwitch },
      { compactChat, chatIdentifiers, CHAT_COMPACT_OPTIONS, packManifestModule, packSearchPathsModule, createChatPrunePlugin },
      { siteAssets, inter, interDisplay },
      { buildEditVideo }, { buildMediaTools }, { buildCopyChecks },
      { extractStudioNeeds, buildDrawerToolAssets, buildGuidePayloads, buildPackedChatDrawers, createWebsiteSplitPlugin },
      { projectLinks }, { wordmarkSvg, iconSvg }, { directoryIds },
      { websiteApps }, { DRAWERS }, { SEARCH_PATHS, exampleLanding }, { minify },
    ] = await Promise.all([
      import("../src/ui/components/header.js"), import("./compact-chat.mjs"), import("./site-assets.mjs"),
      import("./edit-video-asset.mjs"), import("./media-tools-asset.mjs"), import("./copy-check-asset.mjs"), import("./drawer-tools-asset.mjs"),
      import("../src/project-links.js"), import("../src/brand.js"), import("../src/edition.js"),
      import("../src/website.js"), import("../src/tools/drawers.js"), import("../src/search-paths.js"), import("terser"),
    ]);

  // Spawn worker threads immediately so terser/acorn imports overlap with Bun.build and CSS/HTML prep.
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  const workerCount = Math.min(4, Math.max(0, cpus - 1));
  const workers = Array.from({ length: workerCount }, () => new Worker(workerScript, { eval: true }));

  try {
    const modelFilesRaw = JSON.parse(fs.readFileSync(path.join(root, "src/tools/model-files.json"), "utf8"));
    // Source patches and import swaps fail the build when their target is gone,
    // so a reformat or rename can't silently ship unpruned code. patch checks
    // its text even when apply is false.
    function patch(src, file, from, to, apply = true) {
      if (!(typeof from === "string" ? src.includes(from) : from.test(src)))
        throw Error(`build-html: ${file} no longer contains ${from}. Update scripts/build-html.mjs.`);
      return apply ? src.replace(from, to) : src;
    }
    // Swap an import for a module that re-exports `keep` from the real file and
    // leaves `drop` undefined, so the bundler can tree-shake the dropped code.
    // Every swap registered must fire in some build (checked after the builds).
    const swaps = new Map(), swapped = new Set();
    function swapImport(build, importer, spec, keep, drop) {
      const key = importer + " -> " + spec;
      swaps.set(key, { real: path.join(root, path.dirname(importer), spec), keep, drop });
      const filter = new RegExp("^" + spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
      build.onResolve({ filter }, args => {
        if (!args.importer.replaceAll("\\", "/").endsWith("/" + importer)) return;
        swapped.add(key);
        return { path: key, namespace: "swapped-import" };
      });
      build.onLoad({ filter: /.*/, namespace: "swapped-import" }, ({ path: k }) => {
        const { real, keep, drop } = swaps.get(k);
        return {
          contents: (keep.length ? `export { ${keep.join(", ")} } from ${JSON.stringify(real)};\n` : "") +
            (drop.length ? `export const ${drop.map(name => name + " = undefined").join(", ")};\n` : ""),
          loader: "js",
        };
      });
    }
    const packedManifestCache = new Map();
    function buildPackedManifest(subset, key) {
      if (packedManifestCache.has(key)) return packedManifestCache.get(key);
      const code = packManifestModule(subset);
      packedManifestCache.set(key, code);
      return code;
    }
    function manifestPlugin(subset, cacheKey, { stripExamplePrompt = true, packDrawers = false, customContents } = {}) {
      const contents = customContents ?? buildPackedManifest(subset, cacheKey);
      const packedDrawers = packDrawers ? buildPackedChatDrawers() : null;
      return {
        name: "compact-model-manifest",
        setup(build) {
          if (packedDrawers) {
            build.onLoad({ filter: /\/src\/tools\/drawers\.js$/ }, () => ({ contents: packedDrawers, loader: "js" }));
          } else if (stripExamplePrompt) {
            // The app picker never displays the server's sample prompts.
            // Drop the field and every entry's prompt text, which the minifier
            // keeps because it sits in an options object.
            build.onLoad({ filter: /\/src\/tools\/drawers\.js$/ }, async ({ path: p }) => {
              let src = patch(await fs.promises.readFile(p, "utf8"), p, "    examplePrompt,\n", "");
              src = patch(src, p, /^[ \t]*examplePrompt: "(?:[^"\\\n]|\\.)*",\n/gm, "");
              if (/examplePrompt:/.test(src)) throw Error(`build-html: ${p} has an examplePrompt the app build could not strip.`);
              return { contents: src, loader: "js" };
            });
          }
          build.onLoad({ filter: /\/model-files\.json$/ }, () => ({ contents, loader: "js" }));
          // The pin every page carries leaves out the block hashes. The code that
          // repairs a saved model imports the same JSON and keeps them.
          build.onLoad({ filter: /\/src\/tools\/upscale-pin\.js$/ }, async ({ path: file }) => {
            const pins = JSON.parse(await fs.promises.readFile(path.join(path.dirname(file), "upscale-model.json"), "utf8"),
              (key, value) => key === "parts" || key === "gzip" ? undefined : value);
            return {
              contents: patch(await fs.promises.readFile(file, "utf8"), file,
                'import models from "./upscale-model.json" with { type: "json" };', () => `const models = ${JSON.stringify(pins)};`),
              loader: "js",
            };
          });
        },
      };
    }

    const compactManifest = manifestPlugin(modelFilesRaw, "all");
    const compactChatManifest = manifestPlugin(modelFilesRaw, "all", { packDrawers: true });
    const kokoroOnlyModels = { "Kokoro-82M-v1.0-ONNX": modelFilesRaw["Kokoro-82M-v1.0-ONNX"] };
    const kokoroManifest = manifestPlugin(kokoroOnlyModels, "kokoro", { stripExamplePrompt: false });
    // The standalone JS runtime needs whole-file hashes and the available encodings.
    const kokoroLocalFiles = Object.fromEntries(
      Object.entries(modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files)
        .map(([name, { bytes, sha256 }]) => [name, { bytes, sha256 }])
    );
    for (const [name, entry] of Object.entries(kokoroLocalFiles)) {
      deepStrictEqual(entry, {
        bytes: modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[name].bytes,
        sha256: modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[name].sha256,
      });
      if (modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[name].gzip) entry.gzip = true;
    }
    const q8Name = "onnx/model_quantized.onnx";
    kokoroLocalFiles[q8Name].parts = modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[q8Name].parts;
    kokoroLocalFiles[q8Name].compact = modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[q8Name].compact;
    const kokoroLocalManifest = manifestPlugin(null, "kokoro-local", {
      stripExamplePrompt: false,
      customContents: `export default ${JSON.stringify({ "Kokoro-82M-v1.0-ONNX": { files: kokoroLocalFiles } })}`,
    });
    // Grok Bot's Transcribe engine reads only the encoder, merged decoder and tokenizer.
    const moonshineFiles = modelFilesRaw["moonshine-tiny-ONNX"].files;
    const moonshineLocalFiles = Object.fromEntries(
      ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx", "tokenizer.json"]
        .map(name => [name, { bytes: moonshineFiles[name].bytes, sha256: moonshineFiles[name].sha256,
          ...(moonshineFiles[name].gzip && { gzip: true }) }])
    );
    const moonshineLocalManifest = manifestPlugin(null, "moonshine-local", {
      stripExamplePrompt: false,
      customContents: `export default ${JSON.stringify({ "moonshine-tiny-ONNX": { files: moonshineLocalFiles } })}`,
    });

    const dirSet = new Set(directoryIds);
    const allLiveIds = ["voice", "transcribe", ...DRAWERS.map(d => d.id)];
    const sameEdition = allLiveIds.every(id => dirSet.has(id));
    const dirModels = {};
    if (dirSet.has("voice")) dirModels["Kokoro-82M-v1.0-ONNX"] = modelFilesRaw["Kokoro-82M-v1.0-ONNX"];
    if (dirSet.has("transcribe") || dirSet.has("identify-speakers")) dirModels["moonshine-tiny-ONNX"] = modelFilesRaw["moonshine-tiny-ONNX"];
    if (dirSet.has("cutout")) Object.assign(dirModels, { "ormbg-ONNX": modelFilesRaw["ormbg-ONNX"], "IS-Net": modelFilesRaw["IS-Net"] });
    if (dirSet.has("clean-audio")) dirModels.rnnoise = modelFilesRaw.rnnoise;
    const dirManifest = manifestPlugin(dirModels, "directory", { packDrawers: true });

    const chatAppOrder = Object.keys(websiteApps);
    const drawerIds = DRAWERS.map(d => d.id);
    const makeChatPrune = (focused) => createChatPrunePlugin({
      root, chatAppOrder, drawerIds, searchPaths: SEARCH_PATHS, sameEdition, focused, swapImport, swapped,
    });

    // Prune unreachable modules from the focused directory build using directoryIds.
    const directoryPrune = {
      name: "directory-edition-prune",
      setup(build) {
        if (!dirSet.has("voice")) swapImport(build, "src/tools/registry-mounts.js", "./voice.js", [], ["createVoiceTool"]);
        // A speech-only directory never mounts a studio or starts its photo workers.
        if (!drawerIds.some(id => dirSet.has(id))) swapImport(build, "src/tools/registry-mounts.js", "./studio.js", [], ["mountDrawer"]);
        build.onLoad({ filter: /\/src\/tools\/engine\.js$/ }, async ({ path: p }) => ({ contents: patch(await fs.promises.readFile(p, "utf8"), p, 'input?.phonon ? import("./phonon.js") : input?.quick ? import("./kitten.js") : null', "null", !dirSet.has("voice")), loader: "js" }));
        build.onLoad({ filter: /\/src\/tools\/studio\.js$/ }, async ({ path: p }) => {
          let src = await fs.promises.readFile(p, "utf8");
          src = patch(src, p, 'return (await import("./photos.js")).upscale(ctx, file);', "", !dirSet.has("upscale"));
          src = patch(src, p, 'return (await import("./sound.js")).soundTool(ctx, file);', "", !dirSet.has("clean-audio"));
          src = patch(src, p, 'return (await import("./local-vision.js")).cutout(ctx, file);', "", !dirSet.has("cutout"));
          return { contents: src, loader: "js" };
        });
      },
    };

    // The Edit Video editor, media tools and any added drawer tools are built
    // as separate hashed files that both surfaces fetch on first use.
    const [editVideo, mediaTools, drawerTools, copyChecks] = await Promise.all([
      buildEditVideo({ root, minifyCss }),
      buildMediaTools({ root, minifyCss }),
      buildDrawerToolAssets({ root }),
      buildCopyChecks({ root }),
    ]);

    const buildChat = (define) => {
      const focused = define.__DIRECTORY_BUILD__ === "true";
      return Bun.build({
        entrypoints: [path.join(root, "src/ui/embedded.js")],
        target: "browser", minify: true, write: false,
        define: { ...define, __SITE_BUILD__: "undefined", __CARD_BUILD__: "true", __FLUX_DEV__: "false", __FLUX_BETA__: "false", __APP_BUILD__: JSON.stringify(appBuild) },
        plugins: [
          inlineVersion,
          focused ? dirManifest : compactChatManifest,
          makeChatPrune(focused),
          ...(focused ? [directoryPrune] : []),
          editVideo.plugin,
          mediaTools.plugin,
          drawerTools.plugin,
          copyChecks.plugin,
        ],
      });
    };

    const studioNeeds = extractStudioNeeds(root);
    const lazyAppExtras = {
      name: "lazy-app-extras",
      setup(build) {
        build.onResolve({ filter: /^\.\/app-extras\.js$/ }, ({ importer }) => {
          if (/\/src\/ui\/(app|drawer)\.js$/.test(importer.replaceAll("\\", "/"))) {
            return { path: path.join(root, "src/ui/app-extras-lazy.js") };
          }
        });
      },
    };
    const splitWebsiteTools = createWebsiteSplitPlugin({
      root, studioNeeds, swapped, siteRoutes: packSearchPathsModule(SEARCH_PATHS, exampleLanding),
    });

    // src/version.js reads the root package.json. Swap it for a constant so the
    // rest of package.json never ships to the page.
    const appVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const inlineVersion = {
      name: "inline-version",
      setup(build) {
        build.onResolve({ filter: /\/version\.js$/ }, args =>
          path.resolve(path.dirname(args.importer), args.path) === path.join(root, "src/version.js") ? { path: "version", namespace: "inline-version" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "inline-version" }, () => ({ contents: `export const VERSION=${JSON.stringify(appVersion)};`, loader: "js" }));
      },
    };

    // The voice-engine frame never starts metrics. Its engine runs in relay
    // mode (src/ui/voice-engine.js): model loading and error notes travel over
    // the frame's port to the outer page, which reports them. A failed WebAssembly
    // check is answered with CompileError, which the outer page reports. So the
    // metrics functions the engine modules import can be no-op stand-ins
    // instead of the reporting client, its vocabularies and the control registry.
    const frameMetrics = {
      name: "frame-metrics",
      setup(build) {
        build.onResolve({ filter: /\/ui\/metrics\.js$/ }, () => ({ path: "frame-metrics", namespace: "frame-metrics" }));
        build.onLoad({ filter: /.*/, namespace: "frame-metrics" }, () => ({
          contents: "const n=()=>{};export const metric=n,reportError=n,setBackend=n,beforeFirstRun=n,onDiagnostic=()=>n,modelTimer=()=>({mark:n,fail:n,done:n});",
          loader: "js",
        }));
      },
    };

    // Launch every Bun build concurrently while preparing CSS/HTML assets on the main thread.
    const buildsPromise = Promise.all([
      Bun.build({
        entrypoints: [path.join(root, "src/ui/standalone.js")],
        plugins: [inlineVersion, compactManifest, siteOutcomes, lazyAppExtras, splitWebsiteTools, editVideo.plugin, mediaTools.plugin],
        target: "browser", minify: true, splitting: true, write: false, metafile: true, modulePreload: false, // Worker preloads only the active tool's graph.
        define: {
          __SITE_BUILD__: "true", __DIRECTORY_BUILD__: "false", __APP_BUILD__: JSON.stringify(appBuild),
          __FLUX_DEV__: JSON.stringify(process.env.TOOLDRAWER_FLUX_DEV === "1"),
          __FLUX_BETA__: JSON.stringify(fluxBetaEnabled(process.env)),
          __FLUX_COMPACT__: JSON.stringify(fluxCompactEnabled(process.env)),
        },
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/guides-client.js")],
        target: "browser", minify: true, write: false,
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/ui/voice-engine.js")],
        plugins: [inlineVersion, kokoroManifest, frameMetrics],
        target: "browser", minify: true, write: false,
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/tools/kokoro-js/worker.js")],
        plugins: [inlineVersion, kokoroLocalManifest],
        target: "browser", minify: true, write: false,
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/tools/moonshine-js/worker.js")],
        plugins: [inlineVersion, moonshineLocalManifest],
        target: "browser", minify: true, write: false,
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/tools/long-clean.js")],
        target: "browser", minify: true, write: false,
      }),
      buildChat({}),
      sameEdition ? Promise.resolve(null) : buildChat({ __DIRECTORY_BUILD__: "true" }),
    ]);

    const ui = file => fs.readFileSync(path.join(root, "src/ui", file), "utf8");
    // Every replacement must find its text. One that finds nothing would ship an unfinished page.
    const fill = (html, ...pairs) => pairs.reduce((out, [from, to]) => patch(out, "src/ui/template.html", from, to), html);
    const tpl = fill(ui("template.html"), ["{{drawer}}", ui("drawer.html")], ["{{drawer-css}}", ui("drawer.css")],
      ["{{tool-switch}}", toolSwitch], ["{{sound-switch}}", soundSwitch], ["/fonts/inter.woff2", inter.url]);
    const styles = ["studio.css", "tape-keys.css"].map(ui).join("\n");
    // Chat resources must be self-contained. Website routes share cached CSS and JavaScript.
    const css = minifyCss(tpl.match(/<style>([\s\S]*?)<\/style>/)[1] + "\n" + styles);
    // Every page with this theme has its class on the body, so as an ancestor `:root` matches the same elements at the same strength.
    const theme = minifyCss(["apps", "picker", "transport", "library"].map(n => ui("atelier/" + n + ".css")).join("\n"))
      .replace(/(^|[{},])\.standalone(?= )/g, "$1:root").replace(/\.standalone(?![\w-])/g, ".td-theme");
    // A chat app shows the panel at its own address, which has no /fonts folder.
    const panelCss = patch(css, "src/ui/template.html", "url(" + inter.url, "url(https://tooldrawer.app" + inter.url) + theme;
    const panelCssVersion = crypto.createHash("sha256").update(panelCss).digest("hex").slice(0, 12);
    const styleTag = /<style>[\s\S]*?<\/style>/;
    const shell = compactHtml(tpl.replace(styleTag, "<style></style>"))
      .replaceAll("<!--BRAND_MARK-->", () => iconSvg);
    // Keep chat resources self-contained without making the host transfer the
    // full stylesheet as JSON. Older webviews can request the same versioned CSS.
    const packed = gzipSync(panelCss, { level: 9 }).toString("base64");
    // Let the inline stylesheet finish before starting the host's size observer.
    // Otherwise it publishes the height of the unstyled page to the chat first.
    // Publish the promise on globalThis: a top-level const is not a window
    // property, so src/ui/embedded.js would boot without waiting for it.
    // Keep the unstyled page out of layout entirely, and decode the payload
    // with a plain loop instead of a per-byte callback.
    const embeddedShell = fill(shell,
      ["<body>", '<body class="td-theme">'],
      ["<!--TOOL_GUIDE-->", ""],
      // Keep chat controls styled even when an older webview falls back to the site CSS.
      [styleTag, () => `<style>${minifyCss(ui("panel-diagnostics.css"))}</style><style id="app-style">body{display:none}</style><script>globalThis.toolDrawerStyles=(async()=>{const s=document.getElementById("app-style");try{const b=atob("${packed}"),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);s.textContent=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text()}catch{const l=document.createElement("link");l.rel="stylesheet";l.href="https://tooldrawer.app/tools.css?v=${panelCssVersion}";await new Promise(r=>{l.onload=l.onerror=r;document.head.append(l)});s.remove()}})();</script>`]);

    const { payloads: guidePayloads, version: guideDataVersion } = buildGuidePayloads();

    const [site, guideClientBundle, voiceEngine, localVoice, localSpeech, localClean, uiChatBundle, dirChatBundle] = await buildsPromise;
    if (!site.success) throw new AggregateError(site.logs, "Site bundle failed");
    if (!guideClientBundle.success) throw new AggregateError(guideClientBundle.logs, "Guide client build failed");
    if (!voiceEngine.success) throw new AggregateError(voiceEngine.logs, "Voice engine build failed");
    if (!localVoice.success) throw new AggregateError(localVoice.logs, "Local voice worker build failed");
    if (!localSpeech.success) throw new AggregateError(localSpeech.logs, "Local speech worker build failed");
    if (!uiChatBundle.success) throw new AggregateError(uiChatBundle.logs, "Chat bundle failed");
    if (dirChatBundle && !dirChatBundle.success) throw new AggregateError(dirChatBundle.logs, "Directory chat bundle failed");
    for (const key of [
      ...swaps.keys(), "chat website order", "chat search paths", "chat edition",
      "lazy registry mounts", "lazy site registry", "site routes", "site edition", "transcribe download size", "lazy site need loaders", "split studio needs",
    ])
      if (!swapped.has(key)) throw Error(`build-html: import swap ${key} never matched. Update scripts/build-html.mjs.`);

    const entry = site.outputs.find(o => o.kind === "entry-point");
    const siteChunks = site.outputs.filter(o => o.kind === "chunk");
    const siteNeedChunks = {};
    for (const [outKey, info] of Object.entries(site.metafile.outputs)) {
      const m = info.entryPoint?.replaceAll("\\", "/").match(/\/__need_([^/]+)\.js$/);
      if (m) siteNeedChunks[m[1]] = "/" + path.basename(outKey);
    }
    if (Object.keys(siteNeedChunks).length !== studioNeeds.entries.length) {
      throw Error("build-html: per-tool studio need chunks do not match studio.js needs");
    }

    const [guideClientRaw, engineRaw, localRaw, speechRaw, entryRaw, uiChatRaw, dirChatRaw, ...chunkRaws] = await Promise.all([
      guideClientBundle.outputs[0].text(),
      voiceEngine.outputs[0].text(),
      localVoice.outputs[0].text(),
      localSpeech.outputs[0].text(),
      entry.text(),
      uiChatBundle.outputs[0].text(),
      dirChatBundle ? dirChatBundle.outputs[0].text() : Promise.resolve(null),
      ...siteChunks.map(c => c.text()),
    ]);
    const guideRaw = patch(compactMarkup(guideClientRaw), "src/guides-client.js", "__GUIDE_DATA_BASE__", `/static/${guideDataVersion}/guides/`);

    // Single quotes in the inline chat code avoid an escape per quote in resources/read.
    // Only shorten private implementation fields of the bundled MCP client.
    // Keep transport events, JSON-RPC fields (especially _meta) and public APIs intact.
    const sdkFields = /^_(?:request[A-Z]|notification[A-Z]|responseHandlers|progressHandlers|timeoutInfo|pendingDebounced|negotiated|instrumentation|supportedProtocol|shouldDrop|outbound|envelopeOutbound|resolve[A-Z]|getRequest|withMiddleware|setupTimeout|resetTimeout|cleanupTimeout|startInbound|startOutbound|sendNotification|isAccepted|operationSession|wrapHandler|middlewareFor|eventSlots|ensureEventSlot|appCapabilities|hostCapabilities|hostContext|registered|initializedSent|assert[A-Z]|everHadListener|toolHandlers|acceptedResult|extensionMiddleware|customSchema|transport$|methods$|appInfo$|hostInfo$|options$|on(?:error|close|cancel|progress|response|request|notification|teardown|calltool|listtools)$)/;
    const sdkRegex = sdkFields.source;
    const modOpts = { module: true, ecma: 2022, compress: { passes: 2 } };
    const topOpts = { ecma: 2022, toplevel: true, compress: { passes: 2 } };

    const chatOpts = { ...topOpts, format: { quote_style: 1 } };
    const secondaryJobs = [
      ...(dirChatRaw ? [{ id: "dirChat", code: compactMarkup(dirChatRaw), options: chatOpts, sdkRegex, chatIds: true, compact: CHAT_COMPACT_OPTIONS, weight: dirChatRaw.length * 1.4 }] : []),
      { id: "tools", code: compactMarkup(entryRaw), options: modOpts, weight: entryRaw.length },
      { id: "guide", code: guideRaw, options: modOpts, keepSmaller: true, weight: guideRaw.length },
      { id: "engine", code: compactMarkup(engineRaw), options: modOpts, keepSmaller: true, weight: engineRaw.length },
      { id: "local", code: compactMarkup(localRaw), options: topOpts, keepSmaller: true, weight: localRaw.length },
      { id: "speech", code: compactMarkup(speechRaw), options: topOpts, keepSmaller: true, weight: speechRaw.length },
      ...siteChunks.map((chunk, i) => ({
        id: "chunk:/" + path.basename(chunk.path),
        code: compactMarkup(chunkRaws[i]),
        options: modOpts,
        keepSmaller: true,
        weight: chunkRaws[i].length,
      })),
    ];

    const outMap = new Map();
    let workerPromises = [];
    if (workers.length > 0) {
      // LPT bin-pack secondary jobs across workers and post all batches BEFORE
      // the main thread runs the critical-path UI_HTML terser pass.
      const buckets = workers.map(() => ({ load: 0, jobs: [] }));
      for (const job of [...secondaryJobs].sort((a, b) => b.weight - a.weight)) {
        let best = buckets[0];
        for (let i = 1; i < buckets.length; i++) {
          if (buckets[i].load < best.load) best = buckets[i];
        }
        best.jobs.push(job);
        best.load += job.weight;
      }
      workerPromises = buckets.map((bucket, idx) => {
        if (!bucket.jobs.length) return Promise.resolve();
        const worker = workers[idx];
        return new Promise((resolve, reject) => {
          worker.once("message", msg => {
            if (!msg?.ok) return reject(new Error(msg?.message || "Worker minification failed"));
            for (const { id, code } of msg.results) outMap.set(id, code);
            resolve();
          });
          worker.once("error", reject);
          worker.postMessage(bucket.jobs);
        });
      });
    } else {
      for (const job of secondaryJobs) {
        const opts = job.sdkRegex
          ? {
              ...job.options,
              mangle: job.chatIds
                ? { nth_identifier: chatIdentifiers, properties: { regex: sdkFields, nth_identifier: chatIdentifiers } }
                : { properties: { regex: sdkFields } },
            }
          : job.options;
        let code = (await minify(job.code, opts)).code;
        if (job.keepSmaller && code.length >= job.code.length) code = job.code;
        if (job.compact) code = compactChat(code, job.compact);
        outMap.set(job.id, code);
      }
    }

    // Pin both name sequences so serial and parallel minification agree.
    const uiChatCode = compactChat((await minify(compactMarkup(uiChatRaw), {
      ...chatOpts,
      mangle: { nth_identifier: chatIdentifiers, properties: { regex: sdkFields, nth_identifier: chatIdentifiers } },
    })).code, CHAT_COMPACT_OPTIONS);

    await Promise.all(workerPromises);

    const guideJs = outMap.get("guide");
    const guideVersion = crypto.createHash("sha256").update(guideJs).digest("hex").slice(0, 12);
    const engineJs = outMap.get("engine");
    const enginePath = "/voice-engine-" + crypto.createHash("sha256").update(engineJs).digest("hex").slice(0, 12) + ".js";
    const localJs = outMap.get("local");
    const localPath = "/kokoro-local-" + crypto.createHash("sha256").update(localJs).digest("hex").slice(0, 12) + ".js";
    const localHash = crypto.createHash("sha256").update(localJs).digest("base64");
    const speechJs = outMap.get("speech");
    const speechPath = "/moonshine-local-" + crypto.createHash("sha256").update(speechJs).digest("hex").slice(0, 12) + ".js";
    const speechHash = crypto.createHash("sha256").update(speechJs).digest("base64");
    if (!localClean.success) throw new AggregateError(localClean.logs, "Audio decoder build failed");
    const cleanJs = await localClean.outputs[0].text();
    const cleanHash = crypto.createHash("sha256").update(cleanJs).digest("hex");
    const cleanPath = "/clean-local-" + cleanHash.slice(0, 12) + ".js";
    // Point chat code at the pinned engine scripts and their SRI digests.
    const pinEngines = code => code
      .replaceAll("__CLEAN_JS_PATH__", cleanPath)
      .replaceAll("__CLEAN_JS_HASH__", cleanHash)
      .replaceAll("__KOKORO_JS_PATH__", localPath)
      .replaceAll("__KOKORO_JS_HASH__", localHash)
      .replaceAll("__MOONSHINE_JS_PATH__", speechPath)
      .replaceAll("__MOONSHINE_JS_HASH__", speechHash);
    const chunks = {
      [editVideo.path]: editVideo.code,
      [mediaTools.path]: mediaTools.code,
      ...drawerTools.chunks,
      ...copyChecks.chunks,
      [cleanPath]: cleanJs,
      [enginePath]: engineJs,
      [localPath]: localJs,
      [speechPath]: speechJs,
    };
    for (const chunk of siteChunks) {
      const name = "/" + path.basename(chunk.path);
      chunks[name] = outMap.get("chunk:" + name);
    }
    const js = patch(outMap.get("tools"), /* no compactChat: it makes the compressed download larger */ "the website bundle", "__GUIDE_VERSION__", guideVersion);
    const jsVersion = crypto.createHash("sha256").update(js).digest("hex").slice(0, 12);
    const chunkOf = file => {
      const hit = Object.entries(site.metafile.outputs).find(([, info]) => info.entryPoint?.replaceAll("\\", "/").endsWith(file));
      if (!hit) throw Error("No chunk for " + file + ". Load it with import() on the tool pages, or drop its line in scripts/site-assets.mjs.");
      return "/" + path.basename(hit[0]);
    };
    const { toolStyles, files: homeFiles, ...design } = await siteAssets(ui, minifyCss, appBuild, chunkOf);
    const siteCss = css + minifyCss(ui("add-modal.css") + ui("site-guides.css")) + theme.replaceAll(".td-theme", ":is(.td-theme,.standalone)") + minifyCss(ui("atelier/guides.css")) + toolStyles;
    const version = crypto.createHash("sha256").update(siteCss).digest("hex").slice(0, 12);
    // Initialize the modules immediately. src/ui/embedded.js waits for the
    // stylesheet before it builds the panel. Wrap the bundle in a
    // parenthesized function so V8 compiles it once, without a separate
    // pre-parse, and keeps its names off the window.
    const chatShell = patch(embeddedShell, "embeddedShell", "https://tooldrawer.app/tools.css?v=" + panelCssVersion, "https://tooldrawer.app/tools.css?v=" + version);
    const marker = "/*__INLINE_APP_JS__*/";
    const markerAt = chatShell.indexOf(marker);
    if (markerAt < 0) throw Error("build-html: embeddedShell missing /*__INLINE_APP_JS__*/");
    const chatHead = chatShell.slice(0, markerAt);
    const chatTail = chatShell.slice(markerAt + marker.length);
    const uiScript = `(function(){${pinEngines(uiChatCode)}})();`;
    const dirPrefix = "globalThis.__TD_DIR__=1;";
    const dirScript = sameEdition ? dirPrefix + uiScript : `(function(){${pinEngines(outMap.get("dirChat"))}})();`;
    const html = chatHead + uiScript + chatTail;
    const directoryHtml = chatHead + dirScript + chatTail;
    const directoryHash = crypto.createHash("sha256").update(directoryHtml).digest("hex").slice(0, 8);
    const siteToolChunks = { shared: [], voice: [], transcribe: [], studio: [], later: [] };
    const siteStaticPreloads = [...new Set([...js.matchAll(/from"\.\/(chunk-[^"]+\.js)"/g)].map(m => "/" + m[1]))];
    siteToolChunks.shared = siteStaticPreloads;
    if (site.metafile?.outputs) {
      const sOuts = Object.entries(site.metafile.outputs);
      const sDeps = (file, seen = new Set()) => {
        if (seen.has(file)) return [];
        seen.add(file);
        const src = chunks[file];
        if (!src) return [];
        const out = [file];
        for (const m of src.matchAll(/from"\.\/(chunk-[^"]+\.js)"/g)) {
          out.push(...sDeps("/" + m[1], seen));
        }
        return out;
      };
      const findSite = (suffix) => {
        // The page imports the module's own entry chunk, which can be a small file that
        // re-exports a shared one. Preload what the import names, then what that needs.
        const hit = sOuts.find(([, info]) => info.entryPoint?.replaceAll("\\", "/").endsWith(suffix));
        if (!hit) return [];
        const base = "/" + path.basename(hit[0]);
        return [...new Set(sDeps(base))].filter(h => h !== "/standalone.js" && !siteStaticPreloads.includes(h));
      };
      siteToolChunks.voice = findSite("src/tools/voice.js");
      siteToolChunks.transcribe = findSite("src/tools/transcribe.js");
      siteToolChunks.studio = findSite("src/tools/studio.js");
      // standalone.js also starts the help and keyboard code on every tool page.
      // The tool works before it arrives, so it is fetched after the rest.
      siteToolChunks.later = findSite("src/ui/craft/commands.js");
    }
    const bootFailScript = `window.__tdBootFail=function(){try{var u=new URL(location.href),k="td-chunk-reload",n=Date.now(),r=u.searchParams.has("td_reload"),p=0;if(!r&&navigator.onLine!==false&&/^https?:$/.test(location.protocol)&&self===top){try{p=Number(sessionStorage.getItem(k))||0}catch{}if(!p||n-p>=30000){try{sessionStorage.setItem(k,String(n))}catch{}u.searchParams.set("td_reload","1");location.replace(u.href);return}}}catch{}var show=function(){var root=document.getElementById("tool-panels");if(!root||root.querySelector("main>*,.td-recovery"))return;var h=document.querySelector("#intro h1")||document.getElementById("toolSwitchName"),name=(h&&h.textContent||"").trim(),off=navigator.onLine===false,box=document.createElement("div");box.className="td-recovery td-boot-recovery";box.setAttribute("role","alert");var title=document.createElement("strong");title.textContent=off?"You\\u2019re offline":name?"Couldn\\u2019t load "+name:"Couldn\\u2019t load this tool";var msg=document.createElement("span");msg.textContent=off?"Check your connection, then reload to try again.":"ToolDrawer may have updated, or the connection was interrupted. Reload to try again.";var btn=document.createElement("button");btn.type="button";btn.className="hw-btn primary";btn.textContent="Reload";btn.onclick=function(){try{sessionStorage.removeItem("td-chunk-reload")}catch{}try{var u=new URL(location.href);if(u.searchParams.has("td_reload")){u.searchParams.delete("td_reload");location.replace(u.href);return}}catch{}location.reload()};box.append(title,msg,btn);root.append(box)};if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",show,{once:true});else show()};`;
    // Match the website while leaving embedded panels in their host’s theme.
    // Keep the sound switch in the bottom row from the first paint.
    const standalone = fill(shell,
      ['<div class="tool-info">', '<div class="tool-info site-sound">'],
      ['aria-label="ToolDrawer home"></a>', () => 'aria-label="ToolDrawer home">' + wordmarkSvg + '</a>'],
      ['<a class="tb-link" href="/support">Help</a>', () => projectLinks],
      ['<html lang="en">', '<html lang="en" data-theme="dark">'],
      ['name="theme-color" content="#ffffff"', 'name="theme-color" content="#050506"'],
      ["</head>", '<link rel="icon" href="/favicon.png"></head>'],
      [styleTag, () => `<link rel="preload" as="font" href="${inter.url}" type="font/woff2" crossorigin><link rel="stylesheet" href="/tools.css?v=${version}" fetchpriority="high"><!--TOOL_PRELOADS--><script>${bootFailScript}</script><script type="module" src="/tools.js?v=${jsVersion}" onerror="__tdBootFail()"></script>`],
      [/<script>\s*\/\*__INLINE_APP_JS__\*\/\s*<\/script>/, ""]);
    const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

    const preWrite = computeBuildState(root);
    if (preWrite.key !== key || preWrite.statKey !== statKey) { removeBuildManifest(root); return { changedDuringBuild: true }; }
    removeBuildManifest(root);
    const offline = await buildOfflineWorker({
      root, page: standalone, build: appBuild, script: "/tools.js?v=" + jsVersion, pages: Object.keys(websiteApps).map(id => "/" + id),
      files: Object.fromEntries([
        [inter.url, inter.data], // This file is published after the worker is built.
        ["/tools.js?v=" + jsVersion, js], ["/tools.css?v=" + version, siteCss], ["/guides.js?v=" + guideVersion, guideJs],
        ...[...siteChunks.map(chunk => "/" + path.basename(chunk.path)), editVideo.path, mediaTools.path].map(name => [name, chunks[name]]),
        ...Object.entries(guidePayloads).map(([id, payload]) => [`/static/${guideDataVersion}/guides/${id}.json`, payload])]) });
    // Phase 1: publish chunks and versioned static assets additively before swapping html.generated.js,
    // then prune superseded files in Phase 3 after html.generated.js is atomically live.
    const extraStatic = { [inter.file]: inter.data, [interDisplay.file]: interDisplay.data };
    for (const [file, data] of homeFiles) extraStatic[`home/${file}`] = data;
    for (const [id, payload] of Object.entries(guidePayloads)) extraStatic[`${guideDataVersion}/guides/${id}.json`] = payload;
    const { design: workerDesign, staticAssets, prune } = writeStaticFiles({
      chunks, design, extraStatic,
      versioned: {
        ...fluxAssets,
        "/tools.js": { version: jsVersion, data: js, type: "js" },
        "/tools.css": { version: version, data: siteCss, type: "css" },
        "/guides.js": { version: guideVersion, data: guideJs, type: "js" },
        "/sw.js": { ...offline, type: "js" },
      },
    }, path.join(root, "public"), { trustedBrotli, stagingParent: path.join(root, "dist"), deferPrune: true });

    // Deduplicate the shared HTML/CSS shell (and full chat JS when both editions
    // serve the same tools) inside html.generated.js, while exporting exact
    // pre-escaped JSON strings for resources/read with zero cold-start stringify.
    const jsonFrag = s => JSON.stringify(s).slice(1, -1);
    const escHead = jsonFrag(chatHead);
    const escUi = jsonFrag(uiScript);
    const escTail = jsonFrag(chatTail);
    const escDir = sameEdition ? null : jsonFrag(dirScript);
    deepStrictEqual(JSON.parse('"' + escHead + escUi + escTail + '"'), html);
    deepStrictEqual(
      JSON.parse('"' + escHead + (sameEdition ? jsonFrag(dirPrefix) + escUi : escDir) + escTail + '"'),
      directoryHtml
    );

    const exports = {
      DESIGN: workerDesign, APP_BUILD: appBuild, ENGINE_PATH: enginePath,
      DIRECTORY_HASH: directoryHash,
      CHUNK_PATHS: Object.keys(chunks), STATIC_ASSETS: staticAssets,
      SITE_TOOL_CHUNKS: siteToolChunks, SITE_NEED_CHUNKS: siteNeedChunks,
      GUIDE_VERSION: guideVersion,
      JS_VERSION: jsVersion, CSS_VERSION: version, UI_HASH: hash,
      STANDALONE_HTML: standalone, VIDEO_LIBRARIES: libraryVersion(),
    };
    const chatPartLines = [
      `const _CH = ${JSON.stringify(escHead)};\n`,
      `const _CJ = ${JSON.stringify(escUi)};\n`,
      ...(sameEdition ? [] : [`const _CD = ${JSON.stringify(escDir)};\n`]),
      `const _CT = ${JSON.stringify(escTail)};\n`,
      `export const UI_HTML_JSON = '"' + _CH + _CJ + _CT + '"';\n`,
      sameEdition
        ? `export const DIRECTORY_HTML_JSON = '"' + _CH + ${JSON.stringify(jsonFrag(dirPrefix))} + _CJ + _CT + '"';\n`
        : `export const DIRECTORY_HTML_JSON = '"' + _CH + _CD + _CT + '"';\n`,
    ];
    const htmlOutPath = path.join(root, "src/worker/html.generated.js");
    atomicWriteFile(
      htmlOutPath,
      Object.entries(exports).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};\n`).join("") +
        chatPartLines.join(""),
      { tmpDir: path.join(root, "dist") }
    );
    prune();
    const postWrite = computeBuildState(root);
    if (postWrite.key !== key || postWrite.statKey !== statKey) { removeBuildManifest(root); return { changedDuringBuild: true }; }
    if (!cacheDisabled) {
      writeBuildManifest({
        root, key, appBuild, runtime, platform, hash, htmlKb: (html.length / 1024).toFixed(1),
        chunkNames: Object.keys(chunks).map(c => c.slice(1)),
        trackedRels: [
          "src/worker/html.generated.js",
          ...Object.keys(chunks).map(c => "public" + c),
          ...Object.values(staticAssets).flatMap(({ file }) => ["public" + file, "public" + file + ".br"]),
          ...Object.keys(extraStatic).map(file => `public/${STATIC_DIR}/${file}`),
        ],
      });
    }
    console.log(`Built ToolDrawer UI bundle: ${(html.length / 1024).toFixed(1)} KB (hash: ${hash})`);
    console.log(`Standalone: ${(standalone.length / 1024).toFixed(1)} KB`);
    return { skipped: false };
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
  }
  });
  if (outcome?.changedDuringBuild) retryFreshBuild(import.meta.url, { force });
}

if (isMain(import.meta)) {
  const { force } = readArgs(null, import.meta, { force: { type: "boolean" } });
  await runBuild({ force });
}
