#!/usr/bin/env node
// Scaffold a new ToolDrawer tool in one step, or undo one. --help lists the options.
// Every spot the author must finish is marked TODO(new-tool <id>).
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { guardArgs, isMain } from "./args.mjs";
import { DRAWER_ACCEPTS, derivedFiles, plan } from "./new-tool/plan.mjs";
import { formatPreflight, preflightTool } from "./new-tool/preflight.mjs";
import { HELD_OUT_SETS, HEADER, OPTIONS_PREFIX, marker } from "./new-tool/templates.mjs";

const CATEGORIES = ["Audio", "Images", "Video", "Text"];
const USAGE = `Usage:
  node scripts/new-tool.mjs <id> --title "<Title>" --does "<one sentence: input → result>"
       [--accepts ${Object.keys(DRAWER_ACCEPTS).join("|")}] [--text] [--model "<Name>"]
       [--category ${CATEGORIES.join("|")}] [--keywords "a b c"] [--example "<prompt>"] [--related <id>]
       [--license "<SPDX>"] [--download-mb <N> | --no-download] [--repo "<owner/repo>"]
       [--when "<use case>"] [--for-other "<sibling case>"] [--limit "<limit sentence>"] [--dry-run]
  node scripts/new-tool.mjs <id> --preflight [--json]
  node scripts/new-tool.mjs <id> --remove [--dry-run] [--force]`;

// Paths the Worker serves itself. A tool here would shadow or be shadowed by them.
const RESERVED = new Set(["home", "docs", "privacy", "terms", "mcp", "api", "art", "examples", "health", "claude",
  "tools", "in-chat", "voice-engine", "llms", "components", "assets", "static", "index", "app", "open", "find"]);
const STOP = new Set("a an and the of to for from in on into with your you my it its or as by at is are be this that than".split(" "));
const SCAFFOLD_PREFIX = "// scaffold options: ";

class Fail extends Error {}
const fail = (message) => { throw new Fail(message); };
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Check whether a file contains a standalone reference to the tool id or snake id.
export function hasToolReference(src, id, snake = id.replaceAll("-", "_")) {
  const idRe = escRe(id), snakeRe = escRe(snake);
  return new RegExp(
    `["'\`](?:${idRe}|${snakeRe}|${snakeRe}_results)["'\`]|(?:^|[\\s,{])${idRe}\\s*:|(?:^|[\\s,{])${snakeRe}\\s*:`,
    "m",
  ).test(src);
}

// Verify parent directory is writable (walking up to the nearest existing ancestor).
function checkParentWritable(filePath) {
  let cur = dirname(filePath);
  while (!existsSync(cur) && dirname(cur) !== cur) cur = dirname(cur);
  accessSync(cur, constants.W_OK | constants.X_OK);
}

// Write a file atomically via a same-directory temp file + rename.
// Refuses to silently bypass read-only permissions on an existing target.
export function atomicWriteFileSync(filePath, content) {
  const target = resolve(filePath);
  const dir = dirname(target);
  let existingMode = null;
  if (existsSync(target)) {
    accessSync(target, constants.W_OK);
    existingMode = statSync(target).mode & 0o777;
  }
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  let renamed = false;
  try {
    writeFileSync(tmp, content, existingMode !== null ? { flag: "wx", mode: existingMode } : { flag: "wx" });
    renameSync(tmp, target);
    renamed = true;
  } finally {
    if (!renamed) rmSync(tmp, { force: true });
  }
}

// Apply a batch of file creates, updates and deletes atomically with preflight checks and rollback.
export function commitTransaction({ creates = new Map(), updates = new Map(), deletes = [] }) {
  for (const filePath of creates.keys()) checkParentWritable(filePath);
  for (const filePath of updates.keys()) {
    accessSync(filePath, constants.W_OK);
    checkParentWritable(filePath);
  }
  for (const filePath of deletes) {
    if (!existsSync(filePath)) continue;
    checkParentWritable(filePath);
  }

  const originals = new Map();
  for (const filePath of updates.keys()) originals.set(filePath, readFileSync(filePath));
  const deletedOriginals = new Map();
  for (const filePath of deletes) {
    if (existsSync(filePath)) deletedOriginals.set(filePath, readFileSync(filePath));
  }

  const created = [];
  const updated = [];
  const removed = [];
  try {
    for (const [filePath, content] of creates) {
      atomicWriteFileSync(filePath, content);
      created.push(filePath);
    }
    for (const [filePath, content] of updates) {
      atomicWriteFileSync(filePath, content);
      updated.push(filePath);
    }
    for (const filePath of deletes) {
      if (!existsSync(filePath)) continue;
      rmSync(filePath);
      removed.push(filePath);
    }
  } catch (err) {
    for (const filePath of removed.reverse()) {
      try { atomicWriteFileSync(filePath, deletedOriginals.get(filePath)); } catch {}
    }
    for (const filePath of updated.reverse()) {
      try { atomicWriteFileSync(filePath, originals.get(filePath)); } catch {}
    }
    for (const filePath of created.reverse()) {
      try { rmSync(filePath, { force: true }); } catch {}
    }
    throw err;
  }
}

