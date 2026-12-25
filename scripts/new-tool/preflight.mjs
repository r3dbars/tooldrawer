// Actionable contract preflight for a generated ToolDrawer tool.
// Evaluates catalog, art, facts, quality, MCP grade, discovery, snapshot and
// human-required implementation steps without loosening any gate or auto-passing placeholders.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { stripJsComments } from "../../.agents/skills/new-tool/scripts/model-proof.mjs";
import { MAX_DIRECT_LIST_TOOLS } from "../../src/edition.js";
import { DISCOVERY_SETS, discoverySealed, phraseKey, trainingInputs } from "../../tests/discovery-sets.mjs";
import { HELD_OUT_SETS, marker, phrases } from "./templates.mjs";

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const readText = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);

function parseStringField(block, field) {
  const m = block.match(new RegExp(`\\b${field}:\\s*("(?:\\\\.|[^"\\\\])*")`));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

function parseEntryValue(src, blockAnchor, id) {
  const start = src.indexOf(blockAnchor);
  if (start < 0) return { found: false, value: null };
  const after = src.slice(start + blockAnchor.length);
  const endIdx = after.search(/\n\}\)?;|\n\};/);
  const slice = endIdx >= 0 ? after.slice(0, endIdx) : after.slice(0, 4000);
  const key = `(?:${escRe(JSON.stringify(id))}|(?<![\\w-])${escRe(id)}(?![\\w-]))`;
  const m = slice.match(new RegExp(`^\\s*${key}\\s*:\\s*([^,\\n]+)`, "m"));
  if (!m) return { found: false, value: null };
  const raw = m[1].trim();
  try { return { found: true, value: JSON.parse(raw), raw }; } catch { return { found: true, value: raw, raw }; }
}

function readToolOptions(root, id) {
  const panel = readText(join(root, `src/tools/${id}.js`));
  if (panel) {
    const line = panel.split("\n").find((l) => l.startsWith("// new-tool options: "));
    if (line) {
      try { return JSON.parse(line.slice("// new-tool options: ".length)); } catch {}
    }
  }
  const drawers = readText(join(root, "src/tools/drawers.js")) ?? "";
  const m = drawers.match(new RegExp(`\\.\\.\\.drawer\\(\\{[\\s\\S]*?\\bid:\\s*${escRe(JSON.stringify(id))}[\\s\\S]*?\\}\\),`));
  const block = m?.[0] ?? "";
  return {
    id,
    snake: id.replaceAll("-", "_"),
    title: parseStringField(block, "name") ?? id,
    does: parseStringField(block, "tagline") ?? "",
    category: parseStringField(block, "category") ?? "",
    model: parseStringField(block, "model") ?? "",
    keywords: parseStringField(block, "keywords") ?? "",
    example: parseStringField(block, "examplePrompt") ?? "",
    accepts: "text",
  };
}

function statusOf(details) {
  if (details.some((d) => d.severity === "blocked")) return "blocked";
  if (details.some((d) => d.severity === "action_required")) return "action_required";
  return "pass";
}

