import { packSearchPathsModule } from "./compact-chat.mjs";
import { SEARCH_PATHS } from "../src/search-paths.js";
import { CONTROLS } from "../src/telemetry/controls/index.js";
import { fluxBetaEnabled } from "./build-cache.mjs";
import { buildHome } from "./build-home.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minify } from "terser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha12 = text => crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);

function fontAsset(name) {
  const data = fs.readFileSync(path.join(root, "public/fonts", name + ".woff2"));
  const file = `fonts/${name}-${sha12(data)}.woff2`;
  return { file, url: "/static/" + file, data };
}
export const inter = fontAsset("inter"), interDisplay = fontAsset("inter-display");

// Keep presentation assets in the same versioned build as the tool bundles.
export async function siteAssets(ui, minifyCss, appBuild, outputs) {
  const chunkOf = outputs && (file => {
    const hit = Object.entries(outputs).find(([, info]) => info.entryPoint?.replaceAll("\\", "/").endsWith(file));
    if (!hit) throw Error("No chunk for " + file + ". Load it with import() on the tool pages, or drop its line in scripts/site-assets.mjs.");
    return "/" + path.basename(hit[0]);
  });
  const read = file => ui("atelier/" + file);
  const css = (...names) => minifyCss(names.map(name => read(name + ".css")).join("\n"));
  const craft = (...names) => minifyCss(names.map(name => ui("craft/" + name + ".css")).join("\n"));
  const base = craft("tokens", "common", "skip");

  const build = await Bun.build({
    entrypoints: ["home/start.js", "ui/craft/pages.js", "ui/craft/info.js"].map(p => path.join(root, "src", p)),
    plugins: chunkOf ? [{ name: "shared-chunks", setup(builder) {
      // Audit links need the task paths, never the guide titles.
      builder.onLoad({ filter: /\/src\/search-paths\.js$/ }, () => ({
        contents: packSearchPathsModule(SEARCH_PATHS), loader: "js",
      }));
      // These pages use the directory, sound and diagnostics controls only.
      // Filter the validated list here, leaving tool panels and the collector untouched.
      const controls = CONTROLS.filter(id => /^(atelier|extras|diagnostics)\./.test(id));
      builder.onLoad({ filter: /\/src\/telemetry\/controls\/index\.js$/ }, () => ({
        contents: `export const CONTROL_SET = new Set(${JSON.stringify(controls)})`,
        loader: "js",
      }));
      // Use the same versioned client for the directory and information pages.
      // The directory-only module imports the metrics instance that client starts.
      builder.onResolve({ filter: /\/(info|metrics)\.js$/ }, ({ importer }) => {
        if (/\/craft\/(pages|directory)\.js$/.test(importer)) return { path: "/info.js?v=SITE_INFO_VERSION", external: true };
      });
      builder.onResolve({ filter: /\/diagnostics-view\.js$/ }, () => ({ path: chunkOf("src/ui/diagnostics-view.js"), external: true }));
      builder.onResolve({ filter: /\/tools\/intent\.js$/ }, () => ({ path: chunkOf("src/tools/intent.js"), external: true }));
    } }] : [],
    target: "browser", minify: true, write: false,
    define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild),
      __FLUX_DEV__: JSON.stringify(process.env.TOOLDRAWER_FLUX_DEV === "1"), __FLUX_BETA__: JSON.stringify(fluxBetaEnabled(process.env)) },
  });
  if (!build.success) throw new AggregateError(build.logs, "Website bundle failed");
  const bundle = async file => (await build.outputs.find(o => o.path.endsWith("/" + file)).text()).replace(/<\/script/gi, "<\\/script");

  const compact = async file => {
    const raw = await bundle(file);
    const { code } = await minify(raw, { module: true, ecma: 2022, compress: { passes: 2 } });
    return code.length < raw.length ? code : raw;
  };
  const start = await compact("start.js");
  const { files, tour, plain, ...home } = await buildHome(interDisplay.url);
  const tourVersion = sha12(tour), plainVersion = sha12(plain);
  const info = await compact("info.js"), infoVersion = sha12(info);
  const pagesClient = (await compact("pages.js")).replaceAll("SITE_INFO_VERSION", infoVersion);
  const startVersion = sha12(start), pagesJsVersion = sha12(pagesClient);

  // The static pages link this file, and the Worker pages carry it inline.
  const page = minifyCss(fs.readFileSync(path.join(root, "public/page/page.css"), "utf8"));
  if (!page.includes(`url(${inter.url})`)) throw Error(`Update public/page/page.css and the static HTML preloads to ${inter.url}`);

  return {
    font: inter.url, displayFont: interDisplay.url,
    home, files, tourVersion, plainVersion, infoVersion, startVersion,
    pagesClient, pagesJsVersion,
    assets: {
      "/plain.js": { version: plainVersion, data: plain, type: "js" },
      "/info.js": { version: infoVersion, data: info, type: "js" },
      "/tour.js": { version: tourVersion, data: tour, type: "js" },
      "/start.js": { version: startVersion, data: start, type: "js" },
      "/pages.js": { version: pagesJsVersion, data: pagesClient, type: "js" },
    },
    toolStyles: base + craft("buttons", "options", "fields", "drop", "progress", "drawer", "guide", "voice", "transcript", "commands") + css("project"),
    pages: base + page + css("pages", "docs", "privacy"),
    directory: base + page + css("directory"),
  };
}