function options(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: "string" }, does: { type: "string" }, accepts: { type: "string" },
      model: { type: "string" }, category: { type: "string" }, keywords: { type: "string" }, example: { type: "string" },
      related: { type: "string" }, license: { type: "string" }, "download-mb": { type: "string" },
      "no-download": { type: "boolean" }, repo: { type: "string" }, when: { type: "string" },
      "for-other": { type: "string" }, limit: { type: "string" }, preflight: { type: "boolean" },
      json: { type: "boolean" }, text: { type: "boolean" }, "dry-run": { type: "boolean" },
      remove: { type: "boolean" }, force: { type: "boolean" }, root: { type: "string" },
    },
  });
  return { values, positionals };
}

function validateId(id) {
  if (!id) fail("Give the tool id first, for example: node scripts/new-tool.mjs note-cleaner --title ...");
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 40)
    fail(`"${id}" is not a kebab-case id. Use lowercase letters, digits and single hyphens, starting with a letter.`);
  if (RESERVED.has(id)) fail(`"${id}" is a reserved site path. Pick another id.`);
}

// Text checks keep this offline and independent of the app's module graph.
function assertUnused(root, id, extraFiles = []) {
  const snake = id.replaceAll("-", "_");
  const files = [...new Set([
    "src/tools/drawers.js",
    "src/tools/registry.js",
    "src/worker/catalog.js",
    "src/worker/mcp.js",
    "src/guides.js",
    ...extraFiles,
  ])];
  for (const file of files) {
    const path = join(root, file);
    if (existsSync(path) && hasToolReference(readFileSync(path, "utf8"), id, snake)) {
      fail(`The id "${id}" is already used in ${file}.`);
    }
  }
  if (existsSync(join(root, "public", id))) fail(`public/${id} exists and would shadow the /${id} page.`);
}

function words(text) {
  return [...new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))];
}

