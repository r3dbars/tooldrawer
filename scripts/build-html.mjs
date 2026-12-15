import { compactChat } from "./compact-chat.mjs";
import { toolWordmark, iconSvg, markSvg, tagline } from "../src/brand.js";
import { receipt } from "../src/tools/formats.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { deepStrictEqual } from "node:assert";
import { minify } from "terser";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// Stable client source fingerprint. A retained panel can outlive its serving Worker.
const digest = crypto.createHash("sha256");
const sources = ["src/tools", "src/ui"].flatMap(dir =>
  fs.readdirSync(path.join(root,dir), {recursive:true}).map(name => dir + "/" + name));
for (const file of [...sources, "src/edition.js", "src/brand.js", "src/tagline.js", "src/worker/catalog.js",
  "scripts/build-html.mjs", "scripts/compact-chat.mjs", "package-lock.json"].sort()) {
  if (/\.(?:m?js|html|css|json)$/.test(file))
    digest.update(file).update("\0").update(fs.readFileSync(path.join(root,file))).update("\0");
}
const appBuild = digest.digest("hex").slice(0,12);
const tpl = fs.readFileSync(path.join(root, "src/ui/template.html"), "utf8");
const styles = ["studio.css", "tape-keys.css"].map(file => fs.readFileSync(path.join(root, "src/ui", file), "utf8")).join("\n");
// Chat resources must be self-contained. Website routes share cached CSS and JavaScript.
const css = (tpl.match(/<style>([\s\S]*?)<\/style>/)[1] + "\n" + styles).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]+/gm, "");
const ui = file => fs.readFileSync(path.join(root, "src/ui", file), "utf8");
const samples = [["Sun Grove","06/12/26","Lemons","12.50"],["Ice House","06/13/26","Ice","4.00"],["Cup Shop","06/14/26","Cups","8.25"]];
const rows = samples.map(([shop,date,item,total]) => receipt({name:item+".txt",text:[shop,date,item,"TOTAL "+total].join("\n")}));
const storyHtml = ui("story.html")
  .replace("{{tagline}}", () => tagline)
  .replaceAll("{{drawer-t}}", () => markSvg)
  .replaceAll("{{app-icon}}", () => iconSvg.replace("<svg ", '<svg class="app-t" '))
  .replaceAll("{{count}}", String(TOOLS_CATALOG.filter(t=>t.status==="live").length))
  .replace("{{rows}}", () => JSON.stringify(rows))
  .replaceAll("{{receipts}}", samples.map(([shop,date,item,total]) => `<div class="slip"><strong>${shop}</strong><span>${date}</span><b>${item}</b><span>TOTAL ${total}</span><i></i></div>`).join(""))
  .replace(/{{icon:(.*?)}}/g, (_,name)=>fs.readFileSync(path.join(root,"public/art/apps",name+".svg"),"utf8").replace("<svg ", '<svg aria-hidden="true" '));
const homeCSS = [ui("story.css"),ui("minimal.css")].join("\n");
// Cache the outlined logo once with tool styles. Embedded cards use the compact T.
const siteCss = css + "\n" + ui("guides.css") +
  `\n.tb-brand{background:url("data:image/svg+xml,${encodeURIComponent(toolWordmark)}") no-repeat left center/contain}`;
