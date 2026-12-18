// Optional LLM judge for calibration: `claude -p` grades each tool with the
// published TDQS prompts, fetched from the spec repository at a pinned commit.
// Results are cached under dist/tool-grade/judge by definition hash, so a rerun
// only asks about changed tools. Each call is a heavy job: run it inside a slot.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DIMENSIONS, tdqs, tier, round1 } from "./rubric.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const SPEC_COMMIT = "b9881b0cfec88969e42672c92544487ca191a992";
const SPEC_URL = `https://raw.githubusercontent.com/glama-ai/tool-definition-quality-score/${SPEC_COMMIT}/README.md`;
const CACHE = path.join(ROOT, "dist/tool-grade");

export async function loadPrompts() {
  const file = path.join(CACHE, `tdqs-${SPEC_COMMIT.slice(0, 12)}.md`);
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch {
    const res = await fetch(SPEC_URL, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`could not fetch the TDQS spec (${res.status})`);
    text = await res.text();
    await mkdir(CACHE, { recursive: true });
    await writeFile(file, text);
  }
  const blocks = (heading) => {
    const start = text.indexOf(heading);
    if (start < 0) throw new Error(`TDQS spec has no "${heading}"`);
    return [...text.slice(start).matchAll(/```text\n([\s\S]*?)```/g)].slice(0, 2).map((m) => m[1].trim());
  };
  const [toolSystem, toolUser] = blocks("## Appendix A");
  const [serverSystem, serverUser] = blocks("## Appendix B");
  return { toolSystem, toolUser, serverSystem, serverUser };
}

const definitionHash = (tool) => createHash("sha256").update(JSON.stringify({
  name: tool.name, title: tool.title ?? null, description: tool.description ?? null,
  inputSchema: tool.inputSchema ?? null, outputSchema: tool.outputSchema ?? null, annotations: tool.annotations ?? null,
})).digest("hex").slice(0, 16);

function toolMessage(template, tool, siblings) {
  const props = Object.values(tool.inputSchema?.properties ?? {});
  const described = props.filter((p) => p?.description).length;
  const fill = {
    name: tool.name,
    'title | "null"': tool.title ?? "null",
    description: tool.description ?? "",
    'inputSchema JSON | "{}"': JSON.stringify(tool.inputSchema ?? {}, null, 2),
    'outputSchema JSON | "None provided"': tool.outputSchema ? JSON.stringify(tool.outputSchema, null, 2) : "None provided",
    'annotations JSON | "None provided"': tool.annotations ? JSON.stringify(tool.annotations, null, 2) : "None provided",
    paramCount: String(props.length),
    requiredParamCount: String((tool.inputSchema?.required ?? []).length),
    schemaDescriptionCoverage: String(props.length ? Math.round((described / props.length) * 100) : 100),
    paramsWithEnums: String(props.filter((p) => Array.isArray(p?.enum)).length),
    hasNestedObjects: String(props.some((p) => p?.type === "object")),
    'sibling tool names, one per line | "None"': siblings.length ? siblings.join("\n") : "None",
  };
  return template.replace(/\{([^{}]+)\}/g, (all, key) => (key in fill ? fill[key] : all));
}

function runClaude(system, message, model) {
  return new Promise((resolve, reject) => {
    const child = execFile("claude", [
      "-p", "--model", model, "--system-prompt", system, "--tools", "", "--strict-mcp-config",
      "--no-session-persistence", "--output-format", "json",
      // Run outside the repo so project instructions do not reach the judge.
    ], { cwd: os.tmpdir(), maxBuffer: 8 * 1024 * 1024, timeout: 180000 }, (error, stdout) => {
      if (error) return reject(error);
      try {
        const outer = JSON.parse(stdout);
        const text = String(outer.result ?? "");
        const start = text.indexOf("{");
        resolve(JSON.parse(text.slice(start, text.lastIndexOf("}") + 1)));
      } catch (err) {
        reject(new Error("judge returned no JSON: " + String(stdout).slice(0, 300)));
      }
    });
    child.stdin.end(message);
  });
}