export function buildOptions(id, v) {
  const title = v.title?.trim();
  if (!title) fail("--title is required, for example --title \"Note Cleaner\".");
  if (/["\\`]/.test(title)) fail("--title cannot contain quotes, backslashes or backticks.");
  let does = v.does?.trim().replace(/\s+/g, " ");
  if (!does) fail("--does is required: one sentence from input to result.");
  if (!/[.!?]$/.test(does)) does += ".";
  if (does.length > 120) fail("--does should be one short sentence (120 characters or fewer).");
  const accepts = v.accepts || "text";
  if (!DRAWER_ACCEPTS[accepts]) fail(`--accepts must be one of: ${Object.keys(DRAWER_ACCEPTS).join(", ")}.`);
  const category = v.category || { audio: "Audio", image: "Images", video: "Video" }[accepts] || "Text";
  if (!CATEGORIES.includes(category)) fail(`--category must be one of: ${CATEGORIES.join(", ")}.`);
  const related = v.related || ({ Audio: "clean-audio", Images: "cutout", Video: "edit-video" })[category] || "transcribe";
  if (related === id) fail("--related must name another tool.");
  const keywords = (v.keywords || words(id.replaceAll("-", " ") + " " + title + " " + does + " " + (v.example || "")).join(" ")).trim();
  if (!keywords) fail("--keywords is empty.");
  const noDownload = !!v["no-download"] || !!v.noDownload;
  const rawMb = v["download-mb"] ?? v.downloadMb;
  let downloadMb;
  if (rawMb !== undefined && rawMb !== null && rawMb !== "") {
    if (noDownload) fail("Use either --download-mb or --no-download, not both.");
    const parsed = Number(rawMb);
    if (!Number.isFinite(parsed) || parsed <= 0) fail("--download-mb must be a positive number.");
    downloadMb = parsed;
  }
  const license = v.license?.trim();
  if (license && /["\\`\r\n]/.test(license)) fail("--license cannot contain quotes, backslashes, backticks or newlines.");
  const repo = v.repo?.trim();
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) fail("--repo must look like owner/model-repo.");
  const cleanOpt = (val, flag) => {
    const s = val?.trim().replace(/\s+/g, " ");
    if (!s) return undefined;
    if (/["\\`\r\n]/.test(s)) fail(`${flag} cannot contain quotes, backslashes, backticks or newlines.`);
    return s;
  };
  const when = cleanOpt(v.when, "--when");
  const forOther = cleanOpt(v["for-other"] ?? v.forOther, "--for-other");
  const limit = cleanOpt(v.limit, "--limit");
  return {
    id, snake: id.replaceAll("-", "_"), title, does, accepts, category, related, keywords,
    model: v.model?.trim() || "Placeholder",
    example: (v.example || does).trim(),
    text: !!v.text,
    singleSeed: true,
    ...(license ? { license } : {}),
    ...(downloadMb ? { downloadMb } : {}),
    ...(noDownload ? { noDownload: true } : {}),
    ...(v.wireSize ? { wireSize: v.wireSize } : {}),
    ...(repo ? { repo } : {}),
    ...(when ? { when } : {}),
    ...(forOther ? { forOther } : {}),
    ...(limit ? { limit } : {}),
    ...(v.cli ? { cli: true } : {}),
  };
}

const count = (text, needle) => text.split(needle).length - 1;
const preview = (text) => text.trim().split("\n")[0].slice(0, 100);

function parseSetItems(src, e) {
  const re = new RegExp(`${escRe(e.anchor)}([^)]*)\\);`, "g");
  const matches = [...src.matchAll(re)];
  if (matches.length !== 1) {
    fail(`${e.file}: anchor for ${e.why} ${matches.length ? `occurs ${matches.length} times` : "not found"}: ${JSON.stringify(e.anchor)}. Update scripts/new-tool/plan.mjs.`);
  }
  const [full, inner] = matches[0];
  const trimmed = inner.trim();
  if (!trimmed) return { full, items: [] };
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    fail(`${e.file}: cannot parse ${e.why} entries (${trimmed}).`);
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    fail(`${e.file}: unexpected ${e.why} format (${trimmed}).`);
  }
  return { full, items: parsed };
}

function applySetItem(src, e, { skipIfPresent = false } = {}) {
  const { full, items } = parseSetItems(src, e);
  if (items.includes(e.value)) {
    if (skipIfPresent) return src;
    fail(`The id "${e.value}" is already used in ${e.file}.`);
  }
  const next = [...items, e.value];
  const replacement = `${e.anchor}[${next.map((v) => JSON.stringify(v)).join(", ")}]);`;
  return src.replace(full, () => replacement);
}

function removeSetItem(src, e) {
  const { full, items } = parseSetItems(src, e);
  const hits = items.filter((item) => item === e.value).length;
  if (hits === 0) return { src, found: false };
  if (hits > 1) fail(`${e.file}: the ${e.why} appears more than once. Remove it by hand.`);
  const next = items.filter((item) => item !== e.value);
  const replacement = next.length ? `${e.anchor}[${next.map((v) => JSON.stringify(v)).join(", ")}]);` : `${e.anchor});`;
  return { src: src.replace(full, () => replacement), found: true };
}

const OPEN_TOOL_TEXT_PREFIX = "Optional text already in chat for ";
const OPEN_TOOL_TEXT_SUFFIX = ". Omit for private scripts so the user can paste them in the local panel.";
const OPEN_TOOL_TEXT_MAX = 240;

function drawerTitleMap(drawersSrc, extra = {}) {
  const titles = new Map(Object.entries(extra));
  for (const m of drawersSrc.matchAll(/\bid:\s*("(?:\\.|[^"\\])*")[\s\S]*?\bname:\s*("(?:\\.|[^"\\])*")/g)) {
    try {
      titles.set(JSON.parse(m[1]), JSON.parse(m[2]));
    } catch {}
  }
  return titles;
}

export function formatOpenToolTextDescription(titles) {
  const clean = titles.filter(Boolean);
  const full = `${OPEN_TOOL_TEXT_PREFIX}${[...clean, "Text to Speech"].join(", ")}${OPEN_TOOL_TEXT_SUFFIX}`;
  if (full.length <= OPEN_TOOL_TEXT_MAX) return full;
  for (let keep = clean.length - 1; keep >= 1; keep--) {
    const more = clean.length - keep;
    const candidate = `${OPEN_TOOL_TEXT_PREFIX}${clean.slice(0, keep).join(", ")}, Text to Speech and ${more} more text tool${more === 1 ? "" : "s"}${OPEN_TOOL_TEXT_SUFFIX}`;
    if (candidate.length <= OPEN_TOOL_TEXT_MAX) return candidate;
  }
  return `${OPEN_TOOL_TEXT_PREFIX}Text to Speech and text-capable tools${OPEN_TOOL_TEXT_SUFFIX}`;
}

function readTextCapableIds(src) {
  const m = src.match(/const TEXT_CAPABLE_TOOL_IDS = new Set\(([^)]*)\);/);
  if (!m) return [];
  const trimmed = m[1].trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [];
}

function replaceOpenToolTextDescription(src, e, nextDesc) {
  const re = /const OPEN_TOOL_TEXT_DESCRIPTION =\n(\s*)("(?:\\.|[^"\\])*");/g;
  const matches = [...src.matchAll(re)];
  if (matches.length !== 1) {
    fail(`${e.file}: anchor for ${e.why} ${matches.length ? `occurs ${matches.length} times` : "not found"}. Update scripts/new-tool/plan.mjs.`);
  }
  const [full, indent, raw] = matches[0];
  return {
    current: JSON.parse(raw),
    replace: () => src.replace(full, () => `const OPEN_TOOL_TEXT_DESCRIPTION =\n${indent}${JSON.stringify(nextDesc)};`),
  };
}

// Read each touched file once, apply every edit in memory, then return the changed map.
function applyEdits(root, edits, { skipExisting = false } = {}) {
  const changed = new Map();
  for (const e of edits) {
    const path = join(root, e.file);
    if (!changed.has(path)) {
      if (!existsSync(path)) fail(`${e.file} is missing. Is --root the repo root?`);
      changed.set(path, readFileSync(path, "utf8"));
    }
    const src = changed.get(path);
    if (e.kind === "set-item") {
      changed.set(path, applySetItem(src, e, { skipIfPresent: skipExisting }));
      continue;
    }
    if (e.kind === "text-desc") {
      const drawersPath = join(root, "src/tools/drawers.js");
      const drawersSrc = changed.get(drawersPath) ?? (existsSync(drawersPath) ? readFileSync(drawersPath, "utf8") : "");
      const titles = drawerTitleMap(drawersSrc, { [e.id]: e.title });
      const ids = readTextCapableIds(src);
      const nextDesc = formatOpenToolTextDescription(ids.map((id) => titles.get(id) ?? id));
      changed.set(path, replaceOpenToolTextDescription(src, e, nextDesc).replace());
      continue;
    }
    if (skipExisting && src.includes(e.text)) continue;
    const n = count(src, e.anchor);
    if (n !== 1)
      fail(`${e.file}: anchor for ${e.why} ${n ? `occurs ${n} times` : "not found"}: ${JSON.stringify(e.anchor)}. Update scripts/new-tool/plan.mjs.`);
    const at = src.indexOf(e.anchor) + (e.where === "after" ? e.anchor.length : 0);
    changed.set(path, src.slice(0, at) + e.text + src.slice(at));
  }
  return changed;
}

function removeEdits(root, edits, o, overrides = new Map()) {
  const changed = new Map(), absent = [], handEdited = [];
  for (const e of edits) {
    const path = join(root, e.file);
    if (!existsSync(path)) { absent.push(`${e.file} (missing)`); continue; }
    if (!changed.has(path)) changed.set(path, overrides.get(path) ?? readFileSync(path, "utf8"));
    const src = changed.get(path);
    if (e.kind === "set-item") {
      const res = removeSetItem(src, e);
      if (res.found) changed.set(path, res.src);
      else absent.push(`${e.file}: ${e.why} already absent`);
      continue;
    }
    if (e.kind === "text-desc") {
      const drawersPath = join(root, "src/tools/drawers.js");
      const drawersSrc = existsSync(drawersPath) ? readFileSync(drawersPath, "utf8") : "";
      const titles = drawerTitleMap(drawersSrc, { [e.id]: e.title });
      const remainingIds = readTextCapableIds(src);
      const nextDesc = formatOpenToolTextDescription(remainingIds.map((id) => titles.get(id) ?? id));
      const { current, replace } = replaceOpenToolTextDescription(src, e, nextDesc);
      if (current === nextDesc) {
        absent.push(`${e.file}: ${e.why} already absent`);
      } else if (current.startsWith(OPEN_TOOL_TEXT_PREFIX) && current.endsWith(OPEN_TOOL_TEXT_SUFFIX)) {
        changed.set(path, replace());
      } else if (current.includes(e.title)) {
        handEdited.push(`${e.file}: ${e.why} was edited by hand while "${e.title}" still appears there`);
      } else {
        absent.push(`${e.file}: ${e.why} already absent`);
      }
      continue;
    }
    // Prefer the exact spot next to its anchor. Fall back to a unique copy elsewhere.
    const joined = e.where === "after" ? e.anchor + e.text : e.text + e.anchor;
    if (count(src, joined) === 1) changed.set(path, src.replace(joined, () => e.anchor));
    else if (count(src, e.text) === 1) changed.set(path, src.replace(e.text, () => ""));
    else if (!src.includes(e.text)) {
      if (hasToolReference(src, o.id, o.snake)) {
        handEdited.push(`${e.file}: ${e.why} not found (edited by hand while "${o.id}" still exists there)`);
      } else {
        absent.push(`${e.file}: ${e.why} already absent`);
      }
    } else {
      fail(`${e.file}: the ${e.why} appears more than once. Remove it by hand.`);
    }
  }
  if (handEdited.length) {
    fail("Some generated edits were modified by hand and cannot be reverted safely without leaving orphaned entries. Revert or remove these entries first:\n  " + handEdited.join("\n  "));
  }
  return { changed, absent };
}

// Reconstruct generator options from shared files when src/tools/<id>.js was truncated/corrupt.
function reconstructOptions(root, id) {
  const snake = id.replaceAll("-", "_");
  const titleFromId = id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  let title = titleFromId, does = "Placeholder.", accepts = "text", category = "Text";
  let model = "Placeholder", keywords = id.replaceAll("-", " "), example = does, related = "transcribe", text = false;

  const drawersPath = join(root, "src/tools/drawers.js");
  if (existsSync(drawersPath)) {
    const src = readFileSync(drawersPath, "utf8");
    const m = src.match(new RegExp(`\\.\\.\\.drawer\\(\\{\\s*id:\\s*${escRe(JSON.stringify(id))}[\\s\\S]*?\\}\\),`));
    if (m) {
      const readField = (name) => {
        const fm = m[0].match(new RegExp(`${name}:\\s*("(?:\\\\.|[^"\\\\])*")`));
        return fm ? JSON.parse(fm[1]) : null;
      };
      title = readField("name") ?? title;
      category = readField("category") ?? category;
      model = readField("model") ?? model;
      does = readField("tagline") ?? does;
      keywords = readField("keywords") ?? keywords;
      example = readField("examplePrompt") ?? example;
      const acceptVal = readField("accept");
      if (acceptVal) {
        const found = Object.entries(DRAWER_ACCEPTS).find(([, [acc]]) => acc === acceptVal);
        if (found) accepts = found[0];
      }
    }
  }
  const guidesPath = join(root, "src/guides.js");
  if (existsSync(guidesPath)) {
    const src = readFileSync(guidesPath, "utf8");
    const m = src.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*\\{[\\s\\S]*?related:\\s*\\[("(?:\\\\.|[^"\\\\])*")`));
    if (m) related = JSON.parse(m[1]);
  }
  const mcpPath = join(root, "src/worker/mcp.js");
  if (existsSync(mcpPath)) {
    const src = readFileSync(mcpPath, "utf8");
    const m = src.match(/const TEXT_CAPABLE_TOOL_IDS = new Set\(([^)]*)\);/);
    if (m && m[1].trim()) {
      try {
        const items = JSON.parse(m[1].trim());
        if (Array.isArray(items) && items.includes(id)) text = true;
      } catch {}
    }
  }
  let license, downloadMb, noDownload = false, repo, cli = false;
  if (existsSync(drawersPath)) {
    const src = readFileSync(drawersPath, "utf8");
    const dlMatch = src.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*("(?:\\\\.|[^"\\\\])*")`));
    if (dlMatch && JSON.parse(dlMatch[1]) === "No download needed") noDownload = true;
  }
  const storagePath = join(root, "src/tools/model-storage.js");
  if (existsSync(storagePath)) {
    const src = readFileSync(storagePath, "utf8");
    const mbMatch = src.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*([\\d.]+)`));
    if (mbMatch) downloadMb = Number(mbMatch[1]);
  }
  const modelNotePath = join(root, "src/ui/model-note.js");
  if (downloadMb && existsSync(modelNotePath)) {
    const src = readFileSync(modelNotePath, "utf8");
    const rm = src.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*\\{[^\\n]*repo:\\s*("(?:\\\\.|[^"\\\\])*")`));
    if (rm) {
      const r = JSON.parse(rm[1]);
      if (!r.startsWith("models?search=")) repo = r;
    }
  }
  if (existsSync(guidesPath)) {
    const src = readFileSync(guidesPath, "utf8");
    const lm = src.match(new RegExp(`const LICENSES = \\{[\\s\\S]*?${escRe(JSON.stringify(id))}:\\s*("(?:\\\\.|[^"\\\\])*")`));
    if (lm) license = JSON.parse(lm[1]);
  }
  const agentsPath = join(root, "AGENTS.md");
  if (existsSync(agentsPath)) {
    const row = readFileSync(agentsPath, "utf8").split("\n").find((l) => l.includes(`| \`${id}\` |`));
    if (row && row.includes(`| \`${id}\` | \`${snake}\` | \`${id}\` |`)) cli = true;
  }
  return {
    id, snake, title, does, accepts, category, related, keywords, model, example, text,
    ...(license ? { license } : {}),
    ...(downloadMb ? { downloadMb } : {}),
    ...(noDownload ? { noDownload: true } : {}),
    ...(repo ? { repo } : {}),
    ...(cli ? { cli: true } : {}),
  };
}

