// Extracts per-tool `needs` entries from src/tools/studio.js for website chunk
// splitting, and automatically externalizes added drawer tool modules out of
// self-contained chat HTML into hashed /tool-local-<hash>.js files loaded on
// first use with verifiedImport (pinned SHA-256) and borrowed app modules.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parse } from "acorn";
import { minify } from "terser";
import { deepStrictEqual } from "node:assert";
import { DOWNLOAD_SIZE, DRAWERS, FORMER_NAMES } from "../src/tools/drawers.js";
import { guides, pageData, renderGuide } from "../src/guides.js";

const LENT = "globalThis.tdToolLocal";
const slash = file => file.replaceAll("\\", "/");
const names = list => [...new Set(list)].sort();

// Core inline drawers stay embedded in chat HTML for zero-network offline panels.
// Video and media bundles already have their own shared external assets.
const INLINE_OR_HANDLED = [
  /^src\/tools\/(?:photos|local-vision|sound)\.js$/,
  /^src\/tools\/(?:edit|reframe)-video(?:\.js$|\/)/,
  /^src\/tools\/(?:find-moments|identify-speakers|remove-music)(?:\.js$|\/)/,
];

function ast(root, file) {
  return parse(fs.readFileSync(path.join(root, file), "utf8"), { ecmaVersion: "latest", sourceType: "module" }).body;
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (typeof node.type === "string") visit(node);
  for (const key in node) {
    if (key === "loc" || key === "range") continue;
    const v = node[key];
    if (v && typeof v === "object") walk(v, visit);
  }
}

function resolve(importer, spec) {
  return slash(path.posix.normalize(path.posix.join(path.posix.dirname(importer), spec)));
}

function exportsOf(root, file) {
  const found = new Map();
  for (const node of ast(root, file)) {
    if (node.type === "ExportDefaultDeclaration") throw Error(`${file}: Drawer tool asset cannot borrow a default export.`);
    if (node.type === "ExportAllDeclaration") {
      if (node.exported) throw Error(`${file}: name the exports a drawer tool borrows.`);
      for (const [name, isAsync] of exportsOf(root, resolve(file, node.source.value))) found.set(name, isAsync);
    }
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const { exported } of node.specifiers) found.set(exported.name, false);
    if (node.declaration?.type === "VariableDeclaration") {
      if (node.declaration.kind !== "const") throw Error(`${file}: Drawer tool asset can only borrow const and function exports.`);
      for (const { id, init } of node.declaration.declarations) found.set(id.name, !!init?.async);
    } else if (node.declaration) found.set(node.declaration.id.name, !!node.declaration.async);
  }
  return found;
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
      else if (s.type === "ImportDefaultSpecifier") throw Error(`${importer}: Drawer tool asset cannot borrow a default export (${spec}).`);
      else wanted.push((s.imported || s.local).name);
    }
  }
  return whole ? [...exportsOf(root, resolve(importer, spec)).keys()] : wanted;
}

// Parse `export const needs = { ... };` from src/tools/studio.js without
// changing source anchors used by scripts/new-tool.mjs or unit tests.
export function extractStudioNeeds(root) {
  const studioPath = path.join(root, "src/tools/studio.js");
  const src = fs.readFileSync(studioPath, "utf8");
  const program = parse(src, { ecmaVersion: "latest", sourceType: "module" });
  const decl = program.body.find(
    n => n.type === "ExportNamedDeclaration" &&
      n.declaration?.type === "VariableDeclaration" &&
      n.declaration.declarations.some(d => d.id.name === "needs")
  );
  if (!decl) throw Error("drawer-tools-asset: export const needs not found in src/tools/studio.js");
  const init = decl.declaration.declarations.find(d => d.id.name === "needs")?.init;
  if (!init || init.type !== "ObjectExpression") throw Error("drawer-tools-asset: needs is not an object literal");

  const entries = [];
  for (const prop of init.properties) {
    if (prop.type !== "Property" || prop.computed) throw Error("drawer-tools-asset: unexpected property in needs");
    const id = prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
    const valueSource = src.slice(prop.value.start, prop.value.end);
    const dynamicImports = [];
    walk(prop.value, n => {
      if (n.type === "ImportExpression" && n.source?.type === "Literal" && typeof n.source.value === "string") {
        dynamicImports.push(n.source.value);
      }
    });
    entries.push({ id, valueSource, dynamicImports });
  }
  return { src, needsStart: decl.start, needsEnd: decl.end, entries };
}

