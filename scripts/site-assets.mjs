import { fileURLToPath } from "node:url";
import { minify } from "terser";

// Keep presentation assets in the same versioned build as the tool bundles.
export async function siteAssets(ui, minifyCss, appBuild) {
  const read = file => ui("atelier/" + file);
  const css = (...names) => minifyCss(names.map(name => read(name + ".css")).join("\n"));
  const script = async name => (await minify(read(name + ".client.js"))).code;
  const build = await Bun.build({
    entrypoints: [fileURLToPath(new URL("../src/ui/atelier/home.client.js", import.meta.url))],
    target: "browser", minify: true, write: false,
    define: { __SITE_BUILD__: "true", __APP_BUILD__: JSON.stringify(appBuild) },
  });
  if (!build.success) throw new AggregateError(build.logs, "Homepage bundle failed");
  const name = css("mark");
  const signature = read("signature.svg").replace(/<!--[\s\S]*?-->/g, "") +
    "<script>" + await script("signature") + "</script>";
  const shared = name + css("signature");
  const body = read("home.html")
    .replace("<!--motion-->", '<script>' + await script("mark") + '</script>')
    .replace("<!--wordmark-->", '<span class="atelier-name" aria-hidden="true">' + read("drawer.svg") + '<span>oolDrawer</span></span>')
    .replace("<!--signature-->", () => signature);
  return {
    body, signature, name,
    rank: (await minify(read("rank.client.js").replace("export function rank", "function rank"))).code,
    client: (await build.outputs[0].text()).replace(/<\/script/gi, "<\\/script"),
    home: shared + css("home", "pictures"),
    pages: shared + css("pages", "docs", "privacy"),
    directory: shared + css("directory"),
    compare: read("compare.html"),
    host: await script("host"),
  };
}