function readStoredOptions(root, id, force) {
  const path = join(root, "src/tools", id + ".js");
  if (!existsSync(path)) fail(`src/tools/${id}.js is missing, so there is nothing generated to remove for "${id}".`);
  const source = readFileSync(path, "utf8");
  const lines = source.split("\n");
  if (lines[0] === HEADER && lines[1]?.startsWith(OPTIONS_PREFIX)) {
    try {
      const o = JSON.parse(lines[1].slice(OPTIONS_PREFIX.length));
      if (o && typeof o === "object" && o.id === id) {
        return { o, source, intactHeader: true, isScaffold: lines.some((l) => l.startsWith(SCAFFOLD_PREFIX)) };
      }
    } catch {
      if (!force) {
        fail(`src/tools/${id}.js has a truncated or invalid generator header. Restore it or rerun with --remove --force to clean up generated entries.`);
      }
      return { o: reconstructOptions(root, id), source, intactHeader: false, isScaffold: false };
    }
  }
  // Empty file or partial header/marker from an interrupted write.
  const looksPartial = source.length === 0 || source.startsWith(HEADER.slice(0, 12)) || source.includes(OPTIONS_PREFIX) || source.includes(marker(id));
  if (looksPartial) {
    if (!force) {
      fail(`src/tools/${id}.js has no readable generator header (empty or partially written). Rerun with --remove --force to clean up generated entries.`);
    }
    return { o: reconstructOptions(root, id), source, intactHeader: false, isScaffold: false };
  }
  fail(`src/tools/${id}.js has no generator header. It was not made by this script, or the header was removed.`);
}