// A generated drawer forwards (ctx, files) to one async export. Serialize
// that forwarding step once for chat, avoiding a bundled module namespace
// and dynamic import wrapper per tool. Custom open handlers keep their stubs.
export function compactChatNeeds(source, built) {
  const edits = [];
  walk(parse(source, { ecmaVersion: "latest", sourceType: "module" }), node => {
    if (node.type !== "Property" || node.computed || node.key.name !== "open") return;
    const { start, end } = node.value;
    const match = /^async \(ctx, files\) => \(await import\("(\.\/[\w-]+\.js)"\)\)\.run\(ctx, files\)$/.exec(source.slice(start, end));
    if (!match) return;
    const asset = built.get(resolve("src/tools/studio.js", match[1]));
    if (asset?.ways.includes("run")) edits.push({ start, end, hash: asset.b64 });
  });
  if (!edits.length) return source;
  for (const { start, end, hash } of edits.reverse()) {
    source = source.slice(0, start) + "openDrawerAsset(" + JSON.stringify(hash) + ")" + source.slice(end);
  }
  return 'import { call as callDrawerAsset } from "drawer-tools-loader";\n' +
    'const openDrawerAsset = hash => callDrawerAsset(hash, "run");\n' + source;
}

// Builds separate hashed /tool-local-<hash>.js files for any drawer tool
// dynamically imported by studio.js outside the core inline and video/media sets.
export async function buildDrawerToolAssets({ root }) {
  const { entries, src } = extractStudioNeeds(root);
  const targets = new Map();
  for (const entry of entries) {
    for (const spec of entry.dynamicImports) {
      if (!spec.startsWith("./")) continue;
      const file = resolve("src/tools/studio.js", spec);
      if (INLINE_OR_HANDLED.some(re => re.test(file))) continue;
      if (!fs.existsSync(path.join(root, file))) continue;
      if (!targets.has(file)) targets.set(file, entry.id);
    }
  }
  if (!targets.size) {
    return {
      chunks: {},
      count: 0,
      plugin: { name: "drawer-tools-stubs", setup() {} },
    };
  }

  const lent = new Map();
  const built = new Map();
  const chunks = {};
  const list = [...targets.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const CONCURRENCY = 8;

  async function buildOne(file, id) {
    const ownPrefix = `src/tools/${id}/`;
    const isOwn = f => f === file || f.startsWith(ownPrefix);
    const ways = [...exportsOf(root, file)].filter(([, isAsync]) => isAsync).map(([name]) => name);
    if (!ways.length) return;
    const entryVirtual = path.join(root, `tool-local-${id}.js`);
    const result = await Bun.build({
      entrypoints: [entryVirtual],
      target: "browser", minify: true, write: false,
      define: { __SITE_BUILD__: LENT + ".site", __APP_BUILD__: LENT + ".build" },
      plugins: [{
        name: `tool-local-asset-${id}`,
        setup(build) {
          build.onResolve({ filter: /tool-local-.*\.js$/ }, args =>
            args.path === entryVirtual ? { path: entryVirtual, namespace: "tool-local-entry" } : undefined);
          build.onLoad({ filter: /.*/, namespace: "tool-local-entry" }, () => ({
            contents: `export { ${ways.join(", ")} } from ${JSON.stringify(path.join(root, file))};`,
            loader: "js",
          }));
          build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, ({ path: spec, importer }) => {
            const from = slash(path.relative(root, importer));
            if (!isOwn(from)) return;
            const dep = resolve(from, spec);
            if (isOwn(dep)) return;
            if (!dep.startsWith("src/")) throw Error(`${from} imports ${spec}, outside src/.`);
            const wanted = names(importedNames(root, from, spec));
            const known = exportsOf(root, dep);
            for (const name of wanted) if (!known.has(name)) throw Error(`${from}: ${dep} does not export ${name}.`);
            lent.set(dep, names([...(lent.get(dep) || []), ...wanted]));
            return { path: from + "|" + dep + "|" + wanted.join(), namespace: "tool-local-lent" };
          });
          build.onLoad({ filter: /.*/, namespace: "tool-local-lent" }, ({ path: key }) => {
            const [, dep, wanted] = key.split("|");
            return {
              contents: wanted ? `export const { ${wanted.replaceAll(",", ", ")} } = ${LENT}.modules[${JSON.stringify(dep)}];` : "",
              loader: "js",
            };
          });
        },
      }],
    });
    if (!result.success) throw new AggregateError(result.logs, `Drawer tool build failed (${id})`);
    const raw = await result.outputs[0].text();
    const min = (await minify(raw, { module: true, ecma: 2022, compress: false })).code;
    const code = min.length < raw.length ? min : raw;
    const sha256 = crypto.createHash("sha256").update(code).digest("hex");
    const b64 = Buffer.from(sha256, "hex").toString("base64");
    const assetPath = `/tool-local-${sha256.slice(0, 12)}.js`;
    chunks[assetPath] = code;
    built.set(file, { assetPath, sha256, b64, ways });
  }

  for (let i = 0; i < list.length; i += CONCURRENCY) {
    await Promise.all(list.slice(i, i + CONCURRENCY).map(([file, id]) => buildOne(file, id)));
  }

  const modules = [...lent].sort(([a], [b]) => (a < b ? -1 : 1));
  const loader = `${modules.map(([from, wanted], i) =>
    `import { ${wanted.map((name, j) => `${name} as m${i}_${j}`).join(", ")} } from ${JSON.stringify(path.join(root, from))};`).join("\n")}
const site = typeof __SITE_BUILD__ !== "undefined" && __SITE_BUILD__;
const cache = new Map();
const hex = s => Array.from(atob(s), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
export function load(b64) {
  ${LENT} ??= { site: site || undefined, build: __APP_BUILD__, modules: { ${modules.map(([from, wanted], i) =>
    `${JSON.stringify(from)}: { ${wanted.map((name, j) => `${name}: m${i}_${j}`).join(", ")} }`).join(", ")} } };
  let p = cache.get(b64);
  if (!p) {
    const sha = hex(b64), file = "/tool-local-" + sha.slice(0, 12) + ".js";
    p = fetchTool(file, sha).catch(err => { cache.delete(b64); throw err; });
    cache.set(b64, p);
  }
  return p;
}
export const call = (b64, name) => (...args) => load(b64).then(m => m[name](...args));
async function fetchTool(file, sha256) {
  if (site) return import(file);
  const { verifiedImport } = await import(${JSON.stringify(path.join(root, "src/tools/verified-import.js"))});
  return verifiedImport("https://tooldrawer.app" + file, sha256);
}`;

  const stubs = new Map();
  for (const [file, { b64, ways }] of built) {
    stubs.set(
      file,
      `import { call } from "drawer-tools-loader";\n` +
      ways.map(name => `export const ${name} = call(${JSON.stringify(b64)}, ${JSON.stringify(name)});`).join("\n")
    );
  }

  const plugin = {
    name: "drawer-tools-stubs",
    setup(build) {
      build.onLoad({ filter: /\/src\/tools\/studio\.js$/ }, () => ({
        contents: compactChatNeeds(src, built), loader: "js",
      }));
      build.onResolve({ filter: /^drawer-tools-loader$/ }, () => ({ path: "drawer-tools-loader", namespace: "drawer-tools-page" }));
      build.onResolve({ filter: /^\/tool-local-/ }, ({ path: spec }) => ({ path: spec, external: true }));
      build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, ({ path: spec, importer }) => {
        if (!importer || importer.startsWith("tool-local-")) return;
        const from = slash(path.relative(root, importer));
        if (!from.startsWith("src/")) return;
        const target = resolve(from, spec);
        if (!stubs.has(target)) return;
        return { path: target, namespace: "drawer-tools-page" };
      });
      build.onLoad({ filter: /.*/, namespace: "drawer-tools-page" }, ({ path: key }) => ({
        contents: key === "drawer-tools-loader" ? loader : stubs.get(key),
        loader: "js",
      }));
    },
  };

  return { chunks, count: built.size, plugin };
}