function checkArt(root, id) {
  const details = [];
  const tag = marker(id);
  const svgfragPath = join(root, `art/tools/${id}.svgfrag`);
  const webpPath = join(root, `public/art/${id}.webp`);

  const svgfrag = readText(svgfragPath);
  if (!svgfrag) {
    details.push({ severity: "blocked", file: `art/tools/${id}.svgfrag`, message: "Missing editable glyph fragment.", fix: `Create art/tools/${id}.svgfrag with a url(#accent) element.` });
  } else if (!/url\(#accent\)/.test(svgfrag)) {
    details.push({ severity: "blocked", file: `art/tools/${id}.svgfrag`, message: "Glyph fragment lacks url(#accent).", fix: `Use fill="url(#accent)" or stroke="url(#accent)" in art/tools/${id}.svgfrag.` });
  }

  if (!existsSync(webpPath)) {
    details.push({ severity: "blocked", file: `public/art/${id}.webp`, message: "Missing 360x360 VP8X WebP icon.", fix: `Render public/art/${id}.webp with node scripts/render-tool-icons.mjs ${id}.` });
  } else {
    const img = readFileSync(webpPath);
    const riff = img.toString("ascii", 0, 4);
    const webp = img.toString("ascii", 8, 12);
    const chunk = img.toString("ascii", 12, 16);
    const w = img.length >= 30 ? img.readUIntLE(24, 3) + 1 : 0;
    const h = img.length >= 30 ? img.readUIntLE(27, 3) + 1 : 0;
    if (riff !== "RIFF" || webp !== "WEBP" || chunk !== "VP8X" || w !== 360 || h !== 360) {
      details.push({ severity: "blocked", file: `public/art/${id}.webp`, message: `Invalid WebP header or size (${riff}/${webp}/${chunk} ${w}x${h}; expected VP8X 360x360).`, fix: `Re-render with node scripts/render-tool-icons.mjs ${id}.` });
    } else if (img.length >= 32 * 1024) {
      details.push({ severity: "blocked", file: `public/art/${id}.webp`, message: `WebP icon is ${img.length} bytes (>= 32 KiB limit).`, fix: "Simplify the glyph and re-render under 32 KiB." });
    } else {
      const myHash = createHash("sha256").update(img).digest("hex");
      const artDir = join(root, "public/art");
      if (existsSync(artDir)) {
        for (const f of readdirSync(artDir).filter((n) => n.endsWith(".webp") && n !== `${id}.webp`)) {
          const otherHash = createHash("sha256").update(readFileSync(join(artDir, f))).digest("hex");
          if (otherHash === myHash) {
            details.push({ severity: "blocked", file: `public/art/${id}.webp`, message: `Shares identical WebP bytes with public/art/${f}.`, fix: `Make art/tools/${id}.svgfrag unique and re-render.` });
            break;
          }
        }
      }
    }
  }

  for (const [rel, label] of [
    [`public/art/tools/${id}.svg`, "directory and switcher SVG"],
    [`public/art/flat/${id}.svg`, "flat host icon SVG"],
  ]) {
    if (!existsSync(join(root, rel))) {
      details.push({ severity: "blocked", file: rel, message: `Missing ${label}.`, fix: `Add ${rel}.` });
    }
  }

  const starterArt = [`art/tools/${id}.svgfrag`, `public/art/tools/${id}.svg`, `public/art/flat/${id}.svg`]
    .filter((rel) => (readText(join(root, rel)) ?? "").includes(tag));
  if (starterArt.length) {
    details.push({
      severity: "action_required",
      file: starterArt.join(", "),
      message: "Starter artwork still carries TODO markers (passes automated icon contract, needs bespoke art before release).",
      fix: `Draw custom icons, run node scripts/render-tool-icons.mjs ${id}, and obtain Justin visual approval with screenshots.`,
    });
  }

  const status = statusOf(details);
  return {
    id: "art",
    status,
    summary: status === "pass" ? "All 4 artwork files valid and custom." : status === "action_required" ? "Starter art satisfies icon bytes; custom artwork still required." : "Art contract fails.",
    gates: ["tests/tool-icons.test.mjs"],
    details,
  };
}

function checkFacts(root, id, o) {
  const details = [];
  const drawersSrc = readText(join(root, "src/tools/drawers.js")) ?? "";
  const storageSrc = readText(join(root, "src/tools/model-storage.js")) ?? "";
  const modelNoteSrc = readText(join(root, "src/ui/model-note.js")) ?? "";
  const guidesSrc = readText(join(root, "src/guides.js")) ?? "";
  const studioSrc = readText(join(root, "src/tools/studio.js")) ?? "";
  const agentsSrc = readText(join(root, "AGENTS.md")) ?? "";
  const checkFastSrc = readText(join(root, "scripts/check-fast.mjs")) ?? "";
  const pkgCatalogSrc = readText(join(root, "packages/tooldrawer/src/catalog.mjs")) ?? "";

  const dl = parseEntryValue(drawersSrc, "export const DOWNLOAD_SIZE = Object.freeze({", id);
  const mb = parseEntryValue(storageSrc, "export const downloadMB = {", id);
  const expectedSize = mb.found && typeof mb.value === "number" ? `${Math.round(mb.value)} MB` : "No download needed";

  if (!dl.found) {
    details.push({ severity: "blocked", file: "src/tools/drawers.js", message: `Missing DOWNLOAD_SIZE[${JSON.stringify(id)}].`, fix: `Add ${JSON.stringify(id)} to DOWNLOAD_SIZE.` });
  } else if (dl.value === "TODO") {
    details.push({
      severity: "blocked",
      file: "src/tools/drawers.js",
      message: `DOWNLOAD_SIZE[${JSON.stringify(id)}] is still "TODO" (downloadMB is ${mb.found ? mb.value : "unset"}).`,
      fix: `Pin weights with npm run add-model and set DOWNLOAD_SIZE + downloadMB + src/ui/model-note.js (or regenerate with --download-mb <MB> --repo <owner/repo> or --no-download).`,
    });
  } else if (storageSrc && dl.value !== expectedSize) {
    details.push({
      severity: "blocked",
      file: "src/tools/drawers.js, src/tools/model-storage.js",
      message: `DOWNLOAD_SIZE says ${JSON.stringify(dl.value)} while downloadMB expects ${JSON.stringify(expectedSize)}.`,
      fix: `Align DOWNLOAD_SIZE[${JSON.stringify(id)}] and downloadMB[${JSON.stringify(id)}].`,
    });
  }

  if (mb.found && modelNoteSrc) {
    const keyRe = new RegExp(`(?:${escRe(JSON.stringify(id))}|(?<![\\w-])${escRe(id)}(?![\\w-]))\\s*:\\s*\\{`);
    if (!keyRe.test(modelNoteSrc)) {
      details.push({ severity: "blocked", file: "src/ui/model-note.js", message: `downloadMB lists ${id} but models in src/ui/model-note.js does not.`, fix: `Add ${JSON.stringify(id)}: { name, repo } to models in src/ui/model-note.js.` });
    } else if (modelNoteSrc.includes(`models?search=${id}`)) {
      details.push({ severity: "action_required", file: "src/ui/model-note.js", message: "Model note uses a fallback search repo URL.", fix: `Set the verified Hugging Face owner/repo in src/ui/model-note.js (or pass --repo <owner/repo>).` });
    }
  }

  const lic = parseEntryValue(guidesSrc, "const LICENSES = {", id);
  if (!lic.found) {
    details.push({
      severity: "blocked",
      file: "src/guides.js",
      message: `Missing LICENSES[${JSON.stringify(id)}] (renders "undefined license" on /${id}.md).`,
      fix: `Verify the model/code license and add ${JSON.stringify(id)}: "<License>" to LICENSES in src/guides.js (or pass --license "<License>").`,
    });
  }

  const guideMatch = guidesSrc.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*\\{[\\s\\S]*?\\n  \\},`));
  if (guideMatch && /Placeholder\.|TXT placeholder result/.test(guideMatch[0])) {
    details.push({
      severity: "action_required",
      file: "src/guides.js",
      message: "Guide entry still contains placeholder output/limit/answer copy.",
      fix: `Replace placeholder copy in guides[${JSON.stringify(id)}] from the person's sentence (docs/app-design.md).`,
    });
  }

  if (o.category === "Video") {
    const needsMatch = studioSrc.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*\\{[\\s\\S]*?\\n  \\},`));
    const block = needsMatch?.[0] ?? "";
    for (const field of ["supported", "verb", "leftovers"]) {
      if (!new RegExp(`\\b${field}:`).test(block)) {
        details.push({ severity: "blocked", file: "src/tools/studio.js", message: `Video tool missing "${field}" in needs[${JSON.stringify(id)}].`, fix: `Add ${field} to needs[${JSON.stringify(id)}] in src/tools/studio.js.` });
      }
    }
    if (block.includes("async () => {}")) {
      details.push({ severity: "action_required", file: "src/tools/studio.js", message: "Video leftovers uses starter no-op cleanup.", fix: "Wire OPFS cleanup if the real video tool writes temporary storage." });
    }
  }

  if (checkFastSrc) {
    const panel = parseEntryValue(checkFastSrc, "export const PANELS = {", id);
    if (!panel.found) {
      details.push({ severity: "blocked", file: "scripts/check-fast.mjs", message: `Missing PANELS[${JSON.stringify(id)}] in scripts/check-fast.mjs.`, fix: `Add ${JSON.stringify(id)}: "src/tools/${id}.js" to PANELS.` });
    }
  }

  if (agentsSrc && pkgCatalogSrc) {
    const row = agentsSrc.split("\n").find((l) => l.includes(`| \`${id}\` |`));
    const hasLocal = pkgCatalogSrc.includes(`webUrl: "https://tooldrawer.app/${id}"`);
    const expectedCli = hasLocal ? id : "none";
    if (!row) {
      details.push({ severity: "blocked", file: "AGENTS.md", message: `Missing tool index row for ${id} in AGENTS.md.`, fix: `Add ${id} to the "Where things are" table in AGENTS.md.` });
    } else {
      const cells = row.split("|").slice(1, -1).map((c) => c.trim().replaceAll("`", ""));
      if (cells[3] !== expectedCli) {
        details.push({ severity: "blocked", file: "AGENTS.md", message: `AGENTS.md CLI column says "${cells[3]}" but packages/tooldrawer/src/catalog.mjs expects "${expectedCli}".`, fix: `Set the CLI command column in AGENTS.md to ${expectedCli}.` });
      }
    }
  }

  const status = statusOf(details);
  return {
    id: "facts",
    status,
    summary: status === "pass" ? "Sizes, license, video hooks and AGENTS.md index align." : status === "action_required" ? "Fact gates align; placeholder guide/notes still need human copy." : "Fact contracts fail.",
    gates: ["tests/tool-facts.test.mjs", "tests/model-note.test.mjs"],
    details,
  };
}