// Detect whether an interrupted generate of the exact same options left partial files/edits behind.
function canResumeInterruptedGenerate(root, o, p) {
  const panelPath = join(root, `src/tools/${o.id}.js`);
  if (!existsSync(panelPath)) return false;
  const expectedPanel = p.files.find((f) => f.file === `src/tools/${o.id}.js`)?.content;
  if (!expectedPanel || readFileSync(panelPath, "utf8") !== expectedPanel) return false;
  let missingAnything = false;
  for (const f of p.files) {
    const full = join(root, f.file);
    if (!existsSync(full)) { missingAnything = true; continue; }
    if (Buffer.isBuffer(f.content)) {
      if (!readFileSync(full).equals(f.content)) return false;
    } else if (readFileSync(full, "utf8") !== f.content) return false;
  }
  for (const e of p.edits) {
    const full = join(root, e.file);
    if (!existsSync(full)) return false;
    const src = readFileSync(full, "utf8");
    if (e.kind === "set-item") {
      try {
        const { items } = parseSetItems(src, e);
        if (!items.includes(e.value)) missingAnything = true;
      } catch {
        return false;
      }
      continue;
    }
    if (e.kind === "text-desc") {
      try {
        const drawersPath = join(root, "src/tools/drawers.js");
        const drawersSrc = existsSync(drawersPath) ? readFileSync(drawersPath, "utf8") : "";
        const titles = drawerTitleMap(drawersSrc, { [e.id]: e.title });
        const ids = readTextCapableIds(src);
        const want = formatOpenToolTextDescription(ids.map((id) => titles.get(id) ?? id));
        if (replaceOpenToolTextDescription(src, e, want).current !== want) missingAnything = true;
      } catch {
        return false;
      }
      continue;
    }
    if (!src.includes(e.text)) {
      if (hasToolReference(src, o.id, o.snake)) return false;
      missingAnything = true;
    }
  }
  return missingAnything;
}