// Pre-renders one small JSON payload per tool guide so switching tools fetches
// only the target tool's guide (~1-3 KB) instead of bundling all N guides.
export function buildGuidePayloads() {
  const ORIGIN_TOKEN = "__TOOLDRAWER_ORIGIN__";
  const payloads = {};
  const hash = crypto.createHash("sha256");
  for (const id of Object.keys(guides).sort()) {
    const data = pageData(id, ORIGIN_TOKEN);
    const payload = JSON.stringify({
      title: data.title,
      description: data.description,
      path: "/" + id,
      imagePath: id === "generate-image" ? "/art/tools/generate-image.svg" : `/art/share/${id}.png`,
      schema: JSON.stringify(data.schema).replaceAll("<", "\\u003c"),
      html: renderGuide(id),
    });
    payloads[id] = payload;
    hash.update(id).update("\0").update(payload).update("\0");
  }
  return { payloads, version: hash.digest("hex").slice(0, 12) };
}

// Packs src/tools/drawers.js for single-file chat builds by replacing repeated
// property names and shared category/accept/pick/formats strings with compact
// tuples. Verified against the live DRAWERS export on every build.
function expandChatDrawers(rows, pool, downloadSize, formerNames) {
  const val = x => typeof x === "number" ? pool[x] : x;
  return rows.map(([id, name, cat, model, tagline, keywords, accept, pick, formats, multi]) => {
    const aliases = formerNames[id] || [];
    const item = {
      id,
      name,
      category: val(cat),
      model,
      tagline,
      description: tagline,
      fullName: name,
      accept: val(accept),
      pick: val(pick),
      formats: val(formats),
      tags: [...keywords.split(" "), ...aliases.map(a => a.toLowerCase())],
      aliases,
      status: "live",
      size: downloadSize[id],
      mcpToolName: id.replaceAll("-", "_"),
      art: id,
      path: "/" + id,
    };
    if (multi) item.multiple = true;
    return item;
  });
}