function checkQuality(root, id) {
  const details = [];
  const metricsSrc = readText(join(root, "scripts/bench/tool-metrics.mjs")) ?? "";
  const refPath = join(root, `scripts/bench/references/${id}.json`);
  const refSrc = readText(refPath);

  const slotMatch = metricsSrc.match(new RegExp(`${escRe(JSON.stringify(id))}:\\s*\\{[^\\n]*\\}`));
  if (!slotMatch) {
    details.push({ severity: "blocked", file: "scripts/bench/tool-metrics.mjs", message: `Missing TOOL_METRICS[${JSON.stringify(id)}] entry.`, fix: `Add ${JSON.stringify(id)} to TOOL_METRICS in scripts/bench/tool-metrics.mjs.` });
  } else if (/\btodo:\s*true\b/.test(slotMatch[0])) {
    details.push({
      severity: "blocked",
      file: "scripts/bench/tool-metrics.mjs",
      message: "Quality metric slot is still todo: true (intentionally blocks release until real benchmark thresholds exist).",
      fix: `Add seeded cases in scripts/bench/references/${id}.json, wire a bench task in GROUPS, run QA_PORT=9131 npm run bench:models -- --run ${id}, and record measured thresholds.`,
    });
  }

  if (!refSrc) {
    details.push({ severity: "blocked", file: `scripts/bench/references/${id}.json`, message: "Missing benchmark reference fixture.", fix: `Create scripts/bench/references/${id}.json with small seeded reference cases.` });
  } else {
    try {
      const ref = JSON.parse(refSrc);
      if (ref.todo || !Array.isArray(ref.cases) || ref.cases.length === 0) {
        details.push({
          severity: "blocked",
          file: `scripts/bench/references/${id}.json`,
          message: "Benchmark reference fixture has no seeded cases yet.",
          fix: `Populate seeded cases in scripts/bench/references/${id}.json (text/JSON only, no media or weights).`,
        });
      }
    } catch {
      details.push({ severity: "blocked", file: `scripts/bench/references/${id}.json`, message: "Benchmark reference fixture is not valid JSON.", fix: `Fix JSON syntax in scripts/bench/references/${id}.json.` });
    }
  }

  const status = statusOf(details);
  return {
    id: "quality",
    status,
    summary: status === "pass" ? "Quality metric slot and reference cases configured." : "Human-authored benchmark cases and measured thresholds required.",
    gates: ["tests/tool-quality.test.mjs"],
    details,
  };
}