function todoList(root, o, { edits, files }) {
  const tag = marker(o.id), spots = [];
  const binaryFiles = new Set(files.filter((f) => Buffer.isBuffer(f.content)).map((f) => f.file));
  const paths = [...new Set([...edits.map((e) => e.file), ...files.map((f) => f.file)])];
  for (const file of paths) {
    if (binaryFiles.has(file)) continue;
    const path = join(root, file);
    if (!existsSync(path)) continue;
    readFileSync(path, "utf8").split("\n").forEach((line, i) => {
      if (line.includes(tag)) spots.push(`  ${file}:${i + 1}  ${line.trim().replace(/^(\/\/|<!--)\s*/, "").replace(/\s*-->$/, "")}`);
    });
  }
  const chip = `{ id: "${o.category.toLowerCase()}", label: "${o.category}" }`;
  if (!readFileSync(join(root, "src/tools/registry.js"), "utf8").includes(chip))
    spots.push(`  src/tools/registry.js  add ${chip} to TOOL_CATEGORIES, or the tool shows only under All`);
  spots.push(`  tests/<training set>/${o.id}.json  replace the queries starter and fill the remaining training sets, then run node scripts/build-search-model.mjs`);
  spots.push(`  tests/<${HELD_OUT_SETS.join("|")}>/${o.id}.json  have an independent writer supply requests. Never train or tune on these.`);
  return spots;
}

