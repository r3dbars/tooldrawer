// Builds the video tools, Edit Video and Reframe Video, as one separate file,
// /edit-video-local-<hash>.js. Sharing it means one copy of the media library.
//
// The editors, their styles, their samples and the media library are far too big
// for the self-contained chat documents, and nobody needs them on the website
// before choosing a video. Both surfaces fetch this file on first use. (The
// speech runtime and its worker are built separately.)
//
// The file must not carry a second copy of app modules that keep state: another
// copy of metrics.js would report into a visit that never started, and another
// controls.js would miss the chat host's save handler. So every module outside
// src/tools/edit-video and src/tools/reframe-video is borrowed from the page
// that loads the file:
//
//   page bundle                            /edit-video-local-<hash>.js
//   import("./edit-video.js")  ->  stub    import { save } from "./controls.js"
//   the stub publishes { save, … }   ->    reads it from the published object
//
// Which names to lend is read from the editor's own imports, so there is no
// list to maintain here. Three things do need care:
//   - A new way in from the rest of the app must be added to ENTRIES.
//   - Only async functions can be called through a stub.
//   - Import mediabunny's exports by name. An import() of the whole library in
//     Reframe Video kept all of it, which added 300 KB to this file.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parse } from "acorn";
import { minify } from "terser";
import { shortNames } from "./short-names.mjs";

// Modules the rest of the app may import(). Each becomes a stub in the page.
export const ENTRIES = ["src/tools/edit-video.js", "src/tools/edit-video/sample.js", "src/tools/edit-video/captions.js", "src/tools/reframe-video.js", "src/tools/reframe-video/sample.js"];
// The page checks recordings and lists model files without loading an editor.
export const IN_PAGE = ["src/tools/edit-video/support.js", "src/tools/edit-video/assets.js", "src/tools/edit-video/download.js", "src/tools/edit-video/cut-short.js", "src/tools/reframe-video/support.js", "src/tools/reframe-video/assets.js"];
const STYLES = ["src/tools/edit-video/editor.css", "src/tools/reframe-video/reframe.css"];
const LENT = "globalThis.tdEditVideo";

const slash = file => file.replaceAll("\\", "/");
const isEditor = file => /^src\/tools\/(?:edit|reframe)-video(?:\.js$|\/)/.test(file);
const names = list => [...new Set(list)].sort();

function ast(root, file) {
  return parse(fs.readFileSync(path.join(root, file), "utf8"), { ecmaVersion: "latest", sourceType: "module" }).body;
}

// Every name a module exports, with whether calling it returns a promise.
export function exportsOf(root, file) {
  const found = new Map();
  for (const node of ast(root, file)) {
    if (node.type === "ExportDefaultDeclaration") throw Error(`${file}: Edit Video cannot borrow a default export.`);
    if (node.type === "ExportAllDeclaration") {
      if (node.exported) throw Error(`${file}: name the exports Edit Video borrows.`);
      for (const [name, isAsync] of exportsOf(root, resolve(file, node.source.value))) found.set(name, isAsync);
    }
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const { exported } of node.specifiers) found.set(exported.name, false);
    if (node.declaration?.type === "VariableDeclaration") {
      // The editor reads each value once, so a binding that changes would go stale.
      if (node.declaration.kind !== "const") throw Error(`${file}: Edit Video can only borrow const and function exports.`);
      for (const { id, init } of node.declaration.declarations) found.set(id.name, !!init?.async);
    } else if (node.declaration) found.set(node.declaration.id.name, !!node.declaration.async);
  }
  return found;
}

function resolve(importer, spec) {
  return slash(path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec)));
}

// The names one editor module takes from another file. A whole-module import
// or an import() needs all of them.
function importedNames(root, importer, spec) {
  const wanted = [];
  let whole = true;
  for (const node of ast(root, importer)) {
    if (node.source?.value !== spec) continue;
    whole = false;
    if (node.type === "ExportAllDeclaration") whole = true;
    for (const s of node.specifiers || []) {
      if (s.type === "ImportNamespaceSpecifier") whole = true;
      else if (s.type === "ImportDefaultSpecifier") throw Error(`${importer}: Edit Video cannot borrow a default export (${spec}).`);
      else wanted.push((s.imported || s.local).name);
    }
  }
  return whole ? [...exportsOf(root, resolve(importer, spec)).keys()] : wanted;
}

