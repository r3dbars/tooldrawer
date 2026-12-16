import { fileURLToPath } from "node:url";
import { minify } from "terser";
import { iconLinks, siteName, wordmarkSvg } from "../src/brand.js";

// Keep presentation assets in the same versioned build as the tool bundles.
export async function siteAssets(ui, minifyCss, appBuild) {
  const read = file => ui("atelier/" + file);
  const css = (...names) => minifyCss(names.map(name => read(name + ".css")).join("\n"));
  const script = async name => (await minify(read(name + ".client.js"))).code;
  const craft = (...names) => minifyCss(names.map(name => ui("craft/" + name + ".css")).join("\n"));
  const base = craft("tokens", "common", "skip");
  const build = await Bun.build({
    entrypoints: ["atelier/chat-search.js", "atelier/home.client.js", "craft/pages.js"].map(path => fileURLToPath(new URL("../src/ui/" + path, import.meta.url))),
    target: "browser", minify: true, write: false,
    define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
  });
  if (!build.success) throw new AggregateError(build.logs, "Homepage bundle failed");
  const bundle = async file => (await build.outputs.find(o => o.path.endsWith("/" + file)).text()).replace(/<\/script/gi, "<\\/script");
  const name = css("mark");
  // The opening is one block: the chosen scene, then the player that runs it.
  const opening = (await minify("{" + read("opening-scene.js") + "\n" + read("opening.client.js") + "}")).code;
  const signature = read("signature.svg").replace(/<!--[\s\S]*?-->/g, "") +
    "<script>" + await script("signature") + "</script>";
  const shared = name + css("signature");
  const legacy = read("home.html");
  const dialog = legacy.slice(legacy.indexOf('<dialog id="find"'), legacy.indexOf('<dialog id="addModal"'));
  // One monochrome symbol per tool, shared by Tumble, featured links and search.
  const symbols = Object.entries(JSON.parse(read("icons.json"))).map(([id, svg]) =>
    svg.replace('<svg ', '<symbol id="tool-' + id + '" ').replace('width="18" height="18"', '')
      .replace("</svg>", "</symbol>")).join("");
  const tumble = '<template id="tumble">' + read("tumble.svg") + '</template><script>' + await script("tumble") + '</script>';
  const chat = read("in-chat.html")
    .replace("<!--symbols-->", () => symbols)
    .replace("<!--motion-->", () => tumble)
    .replace("<!--wordmark-->", () => wordmarkSvg)
    .replace("<!--search-->", () => dialog + '<!--catalog-->');
  const body = legacy
    .replace("<!--motion-->", () => '<script>' + opening + '</script>')
    .replace("<!--wordmark-->", () => siteName)
    .replace("<!--signature-->", () => signature);
  return {
    body, signature, name, chat, search: await bundle("chat-search.js"),
    rank: (await minify(read("rank.client.js").replace("export function rank", "function rank"))).code,
    client: await bundle("home.client.js"),
    pagesClient: await bundle("pages.js"),
    toolStyles: base + craft("buttons", "options", "fields", "drop", "progress", "drawer", "guide", "voice", "transcript", "commands"),
    home: shared + css("home", "pictures", "walk") + base + craft("chooser", "search"),
    pages: shared + css("pages", "docs", "privacy") + base,
    directory: shared + css("directory") + base,
    compare: read("compare.html").replace("<!--icons-->", () => iconLinks),
    host: await script("host"),
  };
}
