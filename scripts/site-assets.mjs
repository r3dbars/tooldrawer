import { buildHome } from "./build-home.mjs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minify } from "terser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha12 = text => crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);

// Keep presentation assets in the same versioned build as the tool bundles.
export async function siteAssets(ui, minifyCss, appBuild, chunkOf) {
  const read = file => ui("atelier/" + file);
  const css = (...names) => minifyCss(names.map(name => read(name + ".css")).join("\n"));
  const craft = (...names) => minifyCss(names.map(name => ui("craft/" + name + ".css")).join("\n"));
  const base = craft("tokens", "common", "skip");

  const build = await Bun.build({
    entrypoints: ["home/start.js", "ui/craft/pages.js"].map(p => path.join(root, "src", p)),
    plugins: chunkOf ? [{ name: "shared-chunks", setup(builder) {
      builder.onResolve({ filter: /\/diagnostics-view\.js$/ }, () => ({ path: chunkOf("src/ui/diagnostics-view.js"), external: true }));
      builder.onResolve({ filter: /\/tools\/intent\.js$/ }, () => ({ path: chunkOf("src/tools/intent.js"), external: true }));
    } }] : [],
    target: "browser", minify: true, write: false,
    define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
  });
  if (!build.success) throw new AggregateError(build.logs, "Website bundle failed");
  const bundle = async file => (await build.outputs.find(o => o.path.endsWith("/" + file)).text()).replace(/<\/script/gi, "<\\/script");

  const compact = async file => {
    const raw = await bundle(file);
    const { code } = await minify(raw, { module: true, ecma: 2022, compress: { passes: 2 } });
    return code.length < raw.length ? code : raw;
  };
  const start = await compact("start.js");
  const { files, tour, ...home } = await buildHome();
  const tourVersion = sha12(tour);
  const pagesClient = await compact("pages.js");
  const startVersion = sha12(start), pagesJsVersion = sha12(pagesClient);

  const name = css("mark");

  return {
    home, files, tourVersion, startVersion, name,
    pagesClient, pagesJsVersion,
    assets: {
      "/tour.js": { version: tourVersion, data: tour, type: "js" },
      "/start.js": { version: startVersion, data: start, type: "js" },
      "/pages.js": { version: pagesJsVersion, data: pagesClient, type: "js" },
    },
    toolStyles: base + craft("buttons", "options", "fields", "drop", "progress", "drawer", "guide", "voice", "transcript", "commands") + css("project"),
    pages: name + css("pages", "docs", "privacy") + base,
    directory: name + css("directory") + base + css("project"),
  };
}