// Builds the file. Returns its public path, its code, its digest and the
// plugin that points a page bundle at it.
export async function buildEditVideo({ root, minifyCss }) {
  const lent = new Map();
  const entry = path.join(root, "edit-video-local.js");
  const exported = ENTRIES.map(file => {
    const ways = [...exportsOf(root, file)].filter(([, isAsync]) => isAsync).map(([name]) => name);
    if (!ways.length) throw Error(`${file} exports no async function, so the page cannot call it.`);
    return [file, ways];
  });
  const repeated = exported.flatMap(([, ways]) => ways).find((name, i, all) => all.indexOf(name) !== i);
  if (repeated) throw Error(`Two Edit Video entries export ${repeated}. Rename one.`);

  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser", minify: true, write: false,
    // Read from the page, so an unrelated change elsewhere does not give this file a new name.
    define: { __SITE_BUILD__: LENT + ".site", __APP_BUILD__: LENT + ".build" },
    plugins: [shortNames(), {
      name: "edit-video-asset",
      setup(build) {
        build.onResolve({ filter: /edit-video-local\.js$/ }, args => args.path === entry ? { path: entry, namespace: "edit-video-entry" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "edit-video-entry" }, () => ({
          contents: `const style = document.createElement("style");
style.textContent = ${JSON.stringify(STYLES.map(file => minifyCss(fs.readFileSync(path.join(root, file), "utf8"))).join(""))};
document.head.append(style);
${exported.map(([file, ways]) => `export { ${ways.join(", ")} } from ${JSON.stringify(path.join(root, file))};`).join("\n")}`,
          loader: "js",
        }));
        build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, ({ path: spec, importer }) => {
          const from = slash(path.relative(root, importer));
          if (!isEditor(from)) return;
          const file = resolve(from, spec);
          if (isEditor(file)) return;
          if (!file.startsWith("src/")) throw Error(`${from} imports ${spec}, outside src/.`);
          const wanted = names(importedNames(root, from, spec));
          const known = exportsOf(root, file);
          for (const name of wanted) if (!known.has(name)) throw Error(`${from}: ${file} does not export ${name}.`);
          lent.set(file, names([...(lent.get(file) || []), ...wanted]));
          return { path: from + "|" + file + "|" + wanted.join(), namespace: "edit-video-lent" };
        });
        build.onLoad({ filter: /.*/, namespace: "edit-video-lent" }, ({ path: key }) => {
          const [, file, wanted] = key.split("|");
          return {
            contents: wanted ? `export const { ${wanted.replaceAll(",", ", ")} } = ${LENT}.modules[${JSON.stringify(file)}];` : "",
            loader: "js",
          };
        });
      },
    }],
  });
  if (!result.success) throw new AggregateError(result.logs, "Edit Video build failed");
  // Shorten local identifiers consistently across the three editors and their
  // shared reader. Leave property names, exports and Bun's optimizations alone.
  // Both the URL and the digest checked in chat must describe the final bytes.
  const { code: whole } = await minify(await result.outputs[0].text(), { module: true, ecma: 2022, compress: { passes: 1 } });
  // The media library repeats one license notice in each of its files. Keep the first.
  const notices = new Set();
  const code = whole.replace(/\/\*!\n \* Copyright [^]*?\*\//g, notice => notices.has(notice) ? "" : (notices.add(notice), notice));
  const sha256 = crypto.createHash("sha256").update(code).digest("hex");
  const file = `/edit-video-local-${sha256.slice(0, 12)}.js`;
  return { path: file, code, plugin: pagePlugin({ root, file, sha256, exported, lent }) };
}

// Swaps the editor for stubs in a page bundle. The file's name and digest are
// part of the bundle's source, so a chunk that names it changes name with it.
function pagePlugin({ root, file, sha256, exported, lent }) {
  const modules = [...lent].sort(([a], [b]) => a < b ? -1 : 1);
  const loader = `${modules.map(([from, wanted], i) =>
    `import { ${wanted.map((name, j) => `${name} as m${i}_${j}`).join(", ")} } from ${JSON.stringify(path.join(root, from))};`).join("\n")}
const site = typeof __SITE_BUILD__ !== "undefined" && __SITE_BUILD__;
let loading;
export function load() {
  ${LENT} ??= { site: site || undefined, build: __APP_BUILD__, modules: { ${modules.map(([from, wanted], i) =>
    `${JSON.stringify(from)}: { ${wanted.map((name, j) => `${name}: m${i}_${j}`).join(", ")} }`).join(", ")} } };
  return loading ??= fetchEditor().catch(error => { loading = undefined; throw error; });
}
async function fetchEditor() {
  if (site) return import(${JSON.stringify(file)});
  const { verifiedImport } = await import(${JSON.stringify(path.join(root, "src/tools/verified-import.js"))});
  return verifiedImport(${JSON.stringify("https://tooldrawer.app" + file)}, ${JSON.stringify(sha256)});
}`;
  const stubs = new Map(exported.map(([entry, ways]) => [entry,
    `import { load } from "edit-video-loader";\n` + ways.map(name =>
      `export const ${name} = async (...args) => (await load()).${name}(...args);`).join("\n")]));
  return {
    name: "edit-video-stubs",
    setup(build) {
      build.onResolve({ filter: /^edit-video-loader$/ }, () => ({ path: "loader", namespace: "edit-video-page" }));
      build.onResolve({ filter: /^\/edit-video-local-/ }, ({ path: spec }) => ({ path: spec, external: true }));
      build.onResolve({ filter: /^\.\.?\/.*(?:edit|reframe)-video/ }, ({ path: spec, importer }) => {
        const from = slash(path.relative(root, importer)), target = resolve(from, spec);
        if (!isEditor(target) || IN_PAGE.includes(target)) return;
        if (!stubs.has(target)) throw Error(`${from} imports ${target}, which would put the video editor in every page. Import one of these instead, or add it to ENTRIES in scripts/edit-video-asset.mjs: ${ENTRIES.join(", ")}`);
        return { path: target, namespace: "edit-video-page" };
      });
      build.onLoad({ filter: /.*/, namespace: "edit-video-page" }, ({ path: key }) => ({ contents: key === "loader" ? loader : stubs.get(key), loader: "js" }));
    },
  };
}
