import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minify } from "terser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha12 = text => crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);

// Keep presentation assets in the same versioned build as the tool bundles.
export async function siteAssets(ui, minifyCss, appBuild) {
  const read = file => ui("atelier/" + file);
  const css = (...names) => minifyCss(names.map(name => read(name + ".css")).join("\n"));
  const craft = (...names) => minifyCss(names.map(name => ui("craft/" + name + ".css")).join("\n"));
  const base = craft("tokens", "common", "skip");

  const build = await Bun.build({
    entrypoints: ["atelier/start.client.js", "craft/pages.js"].map(p => path.join(root, "src/ui", p)),
    target: "browser", minify: true, write: false,
    define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
  });
  if (!build.success) throw new AggregateError(build.logs, "Website bundle failed");
  const bundle = async file => (await build.outputs.find(o => o.path.endsWith("/" + file)).text()).replace(/<\/script/gi, "<\\/script");

  const start = await bundle("start.client.js");
  const pagesRaw = await bundle("pages.js");
  const pagesMin = (await minify(pagesRaw, { module: true, ecma: 2022, compress: { passes: 2 } })).code;
  const pagesClient = pagesMin.length < pagesRaw.length ? pagesMin : pagesRaw;
  const startVersion = sha12(start), pagesJsVersion = sha12(pagesClient);

  const name = css("mark");

  return {
    startVersion, start: css("start") + craft("skip"), name,
    pagesClient, pagesJsVersion,
    assets: {
      "/start.js": { version: startVersion, data: start, type: "js" },
      "/pages.js": { version: pagesJsVersion, data: pagesClient, type: "js" },
    },
    toolStyles: base + craft("buttons", "options", "fields", "drop", "progress", "drawer", "guide", "voice", "transcript", "commands") + css("project"),
    pages: name + css("pages", "docs", "privacy") + base,
    directory: name + css("directory") + base + css("project"),
  };
}
