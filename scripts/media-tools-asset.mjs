// Builds Find Video Moments, Identify Speakers and Remove Background Music as
// one separate lazy-loaded file, /media-tools-local-<hash>.js, using the exact
// same borrowed-module & verifiedImport stub pattern as edit-video-asset.mjs.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parse } from "acorn";
import { minify } from "terser";
import { shortNames } from "./short-names.mjs";

export const ENTRIES = [
  "src/tools/find-moments.js",
  "src/tools/find-moments/sample.js",
  "src/tools/identify-speakers.js",
  "src/tools/identify-speakers/sample.js",
  "src/tools/remove-music.js",
  "src/tools/remove-music/sample.js",
];

export const IN_PAGE = [
  "src/tools/find-moments/assets.js",
  "src/tools/identify-speakers/assets.js",
  "src/tools/remove-music/assets.js",
];

// Small modules without shared state. This file bundles its own copy, so a page
// does not carry code that only a media tool calls.
const OWN_COPY = ["src/tools/formats.js", "src/tools/image-copy.js", "src/tools/edit-video/cut-short.js", "src/tools/worker-load.js", "src/tools/media-model-labels.js", "src/ui/components/model-progress.js", "src/tools/speech-cuts.js", "src/tools/keep-awake.js"];
const inAsset = file => isMediaTool(file) || OWN_COPY.includes(file);

const STYLES = [
  "src/tools/find-moments/find-moments.css",
  "src/tools/identify-speakers/identify-speakers.css",
  "src/tools/remove-music/remove-music.css",
];

const LENT = "globalThis.tdMediaTools";
const slash = file => file.replaceAll("\\", "/");
const isMediaTool = file => /^src\/tools\/(?:find-moments|identify-speakers|remove-music)(?:\.js$|\/)/.test(file);
const names = list => [...new Set(list)].sort();

function ast(root, file) {
  return parse(fs.readFileSync(path.join(root, file), "utf8"), { ecmaVersion: "latest", sourceType: "module" }).body;
}

export function exportsOf(root, file) {
  const found = new Map();
  for (const node of ast(root, file)) {
    if (node.type === "ExportDefaultDeclaration") throw Error(`${file}: Media Tools cannot borrow a default export.`);
    if (node.type === "ExportAllDeclaration") {
      if (node.exported) throw Error(`${file}: name the exports Media Tools borrows.`);
      for (const [name, isAsync] of exportsOf(root, resolve(file, node.source.value))) found.set(name, isAsync);
    }
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const { exported } of node.specifiers) found.set(exported.name, false);
    if (node.declaration?.type === "VariableDeclaration") {
      if (node.declaration.kind !== "const") throw Error(`${file}: Media Tools can only borrow const and function exports.`);
      for (const { id, init } of node.declaration.declarations) found.set(id.name, !!init?.async);
    } else if (node.declaration) found.set(node.declaration.id.name, !!node.declaration.async);
  }
  return found;
}

function resolve(importer, spec) {
  return slash(path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec)));
}

function importedNames(root, importer, spec) {
  const wanted = [];
  let whole = true;
  for (const node of ast(root, importer)) {
    if (node.source?.value !== spec) continue;
    whole = false;
    if (node.type === "ExportAllDeclaration") whole = true;
    for (const s of node.specifiers || []) {
      if (s.type === "ImportNamespaceSpecifier") whole = true;
      else if (s.type === "ImportDefaultSpecifier") throw Error(`${importer}: Media Tools cannot borrow a default export (${spec}).`);
      else wanted.push((s.imported || s.local).name);
    }
  }
  return whole ? [...exportsOf(root, resolve(importer, spec)).keys()] : wanted;
}

