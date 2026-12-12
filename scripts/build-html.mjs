import { BRAND } from "../src/worker/catalog.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const tpl = fs.readFileSync(path.join(root, "src/ui/template.html"), "utf8");
const styles = fs.readFileSync(path.join(root, "src/ui/studio.css"), "utf8");
// Chat resources must be self-contained. Website routes share one cached stylesheet.
const css = (tpl.match(/<style>([\s\S]*?)<\/style>/)[1] + "\n" + styles).replace(/^[ \t]+/gm, "");
const siteCss = css + "\n" + fs.readFileSync(path.join(root, "src/ui/guides.css"), "utf8");
const version = crypto.createHash("sha256").update(siteCss).digest("hex").slice(0, 12);
function render(entry) {
  const bundle = fs.readFileSync(path.join(root, "dist", entry), "utf8");
  return tpl
    .replace(/<style>([\s\S]*?)<\/style>/, () => entry === "standalone.js"
      ? `<link rel="stylesheet" href="/tools.css?v=${version}">`
      : "<style>" + css + "</style>")
    .replace("<!--BRAND_MARK-->", () => BRAND.iconSvg)
    .replace("__FAVICON__", () => encodeURIComponent(BRAND.iconSvg))
    .replace("/*__INLINE_APP_JS__*/", () => bundle);
}

const html = render("embedded.js");
const standalone = render("standalone.js");
const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

fs.writeFileSync(
  path.join(root, "src/worker/html.generated.js"),
  `export const TOOLS_CSS = ${JSON.stringify(siteCss)};\nexport const CSS_VERSION = ${JSON.stringify(version)};\nexport const UI_HASH = ${JSON.stringify(hash)};\nexport const UI_HTML = ${JSON.stringify(html)};\nexport const STANDALONE_HTML = ${JSON.stringify(standalone)};\n`
);
console.log(`Built ToolDrawer UI bundle: ${(html.length / 1024).toFixed(1)} KB (hash: ${hash})`);
console.log(`Standalone: ${(standalone.length / 1024).toFixed(1)} KB`);