const version = crypto.createHash("sha256").update(siteCss).digest("hex").slice(0, 12);
const guideJs = fs.readFileSync(path.join(root, "dist/guides.js"), "utf8");
const guideVersion = crypto.createHash("sha256").update(guideJs).digest("hex").slice(0, 12);
// Remove indentation before markup in multiline UI templates. Keep the
// whitespace separating inline elements and hash exactly what we serve.
const compactMarkup = text => text.replace(/\n[ \t]+(?=<)/g, "\n");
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
const compactManifest = {
  name: "compact-model-manifest",
  setup(build) {
    // The app picker never displays the server's sample prompts.
    build.onLoad({filter: /\/(drawers|workflow-list)\.js$/}, async ({path}) => ({
      contents: (await fs.promises.readFile(path,"utf8")).replace("    examplePrompt,", ""),
      loader: "js",
    }));
    build.onLoad({filter: /\/model-files\.json$/}, async ({path}) => {
      const modelFiles = JSON.parse(await fs.promises.readFile(path, "utf8"));
      const packed = structuredClone(modelFiles);
      for (const {files} of Object.values(packed)) {
        for (const [name, {bytes, parts, sha256}] of Object.entries(files)) {
          files[name] = [bytes, parts];
          if (parts.length !== 1) files[name].push(Buffer.from(sha256, "hex").toString("base64"));
        }
      }
      deepStrictEqual(expandManifest(structuredClone(packed)), modelFiles);
      return {contents: `export default (${expandManifest})(${JSON.stringify(packed)})`, loader: "js"};
    });
  },
};
// Bundle only the chunks for this build, without scanning stale files in dist.
const site = await Bun.build({
  entrypoints: [path.join(root,"src/ui/standalone.js")],
  plugins: [compactManifest],
  target: "browser", minify: true, splitting: true, write: false, define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
});
const voiceEngine = await Bun.build({
  entrypoints: [path.join(root, "src/ui/voice-engine.js")], target: "browser", minify: true, write: false,
});
if (!voiceEngine.success) throw new AggregateError(voiceEngine.logs, "Voice engine build failed");
const engineJs = await voiceEngine.outputs[0].text();
const enginePath = "/voice-engine-" + crypto.createHash("sha256").update(engineJs).digest("hex").slice(0, 12) + ".js";
const localVoice = await Bun.build({
  entrypoints: [path.join(root, "src/tools/kokoro-js/worker.js")], target: "browser", minify: true, write: false,
});
if (!localVoice.success) throw new AggregateError(localVoice.logs, "Local voice worker build failed");
const localJs = await localVoice.outputs[0].text();
const localPath = "/kokoro-local-" + crypto.createHash("sha256").update(localJs).digest("hex").slice(0, 12) + ".js";
const chunks = { [enginePath]: engineJs, [localPath]: localJs };
const entry = site.outputs.find(o => o.kind === "entry-point");
// Compress the entry before hashing it. Keep Bun's content-addressed chunks intact.
const entrySource = compactMarkup(await entry.text()).replace("__GUIDE_VERSION__", guideVersion);
const js = compactChat((await minify(entrySource, { module: true, ecma: 2022, compress: { passes: 3 } })).code, "module");
for (const chunk of site.outputs) {
  if (chunk.kind === "chunk") chunks["/" + path.basename(chunk.path)] = await chunk.text();
}
const jsVersion = crypto.createHash("sha256").update(js).digest("hex").slice(0, 12);
const home = fs.readFileSync(path.join(root, "dist/home.js"), "utf8").replace(/<\/script/gi, "<\\/script");

const shell = compactMarkup(tpl)
  .replaceAll("<!--BRAND_MARK-->", () => iconSvg);
const styleTag = /<style>[\s\S]*?<\/style>/;
// Keep chat resources self-contained without making the host transfer the
// full stylesheet as JSON. Older webviews can request the same versioned CSS.
// Compress only the embedded copy. Preserve strings and selector whitespace.
const embeddedCss = css.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\s*([{},;])\s*/g,
  (match, delimiter) => delimiter ?? match);