export async function buildMediaTools({ root, minifyCss }) {
  const lent = new Map();
  const entry = path.join(root, "media-tools-local.js");
  const exported = ENTRIES.map(file => {
    const ways = [...exportsOf(root, file)].filter(([, isAsync]) => isAsync).map(([name]) => name);
    if (!ways.length) throw Error(`${file} exports no async function, so the page cannot call it.`);
    return [file, ways];
  });
  const repeated = exported.flatMap(([, ways]) => ways).find((name, i, all) => all.indexOf(name) !== i);
  if (repeated) throw Error(`Two Media Tools entries export ${repeated}. Rename one.`);

  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser", minify: true, write: false,
    define: { __SITE_BUILD__: LENT + ".site", __APP_BUILD__: LENT + ".build" },
    plugins: [shortNames(), {
      name: "media-tools-asset",
      setup(build) {
        build.onResolve({ filter: /media-tools-local\.js$/ }, args => args.path === entry ? { path: entry, namespace: "media-tools-entry" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "media-tools-entry" }, () => ({
          contents: `const style = document.createElement("style");
style.textContent = ${JSON.stringify(STYLES.map(file => minifyCss(fs.readFileSync(path.join(root, file), "utf8"))).join(""))};
document.head.append(style);
${exported.map(([file, ways]) => `export { ${ways.join(", ")} } from ${JSON.stringify(path.join(root, file))};`).join("\n")}`,
          loader: "js",
        }));
        build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, ({ path: spec, importer }) => {
          const from = slash(path.relative(root, importer));
          if (!inAsset(from)) return;
          const file = resolve(from, spec);
          if (inAsset(file)) return;
          if (!file.startsWith("src/")) throw Error(`${from} imports ${spec}, outside src/.`);
          const wanted = names(importedNames(root, from, spec));
          const known = exportsOf(root, file);
          for (const name of wanted) if (!known.has(name)) throw Error(`${from}: ${file} does not export ${name}.`);
          lent.set(file, names([...(lent.get(file) || []), ...wanted]));
          return { path: from + "|" + file + "|" + wanted.join(), namespace: "media-tools-lent" };
        });
        build.onLoad({ filter: /.*/, namespace: "media-tools-lent" }, ({ path: key }) => {
          const [, file, wanted] = key.split("|");
          return {
            contents: wanted ? `export const { ${wanted.replaceAll(",", ", ")} } = ${LENT}.modules[${JSON.stringify(file)}];` : "",
            loader: "js",
          };
        });
      },
    }],
  });
  if (!result.success) throw new AggregateError(result.logs, "Media Tools build failed");
  // Only shorter ways to write the same steps. Nothing that moves or inlines code: workers get functions as text.
  // A library puts the same licence at the top of each of its files. One copy says it.
  const licences = new Set();
  const comments = (_node, { value }) => /^!|@licen[sc]e|@preserve/i.test(value) && !licences.has(value) && !!licences.add(value);
  const { code } = await minify(await result.outputs[0].text(), { module: true, ecma: 2022, format: { comments }, compress: { defaults: false, booleans: true, conditionals: true, if_return: true,
    sequences: true, join_vars: true, properties: true, comparisons: true } });
  const sha256 = crypto.createHash("sha256").update(code).digest("hex");
  const file = `/media-tools-local-${sha256.slice(0, 12)}.js`;
  return { path: file, code, plugin: pagePlugin({ root, file, sha256, exported, lent }) };
}

function pagePlugin({ root, file, sha256, exported, lent }) {
  const modules = [...lent].sort(([a], [b]) => a < b ? -1 : 1);
  const loader = `${modules.map(([from, wanted], i) =>
    `import { ${wanted.map((name, j) => `${name} as m${i}_${j}`).join(", ")} } from ${JSON.stringify(path.join(root, from))};`).join("\n")}
const site = typeof __SITE_BUILD__ !== "undefined" && __SITE_BUILD__;
let loading;
export function load() {
  ${LENT} ??= { site: site || undefined, build: __APP_BUILD__, modules: { ${modules.map(([from, wanted], i) =>
    `${JSON.stringify(from)}: { ${wanted.map((name, j) => `${name}: m${i}_${j}`).join(", ")} }`).join(", ")} } };
  return loading ??= fetchMediaTools().catch(error => { loading = undefined; throw error; });
}
async function fetchMediaTools() {
  if (site) return import(${JSON.stringify(file)});
  const { verifiedImport } = await import(${JSON.stringify(path.join(root, "src/tools/verified-import.js"))});
  return verifiedImport(${JSON.stringify("https://tooldrawer.app" + file)}, ${JSON.stringify(sha256)});
}`;
  const stubs = new Map(exported.map(([entry, ways]) => [entry,
    `import { load } from "media-tools-loader";\n` + ways.map(name =>
      `export const ${name} = async (...args) => (await load()).${name}(...args);`).join("\n")]));
  return {
    name: "media-tools-stubs",
    setup(build) {
      build.onResolve({ filter: /^media-tools-loader$/ }, () => ({ path: "media-tools-loader", namespace: "media-tools-page" }));
      build.onResolve({ filter: /^\/media-tools-local-/ }, ({ path: spec }) => ({ path: spec, external: true }));
      build.onResolve({ filter: /^\.\.?\/.*(?:find-moments|identify-speakers|remove-music)/ }, ({ path: spec, importer }) => {
        const from = slash(path.relative(root, importer)), target = resolve(from, spec);
        if (!isMediaTool(target) || IN_PAGE.includes(target)) return;
        if (!stubs.has(target)) throw Error(`${from} imports ${target}, which would put a media tool in every page. Import one of these instead, or add it to ENTRIES in scripts/media-tools-asset.mjs: ${ENTRIES.join(", ")}`);
        return { path: target, namespace: "media-tools-page" };
      });
      build.onLoad({ filter: /.*/, namespace: "media-tools-page" }, ({ path: key }) => ({ contents: key === "media-tools-loader" ? loader : stubs.get(key), loader: "js" }));
    },
  };
}
