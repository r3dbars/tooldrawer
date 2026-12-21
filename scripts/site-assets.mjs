import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minify } from "terser";
import { iconLinks, siteName, wordmarkSvg } from "../src/brand.js";
import { siteTools } from "../src/worker/site-tools.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha12 = text => crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
const INITIAL_SYMBOL_IDS = new Set([
  "voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube", "spreadsheet", "clip", "redact",
]);

// Keep presentation assets in the same versioned build as the tool bundles.
export async function siteAssets(ui, minifyCss, appBuild, compactHtml = s => s, panel = {}) {
  const read = file => ui("atelier/" + file);
  const readPublic = file => fs.readFileSync(path.join(root, "public", file), "utf8");
  const css = (...names) => minifyCss(names.map(name => read(name + ".css")).join("\n"));
  const script = async name => (await minify(read(name + ".client.js"), { ecma: 2022, compress: { passes: 2 } })).code;
  const craft = (...names) => minifyCss(names.map(name => ui("craft/" + name + ".css")).join("\n"));
  const base = craft("tokens", "common", "skip");

  // Combine page.js (with bridge.js + driver.js) and chat-search.js into one
  // versioned, immutable module so `/` loads a single minified homepage script.
  const chatEntryPath = path.join(root, "dist/.in-chat-entry.js");
  fs.mkdirSync(path.join(root, "dist"), { recursive: true });
  fs.writeFileSync(
    chatEntryPath,
    `import "../public/in-chat/page.js";\nimport "../src/ui/atelier/chat-search.js";\n`
  );

  // public/in-chat/drawer.js imports the site ranking as "./rank.js": its versioned
  // bundle, loaded when the story reaches the drawer, carries src/ui/atelier/rank.client.js.
  const rankPath = fileURLToPath(new URL("../src/ui/atelier/rank.client.js", import.meta.url));
  const siteRank = {
    name: "site-rank",
    setup(b) {
      b.onResolve({ filter: /^\.\/rank\.js$/ }, args =>
        path.dirname(args.importer) === path.join(root, "public/in-chat") ? { path: rankPath } : undefined);
    },
  };

  const [build, inChatBuild] = await Promise.all([
    Bun.build({
      entrypoints: ["atelier/chat-search.js", "atelier/home.client.js", "atelier/start.client.js", "craft/pages.js"].map(p =>
        fileURLToPath(new URL("../src/ui/" + p, import.meta.url))
      ),
      target: "browser", minify: true, write: false,
      define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
    }),
    Bun.build({
      entrypoints: [chatEntryPath, path.join(root, "public/in-chat/add-to-ai.js"), path.join(root, "public/in-chat/drawer.js")],
      target: "browser", minify: true, write: false,
      plugins: [siteRank],
      define: {
        __SITE_BUILD__: "true",
        __STORY_SHELL__: "true",
        __APP_BUILD__: JSON.stringify(appBuild),
        __PANEL_HTML__: JSON.stringify(panel.panelFrameHtml || ""),
        __PANEL_TOOL_CHUNKS__: JSON.stringify(panel.panelToolChunks || null),
      },
    }),
  ]);
  if (!build.success) throw new AggregateError(build.logs, "Homepage bundle failed");
  if (!inChatBuild.success) throw new AggregateError(inChatBuild.logs, "In-chat bundle failed");

  const bundle = async file => (await build.outputs.find(o => o.path.endsWith("/" + file)).text()).replace(/<\/script/gi, "<\\/script");
  const inChatOut = async file => inChatBuild.outputs.find(o => o.path.endsWith("/" + file)).text();

  const [inChatPageRaw, inChatAddRaw, inChatDrawerRaw, pagesClientRaw] = await Promise.all([
    inChatOut(".in-chat-entry.js"),
    inChatOut("add-to-ai.js"),
    inChatOut("drawer.js"),
    bundle("pages.js"),
  ]);
  const modTerser = { module: true, ecma: 2022, compress: { passes: 2 } };
  const [inChatPageMin, inChatAddMin, inChatDrawerMin, pagesClientMin] = await Promise.all([
    minify(inChatPageRaw, modTerser),
    minify(inChatAddRaw, modTerser),
    minify(inChatDrawerRaw, modTerser),
    minify(pagesClientRaw, modTerser),
  ]);
  const inChatPageJs = inChatPageMin.code.length < inChatPageRaw.length ? inChatPageMin.code : inChatPageRaw;
  const inChatAddJs = inChatAddMin.code.length < inChatAddRaw.length ? inChatAddMin.code : inChatAddRaw;
  const inChatDrawerJs = inChatDrawerMin.code.length < inChatDrawerRaw.length ? inChatDrawerMin.code : inChatDrawerRaw;
  const pagesClient = pagesClientMin.code.length < pagesClientRaw.length ? pagesClientMin.code : pagesClientRaw;
  const inChatPageVersion = sha12(inChatPageJs);
  const inChatAddVersion = sha12(inChatAddJs);
  const inChatDrawerVersion = sha12(inChatDrawerJs);
  const pagesJsVersion = sha12(pagesClient);

  // Inline critical homepage CSS to eliminate all 3 render-blocking stylesheet round-trips.
  // Keep non-critical drag/drop & review-dock rules in deferred, immutable /in-chat/page.css.
  const rawPageCss = readPublic("in-chat/page.css");
  const rawOpeningCss = readPublic("in-chat/opening.css");
  const rawSearchCss = readPublic("in-chat/search.css");
  const deferredRules = [];
  const stripRules = (text, re) => text.replace(re, match => { deferredRules.push(match); return ""; });
  const criticalPageCss = stripRules(
    rawPageCss,
    /^(?:\.catch[^\n]*|html\.dragging[^\n]*|\.frame\.took[^\n]*|#dropNote[^\n]*)$/gm
  );
  const criticalOpeningCss = stripRules(rawOpeningCss, /^\.motion-review[^\n]*$/gm);
  const inChatInlineCss = minifyCss(criticalPageCss + "\n" + criticalOpeningCss + "\n" + rawSearchCss);
  const inChatDeferredCss = minifyCss(deferredRules.join("\n"));
  const inChatCssVersion = sha12(inChatDeferredCss);
  // The drawer's finder styles load with the drawer, not with the page.
  const inChatDrawerCss = minifyCss(readPublic("in-chat/drawer.css"));
  const inChatDrawerCssVersion = sha12(inChatDrawerCss);

  // The homepage only needs icons for the featured tools.
  const allSymbols = Object.entries(JSON.parse(read("icons.json"))).map(([id, svg]) => [
    id,
    svg.replace("<svg ", '<symbol id="tool-' + id + '" ').replace('width="18" height="18"', "").replace("</svg>", "</symbol>"),
  ]);
  const initialSymbols = allSymbols.filter(([id]) => INITIAL_SYMBOL_IDS.has(id)).map(([, s]) => s).join("");
  const inChatSearchDataJs = `export const tools=${JSON.stringify(siteTools)};`;
  const inChatSearchDataVersion = sha12(inChatSearchDataJs);

  const name = css("mark");
  // The opening is one block: the chosen scene, then the player that runs it.
  const opening = (await minify("{" + read("opening-scene.js") + "\n" + read("opening.client.js") + "}", { ecma: 2022, compress: { passes: 2 } })).code;
  const signature = read("signature.svg").replace(/<!--[\s\S]*?-->/g, "") +
    "<script>" + await script("signature") + "</script>";
  const shared = name + css("signature");
  const legacy = read("home.html");
  const dialog = compactHtml(
    legacy.slice(legacy.indexOf('<dialog id="find"'), legacy.indexOf('<dialog id="addModal"'))
  ).replace('<dialog id="find"', `<dialog id="find" data-src="/in-chat/search-data.js?v=${inChatSearchDataVersion}"`);
  const tumble = '<template id="tumble">' + compactHtml(read("tumble.svg")) + '</template><script>' + await script("tumble") + "</script>";

  const stylesBlock =
    `<link rel="modulepreload" href="/in-chat/page.js?v=${inChatPageVersion}">` +
    `<style>${inChatInlineCss}</style>` +
    `<link rel="stylesheet" href="/in-chat/page.css?v=${inChatCssVersion}" media="print" onload="this.media='all'">` +
    `<noscript><link rel="stylesheet" href="/in-chat/page.css?v=${inChatCssVersion}"></noscript>`;

  const chat = compactHtml(read("in-chat.html").replace(/<!--\s*=====[\s\S]*?-->/g, ""))
    .replace("<!--styles-->", () => stylesBlock)
    .replace("<!--symbols-->", () => initialSymbols)
    .replace("<!--motion-->", () => tumble)
    .replace("<!--wordmark-->", () => wordmarkSvg)
    .replace("<!--add-src-->", () => `/in-chat/add-to-ai.js?v=${inChatAddVersion}`)
    .replace("<!--drawer-src-->", () => `/in-chat/drawer.js?v=${inChatDrawerVersion}`)
    .replace("<!--drawer-css-->", () => `/in-chat/drawer.css?v=${inChatDrawerCssVersion}`)
    .replace("<!--search-->", () => dialog)
    .replace("<!--scripts-->", () => `<script type="module" src="/in-chat/page.js?v=${inChatPageVersion}"></script>`);
  const body = legacy
    .replace("<!--motion-->", () => "<script>" + opening + "</script>")
    .replace("<!--wordmark-->", () => siteName)
    .replace("<!--signature-->", () => signature);

  const startClient = await bundle("start.client.js");
  const startVersion = sha12(startClient);
  const assets = {
    "/start.js": { version: startVersion, data: startClient, type: "js" },
    "/in-chat/page.js": { version: inChatPageVersion, data: inChatPageJs, type: "js" },
    "/in-chat/add-to-ai.js": { version: inChatAddVersion, data: inChatAddJs, type: "js" },
    "/in-chat/page.css": { version: inChatCssVersion, data: inChatDeferredCss, type: "css" },
    "/in-chat/search-data.js": { version: inChatSearchDataVersion, data: inChatSearchDataJs, type: "js" },
    "/in-chat/drawer.js": { version: inChatDrawerVersion, data: inChatDrawerJs, type: "js" },
    "/in-chat/drawer.css": { version: inChatDrawerCssVersion, data: inChatDrawerCss, type: "css" },
    "/pages.js": { version: pagesJsVersion, data: pagesClient, type: "js" },
    ...(panel.panelJs ? { "/panel.js": { version: panel.panelJsVersion, data: panel.panelJs, type: "js" } } : {}),
    ...(panel.panelCss ? { "/panel.css": { version: panel.panelCssVersion, data: panel.panelCss, type: "css" } } : {}),
  };

  return {
    startVersion, start: css("start") + craft("skip"), initialSymbols: allSymbols.filter(([id]) => siteTools.some(t => t.id === id)).map(([, svg]) => svg).join(""), body, name, chat, search: await bundle("chat-search.js"),
    // The /tools page runs rank() as a classic script: inline its one import first.
    rank: (await minify(
      fs.readFileSync(path.join(root, "src/tools/search-boundary.js"), "utf8").replace("export function", "function") +
      read("rank.client.js").replace(/^import .*$/m, "").replace("export function rank", "function rank")
    )).code,
    client: await bundle("home.client.js"),
    pagesClient,
    pagesJsVersion,
    panelHtml: panel.panelHtml || "",
    assets,
    toolStyles: base + craft("buttons", "options", "fields", "drop", "progress", "drawer", "guide", "voice", "transcript", "commands") + css("project"),
    home: shared + css("home", "pictures", "walk") + base + craft("chooser", "search"),
    pages: shared + css("pages", "docs", "privacy") + base,
    directory: shared + css("directory") + base + css("project"),
    compare: read("compare.html").replace("<!--icons-->", () => iconLinks),
    host: await script("host"),
  };
}