function nextSteps(o) {
  return `
Next steps
  1. Fill every ${marker(o.id)} above (search: grep -rn "${marker(o.id)}" src tests art public scripts).
  2. Add the model: npm run add-model, then set its name, keywords and size where the list above says.
     Add it to models in src/ui/model-note.js, the website's line with its size and Delete button.
     Add warm to its row in src/tools/studio.js if it keeps a worker warm.
  3. Add the CLI command and local MCP tool (docs/agent-cli.md).
     Check docs/app-design.md#agent-first-product-rules and prove a handoff without a UI.
  4. npm run build:ui
  5. Check the MCP change, then refresh the snapshot for this intended change only:
       node --test tests/catalog.test.mjs tests/perf-build-bundle.test.mjs tests/mcp-snapshot.test.mjs
       UPDATE_MCP_SNAPSHOT=1 node --test tests/mcp-snapshot.test.mjs
  6. Draw custom artwork in art/tools/${o.id}.svgfrag, public/art/tools/${o.id}.svg and public/art/flat/${o.id}.svg, then:
       node scripts/render-tool-icons.mjs ${o.id}
  7. Give it a quality metric: scripts/bench/references/${o.id}.json, a bench task, then its
     TOOL_METRICS entry in scripts/bench/tool-metrics.mjs (tests/tool-quality.test.mjs fails until then).
  8. Run preflight to see remaining blockers: node scripts/new-tool.mjs ${o.id} --preflight
  9. npm test, then QA_PORT=8979 npm run qa -- --grep "${o.id}"
  10. Work through docs/tool-quality.md on phone and desktop widths, light and dark, keyboard only.
  11. Look for hand-written lists that still miss the tool. These files name two finished tools and not this one.
      Some leave a tool out on purpose:
       git grep -L -e '${o.id.replaceAll("-", "[-_]")}' -- $(git grep -l --all-match -e 'reframe[-_]video' --or -e 'edit[-_]video' \\
         -- src public packages/tooldrawer/src packages/tooldrawer/README.md README.md llms-install.md)
  Optional: directoryIds in src/edition.js, an intentFor rule in src/tools/intent.js,
  and websiteApps in src/website.js.
  Undo everything: node scripts/new-tool.mjs ${o.id} --remove`;
}

// Compute the full in-memory plan for generating a tool without writing to disk.
export function prepareGenerate(root, o) {
  validateId(o.id);
  const p = plan(o);
  const editFiles = p.edits.map((e) => e.file);
  const resuming = canResumeInterruptedGenerate(root, o, p);
  if (!resuming) {
    assertUnused(root, o.id, editFiles);
    for (const f of p.files) if (existsSync(join(root, f.file))) fail(`${f.file} already exists.`);
  } else if (existsSync(join(root, "public", o.id))) {
    fail(`public/${o.id} exists and would shadow the /${o.id} page.`);
  }
  const changed = applyEdits(root, p.edits, { skipExisting: resuming }); // validates every anchor before anything is written
  const creates = new Map();
  for (const f of p.files) {
    const full = join(root, f.file);
    if (!resuming || !existsSync(full)) creates.set(full, f.content);
  }
  const updates = new Map();
  for (const [filePath, text] of changed) {
    if (readFileSync(filePath, "utf8") !== text) updates.set(filePath, text);
  }
  return { p, creates, updates, resuming };
}