async function checkCatalog(root, id, o) {
  const details = [];
  const snake = id.replaceAll("-", "_");
  const drawersSrc = readText(join(root, "src/tools/drawers.js")) ?? "";
  const dl = parseEntryValue(drawersSrc, "export const DOWNLOAD_SIZE = Object.freeze({", id);
  if (dl.found && !/^(\d+(?:\.\d+)?(?:–\d+(?:\.\d+)?)? (?:KB|MB)|No download needed)$/.test(String(dl.value))) {
    details.push({
      severity: "blocked",
      file: "src/tools/drawers.js",
      message: `DOWNLOAD_SIZE[${JSON.stringify(id)}] = ${JSON.stringify(dl.value)} fails entry-screen downloadHint format.`,
      fix: `Set DOWNLOAD_SIZE[${JSON.stringify(id)}] to "<N> MB" (matching downloadMB) or "No download needed".`,
    });
  }

  const namesPath = join(root, "src/tools/tool-names.js");
  if (existsSync(namesPath)) {
    try {
      const { toolIdForName, retiredTool } = await import(pathToFileURL(namesPath).href + `?pf=${Date.now()}`);
      for (const probe of [id, snake, o.title].filter(Boolean)) {
        const aliasTarget = toolIdForName(probe);
        if (aliasTarget && aliasTarget !== id) {
          details.push({
            severity: "blocked",
            file: "src/tools/tool-names.js",
            message: `"${probe}" collides with OTHER_NAMES alias for "${aliasTarget}" (will hijack exact-name searchCatalog lookup).`,
            fix: `Choose a distinct id/title or update alias precedence in src/tools/tool-names.js and src/worker/catalog.js.`,
          });
          break;
        }
        const ret = retiredTool(probe);
        if (ret) {
          details.push({
            severity: "action_required",
            file: "src/tools/tool-names.js",
            message: `"${probe}" matches a retired tool entry in RETIRED.`,
            fix: `Remove "${id}" from RETIRED in src/tools/tool-names.js if reviving that name, or choose a distinct id.`,
          });
          break;
        }
      }
    } catch {}
  }

  const catalogPath = join(root, "src/worker/catalog.js");
  const taglinePath = join(root, "src/tagline.js");
  if (existsSync(catalogPath) && existsSync(taglinePath)) {
    try {
      const { searchCatalog, getToolById, TOOLS_CATALOG } = await import(pathToFileURL(catalogPath).href + `?pf=${Date.now()}`);
      const entry = getToolById(id);
      if (!entry) {
        details.push({ severity: "blocked", file: "src/tools/drawers.js", message: `getToolById(${JSON.stringify(id)}) returned null.`, fix: `Ensure ${id} is declared in DRAWERS in src/tools/drawers.js.` });
      } else {
        const exactRes = searchCatalog(`  ${snake.toUpperCase()}  `);
        if (exactRes.liveMatches.length !== 1 || exactRes.liveMatches[0]?.id !== id) {
          details.push({
            severity: "blocked",
            file: "src/worker/catalog.js",
            message: `searchCatalog("  ${snake.toUpperCase()}  ") returned [${exactRes.liveMatches.map((t) => t.id).join(", ")}] instead of [${id}].`,
            fix: "Resolve alias collision in src/tools/tool-names.js or src/worker/catalog.js.",
          });
        }
        const exRes = searchCatalog(entry.examplePrompt);
        if (exRes.liveMatches[0]?.id !== id) {
          const winner = exRes.liveMatches[0]?.id ?? (exRes.boundary ? `boundary:${exRes.boundary.id}` : "none");
          details.push({
            severity: "blocked",
            file: "src/tools/drawers.js",
            message: `examplePrompt (${JSON.stringify(entry.examplePrompt)}) routed to "${winner}" instead of "${id}".`,
            fix: `Refine --example / --keywords so the tool's own prompt does not trigger "${winner}"'s hardcoded outcome or boundary rule.`,
          });
        }
        const coreProbes = [
          ...TOOLS_CATALOG.filter((other) => other.id !== id && other.examplePrompt).map((other) => [other.examplePrompt, other.id]),
          ["turn text into speech", "voice"],
          ["remove background noise", "clean-audio"],
          ["remove the background from a picture", "cutout"],
          ["enlarge a small photo", "upscale"],
        ];
        for (const [probe, expectedId] of coreProbes) {
          if (expectedId === id) continue;
          const res = searchCatalog(probe);
          if (res.liveMatches[0]?.id === id) {
            details.push({
              severity: "blocked",
              file: "src/tools/drawers.js",
              message: `Title/keywords collide with "${expectedId}": query ${JSON.stringify(probe)} routed to "${id}".`,
              fix: `Choose a more specific title/keywords so "${id}" does not hijack "${expectedId}" in searchCatalog.`,
            });
            break;
          }
        }
      }
    } catch {}
  }

  const status = statusOf(details);
  return {
    id: "catalog",
    status,
    summary: status === "pass" ? "Catalog lookup, exact call routing, examplePrompt and downloadHint pass." : status === "action_required" ? "Catalog passes with name advisory." : "Catalog contract fails.",
    gates: ["tests/catalog.test.mjs"],
    details,
  };
}