function validTool(json) {
  return DIMENSIONS.every(([key]) => Number.isInteger(json?.scores?.[key]?.score) && json.scores[key].score >= 1 && json.scores[key].score <= 5);
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

// Grade every tool of one server. Returns per-tool judge results and a count of fresh calls.
export async function judgeServer(tools, { model = "sonnet", concurrency = 4, prompts, log = () => {} } = {}) {
  prompts ??= await loadPrompts();
  const dir = path.join(CACHE, "judge", model);
  await mkdir(dir, { recursive: true });
  let calls = 0;
  const names = tools.map((t) => t.name);
  const results = await pool(tools, concurrency, async (tool) => {
    const file = path.join(dir, `${tool.name}-${definitionHash(tool)}.json`);
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch { /* not cached */ }
    const message = toolMessage(prompts.toolUser, tool, names.filter((n) => n !== tool.name));
    let json;
    for (let attempt = 0; attempt < 2 && !validTool(json); attempt++) {
      calls++;
      json = await runClaude(prompts.toolSystem, message, model).catch((err) => ({ error: err.message }));
    }
    if (!validTool(json)) throw new Error(`judge failed for ${tool.name}: ${JSON.stringify(json).slice(0, 300)}`);
    const scores = Object.fromEntries(DIMENSIONS.map(([key]) => [key, json.scores[key].score]));
    const result = {
      name: tool.name, scores, tdqs: tdqs(scores), tier: tier(tdqs(scores)),
      annotation_contradiction: json.annotation_contradiction === true,
      justifications: Object.fromEntries(DIMENSIONS.map(([key]) => [key, json.scores[key].justification])),
      summary: json.summary,
    };
    await writeFile(file, JSON.stringify(result, null, 2));
    log(`judged ${tool.name}: ${result.tdqs}`);
    return result;
  });
  return { results, calls };
}

// One coherence call for the whole server, with the spec's invocation-cost annotations.
export async function judgeCoherence(serverName, tools, { model = "sonnet", prompts } = {}) {
  prompts ??= await loadPrompts();
  const lines = tools.map((t) => {
    const required = (t.inputSchema?.required ?? []).length;
    return `- ${t.name} [cost ${required}: ${required} required, depth ${required ? 1 : 0}, 0 union choices]: ${t.description || "(no description)"}`;
  });
  const message = prompts.serverUser
    .replace("{serverName}", serverName)
    .replace("{toolCount}", String(tools.length))
    .replace(/<tools>[\s\S]*?<\/tools>/, `<tools>\n${lines.join("\n")}\n</tools>`)
    .replace(/<shadow-candidates>[\s\S]*?<\/shadow-candidates>/, "<shadow-candidates>\nNone\n</shadow-candidates>");
  const hash = createHash("sha256").update(message).digest("hex").slice(0, 16);
  const file = path.join(CACHE, "judge", model, `coherence-${serverName.replace(/\W+/g, "_")}-${hash}.json`);
  try {
    return { ...JSON.parse(await readFile(file, "utf8")), calls: 0 };
  } catch { /* not cached */ }
  const json = await runClaude(prompts.serverSystem, message, model);
  const keys = ["disambiguation", "naming_consistency", "tool_count_appropriateness", "completeness"];
  if (!keys.every((k) => Number.isInteger(json?.scores?.[k]?.score))) throw new Error("coherence judge returned no scores");
  const scores = Object.fromEntries(keys.map((k) => [k, json.scores[k].score]));
  const result = { scores, score: round1(keys.reduce((s, k) => s + scores[k], 0), 4), justifications: Object.fromEntries(keys.map((k) => [k, json.scores[k].justification])), summary: json.summary };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(result, null, 2));
  return { ...result, calls: 1 };
}
