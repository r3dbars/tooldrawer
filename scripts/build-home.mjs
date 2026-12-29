// The server sends the opening, setup links and directory. The animated tour is
// optional. Its media are addressed by content and shared across chapters.
import { build, transformSync } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { header, footer, gate } from "../src/home/parts/shell.mjs";
import opening from "../src/home/chapters/open/markup.mjs";

const root = fileURLToPath(new URL("../src/home/", import.meta.url));
const order = ["open", "voice", "transcribe", "clean", "cutout", "upscale", "video", "device",
  "ask", "justin", "free", "questions", "end"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

// Preserve the required spaces around arithmetic in nested calc() expressions.
const minifyCss = source => transformSync(source, {loader: "css", minifyWhitespace: true}).code;

export async function buildHome() {
  const files = new Map();
  const asset = file => {
    const bytes = readFileSync(file);
    const name = hash(bytes) + extname(file);
    files.set(name, bytes);
    return "/static/home/" + name;
  };
  const replace = (body, folder) => body.replace(/asset:([\w./-]+)/g, (_, name) => asset(join(folder, "assets", name)));
  const css = file => replace(readFileSync(join(root, file), "utf8"), dirname(join(root, file)));
  const styles = minifyCss([css("base.css").replace("inter-display.woff2", "/fonts/inter-display.woff2"),
    css("parts/header/style.css"), css("chapters/open/style.css")].join("\n"));
  const chapters = order.slice(1);
  const extraCss = minifyCss(chapters.map(id => css("chapters/" + id + "/style.css")).join("\n"));
  const sections = await Promise.all(chapters.map(async id => {
    const folder = join(root, "chapters", id);
    const markup = (await import(pathToFileURL(join(folder, "markup.mjs")).href)).default;
    return replace(markup, folder).replaceAll("<img ", '<img loading="lazy" ');
  }));

  const bundle = async animated => build({
    entryPoints: [join(root, "main.js")], bundle: true, write: false, format: "esm", minify: true, target: "es2022",
    banner: animated ? { js: "/*!\n" + readFileSync("node_modules/three/LICENSE", "utf8") + "*/" } : {},
    plugins: [{ name: "home", setup(b) {
      b.onLoad({ filter: /\.(mp3|png|webp)$/ }, ({ path }) => ({ contents: asset(path), loader: "text" }));
      b.onResolve({ filter: /^chapters$/ }, () => ({ path: "chapters", namespace: "tour" }));
      b.onLoad({ filter: /.*/, namespace: "tour" }, () => ({
        resolveDir: root,
        // Both editions have the same navigation, text, illustrations and setup drawers.
        // Keep the renderer and all of its dependencies out of the plain edition.
        contents: (animated
          ? order.map(id => `import ${id}Chapter from "./chapters/${id}/index.js";`).join("\n") +
            `export default {${order.map(id => id + ":" + id + "Chapter").join(",")}};
             export { createStage } from "./engine/stage.js";
             export { introScore } from "./chapters/open/intro.js";
             export { showScore } from "./chapters/open/show.js";`
          : "export default {}; export const createStage = null, introScore = null, showScore = null;") +
          `export const styles = ${JSON.stringify(extraCss)};
           export const sections = ${JSON.stringify(sections.join("\n"))};`,
      }));
    } }],
  });
  const [tour, plain] = await Promise.all([bundle(true), bundle(false)]);
  return { styles, header, opening, footer, gate, tour: tour.outputFiles[0].text, plain: plain.outputFiles[0].text, files };
}