async function checkMcpGrade(root, id) {
  const details = [];
  const snake = id.replaceAll("-", "_");
  const rubricPath = join(root, "scripts/tool-grade/rubric.mjs");
  const sourcesPath = join(root, "scripts/tool-grade/sources.mjs");
  const htmlGenPath = join(root, "src/worker/html.generated.js");

  if (existsSync(rubricPath) && existsSync(sourcesPath) && existsSync(htmlGenPath)) {
    try {
      const [{ gradeServer }, { hostedTools }, { ALL_TOOLS }] = await Promise.all([
        import(pathToFileURL(rubricPath).href + `?pf=${Date.now()}`),
        import(pathToFileURL(sourcesPath).href + `?pf=${Date.now()}`),
        import(pathToFileURL(join(root, "src/worker/mcp.js")).href + `?pf=${Date.now()}`),
      ]);
      const tools = await hostedTools("/mcp");
      // Past the direct-list cap a tool is not in tools/list, but its description is graded all the same.
      const graded = gradeServer(ALL_TOOLS);
      const mine = graded.tools.find((t) => t.name === snake);
      if (!mine) {
        details.push({ severity: "blocked", file: "src/worker/mcp.js", message: `The hosted server has no call named "${snake}".`, fix: `Add drawerTool(${JSON.stringify(snake)}, ...) in src/worker/mcp.js.` });
      } else {
        if (mine.tdqs < 4.5) {
          details.push({
            severity: "blocked",
            file: "src/worker/mcp.js",
            message: `TDQS ${mine.tdqs} < 4.5 (lowest: ${mine.lowest} = ${mine.scores[mine.lowest]}: ${mine.notes[mine.lowest]}).`,
            fix: `Tighten drawerTool(${JSON.stringify(snake)}, ...) in src/worker/mcp.js (run npm run tools:grade -- -v).`,
          });
        }
        const myOverlaps = graded.pairs.filter((p) => !p.toldApart && (p.a === snake || p.b === snake));
        for (const pair of myOverlaps) {
          details.push({
            severity: "blocked",
            file: "src/worker/mcp.js",
            message: `Near-sibling overlap ${pair.a} / ${pair.b} (sim ${pair.similarity}): ${pair.reasons.join("; ")}.`,
            fix: `Add reciprocal "For <case> use <call>." sentences to both ${pair.a} and ${pair.b} in src/worker/mcp.js.`,
          });
        }
      }
      const listBytes = JSON.stringify(tools.map(({ outputSchema, ...rest }) => rest)).length;
      const outBytes = JSON.stringify(tools).length - listBytes;
      if (listBytes >= 16_500) {
        details.push({
          severity: "blocked",
          file: "src/worker/mcp.js",
          message: `/mcp tools/list without outputSchema is ${listBytes} bytes (budget < 16500).`,
          fix: "Shorten descriptions or enable two-stage MCP discovery (agents/MCP scaling track).",
        });
      } else if (listBytes >= 14_500) {
        details.push({
          severity: "action_required",
          file: "src/worker/mcp.js",
          message: `/mcp tools/list is ${listBytes}/16500 bytes (approaching flat-list budget).`,
          fix: "Keep descriptions compact; catalogs past ~15 tools require two-stage MCP exposure.",
        });
      }
      if (outBytes >= 8_000) {
        details.push({
          severity: "blocked",
          file: "src/worker/mcp.js",
          message: `/mcp outputSchema is ${outBytes} bytes (budget < 8000).`,
          fix: "Shorten outputSchema field descriptions or adopt two-stage MCP discovery.",
        });
      }
    } catch (err) {
      details.push({
        severity: "action_required",
        file: "src/worker/mcp.js",
        message: `Could not evaluate live /mcp grade (${err.message.split("\n")[0]}).`,
        fix: "Run npm run build:ui && npm run tools:grade -- -v.",
      });
    }
  } else {
    details.push({
      severity: "action_required",
      file: "src/worker/html.generated.js",
      message: "UI bundle not built yet, so live /mcp grading could not run.",
      fix: "Run npm run build:ui && node --test tests/tool-grade.test.mjs tests/mcp-tool-quality.test.mjs.",
    });
  }

  const status = statusOf(details);
  return {
    id: "mcp_grade",
    status,
    summary: status === "pass" ? "MCP description scores >= 4.5 with zero sibling overlaps and within byte budgets." : status === "action_required" ? "MCP grade advisory (build UI or check budget headroom)." : "MCP description grade or budget fails.",
    gates: ["tests/tool-grade.test.mjs", "tests/mcp-tool-quality.test.mjs"],
    details,
  };
}