function generate(root, o, dry) {
  const { p, creates, updates, resuming } = prepareGenerate(root, o);
  console.log(`${dry ? "Would create" : resuming ? "Resuming" : "Creating"} "${o.id}" (${o.title})`);
  for (const f of p.files) console.log(`  new   ${f.file}  (${f.why})`);
  for (const e of p.edits) console.log(`  edit  ${e.file}  ${e.why}: ${preview(e.text)}`);
  if (dry) return console.log("\nDry run: nothing written.");
  commitTransaction({ creates, updates });
  console.log(`\nFinish these (${marker(o.id)}):\n` + todoList(root, o, p).join("\n"));
  console.log(nextSteps(o));
}

// Compute the full in-memory plan for removing a generated tool without writing to disk.
export function prepareRemove(root, id, { force = false, allowModified = new Set(), overrides = new Map() } = {}) {
  validateId(id);
  const { o, isScaffold } = readStoredOptions(root, id, force);
  if (isScaffold && !force && !allowModified.size) {
    fail(`src/tools/${id}.js was scaffolded by .agents/skills/new-tool/scripts/scaffold.mjs. Run scaffold.mjs --remove ${id} to undo it cleanly.`);
  }
  const p = plan(o);
  if (!force) {
    const editedFiles = [];
    for (const f of p.files) {
      if (allowModified.has(f.file)) continue;
      const full = join(root, f.file);
      if (!existsSync(full)) continue;
      const expectedBytes = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, "utf8");
      if (sha256(readFileSync(full)) !== sha256(expectedBytes)) {
        editedFiles.push(f.file);
      }
    }
    if (editedFiles.length) {
      fail(`Refusing to delete edited generated file(s) without --force:\n  ${editedFiles.join("\n  ")}\nRevert them or rerun with --force to delete them anyway.`);
    }
  }
  const { changed, absent } = removeEdits(root, p.edits, o, overrides);
  const updates = new Map();
  for (const [filePath, text] of changed) {
    if (readFileSync(filePath, "utf8") !== text) updates.set(filePath, text);
  }
  const doomed = [...p.files.map((f) => f.file), ...derivedFiles(id)].filter((f) => existsSync(join(root, f)));
  return { o, p, updates, doomed, absent };
}

function remove(root, id, dry, force) {
  const { p, updates, doomed, absent } = prepareRemove(root, id, { force });
  console.log(`${dry ? "Would remove" : "Removing"} "${id}"`);
  for (const f of doomed) console.log(`  delete  ${f}`);
  for (const e of p.edits) console.log(`  revert  ${e.file}  ${e.why}`);
  for (const s of absent) console.log(`  absent  ${s}`);
  if (dry) return console.log("\nDry run: nothing changed.");
  commitTransaction({ updates, deletes: doomed.map((f) => join(root, f)) });
  console.log(`
Removed. If you refreshed the MCP snapshot for this tool, restore it:
  git checkout -- tests/fixtures/mcp-responses.json   (or rebuild and rerun UPDATE_MCP_SNAPSHOT=1)
Run npm run build:ui to drop the tool from the built panel.`);
}

export function main(argv = process.argv.slice(2)) {
  const { values: v, positionals } = options(argv);
  const root = resolve(v.root || fileURLToPath(new URL("..", import.meta.url)));
  const id = positionals[0];
  validateId(id);
  if (positionals.length > 1) fail(`Unexpected argument "${positionals[1]}". Quote --title and --does values.`);
  if (v.preflight) {
    return preflightTool(root, id).then((report) => {
      console.log(v.json ? JSON.stringify(report, null, 2) : formatPreflight(report));
      if (report.counts.blocked > 0) process.exitCode = 1;
      return report;
    });
  }
  if (v.remove) return remove(root, id, !!v["dry-run"], !!v.force);
  const o = buildOptions(id, v);
  generate(root, o, !!v["dry-run"]);
}

if (isMain(import.meta)) {
  guardArgs("new-tool", USAGE);
  try {
    await main();
  } catch (error) {
    if (!(error instanceof Fail) && error?.code !== "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw error;
    console.error("new-tool: " + error.message + (error instanceof Fail ? "" : "\n\n" + USAGE));
    process.exitCode = 1;
  }
}
