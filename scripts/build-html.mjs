import { BRAND } from "../src/worker/catalog.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const tpl = fs.readFileSync(path.join(root, "src/ui/template.html"), "utf8");
const bundle = fs.readFileSync(path.join(root, "dist/app.bundle.js"), "utf8");
const html = tpl
  .replace("<!--BRAND_MARK-->", () => BRAND.iconSvg)
  .replace("__FAVICON__", () => encodeURIComponent(BRAND.iconSvg))
  .replace("/*__INLINE_APP_JS__*/", () => bundle);
const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 8);

fs.writeFileSync(
  path.join(root, "src/worker/html.generated.js"),
  `export const UI_HASH = ${JSON.stringify(hash)};\nexport const UI_HTML = ${JSON.stringify(html)};\n`
);
console.log(`Built ToolDrawer UI bundle: ${(html.length / 1024).toFixed(1)} KB (hash: ${hash})`);