export function buildPackedChatDrawers() {
  const counts = new Map();
  const count = s => counts.set(s, (counts.get(s) || 0) + 1);
  for (const d of DRAWERS) {
    count(d.category);
    count(d.accept);
    count(d.pick);
    count(d.formats);
  }
  const pool = [...counts.entries()].filter(([, n]) => n >= 2).map(([s]) => s);
  const idx = new Map(pool.map((s, i) => [s, i]));
  const enc = s => idx.has(s) ? idx.get(s) : s;
  const rows = DRAWERS.map(d => {
    const aliases = FORMER_NAMES[d.id] || [];
    const keywords = (d.tags || []).slice(0, (d.tags || []).length - aliases.length).join(" ");
    const row = [d.id, d.name, enc(d.category), d.model, d.tagline, keywords, enc(d.accept), enc(d.pick), enc(d.formats)];
    if (d.multiple) row.push(1);
    return row;
  });
  const expected = DRAWERS.map(({ examplePrompt: _ep, ...rest }) => rest);
  deepStrictEqual(expandChatDrawers(rows, pool, DOWNLOAD_SIZE, FORMER_NAMES), expected);
  return (
    `export const FORMER_NAMES = Object.freeze(${JSON.stringify(FORMER_NAMES)});\n` +
    `export const DOWNLOAD_SIZE = Object.freeze(${JSON.stringify(DOWNLOAD_SIZE)});\n` +
    `export const DRAWERS = (${expandChatDrawers})(${JSON.stringify(rows)}, ${JSON.stringify(pool)}, DOWNLOAD_SIZE, FORMER_NAMES);\n`
  );
}