async function checkDiscovery(root, id, o) {
  const details = [];
  if (discoverySealed()) {
    return { id: "discovery", status: "blocked", summary: "Cannot audit sealed discovery inputs.",
      gates: [], details: [{ severity: "blocked", file: "tests/", message: "Discovery guards are sealed.", fix: "Run preflight outside the fixer." }] };
  }
  const sets = Object.keys(DISCOVERY_SETS);
  let missingSets = 0;
  let badSets = 0;
  let starterSets = 0;
  let emptyHeldOut = 0;
  const starters = new Set();
  if (o.title && o.does) {
    for (const set of ["queries", "holdout"]) {
      for (const q of JSON.parse(phrases({ ...o, singleSeed: false }, set))) starters.add(phraseKey(q));
    }
  }
  const seen = new Set();
  for (const set of sets) {
    const rel = `tests/${set}/${id}.json`;
    const raw = readText(join(root, rel));
    if (!raw) { missingSets++; continue; }
    try {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr) || arr.some(q => typeof q !== "string" || !phraseKey(q))) { badSets++; continue; }
      if (HELD_OUT_SETS.includes(set) && !arr.length) { emptyHeldOut++; continue; }
      const keys = arr.map(phraseKey);
      if (keys.length !== 10 || new Set(keys).size !== 10) badSets++;
      if (keys.some(key => starters.has(key))) starterSets++;
      if (keys.some(key => seen.has(key))) {
        details.push({ severity: "blocked", file: rel, message: "Duplicate discovery phrase across sets.", fix: "Replace copied training requests. Keep frozen data intact." });
      }
      for (const key of keys) seen.add(key);
    } catch {
      badSets++;
    }
  }

  // Include all other tools and unsupported requests in the same check as
  // the builder. Avoid probing or printing potentially contaminated queries.
  let audited = false;
  if (!missingSets) {
    try {
      trainingInputs(root);
      audited = true;
    } catch (error) {
      details.push({ severity: "blocked", file: "tests/", message: error.message, fix: "Resolve discovery overlap or invalid data without changing frozen requests." });
    }
  }

  if (missingSets) {
    details.push({ severity: "blocked", file: `tests/<set>/${id}.json`, message: `Missing discovery phrase files in ${missingSets} of ${sets.length} sets.`, fix: `Ensure every folder in DISCOVERY_SETS has tests/<set>/${id}.json with 10 unique phrases.` });
  }
  if (emptyHeldOut) {
    details.push({ severity: "blocked", file: `tests/<${HELD_OUT_SETS.join("|")}>/${id}.json`, message: `${emptyHeldOut} held-out set(s) have no phrases yet.`, fix: "Have someone who did not write or tune the search phrases write 10 requests for each held-out set. The generator never fills these." });
  }
  if (badSets) {
    details.push({ severity: "blocked", file: `tests/<set>/${id}.json`, message: `${badSets} discovery set file(s) do not contain 10 unique non-empty strings.`, fix: `Fix tests/<set>/${id}.json so each has 10 distinct phrases.` });
  }
  if (starterSets > 0) {
    details.push({
      severity: "blocked",
      file: `tests/<set>/${id}.json`,
      message: `${starterSets} of ${sets.length} discovery sets still hold generator starter phrases.`,
      fix: `Replace starter phrases with realistic user requests, then run node scripts/build-search-model.mjs.`,
    });
  }

  const smPath = join(root, "src/tools/search-model.generated.js");
  if (existsSync(smPath)) {
    const smSrc = readText(smPath) ?? "";
    if (!smSrc.includes(JSON.stringify(id))) {
      details.push({
        severity: "blocked",
        file: "src/tools/search-model.generated.js",
        message: `Search word model does not include "${id}" yet.`,
        fix: "Run node scripts/build-search-model.mjs after finalizing discovery phrases.",
      });
    }
  }

  const boundaryPath = join(root, "src/tools/search-boundary.js");
  const morePath = join(root, "src/tools/search-boundary-more.js");
  if (existsSync(boundaryPath) && existsSync(morePath)) {
    try {
      const [{ searchBoundary }, { moreBoundaryRules }] = await Promise.all([
        import(pathToFileURL(boundaryPath).href + `?pf=${Date.now()}`),
        import(pathToFileURL(morePath).href + `?pf=${Date.now()}`),
      ]);
      const queriesRaw = readText(join(root, `tests/queries/${id}.json`));
      const probes = [o.example, ...(audited && queriesRaw ? JSON.parse(queriesRaw) : [])].filter(Boolean);
      const blockedBy = new Set();
      for (const q of probes) {
        const hit = searchBoundary(String(q).toLowerCase(), moreBoundaryRules);
        if (hit) blockedBy.add(hit.id);
      }
      for (const ruleId of blockedBy) {
        details.push({
          severity: "blocked",
          file: "src/tools/search-boundary.js",
          message: `Stale negative boundary rule "${ruleId}" intercepts a discovery request.`,
          fix: `Retire or narrow boundary rule "${ruleId}" in src/tools/search-boundary.js / search-boundary-more.js now that "${id}" exists.`,
        });
      }
    } catch {}
  }

  const status = statusOf(details);
  return {
    id: "discovery",
    status,
    summary: status === "pass" ? "Discovery sets, search model and boundary checks pass." : "Check the discovery phrases, model and boundary rules.",
    gates: ["scripts/build-search-model.mjs --check", "tests/discovery-bench.mjs --check --set queries"],
    details,
  };
}

