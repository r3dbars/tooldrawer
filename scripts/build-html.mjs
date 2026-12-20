import { toolSwitch, soundSwitch } from "../src/ui/components/header.js";
import { compactChat } from "./compact-chat.mjs";
import { siteAssets } from "./site-assets.mjs";
import { siteName, iconSvg, markSvg, tagline } from "../src/brand.js";
import { directoryIds } from "../src/edition.js";
import { receipt } from "../src/tools/formats.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { deepStrictEqual } from "node:assert";
import { Worker } from "node:worker_threads";
import { minify } from "terser";
import { gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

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

// Single-block models repeat the same digest in hex and base64. Ship it
// once and verify the expanded manifest against every field at build time.
function expandManifest(manifest) {
  const hex = digest => Array.from(atob(digest), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  for (const {files} of Object.values(manifest)) {
    for (const [name, [bytes, hashes, digest, gzip, compact]] of Object.entries(files)) {
      const parts = hashes ? hashes.split(" ") : [];
      files[name] = {bytes, parts, sha256: hex(digest || parts[0])};
      if (gzip) files[name].gzip = gzip;
      if (compact) {
        const [size, pieces, sha256, decoded] = compact;
        files[name].compact = {bytes: size, parts: pieces, sha256: hex(sha256), decoded: hex(decoded)};
      }
    }
  }
  return manifest;
}

const compactChatUrl = pathToFileURL(path.join(__dirname, "compact-chat.mjs")).href;
const workerScript = `
import { parentPort } from "node:worker_threads";
import { minify } from "terser";
import { compactChat } from ${JSON.stringify(compactChatUrl)};
parentPort.on("message", async (jobs) => {
  try {
    const results = [];
    for (const job of jobs) {
      const opts = job.sdkRegex
        ? { ...job.options, mangle: { properties: { regex: new RegExp(job.sdkRegex) } } }
        : job.options;
      let code = (await minify(job.code, opts)).code;
      if (job.keepSmaller && code.length >= job.code.length) code = job.code;
      if (job.compact) code = compactChat(code);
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
export const GENERATED_CHUNK = /^(?:chunk|panel|voice-engine|kokoro-local|moonshine-local)-[\w-]+\.js$/;
export const STATIC_DIR = "static";

export function writeStaticFiles({ chunks, design, versioned }, publicDir = path.join(root, "public")) {
  for (const name of fs.readdirSync(publicDir)) {
    if (GENERATED_CHUNK.test(name)) fs.rmSync(path.join(publicDir, name));
  }
  fs.rmSync(path.join(publicDir, STATIC_DIR), { recursive: true, force: true });
  for (const [name, code] of Object.entries(chunks)) {
    if (!GENERATED_CHUNK.test(name.slice(1))) throw Error(`Unexpected chunk name ${name}`);
    fs.writeFileSync(path.join(publicDir, name.slice(1)), code);
  }
  const { assets = {}, ...rest } = design;
  const staticAssets = {};
  for (const [route, { version, data, type }] of Object.entries({ ...versioned, ...assets })) {
    if (!/^[0-9a-f]{12}$/.test(version)) throw Error(`Unexpected version for ${route}`);
    const file = `/${STATIC_DIR}/${version}${route}`;
    fs.mkdirSync(path.dirname(path.join(publicDir, file)), { recursive: true });
    fs.writeFileSync(path.join(publicDir, file), data);
    staticAssets[route] = { version, file, type };
  }
  return { design: rest, staticAssets };
}

async function runBuild() {
  // Stable client source fingerprint. A retained panel can outlive its serving Worker.
  const digest = crypto.createHash("sha256");
  const sources = ["src/tools", "src/ui", "public/in-chat"].flatMap(dir =>
    fs.readdirSync(path.join(root, dir), { recursive: true }).map(name => dir + "/" + name));
  for (const file of [...sources, "src/edition.js", "src/brand.js", "src/tagline.js", "src/worker/catalog.js",
    "scripts/build-html.mjs", "scripts/site-assets.mjs", "scripts/compact-chat.mjs", "package-lock.json"].sort()) {
    if (/\.(?:m?js|html|css|json|svg)$/.test(file))
      digest.update(file).update("\0").update(fs.readFileSync(path.join(root, file))).update("\0");
  }
  const appBuild = digest.digest("hex").slice(0, 12);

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
      const packed = structuredClone(subset);
      for (const {files} of Object.values(packed)) {
        const b64 = sha256 => Buffer.from(sha256, "hex").toString("base64");
        for (const [name, {bytes, parts, sha256, gzip, compact}] of Object.entries(files)) {
          // A space cannot occur in a base64 digest. The round trip below checks every part.
          files[name] = [bytes, parts.join(" ")];
          if (parts.length !== 1) files[name].push(b64(sha256));
          if (gzip) files[name][3] = gzip;
          if (compact) files[name][4] = [compact.bytes, compact.parts, b64(compact.sha256), b64(compact.decoded)];
        }
      }
      deepStrictEqual(expandManifest(structuredClone(packed)), subset);
      const code = `export default (${expandManifest})(${JSON.stringify(packed)})`;
      packedManifestCache.set(key, code);
      return code;
    }
    function manifestPlugin(subset, cacheKey, { stripExamplePrompt = true, customContents } = {}) {
      const contents = customContents ?? buildPackedManifest(subset, cacheKey);
      return {
        name: "compact-model-manifest",
        setup(build) {
          if (stripExamplePrompt) {
            // The app picker never displays the server's sample prompts.
            // Drop the field and every entry's prompt text, which the minifier
            // keeps because it sits in an options object.
            build.onLoad({ filter: /\/src\/tools\/(drawers|workflow-list)\.js$/ }, async ({ path: p }) => {
              let src = patch(await fs.promises.readFile(p, "utf8"), p, "    examplePrompt,\n", "");
              src = patch(src, p, /^[ \t]*examplePrompt: "(?:[^"\\\n]|\\.)*",\n/gm, "");
              if (/examplePrompt:/.test(src)) throw Error(`build-html: ${p} has an examplePrompt the app build could not strip.`);
              return { contents: src, loader: "js" };
            });
          }
          build.onLoad({ filter: /\/model-files\.json$/ }, () => ({ contents, loader: "js" }));
        },
      };
    }

    const compactManifest = manifestPlugin(modelFilesRaw, "all");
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

    // Remove literal schema descriptions and mark unreferenced Zod constructors
    // pure inside the pinned client SDK. Keep all active validation and server-side
    // tool descriptions unchanged.
    const describeRe = /\.describe\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60$\\]|\\.)*\x60)\)/g;
    const pureExtAppsZodRe = /(?<![\w$])(Q\.(?:object|looseObject|strictObject|union|discriminatedUnion|intersection|literal|string|number|boolean|record|array|any|unknown|enum|tuple|bigint|null|undefined|void|never|custom|lazy|preprocess|coerce))\(/g;
    const dirSet = new Set(directoryIds);
    const anyInDir = ids => ids.some(id => dirSet.has(id));
    const dirModels = {};
    if (anyInDir(["voice", "audiobook", "listening-queue"])) dirModels["Kokoro-82M-v1.0-ONNX"] = modelFilesRaw["Kokoro-82M-v1.0-ONNX"];
    if (dirSet.has("transcribe")) dirModels["moonshine-tiny-ONNX"] = modelFilesRaw["moonshine-tiny-ONNX"];
    if (anyInDir(["cutout", "product-photos"])) {
      dirModels["ormbg-ONNX"] = modelFilesRaw["ormbg-ONNX"];
      // The second opinion for holes inside the subject (src/tools/cutout-holes.js).
      dirModels["IS-Net"] = modelFilesRaw["IS-Net"];
    }
    if (dirSet.has("erase")) dirModels.migan = modelFilesRaw.migan;
    if (dirSet.has("clean-audio")) dirModels.rnnoise = modelFilesRaw.rnnoise;
    if (anyInDir(["caption", "clip", "clip-proof", "speaker-turns", "bleep", "edit-audio"])) dirModels["whisper-tiny.en"] = modelFilesRaw["whisper-tiny.en"];
    if (anyInDir(["extract", "spreadsheet", "redact", "missing-receipts", "support-ticket", "compare-estimates", "searchable-pdf", "find-screenshot"])) dirModels.tesseract = modelFilesRaw.tesseract;
    const dirManifest = manifestPlugin(dirModels, "directory");

    // Prune unreachable tool modules from the focused directory build based on
    // src/edition.js directoryIds so unused engines never ship in DIRECTORY_HTML.
    const directoryPrune = {
      name: "directory-edition-prune",
      setup(build) {
        // The directory frame uses a small App with the SDK App's protocol
        // behavior instead of the SDK protocol layer and its schema library.
        // tests/directory-app.test.mjs compares the two.
        build.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: path.join(root, "src/ui/directory-app.js") }));
        if (!dirSet.has("voice")) swapImport(build, "src/tools/registry-mounts.js", "./voice.js", [], ["createVoiceTool"]);
        build.onLoad({ filter: /\/src\/tools\/studio\.js$/ }, async ({ path: p }) => {
          let src = await fs.promises.readFile(p, "utf8");
          src = patch(src, p, 'if (tool.visual) return (await import("./visual.js")).runVisual(ctx, file);', "",
            !anyInDir(["attention", "charts", "grab", "whiteboard", "takes"]));
          src = patch(src, p, 'const photo = await import("./photos.js");', "const photo = null;", !anyInDir(["upscale", "trace", "erase"]));
          src = patch(src, p, 'case "dumpling": return (await import("./sticker.js")).sticker(ctx, file, sample);', "", !dirSet.has("dumpling"));
          const sound = !anyInDir(["clean-audio", "caption", "clip", "audiobook"]);
          src = patch(src, p, /case "audiobook": \{[\s\S]*?return bookInput\(ctx, file, narrate\);\s*\}/, "", sound);
          src = patch(src, p, 'return (await import("./sound.js")).soundTool(ctx, file);', "", sound);
          src = patch(src, p, 'return (await import("./local-vision.js")).cutout(ctx, file);', "", !dirSet.has("cutout"));
          return { contents: src, loader: "js" };
        });
        if (!dirSet.has("listening-queue")) swapImport(build, "src/tools/workflow-text.js", "./sound.js", [], ["narrate"]);
        if (!dirSet.has("edit-audio")) swapImport(build, "src/tools/workflows.js", "./edit-sample.js", [], ["editSample", "sampleRate"]);
        if (!anyInDir(["speaker-turns", "bleep", "clip-proof", "edit-audio", "find-sound", "translate-subtitles"]))
          swapImport(build, "src/tools/workflows.js", "./workflow-audio.js", [], ["audioWorkflow", "subtitlesWorkflow"]);
        if (!anyInDir(["searchable-pdf", "handwriting", "blur-faces", "product-photos"]))
          swapImport(build, "src/tools/workflows.js", "./workflow-images.js", ["forms", "formSample"], ["images", "searchable"]);
      },
    };

    const compactMcpClient = {
      name: "compact-mcp-client",
      setup(build) {
        build.onLoad({ filter: /@modelcontextprotocol\/ext-apps\/dist\/src\/app\.js$/ }, async ({ path: p }) => {
          const js = await fs.promises.readFile(p, "utf8");
          return { contents: js.replace(describeRe, "").replace(pureExtAppsZodRe, "/*@__PURE__*/$1("), loader: "js" };
        });
        build.onLoad({ filter: /@modelcontextprotocol\/(?:core|client)\/dist\/.*\.mjs$/ }, async ({ path: p }) => {
          const js = await fs.promises.readFile(p, "utf8");
          return { contents: js.replace(describeRe, ""), loader: "js" };
        });
      },
    };

    // The full chat resource uses the same small App as the directory resource
    // (src/ui/directory-app.js, compared with the SDK App in
    // tests/directory-app.test.mjs), so the SDK protocol layer and its schema
    // library ship in neither self-contained chat document.
    const liteChatApp = {
      name: "lite-chat-app",
      setup(build) {
        build.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: path.join(root, "src/ui/directory-app.js") }));
      },
    };

    const buildChat = (define) => {
      const focused = define.__DIRECTORY_BUILD__ === "true";
      return Bun.build({
        entrypoints: [path.join(root, "src/ui/embedded.js")],
        target: "browser", minify: true, write: false,
        // __CHAT_RESOURCE__ drops YouTube Transcript from both chat panels (src/edition.js hostedMcpOmits).
        define: { ...define, __CHAT_RESOURCE__: "true", __SITE_BUILD__: "undefined", __APP_BUILD__: JSON.stringify(appBuild) },
        plugins: [inlineVersion, focused ? dirManifest : compactManifest, compactMcpClient, focused ? directoryPrune : liteChatApp],
      });
    };

    const panelLightApp = {
      name: "panel-light-app",
      setup(build) {
        build.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({
          path: path.join(root, "src/ui/panel-app.js"),
        }));
      },
    };

    // Split voice, transcribe, studio, library, and intent-search modules out of
    // initial website/panel bundles so each route or chat panel loads only its active tool.
    const splitWebsiteTools = {
      name: "split-website-tools",
      setup(build) {
        // app.js and drawer.js share one app-extras instance; swap it for the lazy one in both.
        build.onResolve({ filter: /^\.\/app-extras\.js$/ }, ({ importer }) => {
          if (/\/src\/ui\/(app|drawer)\.js$/.test(importer.replaceAll("\\", "/"))) {
            return { path: path.join(root, "src/ui/app-extras-lazy.js") };
          }
        });
        // registry.js mounts every tool up front through registry-mounts.js.
        // Here it gets registry-mounts-lazy.js, which loads each tool on first use.
        build.onResolve({ filter: /^\.\/registry-mounts\.js$/ }, ({ importer }) => {
          if (!importer.replaceAll("\\", "/").endsWith("/src/tools/registry.js")) return;
          swapped.add("lazy registry mounts");
          return { path: path.join(root, "src/tools/registry-mounts-lazy.js") };
        });
      },
    };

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

    // Launch all six Bun builds concurrently while preparing CSS/HTML assets on the main thread.
    const buildsPromise = Promise.all([
      Bun.build({
        entrypoints: [path.join(root, "src/ui/standalone.js")],
        plugins: [inlineVersion, compactManifest, splitWebsiteTools],
        target: "browser", minify: true, splitting: true, write: false, metafile: true,
        define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/ui/embedded.js")],
        plugins: [inlineVersion, compactManifest, panelLightApp, splitWebsiteTools],
        target: "browser", minify: true, splitting: true, write: false, metafile: true,
        naming: { chunk: "panel-[hash].js" },
        define: { __SITE_BUILD__: "undefined", __PANEL_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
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
      buildChat({}),
      buildChat({ __DIRECTORY_BUILD__: "true" }),
    ]);

    const ui = file => fs.readFileSync(path.join(root, "src/ui", file), "utf8");
    const tpl = ui("template.html").replace("{{tool-switch}}", toolSwitch).replace("{{sound-switch}}", soundSwitch);
    const styles = ["studio.css", "tape-keys.css"].map(ui).join("\n");
    // Chat resources must be self-contained. Website routes share cached CSS and JavaScript.
    const css = minifyCss(tpl.match(/<style>([\s\S]*?)<\/style>/)[1] + "\n" + styles);
    const samples = [["Sun Grove","06/12/26","Lemons","12.50"],["Ice House","06/13/26","Ice","4.00"],["Cup Shop","06/14/26","Cups","8.25"]];
    const rows = samples.map(([shop,date,item,total]) => receipt({name:item+".txt",text:[shop,date,item,"TOTAL "+total].join("\n")}));
    const storyHtml = compactHtml(ui("story.html"))
      .replace("{{tagline}}", () => tagline)
      .replaceAll("{{drawer-t}}", () => markSvg)
      .replaceAll("{{app-icon}}", () => iconSvg.replace("<svg ", '<svg class="app-t" '))
      .replace("{{rows}}", () => JSON.stringify(rows))
      .replaceAll("{{receipts}}", samples.map(([shop,date,item,total]) => `<div class="slip"><strong>${shop}</strong><span>${date}</span><b>${item}</b><span>TOTAL ${total}</span><i></i></div>`).join(""))
      .replace(/{{icon:(.*?)}}/g, (_,name)=>fs.readFileSync(path.join(root,"public/art/apps",name+".svg"),"utf8").replace("<svg ", '<svg aria-hidden="true" '));
    const homeCSS = minifyCss(["story.css","minimal.css","atelier/tour.css","atelier/showcase.css"].map(ui).join("\n"));
    const theme = minifyCss(["apps", "transport", "library"].map(n => ui("atelier/" + n + ".css")).join("\n"))
      .replace(/\.standalone(?![\w-])/g, ".td-theme");
    const panelCss = css + theme;
    const panelCssVersion = crypto.createHash("sha256").update(panelCss).digest("hex").slice(0, 12);
    const styleTag = /<style>[\s\S]*?<\/style>/;
    const shell = compactHtml(tpl.replace(styleTag, "<style></style>"))

      .replace('aria-label="ToolDrawer home"></a>', () => 'aria-label="ToolDrawer home">' + siteName + '</a>')
      .replace('content="#fffaf0"', 'content="#ffffff"')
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
    const embeddedShell = shell.replace("<body>", '<body class="td-theme">')
      .replace("<!--TOOL_GUIDE-->", "")
      .replace(styleTag, () => `<style id="app-style">body{display:none}</style><script>globalThis.toolDrawerStyles=(async()=>{const s=document.getElementById("app-style");try{const b=atob("${packed}"),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);s.textContent=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text()}catch{const l=document.createElement("link");l.rel="stylesheet";l.href="https://tooldrawer.app/tools.css?v=${panelCssVersion}";await new Promise(r=>{l.onload=l.onerror=r;document.head.append(l)});s.remove()}})();</script>`);

    const guideRaw = compactMarkup(fs.readFileSync(path.join(root, "dist/guides.js"), "utf8"));
    const homeRaw = compactMarkup(fs.readFileSync(path.join(root, "dist/home.js"), "utf8"));

    const [site, panelSite, voiceEngine, localVoice, localSpeech, uiChatBundle, dirChatBundle] = await buildsPromise;
    if (!site.success) throw new AggregateError(site.logs, "Site bundle failed");
    if (!panelSite.success) throw new AggregateError(panelSite.logs, "Panel bundle failed");
    if (!voiceEngine.success) throw new AggregateError(voiceEngine.logs, "Voice engine build failed");
    if (!localVoice.success) throw new AggregateError(localVoice.logs, "Local voice worker build failed");
    if (!localSpeech.success) throw new AggregateError(localSpeech.logs, "Local speech worker build failed");
    if (!uiChatBundle.success) throw new AggregateError(uiChatBundle.logs, "Chat bundle failed");
    if (!dirChatBundle.success) throw new AggregateError(dirChatBundle.logs, "Directory chat bundle failed");
    for (const key of [...swaps.keys(), "lazy registry mounts"])
      if (!swapped.has(key)) throw Error(`build-html: import swap ${key} never matched. Update scripts/build-html.mjs.`);

    const entry = site.outputs.find(o => o.kind === "entry-point");
    const siteChunks = site.outputs.filter(o => o.kind === "chunk");
    const panelEntry = panelSite.outputs.find(o => o.kind === "entry-point");
    const panelChunks = panelSite.outputs.filter(o => o.kind === "chunk");
    const [engineRaw, localRaw, speechRaw, entryRaw, panelEntryRaw, uiChatRaw, dirChatRaw, ...allChunkRaws] = await Promise.all([
      voiceEngine.outputs[0].text(),
      localVoice.outputs[0].text(),
      localSpeech.outputs[0].text(),
      entry.text(),
      panelEntry.text(),
      uiChatBundle.outputs[0].text(),
      dirChatBundle.outputs[0].text(),
      ...siteChunks.map(c => c.text()),
      ...panelChunks.map(c => c.text()),
    ]);
    const chunkRaws = allChunkRaws.slice(0, siteChunks.length);
    const panelChunkRaws = allChunkRaws.slice(siteChunks.length);

    // A final compression pass keeps both self-contained chat resources under
    // the host payload budget. The website and chat share the same interaction code.
    // Only shorten private implementation fields of the bundled MCP client.
    // Keep transport events, JSON-RPC fields (especially _meta) and public APIs intact.
    const sdkFields = /^_(?:request[A-Z]|notification[A-Z]|responseHandlers|progressHandlers|timeoutInfo|pendingDebounced|negotiated|instrumentation|supportedProtocol|shouldDrop|outbound|envelopeOutbound|resolve[A-Z]|getRequest|withMiddleware|setupTimeout|resetTimeout|cleanupTimeout|startInbound|startOutbound|sendNotification|isAccepted|operationSession|wrapHandler|middlewareFor|eventSlots|ensureEventSlot|appCapabilities|hostCapabilities|hostContext|registered|initializedSent|assert[A-Z]|everHadListener|toolHandlers|acceptedResult|extensionMiddleware|customSchema|transport$|methods$|appInfo$|hostInfo$|options$|on(?:error|close|cancel|progress|response|request|notification|teardown|calltool|listtools)$)/;
    const sdkRegex = sdkFields.source;
    const modOpts = { module: true, ecma: 2022, compress: { passes: 2 } };
    const topOpts = { ecma: 2022, toplevel: true, compress: { passes: 2 } };

    const secondaryJobs = [
      { id: "dirChat", code: compactMarkup(dirChatRaw), options: topOpts, sdkRegex, compact: true, weight: dirChatRaw.length * 1.4 },
      { id: "tools", code: compactMarkup(entryRaw), options: modOpts, weight: entryRaw.length },
      { id: "panel", code: compactMarkup(panelEntryRaw), options: modOpts, weight: panelEntryRaw.length },
      { id: "home", code: homeRaw, options: topOpts, keepSmaller: true, weight: homeRaw.length },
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
      ...panelChunks.map((chunk, i) => ({
        id: "pchunk:/" + path.basename(chunk.path),
        code: compactMarkup(panelChunkRaws[i]),
        options: modOpts,
        keepSmaller: true,
        weight: panelChunkRaws[i].length,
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
          ? { ...job.options, mangle: { properties: { regex: sdkFields } } }
          : job.options;
        let code = (await minify(job.code, opts)).code;
        if (job.keepSmaller && code.length >= job.code.length) code = job.code;
        if (job.compact) code = compactChat(code);
        outMap.set(job.id, code);
      }
    }

    // Run critical-path UI_HTML minification + constant interning on the main thread
    // concurrently with all worker batches.
    const uiChatCode = compactChat((await minify(compactMarkup(uiChatRaw), {
      // The embedded script is JSON encoded twice. Single quotes avoid escaped delimiters.
      ...topOpts, format: { quote_style: 1 }, mangle: { properties: { regex: sdkFields } },
    })).code, { minSavings: 1, dataKeys: true, optionalMembers: true });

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
    // Point chat code at the pinned engine scripts and their SRI digests.
    const pinEngines = code => code
      .replaceAll("__KOKORO_JS_PATH__", localPath)
      .replaceAll("__KOKORO_JS_HASH__", localHash)
      .replaceAll("__MOONSHINE_JS_PATH__", speechPath)
      .replaceAll("__MOONSHINE_JS_HASH__", speechHash);
    const chunks = { [enginePath]: engineJs, [localPath]: localJs, [speechPath]: speechJs };
    for (const chunk of siteChunks) {
      const name = "/" + path.basename(chunk.path);
      chunks[name] = outMap.get("chunk:" + name);
    }
    for (const chunk of panelChunks) {
      const name = "/" + path.basename(chunk.path);
      chunks[name] = pinEngines(outMap.get("pchunk:" + name));
    }
    const js = compactChat(outMap.get("tools"), "module").replace("__GUIDE_VERSION__", guideVersion);
    const jsVersion = crypto.createHash("sha256").update(js).digest("hex").slice(0, 12);
    const panelJs = pinEngines(compactChat(outMap.get("panel"), "module"));
    const panelJsVersion = crypto.createHash("sha256").update(panelJs).digest("hex").slice(0, 12);
    const panelPreloads = [...new Set([...panelJs.matchAll(/from"\.\/(panel-[^"]+\.js)"/g)].map(m => m[1]))];
    const panelPreloadLinks = panelPreloads.map(c => `<link rel="modulepreload" href="/${c}">`).join("");
    const panelHtml = shell
      .replace("<body>", '<body class="td-theme">')
      .replace("<!--TOOL_GUIDE-->", "")
      .replace(styleTag, () => `<link rel="stylesheet" href="/panel.css?v=${panelCssVersion}">${panelPreloadLinks}<script type="module" src="/panel.js?v=${panelJsVersion}"></script>`)
      .replace(/<script>\s*\/\*__INLINE_APP_JS__\*\/\s*<\/script>/, "");

    const panelDemoBoot = `<script>if(window.parent!==window){try{Object.defineProperty(navigator,"connection",{value:{saveData:true},configurable:true})}catch{}const f=window.fetch.bind(window);window.fetch=(i,n)=>f(typeof i==="string"&&i.startsWith("https://tooldrawer.app/examples/")?new URL(i).pathname+new URL(i).search:i,n)}</script>`;
    const panelFrameHtml = panelHtml.replace("<head>", () => "<head>" + panelDemoBoot);
    const panelToolChunks = {};
    if (panelSite.metafile?.outputs) {
      const outs = Object.entries(panelSite.metafile.outputs);
      const staticDeps = (file, seen = new Set()) => {
        if (seen.has(file)) return [];
        seen.add(file);
        const src = chunks[file];
        if (!src) return [];
        const out = [file];
        for (const m of src.matchAll(/from"\.\/(panel-[^"]+\.js)"/g)) {
          out.push(...staticDeps("/" + m[1], seen));
        }
        return out;
      };
      const findFor = (suffix) => {
        const hit = outs.find(([, info]) => Object.keys(info.inputs || {}).some(k => k.replaceAll("\\", "/").endsWith(suffix)));
        if (!hit) return [];
        const base = "/" + path.basename(hit[0]);
        return [...new Set(staticDeps(base))].filter(h => h !== "/embedded.js" && !panelPreloads.includes(h.slice(1)));
      };
      panelToolChunks.voice = findFor("src/tools/voice.js");
      panelToolChunks.transcribe = findFor("src/tools/transcribe.js");
      panelToolChunks.studio = findFor("src/tools/studio.js");
    }

    const { toolStyles, ...design } = await siteAssets(ui, minifyCss, appBuild, compactHtml, {
      panelHtml, panelFrameHtml, panelToolChunks, panelCss, panelCssVersion, panelJs, panelJsVersion, panelPreloads,
    });
    const siteCss = css + minifyCss(ui("site-guides.css")) + theme.replaceAll(".td-theme", ":is(.td-theme,.standalone)") + design.name + minifyCss(ui("atelier/guides.css")) + toolStyles;
    const version = crypto.createHash("sha256").update(siteCss).digest("hex").slice(0, 12);
    const home = outMap.get("home").replace(/<\/script/gi, "<\\/script");
    const homeVersion = crypto.createHash("sha256").update(homeCSS + home).digest("hex").slice(0, 12);

    // Initialize the modules immediately. src/ui/embedded.js waits for the
    // stylesheet before it builds the panel. Wrap the bundle in a
    // parenthesized function so V8 compiles it once, without a separate
    // pre-parse, and keeps its names off the window.
    const makeHtml = source => embeddedShell
      .replace("https://tooldrawer.app/tools.css?v=" + panelCssVersion, "https://tooldrawer.app/tools.css?v=" + version)
      .replace("/*__INLINE_APP_JS__*/", () => `(function(){${pinEngines(source)}})();`);
    const html = makeHtml(uiChatCode);
    const directoryHtml = makeHtml(outMap.get("dirChat"));
    const directoryHash = crypto.createHash("sha256").update(directoryHtml).digest("hex").slice(0, 8);
    const siteToolChunks = { shared: [], voice: [], transcribe: [], studio: [] };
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
        const hit = sOuts.find(([, info]) => Object.keys(info.inputs || {}).some(k => k.replaceAll("\\", "/").endsWith(suffix)));
        if (!hit) return [];
        const base = "/" + path.basename(hit[0]);
        return [...new Set(sDeps(base))].filter(h => h !== "/standalone.js" && !siteStaticPreloads.includes(h));
      };
      siteToolChunks.voice = findSite("src/tools/voice.js");
      siteToolChunks.transcribe = findSite("src/tools/transcribe.js");
      siteToolChunks.studio = findSite("src/tools/studio.js");
    }
    const bootFailScript = `window.__tdBootFail=function(){try{var u=new URL(location.href),k="td-chunk-reload",n=Date.now(),r=u.searchParams.has("td_reload"),p=0;if(!r&&navigator.onLine!==false&&/^https?:$/.test(location.protocol)&&self===top){try{p=Number(sessionStorage.getItem(k))||0}catch{}if(!p||n-p>=30000){try{sessionStorage.setItem(k,String(n))}catch{}u.searchParams.set("td_reload","1");location.replace(u.href);return}}}catch{}var show=function(){var root=document.getElementById("tool-panels");if(!root||root.firstElementChild)return;var h=document.querySelector("#intro h1")||document.getElementById("toolSwitchName"),name=(h&&h.textContent||"").trim(),off=navigator.onLine===false,box=document.createElement("div");box.className="td-recovery td-boot-recovery";box.setAttribute("role","alert");var title=document.createElement("strong");title.textContent=off?"You\\u2019re offline":name?"Couldn\\u2019t load "+name:"Couldn\\u2019t load this tool";var msg=document.createElement("span");msg.textContent=off?"Check your connection, then reload to try again.":"ToolDrawer may have updated, or the connection was interrupted. Reload to try again.";var btn=document.createElement("button");btn.type="button";btn.className="hw-btn primary";btn.textContent="Reload";btn.onclick=function(){try{sessionStorage.removeItem("td-chunk-reload")}catch{}try{var u=new URL(location.href);if(u.searchParams.has("td_reload")){u.searchParams.delete("td_reload");location.replace(u.href);return}}catch{}location.reload()};box.append(title,msg,btn);root.append(box)};if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",show,{once:true});else show()};`;
    const standalone = shell
      .replace("</head>", '<link rel="icon" href="/favicon.png"></head>')
      .replace(styleTag, () => `<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin><link rel="stylesheet" href="/tools.css?v=${version}" fetchpriority="high"><!--TOOL_PRELOADS--><script>${bootFailScript}</script><script type="module" src="/tools.js?v=${jsVersion}" onerror="__tdBootFail()"></script>`)
      .replace(/<script>\s*\/\*__INLINE_APP_JS__\*\/\s*<\/script>/, "");
    const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

    // Hashed chunks and versioned scripts and styles ship as static files
    // (wrangler.toml [assets]), so the Worker never parses them on a cold start.
    const { design: workerDesign, staticAssets } = writeStaticFiles({
      chunks, design,
      versioned: {
        "/tools.js": { version: jsVersion, data: js, type: "js" },
        "/tools.css": { version: version, data: siteCss, type: "css" },
        "/guides.js": { version: guideVersion, data: guideJs, type: "js" },
        "/home.js": { version: homeVersion, data: home, type: "js" },
        "/home.css": { version: homeVersion, data: homeCSS, type: "css" },
      },
    });
    // The chat resources go out as JSON strings in resources/read. Encode them once here.
    const exports = {
      DESIGN: workerDesign, APP_BUILD: appBuild, ENGINE_PATH: enginePath,
      DIRECTORY_HTML_JSON: JSON.stringify(directoryHtml), DIRECTORY_HASH: directoryHash,
      CHUNK_PATHS: Object.keys(chunks), STATIC_ASSETS: staticAssets, SITE_TOOL_CHUNKS: siteToolChunks,
      GUIDE_VERSION: guideVersion, STORY_HTML: storyHtml, HOME_VERSION: homeVersion,
      JS_VERSION: jsVersion, CSS_VERSION: version, UI_HASH: hash,
      UI_HTML_JSON: JSON.stringify(html), STANDALONE_HTML: standalone,
    };
    fs.writeFileSync(
      path.join(root, "src/worker/html.generated.js"),
      Object.entries(exports).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};\n`).join("")
    );
    console.log(`Built ToolDrawer UI bundle: ${(html.length / 1024).toFixed(1)} KB (hash: ${hash})`);
    console.log(`Standalone: ${(standalone.length / 1024).toFixed(1)} KB`);
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runBuild();
}
