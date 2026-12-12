import { BRAND } from "../src/worker/catalog.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const tpl = fs.readFileSync(path.join(root, "src/ui/template.html"), "utf8");
const styles = fs.readFileSync(path.join(root, "src/ui/studio.css"), "utf8");
// Chat resources must be self-contained. Website routes share cached CSS and JavaScript.
const css = (tpl.match(/<style>([\s\S]*?)<\/style>/)[1] + "\n" + styles).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]+/gm, "");
const siteCss = css + "\n" + fs.readFileSync(path.join(root, "src/ui/guides.css"), "utf8");
const version = crypto.createHash("sha256").update(siteCss).digest("hex").slice(0, 12);
const guideJs = fs.readFileSync(path.join(root, "dist/guides.js"), "utf8");
const guideVersion = crypto.createHash("sha256").update(guideJs).digest("hex").slice(0, 12);
// Remove indentation before markup in multiline UI templates. Keep the
// whitespace separating inline elements and hash exactly what we serve.
const compactMarkup = text => text.replace(/\n[ \t]+(?=<)/g, "\n");
const js = compactMarkup(fs.readFileSync(path.join(root, "dist/standalone.js"), "utf8")).replace("__GUIDE_VERSION__",guideVersion);
const jsVersion = crypto.createHash("sha256").update(js).digest("hex").slice(0, 12);
const home = fs.readFileSync(path.join(root, "dist/home.js"), "utf8").replace(/<\/script/gi, "<\\/script");
const embedded = compactMarkup(fs.readFileSync(path.join(root, "dist/embedded.js"), "utf8"));
const shell = compactMarkup(tpl)
  .replace("<!--BRAND_MARK-->", () => BRAND.iconSvg)
  .replace("__FAVICON__", () => encodeURIComponent(BRAND.iconSvg));
const styleTag = /<style>[\s\S]*?<\/style>/;
const html = shell
  .replace(styleTag, () => "<style>" + css + "</style>")
  .replace("/*__INLINE_APP_JS__*/", () => embedded);
const standalone = shell
  .replace(styleTag, () => `<link rel="stylesheet" href="/tools.css?v=${version}">
<script type="module" src="/tools.js?v=${jsVersion}"></script>`)
  .replace(/<script>\s*\/\*__INLINE_APP_JS__\*\/\s*<\/script>/, "");
const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

fs.writeFileSync(
  path.join(root, "src/worker/html.generated.js"),
  `export const GUIDE_JS = ${JSON.stringify(guideJs)};\nexport const GUIDE_VERSION = ${JSON.stringify(guideVersion)};\nexport const CLIENT_JS = ${JSON.stringify(home)};\nexport const TOOLS_JS = ${JSON.stringify(js)};\nexport const JS_VERSION = ${JSON.stringify(jsVersion)};\nexport const TOOLS_CSS = ${JSON.stringify(siteCss)};\nexport const CSS_VERSION = ${JSON.stringify(version)};\nexport const UI_HASH = ${JSON.stringify(hash)};\nexport const UI_HTML = ${JSON.stringify(html)};\nexport const STANDALONE_HTML = ${JSON.stringify(standalone)};\n`
);
console.log(`Built ToolDrawer UI bundle: ${(html.length / 1024).toFixed(1)} KB (hash: ${hash})`);
console.log(`Standalone: ${(standalone.length / 1024).toFixed(1)} KB`);