function checkSnapshot(root, id) {
  const details = [];
  const snake = id.replaceAll("-", "_");
  const snapPath = join(root, "tests/fixtures/mcp-responses.json");
  if (!existsSync(join(root, "src/worker/html.generated.js"))) {
    details.push({
      severity: "action_required",
      file: "src/worker/html.generated.js",
      message: "Built UI bundle missing; snapshot test skips until built.",
      fix: "Run npm run build:ui.",
    });
  }
  const snapRaw = readText(snapPath);
  if (snapRaw) {
    try {
      const snap = JSON.parse(snapRaw);
      const hasCall = Object.hasOwn(snap, `off /mcp call ${snake} {}`);
      const hasOpen = Object.hasOwn(snap, `off /mcp call open ${id}`);
      // Past the direct-list cap the snapshot calls a tool only through open_tool.
      const direct = Object.keys(snap).filter((key) => /^off \/mcp call (?!find_tool |open_tool )[a-z_]+ no args$/.test(key)).length;
      if (!hasOpen || (!hasCall && direct < MAX_DIRECT_LIST_TOOLS)) {
        details.push({
          severity: "blocked",
          file: "tests/fixtures/mcp-responses.json",
          message: `MCP snapshot does not include "${snake}" yet.`,
          fix: "Review MCP changes, then run npm run build:ui && UPDATE_MCP_SNAPSHOT=1 node --test tests/mcp-snapshot.test.mjs.",
        });
      }
    } catch {
      details.push({ severity: "blocked", file: "tests/fixtures/mcp-responses.json", message: "Snapshot JSON could not be parsed.", fix: "Restore or regenerate tests/fixtures/mcp-responses.json." });
    }
  }
  const status = statusOf(details);
  return {
    id: "snapshot",
    status,
    summary: status === "pass" ? "MCP response snapshot includes this tool." : "MCP response snapshot needs explicit review and refresh.",
    gates: ["tests/mcp-snapshot.test.mjs"],
    details,
  };
}

// Worker entry files in the tool's folder, plus the modules there that they import.
function workerModules(root, id) {
  const folder = join(root, "src/tools", id);
  if (!existsSync(folder)) return [];
  const queue = readdirSync(folder).filter((name) => /worker[\w.-]*\.m?js$/i.test(name)).map((name) => join(folder, name));
  const seen = new Map();
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !existsSync(file)) continue;
    const code = stripJsComments(readFileSync(file, "utf8"));
    seen.set(file, code);
    for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']+)["']/g)) {
      const target = join(dirname(file), m[1]);
      if (target.startsWith(folder + sep) && /\.m?js$/.test(target)) queue.push(target);
    }
  }
  return [...seen].map(([file, code]) => ({ file: relative(root, file).split(sep).join("/"), code }));
}

// The file and function a CLI command runs. Two web tools use another command's name or file.
function commandEntry(root, id) {
  const command = { voice: "speak" }[id] ?? id;
  const table = readText(join(root, "packages/tooldrawer/src/core/batch-execute.mjs")) ?? "";
  const wired = new RegExp(`(?:["']${escRe(command)}["']|(?<![\\w$"'-])${escRe(command)})\\s*:\\s*async\\s*\\(\\)\\s*=>\\s*\\(await import\\("\\.\\./tools/([\\w.-]+)"\\)\\)\\.([\\w$]+)`).exec(table);
  return { command, file: `packages/tooldrawer/src/tools/${wired?.[1] ?? `${command}.mjs`}`,
    names: [wired?.[2], command.replace(/-(\w)/g, (_, c) => c.toUpperCase())].filter(Boolean) };
}

