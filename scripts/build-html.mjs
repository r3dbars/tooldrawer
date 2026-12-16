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

// The focused directory resource hides the page with display:none instead of
// visibility:hidden while its packed stylesheet decodes, so the browser skips
// laying out and shaping the unstyled markup. It also decodes base64 without a
// per-byte callback. Both rules are gone before the first visible frame.
export function fastStyleLoader(html) {
  const swaps = [
    ['<style id="app-style">body{visibility:hidden}</style>', '<style id="app-style">body{display:none}</style>'],
    ['new Blob([Uint8Array.from(atob("', 'new Blob([(b=>{const u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u})(atob("'],
    ['"),c=>c.charCodeAt(0))])', '"))])'],
  ];
  for (const [from, to] of swaps) {
    if (!html.includes(from)) throw new Error("Directory style loader no longer matches: " + from);
    html = html.replace(from, () => to);
  }
  return html;
}

// Single-block models repeat the same digest in hex and base64. Ship it
// once and verify the expanded manifest against every field at build time.
function expandManifest(manifest) {
  for (const {files} of Object.values(manifest)) {
    for (const [name, [bytes, parts, digest]] of Object.entries(files)) {
      const sha256 = Array.from(atob(digest || parts[0]), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
      files[name] = {bytes, parts, sha256};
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

async function runBuild() {
  // Stable client source fingerprint. A retained panel can outlive its serving Worker.
  const digest = crypto.createHash("sha256");
  const sources = ["src/tools", "src/ui"].flatMap(dir =>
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
    const packedManifestCache = new Map();
    function buildPackedManifest(subset, key) {
      if (packedManifestCache.has(key)) return packedManifestCache.get(key);
      const packed = structuredClone(subset);
      for (const {files} of Object.values(packed)) {
        for (const [name, {bytes, parts, sha256}] of Object.entries(files)) {
          files[name] = [bytes, parts];
          if (parts.length !== 1) files[name].push(Buffer.from(sha256, "hex").toString("base64"));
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
            build.onLoad({ filter: /\/(drawers|workflow-list)\.js$/ }, async ({ path: p }) => ({
              contents: (await fs.promises.readFile(p, "utf8")).replace("    examplePrompt,", ""),
              loader: "js",
            }));
          }
          build.onLoad({ filter: /\/model-files\.json$/ }, () => ({ contents, loader: "js" }));
        },
      };
    }

    const compactManifest = manifestPlugin(modelFilesRaw, "all");
    const kokoroOnlyModels = { "Kokoro-82M-v1.0-ONNX": modelFilesRaw["Kokoro-82M-v1.0-ONNX"] };
    const kokoroManifest = manifestPlugin(kokoroOnlyModels, "kokoro", { stripExamplePrompt: false });
    // kokoro-js/worker.js only reads Kokoro file byte lengths and sha256 digests.
    const kokoroLocalFiles = Object.fromEntries(
      Object.entries(modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files)
        .map(([name, { bytes, sha256 }]) => [name, { bytes, sha256 }])
    );
    for (const [name, entry] of Object.entries(kokoroLocalFiles)) {
      deepStrictEqual(entry, {
        bytes: modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[name].bytes,
        sha256: modelFilesRaw["Kokoro-82M-v1.0-ONNX"].files[name].sha256,
      });
    }
    const kokoroLocalManifest = manifestPlugin(null, "kokoro-local", {
      stripExamplePrompt: false,
      customContents: `export default ${JSON.stringify({ "Kokoro-82M-v1.0-ONNX": { files: kokoroLocalFiles } })}`,
    });

    // Remove literal schema descriptions and mark unreferenced Zod constructors
    // pure inside the pinned client SDK. Keep all active validation and server-side
    // tool descriptions unchanged.
    const describeRe = /\.describe\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60$\\]|\\.)*\x60)\)/g;
    const pureExtAppsZodRe = /(?<![\w$])(Q\.(?:object|looseObject|strictObject|union|discriminatedUnion|intersection|literal|string|number|boolean|record|array|any|unknown|enum|tuple|bigint|null|undefined|void|never|custom|lazy|preprocess|coerce))\(/g;    const dirSet = new Set(directoryIds);
    const anyInDir = ids => ids.some(id => dirSet.has(id));
    const dirModels = {};
    if (anyInDir(["voice", "audiobook", "listening-queue"])) dirModels["Kokoro-82M-v1.0-ONNX"] = modelFilesRaw["Kokoro-82M-v1.0-ONNX"];
    if (dirSet.has("transcribe")) dirModels["moonshine-tiny-ONNX"] = modelFilesRaw["moonshine-tiny-ONNX"];
    if (anyInDir(["cutout", "product-photos"])) dirModels["ormbg-ONNX"] = modelFilesRaw["ormbg-ONNX"];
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
        build.onLoad({ filter: /\/src\/tools\/registry\.js$/ }, async ({ path: p }) => {
          let src = await fs.promises.readFile(p, "utf8");
          if (!dirSet.has("voice")) {
            src = src
              .replace(/^import \{ createVoiceTool \} from "\.\/voice\.js";\n/m, "")
              .replace("mount: createVoiceTool,", "mount: null,");
          }
          return { contents: src, loader: "js" };
        });
        build.onLoad({ filter: /\/src\/tools\/studio\.js$/ }, async ({ path: p }) => {
          let src = await fs.promises.readFile(p, "utf8");
          if (!anyInDir(["attention", "charts", "grab", "whiteboard", "takes"])) {
            src = src.replace('if (tool.visual) return (await import("./visual.js")).runVisual(ctx, file);', "");
          }
          if (!anyInDir(["upscale", "trace", "erase"])) {
            src = src.replace('const photo = await import("./photos.js");', "const photo = null;");
          }
          if (!dirSet.has("dumpling")) {
            src = src
              .replace(/^import \{ sticker \} from "\.\/sticker\.js";\n/m, "")
              .replace('case "dumpling": return sticker(ctx, file, sample);', "");
          }
          if (!anyInDir(["clean-audio", "caption", "clip", "audiobook"])) {
            src = src
              .replace(/^import \{ soundTool, narrate \} from "\.\/sound\.js";\n/m, "")
              .replace('import { documentTool, bookInput } from "./documents.js";', 'import { documentTool } from "./documents.js";')
              .replace("return bookInput(ctx, file, narrate);", "")
              .replace("return soundTool(ctx, file);", "");
          }
          if (!dirSet.has("cutout")) {
            src = src
              .replace(/^import \{ cutout \} from "\.\/local-vision\.js";\n/m, "")
              .replace("return cutout(ctx, file);", "");
          }
          return { contents: src, loader: "js" };
        });
        build.onLoad({ filter: /\/src\/tools\/workflow-text\.js$/ }, async ({ path: p }) => {
          let src = await fs.promises.readFile(p, "utf8");
          if (!dirSet.has("listening-queue")) {
            src = src
              .replace(/^import \{ narrate \} from "\.\/sound\.js";\n/m, "")
              .replace(/return narrate\([^)]*\);/, "");
          }
          return { contents: src, loader: "js" };
        });
        build.onLoad({ filter: /\/src\/tools\/workflows\.js$/ }, async ({ path: p }) => {
          let src = await fs.promises.readFile(p, "utf8");
          if (!dirSet.has("edit-audio")) {
            src = src
              .replace(/^import \{ editSample, sampleRate \} from "\.\/edit-sample\.js";\n/m, "")
              .replace("const [take] = await editSample(await response.arrayBuffer());", "const [take] = [];")
              .replace("encodeWav([take], sampleRate)", "new ArrayBuffer(0)");
          }
          if (!anyInDir(["speaker-turns", "bleep", "clip-proof", "edit-audio", "find-sound", "translate-subtitles"])) {
            src = src
              .replace(/^import \{ audioWorkflow, subtitlesWorkflow \} from "\.\/workflow-audio\.js";\n/m, "")
              .replace("return audioWorkflow(ctx, files[0]);", "")
              .replace("return subtitlesWorkflow(ctx, files[0]);", "");
          }
          if (!anyInDir(["searchable-pdf", "handwriting", "blur-faces", "product-photos"])) {
            src = src
              .replace('import { images, forms, formSample, searchable } from "./workflow-images.js";', 'import { forms, formSample } from "./workflow-images.js";')
              .replace("return searchable(ctx, files);", "")
              .replace("return images(ctx, files);", "");
          }
          return { contents: src, loader: "js" };
        });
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

    const buildChat = (define) => {
      const focused = define.__DIRECTORY_BUILD__ === "true";
      return Bun.build({
        entrypoints: [path.join(root, "src/ui/embedded.js")],
        target: "browser", minify: true, write: false,
        define: { ...define, __SITE_BUILD__: "undefined", __APP_BUILD__: JSON.stringify(appBuild) },
        plugins: [focused ? dirManifest : compactManifest, compactMcpClient, ...(focused ? [directoryPrune] : [])],
      });
    };

    // Launch all five Bun builds concurrently while preparing CSS/HTML assets on the main thread.
    const buildsPromise = Promise.all([
      Bun.build({
        entrypoints: [path.join(root, "src/ui/standalone.js")],
        plugins: [compactManifest],
        target: "browser", minify: true, splitting: true, write: false,
        define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/ui/voice-engine.js")],
        plugins: [kokoroManifest],
        target: "browser", minify: true, write: false,
      }),
      Bun.build({
        entrypoints: [path.join(root, "src/tools/kokoro-js/worker.js")],
        plugins: [kokoroLocalManifest],
        target: "browser", minify: true, write: false,
      }),
      buildChat({}),
      buildChat({ __DIRECTORY_BUILD__: "true" }),
    ]);

    const ui = file => fs.readFileSync(path.join(root, "src/ui", file), "utf8");
    const tpl = ui("template.html");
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
    const { toolStyles, ...design } = await siteAssets(ui, minifyCss, appBuild);
    const homeCSS = minifyCss(["story.css","minimal.css","atelier/tour.css","atelier/showcase.css"].map(ui).join("\n"));
    const theme = minifyCss(["apps", "transport", "library"].map(n => ui("atelier/" + n + ".css")).join("\n"))
      .replace(/\.standalone(?![\w-])/g, ".td-theme");
    const siteCss = css + minifyCss(ui("guides.css")) + theme.replaceAll(".td-theme", ":is(.td-theme,.standalone)") + design.name + minifyCss(ui("atelier/guides.css")) + toolStyles;
    const version = crypto.createHash("sha256").update(siteCss).digest("hex").slice(0, 12);
    const styleTag = /<style>[\s\S]*?<\/style>/;
    const shell = compactHtml(tpl.replace(styleTag, "<style></style>"))

      .replace('aria-label="ToolDrawer home"></a>', () => 'aria-label="ToolDrawer home">' + siteName + '</a>')
      .replace('content="#fffaf0"', 'content="#ffffff"')
      .replaceAll("<!--BRAND_MARK-->", () => iconSvg);
    // Keep chat resources self-contained without making the host transfer the
    // full stylesheet as JSON. Older webviews can request the same versioned CSS.
    const packed = gzipSync(css + theme, { level: 9 }).toString("base64");
    // Let the inline stylesheet finish before starting the host's size observer.
    // Otherwise it publishes the height of the unstyled page to the chat first.
    // Keep the unstyled page out of layout entirely, and decode the payload
    // with a plain loop instead of a per-byte callback.
    const embeddedShell = shell.replace("<body>", '<body class="td-theme">')
      .replace("<!--TOOL_GUIDE-->", "")
      .replace(styleTag, () => `<style id="app-style">body{display:none}</style><script>const toolDrawerStyles=(async()=>{const s=document.getElementById("app-style");try{const b=atob("${packed}"),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);s.textContent=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text()}catch{const l=document.createElement("link");l.rel="stylesheet";l.href="https://tooldrawer.app/tools.css?v=${version}";await new Promise(r=>{l.onload=l.onerror=r;document.head.append(l)});s.remove()}})();</script>`);

    const guideRaw = compactMarkup(fs.readFileSync(path.join(root, "dist/guides.js"), "utf8"));
    const homeRaw = compactMarkup(fs.readFileSync(path.join(root, "dist/home.js"), "utf8"));

    const [site, voiceEngine, localVoice, uiChatBundle, dirChatBundle] = await buildsPromise;
    if (!site.success) throw new AggregateError(site.logs, "Site bundle failed");
    if (!voiceEngine.success) throw new AggregateError(voiceEngine.logs, "Voice engine build failed");
    if (!localVoice.success) throw new AggregateError(localVoice.logs, "Local voice worker build failed");
    if (!uiChatBundle.success) throw new AggregateError(uiChatBundle.logs, "Chat bundle failed");
    if (!dirChatBundle.success) throw new AggregateError(dirChatBundle.logs, "Directory chat bundle failed");

    const entry = site.outputs.find(o => o.kind === "entry-point");
    const siteChunks = site.outputs.filter(o => o.kind === "chunk");
    const [engineRaw, localRaw, entryRaw, uiChatRaw, dirChatRaw, ...chunkRaws] = await Promise.all([
      voiceEngine.outputs[0].text(),
      localVoice.outputs[0].text(),
      entry.text(),
      uiChatBundle.outputs[0].text(),
      dirChatBundle.outputs[0].text(),
      ...siteChunks.map(c => c.text()),
    ]);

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
      { id: "home", code: homeRaw, options: topOpts, keepSmaller: true, weight: homeRaw.length },
      { id: "guide", code: guideRaw, options: modOpts, keepSmaller: true, weight: guideRaw.length },
      { id: "engine", code: compactMarkup(engineRaw), options: modOpts, keepSmaller: true, weight: engineRaw.length },
      { id: "local", code: compactMarkup(localRaw), options: topOpts, keepSmaller: true, weight: localRaw.length },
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
      ...topOpts, mangle: { properties: { regex: sdkFields } },
    })).code);

    await Promise.all(workerPromises);

    const guideJs = outMap.get("guide");
    const guideVersion = crypto.createHash("sha256").update(guideJs).digest("hex").slice(0, 12);
    const engineJs = outMap.get("engine");
    const enginePath = "/voice-engine-" + crypto.createHash("sha256").update(engineJs).digest("hex").slice(0, 12) + ".js";
    const localJs = outMap.get("local");
    const localPath = "/kokoro-local-" + crypto.createHash("sha256").update(localJs).digest("hex").slice(0, 12) + ".js";
    const localHash = crypto.createHash("sha256").update(localJs).digest("base64");
    const chunks = { [enginePath]: engineJs, [localPath]: localJs };
    for (const chunk of siteChunks) {
      const name = "/" + path.basename(chunk.path);
      chunks[name] = outMap.get("chunk:" + name);
    }
    const js = compactChat(outMap.get("tools"), "module").replace("__GUIDE_VERSION__", guideVersion);
    const jsVersion = crypto.createHash("sha256").update(js).digest("hex").slice(0, 12);
    const home = outMap.get("home").replace(/<\/script/gi, "<\\/script");

    // Initialize the modules immediately. src/ui/embedded.js waits for the
    // stylesheet before it builds the panel. Wrap the bundle in a
    // parenthesized function so V8 compiles it once, without a separate
    // pre-parse, and keeps its names off the window.
    const makeHtml = source => embeddedShell
      .replace("/*__INLINE_APP_JS__*/", () => `(function(){${source.replace("__KOKORO_JS_PATH__", localPath).replace("__KOKORO_JS_HASH__", localHash)}})();`);
    const html = makeHtml(uiChatCode);
    const directoryHtml = fastStyleLoader(makeHtml(outMap.get("dirChat")));
    const directoryHash = crypto.createHash("sha256").update(directoryHtml).digest("hex").slice(0, 8);
    const standalone = shell
      .replace("</head>", '<link rel="icon" href="/favicon.png"></head>')
      .replace(styleTag, () => `<link rel="stylesheet" href="/tools.css?v=${version}"><script type="module" src="/tools.js?v=${jsVersion}"></script>`)
      .replace(/<script>\s*\/\*__INLINE_APP_JS__\*\/\s*<\/script>/, "");
    const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

    fs.writeFileSync(
      path.join(root, "src/worker/html.generated.js"),
      `export const DESIGN = ${JSON.stringify(design)};\nexport const APP_BUILD = ${JSON.stringify(appBuild)};\nexport const ENGINE_PATH = ${JSON.stringify(enginePath)};\nexport const DIRECTORY_HTML = ${JSON.stringify(directoryHtml)};\nexport const DIRECTORY_HASH = ${JSON.stringify(directoryHash)};\nexport const CHUNKS = ${JSON.stringify(chunks)};\nexport const GUIDE_JS = ${JSON.stringify(guideJs)};\nexport const GUIDE_VERSION = ${JSON.stringify(guideVersion)};\nexport const STORY_HTML = ${JSON.stringify(storyHtml)};\nexport const HOME_CSS = ${JSON.stringify(homeCSS)};\nexport const HOME_VERSION = ${JSON.stringify(crypto.createHash("sha256").update(homeCSS+home).digest("hex").slice(0,12))};\nexport const CLIENT_JS = ${JSON.stringify(home)};\nexport const TOOLS_JS = ${JSON.stringify(js)};\nexport const JS_VERSION = ${JSON.stringify(jsVersion)};\nexport const TOOLS_CSS = ${JSON.stringify(siteCss)};\nexport const CSS_VERSION = ${JSON.stringify(version)};\nexport const UI_HASH = ${JSON.stringify(hash)};\nexport const UI_HTML = ${JSON.stringify(html)};\nexport const STANDALONE_HTML = ${JSON.stringify(standalone)};\n`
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