const packed = gzipSync(embeddedCss, { level: 9 }).toString("base64");
// Remove literal schema descriptions only inside the pinned client SDK.
// Keep validation and all server-side tool descriptions unchanged.
async function chatSource(define) {
  const bundle = await Bun.build({
    entrypoints: [path.join(root, "src/ui/embedded.js")],
    target: "browser", minify: true, write: false, define: {...define, __APP_BUILD__: JSON.stringify(appBuild)},
    plugins: [compactManifest, {
      name: "compact-mcp-client",
      setup(build) {
        build.onLoad({ filter: /@modelcontextprotocol\/ext-apps\/dist\/src\/app\.js$/ }, async ({ path }) => {
          const js = await fs.promises.readFile(path, "utf8");
          return { contents: js.replace(/\.describe\((?:"(?:[^"\\]|\\.)*"|\x60(?:[^\x60$\\]|\\.)*\x60)\)/g, ""), loader: "js" };
        });
      },
    }],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "Chat bundle failed");
  return compactMarkup(await bundle.outputs[0].text());
}
// Let the inline stylesheet finish before starting the host's size observer.
// Otherwise it publishes the height of the unstyled page to the chat first.
const makeHtml = source => shell
  .replace(styleTag, () => `<style id="app-style">body{visibility:hidden}</style>
<script>
const toolDrawerStyles = (async () => {
  const style = document.getElementById("app-style");
  try {
    const bytes = Uint8Array.from(atob("${packed}"), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    style.textContent = await new Response(stream).text();
  } catch {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://tooldrawer.app/tools.css?v=${version}";
    await new Promise(resolve => {
      link.onload = link.onerror = resolve;
      document.head.append(link);
    });
    style.remove();
  }
})();
</script>`)
  .replace("/*__INLINE_APP_JS__*/", () => `toolDrawerStyles.then(() => {
${source.replace("__KOKORO_JS_PATH__", localPath).replace("__KOKORO_JS_HASH__", crypto.createHash("sha256").update(localJs).digest("base64"))}
});`);
// A final compression pass keeps both self-contained chat resources under
// the host payload budget. The website and chat share the same interaction code.
// Only shorten private implementation fields of the bundled MCP client.
// Keep transport events, JSON-RPC fields (especially _meta) and public APIs intact.
const sdkFields = /^_(?:request[A-Z]|notification[A-Z]|responseHandlers|progressHandlers|timeoutInfo|pendingDebounced|negotiated|instrumentation|supportedProtocol|shouldDrop|outbound|envelopeOutbound|resolve[A-Z]|getRequest|withMiddleware|setupTimeout|resetTimeout|cleanupTimeout|startInbound|startOutbound|sendNotification|isAccepted|operationSession|wrapHandler|middlewareFor|eventSlots|ensureEventSlot|appCapabilities|hostCapabilities|hostContext|registered|initializedSent|assert[A-Z]|everHadListener|toolHandlers|acceptedResult|extensionMiddleware|customSchema|transport$)/;
const chatHtml = async source => makeHtml(compactChat((await minify(source, {
  ecma: 2022, toplevel: true, compress: { passes: 3 },
  mangle: { properties: { regex: sdkFields } },
})).code));
const html = await chatHtml(await chatSource({}));
const directoryHtml = await chatHtml(await chatSource({ __DIRECTORY_BUILD__: "true" }));
const directoryHash = crypto.createHash("sha256").update(directoryHtml).digest("hex").slice(0, 8);
const standalone = shell
  .replace(/>\n(?=<\/?(?:div|section|header|button|svg|footer)\b)/g, ">")
  .replace("</head>", '<link rel="icon" href="/favicon.png"></head>')
  .replace(styleTag, () => `<link rel="stylesheet" href="/tools.css?v=${version}">
<script type="module" src="/tools.js?v=${jsVersion}"></script>`)
  .replace(/<script>\s*\/\*__INLINE_APP_JS__\*\/\s*<\/script>/, "");
const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

fs.writeFileSync(
  path.join(root, "src/worker/html.generated.js"),
  `export const APP_BUILD = ${JSON.stringify(appBuild)};\nexport const ENGINE_PATH = ${JSON.stringify(enginePath)};\nexport const DIRECTORY_HTML = ${JSON.stringify(directoryHtml)};\nexport const DIRECTORY_HASH = ${JSON.stringify(directoryHash)};\nexport const CHUNKS = ${JSON.stringify(chunks)};\nexport const GUIDE_JS = ${JSON.stringify(guideJs)};\nexport const GUIDE_VERSION = ${JSON.stringify(guideVersion)};\nexport const STORY_HTML = ${JSON.stringify(storyHtml)};\nexport const HOME_CSS = ${JSON.stringify(homeCSS)};\nexport const HOME_VERSION = ${JSON.stringify(crypto.createHash("sha256").update(homeCSS+home).digest("hex").slice(0,12))};\nexport const CLIENT_JS = ${JSON.stringify(home)};\nexport const TOOLS_JS = ${JSON.stringify(js)};\nexport const JS_VERSION = ${JSON.stringify(jsVersion)};\nexport const TOOLS_CSS = ${JSON.stringify(siteCss)};\nexport const CSS_VERSION = ${JSON.stringify(version)};\nexport const UI_HASH = ${JSON.stringify(hash)};\nexport const UI_HTML = ${JSON.stringify(html)};\nexport const STANDALONE_HTML = ${JSON.stringify(standalone)};\n`
);
console.log(`Built ToolDrawer UI bundle: ${(html.length / 1024).toFixed(1)} KB (hash: ${hash})`);
console.log(`Standalone: ${(standalone.length / 1024).toFixed(1)} KB`);