async function checkImplementation(root, id) {
  // Loaded here, so making or removing a tool does not need the parser.
  const { assetsKeyedByName, compositionShape, entryNeverWorks, readCode, usesWorkerLocation } = await import("./code-shape.mjs");
  const details = [];
  const tag = marker(id);
  const panel = readText(join(root, `src/tools/${id}.js`)) ?? "";
  if (panel.includes("Placeholder result for ") || panel.includes(tag)) {
    details.push({
      severity: "action_required",
      file: `src/tools/${id}.js`,
      message: "Panel still runs starter placeholder code instead of the real local model.",
      fix: `Implement local inference in src/tools/${id}.js and remove ${tag} comments.`,
    });
  }
  const spec = readText(join(root, `tests/qa/${id}.spec.mjs`)) ?? "";
  if (spec.includes("Placeholder result for ") || spec.includes(tag)) {
    details.push({
      severity: "action_required",
      file: `tests/qa/${id}.spec.mjs`,
      message: "Browser QA spec still asserts placeholder output.",
      fix: `Update tests/qa/${id}.spec.mjs to verify real output and exported file contents, and register in family e2e spec + @required.`,
    });
  }
  const { command, file: adapterRel, names } = commandEntry(root, id);
  const adapterRaw = readText(join(root, adapterRel));
  const workers = workerModules(root, id);
  // An entry that can only fail runs, but never produces a result.
  const live = [
    { file: `src/tools/${id}.js`, code: panel },
    ...workers,
    ...(adapterRaw === null ? [] : [{ file: adapterRel, code: adapterRaw, names }]),
  ].map((item) => ({ ...item, shape: readCode(item.code) }));
  const unreadable = live.filter(({ shape }) => !shape).map(({ file }) => file);
  if (unreadable.length) {
    details.push({ severity: "blocked", file: unreadable.join(", "), message: "Not valid JavaScript, so it cannot run.", fix: "Fix the syntax error." });
  }
  const pending = live.filter(({ code, shape, names: entries }) =>
    /Model adapter pending/.test(stripJsComments(code)) || (shape && entryNeverWorks(shape, entries))).map(({ file }) => file);
  if (pending.length) {
    details.push({
      severity: "blocked",
      file: pending.join(", "),
      message: "Every path fails or returns nothing, so it cannot produce a result.",
      fix: "Run the pinned model there and return its real output.",
    });
  }
  for (const { file } of workers) {
    const shape = live.find((item) => item.file === file).shape;
    if (!shape || !usesWorkerLocation(shape)) continue;
    details.push({
      severity: "blocked",
      file,
      message: "Worker reads location, which is a blob: address when videoWorker() starts it, so sibling files will not load.",
      fix: 'Resolve runtime files with new URL("./", import.meta.url).href.',
    });
  }
  if (adapterRaw !== null) {
    if (adapterRaw.includes(tag) && !pending.includes(adapterRel)) {
      details.push({
        severity: "action_required",
        file: adapterRel,
        message: "Local adapter still carries generator markers.",
        fix: `Finish each ${tag} in ${adapterRel} and remove the comment.`,
      });
    }
    const adapter = live.find((item) => item.file === adapterRel).shape;
    if (adapter && assetsKeyedByName(adapter)) {
      details.push({
        severity: "action_required",
        file: adapterRel,
        message: "loadAssets() keys every file by model name, so lookups by filename miss.",
        fix: "Key by model.file. Use model.name only when two pins share a filename.",
      });
    }
    const steps = readText(join(root, "packages/tooldrawer/src/core/composition.mjs"));
    const stepsCode = steps === null ? null : readCode(steps);
    const composition = stepsCode ? compositionShape(stepsCode, command) : { found: false, hasNext: false };
    if (steps !== null && !composition.hasNext) {
      details.push({
        severity: "action_required",
        file: "packages/tooldrawer/src/core/composition.mjs",
        message: composition.found
          ? `${command} names no next step, so an agent cannot tell what its output is good for.`
          : `${command} has no entry, so an agent cannot tell what it accepts or produces.`,
        fix: "Add one next step you have run on this tool's real output (docs/app-design.md, product rule 7).",
      });
    }
  }
  if (adapterRaw === null) {
    details.push({
      severity: "action_required",
      file: adapterRel,
      message: "No CLI / local stdio MCP command wired yet (agent-first product rule #3).",
      fix: "Add CLI command, local MCP schema and batch step (docs/agent-cli.md), then update AGENTS.md CLI column.",
    });
  }
  const status = statusOf(details);
  return {
    id: "implementation",
    status,
    summary: status === "pass" ? "Panel, QA spec and CLI adapter exist without starter placeholders." : "Human-authored model code, QA assertions and CLI/MCP handoff remaining.",
    gates: ["docs/tool-quality.md"],
    details,
  };
}

export async function preflightTool(root, id) {
  const o = readToolOptions(root, id);
  const checks = [
    await checkCatalog(root, id, o),
    checkArt(root, id),
    checkFacts(root, id, o),
    checkQuality(root, id),
    await checkMcpGrade(root, id),
    await checkDiscovery(root, id, o),
    checkSnapshot(root, id),
    await checkImplementation(root, id),
  ];
  const counts = {
    pass: checks.filter((c) => c.status === "pass").length,
    actionRequired: checks.filter((c) => c.status === "action_required").length,
    blocked: checks.filter((c) => c.status === "blocked").length,
  };
  return { id, snake: id.replaceAll("-", "_"), ready: counts.blocked === 0 && counts.actionRequired === 0, counts, checks };
}

const BADGE = { pass: "PASS   ", action_required: "ACTION ", blocked: "BLOCKED" };

export function formatPreflight(report) {
  const lines = [
    `Preflight for "${report.id}" (${report.counts.pass} pass, ${report.counts.actionRequired} action required, ${report.counts.blocked} blocked)`,
  ];
  for (const c of report.checks) {
    lines.push(`  [${BADGE[c.status]}] ${c.id.padEnd(15)} ${c.summary}`);
    for (const d of c.details) {
      const tag = d.severity === "blocked" ? "BLOCKED" : "ACTION";
      lines.push(`    - (${tag}) ${d.file ? d.file + ": " : ""}${d.message}`);
      lines.push(`      Fix: ${d.fix}`);
    }
  }
  return lines.join("\n");
}