// Website bundle-splitting plugin: keeps each tool page O(1) as tools are added
// by swapping eager catalog/mounts for lazy facades and splitting studio.js needs.
export function createWebsiteSplitPlugin({ root, studioNeeds, swapped, siteRoutes }) {
  const needMap = new Map(studioNeeds.entries.map(e => [e.id, e]));
  return {
    name: "split-website-tools",
    setup(build) {
      build.onResolve({ filter: /^\.\/registry-mounts\.js$/ }, ({ importer }) => {
        if (!importer.replaceAll("\\", "/").endsWith("/src/tools/registry.js")) return;
        swapped.add("lazy registry mounts");
        return { path: path.join(root, "src/tools/registry-mounts-lazy.js") };
      });
      build.onResolve({ filter: /^(?:\.\.\/tools\/|\.\/)registry\.js$/ }, ({ importer }) => {
        const norm = importer.replaceAll("\\", "/");
        if (/\/src\/(?:ui\/(?:app|boot|drawer|recent-tools)|tools\/registry-mounts-lazy)\.js$/.test(norm)) {
          swapped.add("lazy site registry");
          return { path: path.join(root, "src/tools/registry-site-lazy.js") };
        }
      });
      // Only the standalone tool bundle uses the compact route table.
      build.onLoad({ filter: /\/src\/search-paths\.js$/ }, () => {
        swapped.add("site routes");
        return { contents: siteRoutes, loader: "js" };
      });
      // Website builds are never focused directory builds; keep directoryIds out of website chunks.
      build.onResolve({ filter: /\/edition\.js$/ }, ({ path: spec, importer }) => {
        if (importer && path.resolve(path.dirname(importer), spec) === path.join(root, "src/edition.js")) {
          swapped.add("site edition");
          return { path: "site-edition", namespace: "site-inline" };
        }
      });
      build.onLoad({ filter: /^site-edition$/, namespace: "site-inline" }, () => ({
        contents: "export const directoryIds = []; export const directoryBuild = false; export const inEdition = () => true;",
        loader: "js",
      }));
      // transcribe.js only reads DOWNLOAD_SIZE.transcribe; keep drawers.js out of /transcribe.
      build.onResolve({ filter: /^\.\/drawers\.js$/ }, ({ importer }) => {
        if (importer.replaceAll("\\", "/").endsWith("/src/tools/transcribe.js")) {
          swapped.add("transcribe download size");
          return { path: "transcribe-download-size", namespace: "site-inline" };
        }
      });
      build.onLoad({ filter: /^transcribe-download-size$/, namespace: "site-inline" }, () => ({
        contents: `export const DOWNLOAD_SIZE = { transcribe: ${JSON.stringify(DOWNLOAD_SIZE.transcribe)} };`,
        loader: "js",
      }));
      // Keep the lazy catalog chunk decoupled from tool chunks (like transcribe.js)
      // that also import the numeric constants in limits.js.
      build.onResolve({ filter: /^\.\/limits\.js$/ }, ({ importer }) => {
        if (importer.replaceAll("\\", "/").endsWith("/src/tools/drawers.js")) {
          return { path: "drawers-limits", namespace: "site-inline" };
        }
      });
      build.onLoad({ filter: /^drawers-limits$/, namespace: "site-inline" }, () => ({
        contents: fs.readFileSync(path.join(root, "src/tools/limits.js"), "utf8"),
        loader: "js",
      }));
      build.onLoad({ filter: /\/src\/tools\/registry-site-needs\.js$/ }, () => {
        swapped.add("lazy site need loaders");
        const rows = studioNeeds.entries.map(({ id }) =>
          `${JSON.stringify(id)}:()=>import(${JSON.stringify("studio-need:" + id)})`
        ).join(",");
        return {
          contents: `const L={${rows}};export const loadNeed=id=>L[id]?L[id]():Promise.resolve(null);`,
          loader: "js",
        };
      });
      build.onResolve({ filter: /^studio-need:/ }, ({ path: p }) => {
        const id = p.slice("studio-need:".length);
        if (needMap.has(id)) return { path: path.join(root, "src/tools", `__need_${id}.js`), namespace: "file" };
      });
      build.onLoad({ filter: /\/src\/tools\/__need_([^/]+)\.js$/ }, ({ path: p }) => {
        const id = path.basename(p).slice("__need_".length, -".js".length);
        const { valueSource } = needMap.get(id);
        return {
          contents:
            `import { VIDEO_FOLDER, canEditVideo } from "./edit-video/support.js";\n` +
            `import { REFRAME_FOLDER, canReframeVideo } from "./reframe-video/support.js";\n` +
            `const editedVideos = [VIDEO_FOLDER, async () => (await import("./edit-video.js")).clearLeftovers()];\n` +
            `export default ${valueSource};\n`,
          loader: "js",
        };
      });
      build.onLoad({ filter: /\/src\/tools\/studio\.js$/ }, () => {
        swapped.add("split studio needs");
        const contents = studioNeeds.src.slice(0, studioNeeds.needsStart) +
          "export const needs = {};" +
          studioNeeds.src.slice(studioNeeds.needsEnd);
        return { contents, loader: "js" };
      });
    },
  };
}
