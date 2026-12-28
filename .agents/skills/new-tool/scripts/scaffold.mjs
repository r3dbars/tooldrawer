// Run from the repo root. Dry by default. See --help.
import { assertNoRightsHold } from "./rights-hold.mjs";
import { TYPES, fileBrief, matchBrief } from "./brief.mjs";
import { contractContent, stdioCase } from "./contract.mjs";
import { fileTrial } from "./file-trial.mjs";
import { originEdits, originFiles, originLoader, readOrigins, registerOrigins } from "./origins.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import * as evidence from "./evidence.mjs";
import { existsSync, readdirSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { atomicWriteFileSync, buildOptions, commitTransaction, hasToolReference, prepareGenerate, prepareRemove } from "../../../../scripts/new-tool.mjs";
import { HEADER, OPTIONS_PREFIX, fileGuide } from "../../../../scripts/new-tool/templates.mjs";

const RESERVED_LOCAL = new Set(["help", "version", "list", "schema", "cache", "doctor", "install", "mcp", "batch", "run-batch"]);
const JS_KEYWORDS = /^(await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|import|in|instanceof|let|new|null|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$/;
const PKG_ROOT = "packages/tooldrawer/src/";
const PKG_TESTS = "packages/tooldrawer/test/";
const AGENT_SKILL = "public/.well-known/agent-skills/tooldrawer/SKILL.md";
// A shipped tool that opens the file a new tool saves. Types missing here have none.
const NEXT_STEPS = {
  txt: ["speak", "Read the saved text aloud in a clear preset voice."],
  png: ["upscale", "Enlarge the saved image when it is small."],
  jpg: ["upscale", "Enlarge the saved image when it is small."],
  webp: ["upscale", "Enlarge the saved image when it is small."],
  wav: ["transcribe", "Make a transcript or subtitles from the saved recording."],
  mp4: ["transcribe", "Make subtitles that match the saved video."],
  webm: ["transcribe", "Make subtitles that match the saved video."],
};
// Files in public/examples that the telemetry coverage run can use.
const COVERAGE_EXAMPLES = { ".png": "daisy.png", ".wav": "jfk.wav", ".mp4": "story.mp4" };
// The names scripts/connector-acceptance.mjs uses. Other types keep their own.
const ACCEPTANCE_FORMATS = { mp4: "video", webm: "video" };
const NUMBERS = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const SCAFFOLD_PREFIX = "// scaffold options: ";
const q = JSON.stringify;
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const count = (text, needle) => text.split(needle).length - 1;
const toRel = (name) => /^(src|scripts|public|tests|packages|\.github)\/|^README\.md$/.test(name) ? name : PKG_ROOT + name;
// Prose can use a tool's name as an ordinary word. Only code reserves it.
const reservesNames = (rel) => /\.(js|mjs)$/.test(rel) && !/(^|\/)tests?\//.test(rel);

// Change every number a sentence's pattern captures by `step`. Null when the sentence is not there once.
function changeCount(source, pattern, step) {
  const found = [...source.matchAll(new RegExp(pattern, "g"))];
  if (found.length !== 1) return null;
  let known = true;
  const [sentence, ...values] = found[0];
  let at = 0, next = "";
  for (const value of values) {
    const word = NUMBERS.indexOf(value), start = sentence.indexOf(value, at);
    const changed = /^\d+$/.test(value) ? String(Number(value) + step) : word < 0 ? undefined : NUMBERS[word + step] ?? String(word + step);
    if (changed === undefined) known = false;
    next += sentence.slice(at, start) + changed;
    at = start + value.length;
  }
  return known ? source.replace(sentence, () => next + sentence.slice(at)) : null;
}

// How each license intake accepts as standard is written on the public guide page.
const SPDX = { "mit": "MIT", "apache-2.0": "Apache-2.0", "bsd-3-clause": "BSD-3-Clause", "bsd-2-clause": "BSD-2-Clause", "cc0-1.0": "CC0-1.0" };

// Only a single, recognized and undisputed card license is safe to publish. Anything
// else stays missing, and preflight blocks until a person adds it.
function guideLicense({ license, terms, review = [] }) {
  // A card that names or links its own license may only use the standard label as a base.
  if (terms?.license_name || terms?.license_link) return undefined;
  const labels = [license].flat().map((x) => String(x ?? "").trim().toLowerCase()).filter(Boolean);
  if (labels.length !== 1 || !Object.hasOwn(SPDX, labels[0])) return undefined;
  if (review.some((flag) => /^Card tag declares a different license\b/.test(flag))) return undefined;
  return SPDX[labels[0]];
}

// The generator options a scaffold uses. --remove rebuilds them from the saved metadata.
const generatorOptions = ({ id, title, sentence, model, accepts, license, wireSize, file }) => ({
  ...buildOptions(id, { title, does: sentence, model, accepts, license, wireSize, limit: file?.limit, cli: true }),
  ...(file ? { file } : {}),
});

const usage = [
  "node scaffold.mjs intake.json --brief brief.json [--origins manifest.json] [--apply --evidence checks.json]",
  "node scaffold.mjs intake.json id title sentence accepts inputExt[,ext2,...]|* outputExt [--origins manifest.json] [--apply --evidence checks.json]",
  "node scaffold.mjs --remove id [--dry-run] [--force]",
].join("\n");

function parseInputSpec(raw) {
  if (raw === "*") {
    return {
      raw: "*",
      wildcard: true,
      exts: [],
      acceptsList: ["*"],
      sampleFile: "sample",
      shortFile: "a.txt",
      summary: "Any local file",
      argDesc: "Absolute path to a local input file.",
      cliMissing: "Choose one local file.",
      usageDesc: "any local file",
    };
  }
  const parts = String(raw ?? "").split(",").map((s) => s.trim().toLowerCase());
  if (!parts.length || parts.some((p) => !/^[a-z0-9]+$/.test(p))) return null;
  const unique = [...new Set(parts)];
  const exts = unique.map((ext) => "." + ext);
  const first = unique[0];
  const listed = exts.length === 1
    ? exts[0]
    : exts.length <= 4
      ? exts.slice(0, -1).join(", ") + " or " + exts.at(-1)
      : exts.slice(0, 3).join(", ") + " and " + (exts.length - 3) + " more formats";
  return {
    raw: unique.join(","),
    wildcard: false,
    exts,
    acceptsList: exts,
    sampleFile: "sample." + first,
    shortFile: "a." + first,
    summary: exts.length === 1 ? `Local ${exts[0]} file` : `Local ${listed} file`,
    argDesc: exts.length === 1
      ? `Absolute path to a local ${exts[0]} file.`
      : `Absolute path to a local file (${exts.join(", ")}).`,
    cliMissing: exts.length === 1 ? `Choose one ${exts[0]} file.` : `Choose one supported input file (${listed}).`,
    usageDesc: exts.length === 1 ? `local ${exts[0]} files` : `local ${listed} files`,
  };
}

function relatedMcpFor(accepts, snake) {
  const candidate = { audio: "transcribe", video: "edit_video", image: "cutout" }[accepts] ?? "transcribe";
  return candidate === snake ? "cutout" : candidate;
}

const stdioTitle = (snake, inputSpec) =>
  `runs ${snake} on a synthetic ${inputSpec.wildcard ? "file" : inputSpec.exts[0].slice(1).toUpperCase()}`;

function phaseBEdits({ id, snake, camel, title, sentence, accepts, inputSpec, output, model, todo, originsSize, file }) {
  const direct = originsSize !== null && originsSize !== undefined;
  const relatedMcp = relatedMcpFor(accepts, snake);
  const job = sentence.replace(/\.$/, "");
  const edits = [];
  const add = (name, anchor, code, after = false) => edits.push({ name, anchor, code, after });
  // Counts the new tool in a sentence. `row` is the text that shows the tool was counted.
  const bump = (name, count, row) => edits.push({ name, count, row });
  add("src/ui/model-note.js", "export const models = {\n", "  // " + todo + ": verify model files and wire cache deletion.\n  " + q(id) + ": { name: " + q(model.split("/")[1]) + ", repo: " + q(model) + " },\n", true);
  add("src/website.js", '  upscale: "Image Upscaler",', "  " + q(id) + ": " + q(title) + ",\n");
  add("src/worker/local-events.js", '"upscale","cutout"', q(id) + ",");
  // A new command is not on npm yet, so it is listed as a development build and never as an npx command.
  const result = `Saved ${output.toUpperCase()} file`;
  const command = `${id} ./${inputSpec.sampleFile} -o result.${output} --json`;
  add("src/worker/install-md.js", "};\n// In the source but not in the npm package", `  ${q(id)}: ${q(result)},\n`);
  add("public/install.html", '      </tbody>\n    </table>\n    <p class="note">In chat, the server', `        <tr><th scope="row"><a href="/${id}">${title}</a> <span>${result}</span></th><td><code>${snake}</code></td><td>No local command</td></tr>\n`);
  add("src/worker/discovery.js", "];\nconst DEV_CLI_COMMANDS", `  [${q(id)}, ${q(job)}],\n`);
  add("src/worker/discovery.js", "};\nfunction quickRow", `  ${q(id)}: ${q(command)},\n`);
  const readmeRow = `| [${title}](https://tooldrawer.app/${id}) | \`${snake}\` |\n`;
  bump("README.md", /The hosted server has (\d+) panels available through (\d+) tool calls\./, readmeRow);
  add("README.md", "\nThe hosted server has ", readmeRow);
  const callName = `\`${snake}\`, `;
  bump(AGENT_SKILL, /The (\w+) local MCP calls are /, callName);
  add(AGENT_SKILL, "`identify_speakers` and `remove_music`. `run_batch`", callName);
  add(AGENT_SKILL, "| Subtitles for a video |", `| ${job} | \`tooldrawer ${command}\` (development build) | \`${snake}\` | https://tooldrawer.app/${id} |\n`);
  add(AGENT_SKILL, "\n\n**Panel-only options**", `\n| ${job} | \`${id}\` | \`${snake}\` |`);
  add("install-skill.mjs", "`;\nconst managed =", `    tooldrawer ${id} ${inputSpec.shortFile}\n`);
  if (file) {
    const skillTest = PKG_TESTS + "install-skill.test.mjs";
    const row = `    assert.ok(CLI_NAMES.includes(${q(id)}));\n`;
    bump(skillTest, /covers all (\d+) local tools with a worked video handoff", \(\) => \{\n    assert.equal\(LOCAL_TOOLS.length, (\d+)\);/, row);
    add(skillTest, "    const examples = [...guide.matchAll(", row);
  }
  // A person writes the two questions. inspectExport() knows no other format, so the check cannot pass before that.
  add("scripts/connector-acceptance.mjs", "};\n\nconst transcript = text =>", `  // ${todo}: ask what shows a correct result, and what the reopened file must contain.\n  ${q(id)}: [${q(ACCEPTANCE_FORMATS[output] ?? output.toUpperCase())}, "TODO: does the result match the input?", "TODO: contains the expected result"],\n`);
  // Rows the package tests and QA reports keep for each command.
  const facts = `tool: ${q(id)}, inputPath: ${q("/in/" + inputSpec.sampleFile)}`;
  add(PKG_TESTS + "cli-workflows.test.mjs", "};\n\nglobalThis.standIn", `  ${q(id)}: { ${facts}, bytes: 1234, sha256: "4".repeat(64) },\n`);
  add(PKG_TESTS + "cli-workflows.test.mjs", "  };\n  // The check an MCP client runs", `    ${q(id)}: [${q(id)}, ${q(inputSpec.sampleFile)}, "-o", ${q("/out/result." + output)}],\n`);
  add(PKG_TESTS + "receipt.test.mjs", "};\n\nconst COMPACT_ARRAY_KEYS", `  ${q(id)}: { ${facts}, path: ${q("/out/result." + output)}, ...saved },\n`);
  // Only a real test in mcp-stdio.test.mjs can supply the expected result.
  add("scripts/qa-matrix.mjs", '    upscale:"upscales', `    ${snake}:${q(stdioTitle(snake, inputSpec))},\n`);
  if (file) add(PKG_TESTS + "mcp-stdio.test.mjs", '  it("runs speak and supports takeId', stdioCase(file, stdioTitle(snake, inputSpec)));
  const coverage = "scripts/qa/telemetry-coverage-cli.mjs";
  const example = inputSpec.exts.map((ext) => COVERAGE_EXAMPLES[ext]).find(Boolean);
  if (file && direct) {
    add(coverage, "import music from", `import ${camel}Origins from "../../packages/tooldrawer/src/shared/${id}-origins.json" with { type: "json" };\n`);
    add(coverage, "const origins = { ", `${q(id)}: ${camel}Origins, `, true);
  }
  const sample = example ? `example("${example}")` : `noInput("${id}")`;
  const coverageInput = file ? `process.env.TD_TRIAL_INPUT || ${sample}` : sample;
  add(coverage, '"add-captions", "edit-video", "reframe-video"', `${q(id)}, `);
  add(coverage, '    case "upscale": return', `${example ? "" : `    // ${todo}: write a small synthetic input for this run.\n`}    case "${id}": return ["${id}", ${coverageInput}, "-o", out("${id}.${output}"), "--json"];\n`);
  add("src/connectors.js", '    upscale: "Choose', '    "' + id + '": ' + q(sentence) + ",\n");
  add("index.mjs", "export { upscale }", `export { ${camel} } from "./tools/${id}.mjs";\n`);
  if (!direct) add("core/prepare.mjs", '  "upscale",', `  // ${todo}: map PREPARE_TARGETS in assets.mjs before enabling cache preparation.\n`);
  add("mcp-server.mjs", ". Use run_batch", ", " + snake);
  add("catalog.mjs", '  Object.freeze({\n    id: "upscale",', `  Object.freeze({
    id: "${id}", cliName: "${id}", mcpName: "${snake}", title: ${q(title)},
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/${id}" },
    model: "${model}", approxSize: "${direct ? originsSize : todo}", summary: ${q(sentence)},
    inputSummary: ${q(inputSpec.summary)}, outputSummary: ".${output} file, bytes and SHA-256",
    exampleCli: "tooldrawer ${id} ${inputSpec.sampleFile} -o result.${output} --json",
    jsonSchema: {
      input: { type: "object", additionalProperties: false, required: ["inputPath"], properties: {
        inputPath: { type: "string", minLength: 1, description: ${q(inputSpec.argDesc)} },\n          outputPath: { type: "string", minLength: 1, description: "Optional absolute destination .${output} path (CLI: --out)." },
        overwrite: { type: "boolean", default: false, description: "Replace outputPath if a file already exists (default false)." },\n          offline: { type: "boolean", default: false, description: "Use cached model files only (default false)." }, full: FULL,
      } },
      output: { type: "object", required: SAVED, properties: {
        tool: { type: "string", const: "${id}" }, inputPath: { type: "string" }, path: { type: "string" },
        outputPath: OUTPUT_PATH, bytes: { type: "integer" }, sha256: { type: "string" },
      } },
    },
  }),
`);
  const next = NEXT_STEPS[output];
  add("core/composition.mjs", "  upscale: {", `  // ${todo}: ${next ? "prove this next step and add limits" : `add limits. No tool opens .${output} yet, so there is no next step`}.
  "${id}": { accepts: ${JSON.stringify(inputSpec.acceptsList)}, produces: [".${output}"], purpose: ${q(sentence)}, next: [${next ? `{ tool: ${q(next[0])}, goal: ${q(next[1])} }` : ""}] },
`);
  add("core/batch-execute.mjs", "  upscale: async", `  "${id}": async () => (await import("../tools/${id}.mjs")).${camel},
`);
  add("core/receipt.mjs", "  upscale: {", `  "${id}": {},
`);
  const help = file ? [sentence, inputSpec.summary + ". " + file.limit, file.check].join("\n") : sentence;
  add("cli.mjs", "  upscale: [", `  "${id}": ["Usage: tooldrawer ${id} <file> [-o, --out result.${output}] [--overwrite] [--offline] [--json] [--full] [-q, --quiet] [-h, --help]", ${q(help)}].join("\\n"),
`);
  add("cli.mjs", '      case "upscale":', `      case "${id}": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
          out: { type: "string", short: "o" }, overwrite: { type: "boolean" }, offline: { type: "boolean" },
          json: { type: "boolean" }, full: { type: "boolean" }, quiet: { type: "boolean", short: "q" },
          help: { type: "boolean", short: "h" },
        } });
        if (values.help) { writeHelp(command); return EXIT_CODES.OK; }
        jsonMode = Boolean(values.json);
        if (positionals.length !== 1) throw inputError(${q(inputSpec.cliMissing)});
        const { ${camel}: run } = await import("./tools/${id}.mjs");
        const work = cancelled => run({ inputPath: positionals[0], outputPath: values.out, signal: cancelled,
          offline: values.offline, overwrite: values.overwrite,
          onProgress: createProgressLogger(msg => writeErr(msg, values.quiet), values.quiet) });
        const result = await (signal ? work(signal) : cancelOnSignal(work));
        if (jsonMode) writeSaved("${id}", result, values.full);
        else writeOut(result.path);
        return EXIT_CODES.OK;
      }
`);
  add("mcp-server.mjs", '    upscale: "Choose', `    "${id}": ${q(sentence)},
`);
  // Keep literal input paths. Trimming before validation can select a sibling.
  const pathType = file ? "z.string().min(1).refine(value => /\\S/.test(value))" : "z.string().trim().min(1)";
  const localDescription = file
    ? q(`${sentence} Use it for ${inputSpec.usageDesc}. ${file.limit} ${file.check} Not for web links. Pass inputPath or {} for a browser link. Runs locally without uploading files. ${direct ? "First download " + originsSize + ". " : ""}Use offline for cached files. Saves a .${output} copy (only replaces if overwrite is true) and returns path, bytes and SHA-256.`)
    : `${q(sentence)} + " Use it locally for ${inputSpec.usageDesc} without uploading files. Not for unrelated edits or other formats (use ${relatedMcp}). Runs offline after the first download; the input is never uploaded. Pass inputPath or {} for a browser link. Saves a local .${output} copy (only replaces if overwrite is true) and returns path, bytes and SHA-256."`;
  add("mcp-file-tools.mjs", "  // upscale (", `  // ${todo}: include actual model size, limits, sibling exclusions and a tested next step.
  server.registerTool("${snake}", {
    title: ${q(title)}, _meta: { "tooldrawer.app/composition": compositionFor("${id}") },
    description: ${localDescription},
    inputSchema: z.strictObject({
      inputPath: ${pathType}.optional().describe(${q(inputSpec.argDesc)}),
      outputPath: ${pathType}.optional().describe("Optional absolute destination .${output} path."),
      overwrite: z.boolean().optional().describe("Replace outputPath if a file already exists (default false)."),
      offline: z.boolean().optional().describe("Use cached model files only and fail if missing (default false)."), full: FULL_RESULT,
    }),
    annotations: WRITE_LOCAL_ANNOTATIONS,
  }, measured("${id}", async ({ full, ...args }, { signal, onProgress }) =>
    enqueueInference(async () => toolReply("${id}", await jobs.run("${id}", args, { signal, onProgress }), "${TYPES[output]}", { full }), signal)));

`);
  return edits;
}

function adapterContent({ id, camel, inputSpec, output, model, revision, todo, loader, file }) {
  const outputGuard = file ? `  if (outputPath !== undefined && (typeof outputPath !== "string" || !outputPath || outputPath !== outputPath.trim())) {
    throw inputError("Use an output path without leading or trailing spaces.");
  }\n` : "";
  const extImport = inputSpec.wildcard ? "" : 'import { extname } from "node:path";\n';
  const allowedConst = !inputSpec.wildcard && inputSpec.exts.length > 1
    ? `const ALLOWED_EXTS = new Set(${JSON.stringify(inputSpec.exts)});\n\n`
    : "";
  const extCheck = inputSpec.wildcard
    ? ""
    : inputSpec.exts.length === 1
      ? `  if (extname(input).toLowerCase() !== "${inputSpec.exts[0]}") throw inputError("Choose a ${inputSpec.exts[0]} file.");\n`
      : `  if (!ALLOWED_EXTS.has(extname(input).toLowerCase())) throw inputError("Choose a supported input file (${inputSpec.exts.join(", ")}).");\n`;
  return `${extImport}import { inputError, ToolError } from "../core/errors.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";

${allowedConst}${loader ?? ""}
// ${todo}: validate and decode the input, run ${model}@${revision} and return encoded bytes.
async function infer() {
  throw new ToolError("Model adapter pending.");
}

export async function ${camel}({ inputPath, outputPath, overwrite = false, offline = false, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  const input = await ensureReadableFile(inputPath);
${extCheck}${outputGuard}  const path = await assertOutputPathAllowed(resolveOutputPath(input, outputPath, "${output}", "-${id}"), { overwrite, inputPaths: [input] });
  const data = await infer(input, { offline, signal, onProgress });
  signal?.throwIfAborted();
  if (!(data instanceof Uint8Array) || !data.length) throw inputError("No result to save.");
  await writeOutputFile(path, data, { overwrite, inputPaths: [input], signal });
  return { tool: "${id}", inputPath: input, path, bytes: data.length, sha256: sha256(data) };
}
`;
}

function trialSpecContent({ id, output, todo, file }) {
  const picker = file ? `  await expect(panel.locator('input[type="file"]')).toHaveAttribute("accept", ${q(fileGuide(file).accept)});\n` : "";
  return `import { readFile, writeFile } from "node:fs/promises";
import { capture } from "./capture-metrics.mjs";
import { test, expect, download } from "./fixture.mjs";

// ${todo}: replace trial paths with a repeatable synthetic fixture and domain assertions.
test("@${id} saves the expected result", async ({ page }) => {
  const { TD_TRIAL_INPUT, TD_TRIAL_EXPECTED } = process.env;
  if (!TD_TRIAL_INPUT || !TD_TRIAL_EXPECTED) throw Error("Set TD_TRIAL_INPUT and TD_TRIAL_EXPECTED to synthetic fixture paths.");
  const expected = await readFile(TD_TRIAL_EXPECTED);
  await capture(page);
  await page.goto("/${id}?td_probe=audit");
  const panel = page.locator('[data-panel="${id}"]');
${picker}  await panel.locator('input[type="file"]').setInputFiles(TD_TRIAL_INPUT);
  const button = panel.getByRole("button", { name: "Save ${output.toUpperCase()}", exact: true });
  await expect(button).toBeVisible({ timeout: 120_000 });
  const saved = await download(page, button, /\\.${output}$/);
  if (process.env.TD_TRIAL_EXPORT) await writeFile(process.env.TD_TRIAL_EXPORT, saved, { flag: "wx" });
  if (process.env.TD_TRIAL_SCORER) {
    const { imageScore } = await import("../../.agents/skills/new-tool/scripts/evidence.mjs");
    imageScore({ scorer: process.env.TD_TRIAL_SCORER, input: TD_TRIAL_INPUT, expected: TD_TRIAL_EXPECTED,
      modelOff: process.env.TD_TRIAL_MODEL_OFF }, process.env.TD_TRIAL_EXPORT);
  } else expect(saved.equals(expected)).toBe(true);
});
`;
}

function trialPanelContent({ id, output, model, revision, todo, newToolOpts, scaffoldMeta }) {
  const header = "// Model trial from " + model + "@" + revision + ". Review the full branch diff before reverting.";
  const text = output === "txt";
  const spec = scaffoldMeta.file && parseInputSpec(scaffoldMeta.input);
  const guard = spec && !spec.wildcard
    ? `  if (!${q(spec.exts)}.some(ext => file.name.length > ext.length && file.name.toLowerCase().endsWith(ext))) {
    throw Object.assign(Error(${q(spec.cliMissing)}), { code: "unsupported_format" });
  }\n`
    : "";
  const show = text ? `  const area = editor(await result.text(), "Review result");
  ctx.signal.throwIfAborted();
  ctx.show(area, actions(ctx, area, ctx.tool.id).bar);` : `  // ${todo}: show the result and a meaningful comparison next to this export.
  ctx.show(button("Save ${output.toUpperCase()}", () => save(result, outputName(file.name, "${id}.${output}")), true));`;
  return `${HEADER}
${OPTIONS_PREFIX}${JSON.stringify(newToolOpts)}
${SCAFFOLD_PREFIX}${JSON.stringify(scaffoldMeta)}
${header}
import { ${text ? "actions, editor" : "button, outputName, save"} } from "./controls.js";

// ${todo}: run the pinned CPU worker, pass measured progress and honor ctx.signal.
async function infer() {
  throw Error("Model adapter pending.");
}

export async function run(ctx, [file]) {
${guard}  ctx.status("Reading the file…");
  const result = await infer(file, ctx);
  ctx.signal.throwIfAborted();
  if (!(result instanceof Blob) || result.type !== "${TYPES[output]}" || !result.size) throw Error("No usable result.");
  // ${todo}: measure real quality issues before displaying the result.
${show}
}
`;
}

// Files other scripts write from what the scaffold changed: the skill index with its digest
// and the package's copy, plus the model labels when the tool has pinned files.
const DERIVED = ["public/.well-known/agent-skills/index.json", PKG_ROOT + "skills.generated.json", "src/telemetry/model-labels.js"];
const derivedSources = (cwd) => DERIVED.map((rel) => join(cwd, rel)).filter(existsSync).map((full) => [full, readFileSync(full)]);
function refreshDerived(cwd, labels) {
  const run = (name) => execFileSync(process.execPath, [join(cwd, "scripts", name)], { cwd, stdio: "inherit" });
  run("build-agent-skills.mjs");
  if (labels) run("model-labels.mjs");
}

function removeScaffold(cwd, id, { dry, force }) {
  if (!id || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 40) throw Error(usage);
  const panelRel = `src/tools/${id}.js`;
  const panelPath = join(cwd, panelRel);
  if (!existsSync(panelPath)) throw Error(`${panelRel} is missing, so there is nothing scaffolded to remove for "${id}".`);
  const panelSrc = readFileSync(panelPath, "utf8");
  const lines = panelSrc.split("\n");
  const metaLine = lines.find((l) => l.startsWith(SCAFFOLD_PREFIX));
  if (!metaLine) {
    throw Error(`${panelRel} has no scaffold metadata header. Use scripts/new-tool.mjs ${id} --remove for plain generator tools.`);
  }
  let meta;
  try {
    meta = JSON.parse(metaLine.slice(SCAFFOLD_PREFIX.length));
  } catch {
    throw Error(`${panelRel} has a truncated or invalid scaffold metadata header.`);
  }
  if (!meta || meta.id !== id) throw Error(`${panelRel} scaffold metadata does not match "${id}".`);

  const snake = id.replaceAll("-", "_");
  const camel = id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
  const todo = "TODO(new-tool " + id + ")";
  const newToolOpts = generatorOptions(meta);
  const inputSpec = parseInputSpec(meta.input);
  if (!inputSpec) throw Error(`${panelRel} has an invalid scaffold input specification: ${meta.input}`);
  const loader = meta.originsMb !== null && meta.originsMb !== undefined ? originLoader({ id, title: meta.title }) : "";

  const expectedPanel = trialPanelContent({ id, output: meta.output, model: meta.model, revision: meta.revision, todo, newToolOpts, scaffoldMeta: meta });
  const expectedSpec = trialSpecContent({ id, output: meta.output, todo, file: meta.file });
  const expectedAdapter = adapterContent({ id, camel, inputSpec, output: meta.output, model: meta.model, revision: meta.revision, todo, loader, file: meta.file });
  const adapterRel = PKG_ROOT + "tools/" + id + ".mjs";
  const specRel = `tests/qa/${id}.spec.mjs`;
  const extraFiles = new Map([
    [panelRel, expectedPanel],
    [specRel, expectedSpec],
    [adapterRel, expectedAdapter],
  ]);
  if (meta.file) extraFiles.set(`tests/${id}-contract.test.mjs`, contractContent(meta.file));
  const originDeletes = [];
  if (meta.originsMb !== null && meta.originsMb !== undefined) {
    const oFiles = originFiles({ id, todo, originsText: null });
    for (const [rel, body] of Object.entries(oFiles)) extraFiles.set(rel, body);
    originDeletes.push(`src/tools/${id}/origins.json`, `src/tools/${id}/labels.js`, `packages/tooldrawer/src/shared/${id}-origins.json`);
  }

  if (!force) {
    const modified = [];
    if (meta.originSha) for (const rel of originDeletes) {
      const full = join(cwd, rel);
      if (!existsSync(full)) continue;
      const text = readFileSync(full, "utf8");
      // The labels are written from the manifest, so compare them with a fresh copy.
      const manifest = join(cwd, `src/tools/${id}/origins.json`);
      const same = rel.endsWith("/labels.js")
        ? existsSync(manifest) && text === originFiles({ id, todo, originsText: readFileSync(manifest, "utf8") })[rel]
        : sha256(text) === meta.originSha;
      if (!same) modified.push(rel);
    }
    for (const [rel, expected] of extraFiles) {
      const full = join(cwd, rel);
      if (!existsSync(full)) continue;
      if (sha256(readFileSync(full)) !== sha256(Buffer.from(expected, "utf8"))) modified.push(rel);
    }
    if (modified.length) {
      throw Error(`Refusing to delete edited scaffold file(s) without --force:\n  ${modified.join("\n  ")}`);
    }
  }

  // First prepare Phase A revert (allowing panel and spec which scaffold replaced, and fixing embedded/drawers first in memory).
  const edited = new Map();
  const readMut = (rel) => {
    const full = join(cwd, rel);
    if (!edited.has(full)) edited.set(full, readFileSync(full, "utf8"));
    return edited.get(full);
  };
  const handEdited = [];
  const revertEdit = ({ name, anchor, code, after = false, times = 1, count: counted, row }) => {
    const rel = toRel(name);
    const full = join(cwd, rel);
    if (!existsSync(full)) return;
    const src = readMut(rel);
    if (counted) {
      // Older scaffolds never counted the tool, and their row is not there.
      if (!readFileSync(full, "utf8").includes(row)) return;
      const next = changeCount(src, counted, -1);
      if (next === null) handEdited.push(`${rel} (the tool count was edited by hand)`);
      else edited.set(full, next);
      return;
    }
    const joined = after ? anchor + code : code + anchor;
    if (times > 1 && count(src, joined) === times) edited.set(full, src.replaceAll(joined, () => anchor));
    // A tool added later sits between these rows and their anchor.
    else if (times > 1 && count(src, code) === times) edited.set(full, src.replaceAll(code, () => ""));
    else if (count(src, joined) === 1) edited.set(full, src.replace(joined, () => anchor));
    else if (count(src, code) === 1) edited.set(full, src.replace(code, () => ""));
    else if (!src.includes(code)) {
      if (hasToolReference(src, id, snake)) handEdited.push(`${rel} (edited by hand while "${id}" still exists there)`);
    } else {
      throw Error(`${rel}: scaffold entry appears more than once. Remove it by hand.`);
    }
  };

  const bEdits = [
    ...phaseBEdits({ id, snake, camel, title: meta.title, sentence: meta.sentence, accepts: meta.accepts, inputSpec, output: meta.output, model: meta.model, todo, originsSize: meta.originsSize, file: meta.file }),
    ...(meta.originsMb !== null && meta.originsMb !== undefined ? originEdits({ id, camel, title: meta.title, mb: meta.originsMb }) : []),
  ];
  // Older scaffolds offered the command through npx before npm had it. Take out only the exact
  // row they wrote. Any other npx row for this tool is someone's work, so stop and leave it.
  const connectors = readMut("src/connectors.js");
  const npxRow = `  ${q(id)}: "npx -y tooldrawer ${id} ./${inputSpec.sampleFile} -o result.${meta.output} --json",\n`;
  const withoutNpx = count(connectors, "\n" + npxRow) === 1 ? connectors.replace("\n" + npxRow, () => "\n") : connectors;
  const examples = withoutNpx.split("export const LOCAL_CLI_EXAMPLES")[1]?.split("\n});")[0] ?? "";
  if (hasToolReference(examples, id, snake)) handEdited.push(`src/connectors.js (an npx command for "${id}" was added or edited by hand)`);
  edited.set(join(cwd, "src/connectors.js"), withoutNpx);
  // Older scaffolds also inserted a passing title directly into the matrix test.
  const matrix = "tests/qa-matrix.test.mjs", anchor = "  ]) {\n    if (!names.some";
  if (existsSync(join(cwd, matrix)) && readFileSync(join(cwd, matrix), "utf8").includes(anchor)) {
    revertEdit({ name: matrix, anchor, code: `    ${q(stdioTitle(snake, inputSpec))},\n` });
  }
  for (const e of [...bEdits].reverse()) revertEdit(e);
  if (handEdited.length) {
    throw Error("Some scaffold edits were modified by hand and cannot be reverted safely:\n  " + handEdited.join("\n  "));
  }

  // Revert Phase C in-place patches to Phase A files in memory before invoking Phase A prepareRemove.
  const overrides = new Map();
  const embeddedFull = join(cwd, "tests/qa/embedded.spec.mjs");
  if (existsSync(embeddedFull)) {
    const src = readFileSync(embeddedFull, "utf8");
    const target = `${q(id)}: "Save ${meta.output.toUpperCase()}"`;
    const orig = `${q(id)}: "Save TXT"`;
    if (meta.output !== "txt" && src.includes(target)) {
      overrides.set(embeddedFull, src.replace(target, orig));
    }
  }
  // Scaffolds made before wireSize patched the size in after the generator ran.
  if (meta.originsSize && !meta.wireSize) {
    const drawersFull = join(cwd, "src/tools/drawers.js");
    if (existsSync(drawersFull)) {
      const src = readFileSync(drawersFull, "utf8");
      const target = `${q(id)}: ${q(meta.originsSize)}`;
      const orig = `${q(id)}: "TODO"`;
      if (src.includes(target)) overrides.set(drawersFull, src.replace(target, orig));
    }
  }

  if (!meta.license) {
    // The license was added by hand, as the scaffold asked, so the generator does not know it.
    const guidesFull = join(cwd, "src/guides.js");
    const src = readFileSync(guidesFull, "utf8");
    const next = src.replace(/const LICENSES = \{\n[\s\S]*?\n\};/, (block) =>
      block.split("\n").filter((line) => !line.startsWith(`  ${q(id)}: `)).join("\n"));
    if (next !== src) overrides.set(guidesFull, next);
  }

  const prep = prepareRemove(cwd, id, { force, allowModified: new Set([panelRel, specRel]), overrides });

  // Merge Phase B edits and sync reverted src/connectors.js -> packages/tooldrawer/src/shared/connectors.js.
  const updates = new Map(prep.updates);
  for (const [full, content] of edited) {
    if (readFileSync(full, "utf8") !== content) updates.set(full, content);
  }
  const srcConnFull = join(cwd, "src/connectors.js");
  const pkgConnFull = join(cwd, "packages/tooldrawer/src/shared/connectors.js");
  if (updates.has(srcConnFull) && existsSync(pkgConnFull)) {
    const nextConn = updates.get(srcConnFull);
    if (readFileSync(pkgConnFull, "utf8") !== nextConn) updates.set(pkgConnFull, nextConn);
  }

  const deleteRels = [...new Set([
    ...prep.doomed,
    adapterRel,
    ...extraFiles.keys(),
    ...originDeletes,
  ])].filter((rel) => existsSync(join(cwd, rel)));
  const deletes = deleteRels.map((rel) => join(cwd, rel));

  console.log(`${dry ? "Would remove" : "Removing"} scaffold "${id}"`);
  for (const rel of deleteRels) console.log("  delete ", rel);
  for (const full of updates.keys()) console.log("  revert ", full.startsWith(cwd + "/") ? full.slice(cwd.length + 1) : full);
  if (dry) { console.log("\nDry run: nothing changed."); return; }

  const originals = new Map();
  for (const full of updates.keys()) originals.set(full, readFileSync(full));
  const deletedOriginals = new Map();
  for (const full of deletes) deletedOriginals.set(full, readFileSync(full));

  const hasOrigins = meta.originsMb !== null && meta.originsMb !== undefined;
  for (const [full, data] of derivedSources(cwd)) if (!originals.has(full)) originals.set(full, data);
  commitTransaction({ updates, deletes });
  {
    try {
      refreshDerived(cwd, hasOrigins);
    } catch (err) {
      for (const [full, data] of deletedOriginals) { try { atomicWriteFileSync(full, data); } catch {} }
      for (const [full, data] of originals) { try { atomicWriteFileSync(full, data); } catch {} }
      throw err;
    }
  }
  if (hasOrigins) {
    for (const relDir of [`src/tools/${id}`, `packages/tooldrawer/src/shared/${id}`]) {
      const fullDir = join(cwd, relDir);
      try { if (existsSync(fullDir) && readdirSync(fullDir).length === 0) rmdirSync(fullDir); } catch {}
    }
  }
  console.log(`Removed scaffold "${id}".`);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    brief: { type: "string" },
    origins: { type: "string" }, apply: { type: "boolean" }, evidence: { type: "string" },
    remove: { type: "boolean" }, "dry-run": { type: "boolean" }, force: { type: "boolean" }, help: { type: "boolean" },
  },
});
if (values.help) { console.log(usage); process.exit(0); }

const cwd = process.cwd();
if (values.remove) {
  if (positionals.length !== 1 || values.apply || values.evidence || values.brief || values.origins) throw Error(usage);
  removeScaffold(cwd, positionals[0], { dry: !!values["dry-run"], force: !!values.force });
  process.exit(0);
}

if (values.force || (values.apply && values["dry-run"]) || (values.evidence && !values.apply)) throw Error(usage);
// An intake hold takes priority even if later evidence hasn't been created.
for (const source of [positionals[0], values.brief, values.evidence, values.origins]) if (source) assertNoRightsHold(source);
const data = values.brief && JSON.parse(readFileSync(values.brief, "utf8"));
const brief = values.brief && fileBrief(data, { requireReview: !!values.apply });
const [file, id, title, description, accepts, input, output] = brief
  ? [positionals[0], brief.id, brief.title, brief.sentence, brief.accepts, brief.input, brief.output] : positionals;
const sentence = description?.trim().replace(/\.?$/, ".");
const inputSpec = parseInputSpec(input);
if (positionals.length !== (brief ? 1 : 7) || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 40 || !/^[A-Z][^.]*\.$/.test(sentence) || !inputSpec
    || !Object.hasOwn(TYPES, output) || !["image", "text", "docs", "pdf", "video", "audio", "any"].includes(accepts)
    || !/^[\w .&-]+$/.test(title) || /[\r\n<>$|]/.test(sentence)) throw Error(usage);

const intake = JSON.parse(readFileSync(file, "utf8"));
const { model, status, revision, blocked } = intake;
if (brief) {
  matchBrief(data, intake);
  assert(evidence.validIntake(intake), "Blocked or invalid intake");
}
if (!["candidate", "review"].includes(status) || blocked.length || !/^[\w.-]+\/[\w.-]+$/.test(model)
    || !/^[a-f0-9]{40}$/.test(revision)) throw Error("Blocked or invalid intake");

let run, origins;
if (values.apply && brief) {
  const directory = dirname(resolve(file));
  assert(values.origins && values.evidence && resolve(file) === join(directory, "intake.json") &&
    resolve(values.evidence) === join(directory, "checks.json"), "Use --origins and the trial's intake.json and --evidence checks.json");
  const trial = await fileTrial(directory, data, values.origins);
  assert.deepEqual(trial.intake, intake);
  ({ run, origins } = trial);
} else if (values.apply) {
  if (!values.evidence) throw Error("Provide --evidence checks.json after rights review and CPU trial");
  const checks = JSON.parse(readFileSync(values.evidence, "utf8"));
  run = evidence.qualify(intake, checks, id);
  if (checks.scorer !== undefined) {
    const pathOf = name => join(dirname(resolve(file)), name);
    const rights = JSON.parse(readFileSync(pathOf("rights.json"), "utf8"));
    const baseline = JSON.parse(readFileSync(pathOf("baseline.json"), "utf8"));
    assert.deepEqual(baseline.clearance, evidence.frozenFiles(resolve(file), pathOf("rights.json"), rights, evidence.clearRights(intake, rights)));
    assert.equal(rights.cases.length, 2);
    assert(rights.cases.every(c => c.scorer === checks.scorer));
    // Older evidence helpers only score PNGs. The scorer owns the export
    // format because a reference can be JSON even when the result is CSV.
    for (const c of rights.cases) {
      const extension = evidence.exportExtension ? evidence.exportExtension(c) : ".png";
      assert.equal("." + output, extension, "Output format must match the frozen scorer");
    }
    const hard = rights.cases[1];
    assert(hard.input === run.input && hard.expected === run.expected && hard.modelOff === checks.modelOff);
    assert(rights.licenseEvidence === checks.licenseEvidence && rights.pins.some(p => p.sha256 === run.modelSha256));
  }
}

const snake = id.replaceAll("-", "_");
const camel = id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
if (JS_KEYWORDS.test(camel)) throw Error("Choose an action name that is not a JavaScript keyword");
const adapterRel = PKG_ROOT + "tools/" + id + ".mjs";
const todo = "TODO(new-tool " + id + ")";

// Check target checkout (cwd) — never static imports from the script's own checkout.
const indexPath = join(cwd, PKG_ROOT + "index.mjs");
if (readFileSync(indexPath, "utf8").match(new RegExp("\\b" + camel + "\\b"))) {
  throw Error("Package export already exists: " + camel);
}
const catalogPath = join(cwd, PKG_ROOT + "catalog.mjs");
if (RESERVED_LOCAL.has(id) || existsSync(join(cwd, adapterRel)) || hasToolReference(readFileSync(catalogPath, "utf8"), id, snake)) {
  throw Error("Local name in use");
}

// Step 1: Preflight Phase A (scripts/new-tool.mjs) completely in memory.
origins ??= values.origins ? readOrigins(values.origins) : null;
const license = guideLicense(intake);
const newToolOpts = generatorOptions({ id, title, sentence, model, accepts, license, wireSize: origins?.size, file: brief });
const phaseA = prepareGenerate(cwd, newToolOpts);

// Step 2: Preflight Phase B (scaffold + optional --origins) in memory on top of Phase A.
const creates = new Map(phaseA.creates);
const updates = new Map(phaseA.updates);
const localCreates = new Map();
const localTouched = new Set();

function insert({ name, anchor, code, after = false, times = 1, count: counted }) {
  const rel = toRel(name);
  const full = join(cwd, rel);
  if (!localTouched.has(rel)) {
    const raw = readFileSync(full, "utf8");
    if (reservesNames(rel) && hasToolReference(raw, id, snake)) throw Error(`The id "${id}" is already used in ${rel}.`);
    localTouched.add(rel);
  }
  const source = updates.get(full) ?? readFileSync(full, "utf8");
  if (counted) {
    const next = changeCount(source, counted, 1);
    if (next === null) throw Error("Check the tool count in " + rel);
    updates.set(full, next);
    return;
  }
  if (count(source, anchor) !== times) throw Error("Check anchor in " + rel);
  updates.set(full, source.replaceAll(anchor, () => after ? anchor + code : code + anchor));
}

const direct = origins && registerOrigins({
  origins, graphs: intake.graphs, id, camel, title, model, revision,
  insert, creates: localCreates, todo, run, cwd,
});
for (const edit of phaseBEdits({ id, snake, camel, title, sentence, accepts, inputSpec, output, model, todo, originsSize: direct?.size ?? null, file: brief })) {
  insert(edit);
}
localCreates.set(adapterRel, adapterContent({ id, camel, inputSpec, output, model, revision, todo, loader: direct?.loader ?? "", file: brief }));
if (brief) {
  const test = `tests/${id}-contract.test.mjs`;
  if (existsSync(join(cwd, test))) throw Error("Refusing to replace " + test);
  localCreates.set(test, contractContent(brief));
}

// Step 3: Apply Phase C transforms in memory (keep HEADER + OPTIONS_PREFIX + SCAFFOLD_PREFIX for undo!).
const scaffoldMeta = {
  id, title, sentence, accepts, input: inputSpec.raw, output, model, revision,
  originsSize: direct?.size ?? null,
  originsMb: direct?.mb ?? null,
  ...(license ? { license } : {}),
  ...(direct ? { wireSize: direct.size } : {}),
  ...(brief ? { file: brief, originSha: origins && sha256(origins.text) } : {}),
};
const embeddedFull = join(cwd, "tests/qa/embedded.spec.mjs");
const embeddedSrc = updates.get(embeddedFull) ?? readFileSync(embeddedFull, "utf8");
const saveLabel = q(id) + ': "Save TXT"';
if (!embeddedSrc.includes(saveLabel)) throw Error("Check embedded.spec.mjs save label for " + id);
updates.set(embeddedFull, embeddedSrc.replace(saveLabel, q(id) + ': "Save ' + output.toUpperCase() + '"'));

creates.set(join(cwd, "tests/qa/" + id + ".spec.mjs"), trialSpecContent({ id, output, todo, file: brief }));
creates.set(join(cwd, "src/tools/" + id + ".js"), trialPanelContent({ id, output, model, revision, todo, newToolOpts, scaffoldMeta }));
for (const [rel, body] of localCreates) creates.set(join(cwd, rel), body);

// Scoped sync of src/connectors.js -> packages/tooldrawer/src/shared/connectors.js (never touch unrelated shared files).
const srcConnFull = join(cwd, "src/connectors.js");
const pkgConnFull = join(cwd, "packages/tooldrawer/src/shared/connectors.js");
if (updates.has(srcConnFull) && existsSync(pkgConnFull)) {
  updates.set(pkgConnFull, updates.get(srcConnFull));
}

console.log(brief
  ? "File trial: implement the CPU adapter and sample, then verify both saved results and the search draft."
  : "Model trial: replace the generated placeholder panel and sample spec with a guarded adapter and export comparison.");
for (const rel of [...localTouched, ...localCreates.keys()]) console.log("Local:", rel);
if (!license) console.log(`License: add ${q(id)} to LICENSES in src/guides.js by hand. The card does not settle on one standard license.`);
if (!values.apply) {
  console.log(`Would create "${id}" (${title})`);
  console.log("\nDry run: nothing written.");
  process.exit(0);
}

// Single atomic transaction with full rollback on error (including post-commit model-labels failure).
const originals = new Map();
for (const full of updates.keys()) originals.set(full, readFileSync(full));

for (const [full, data] of derivedSources(cwd)) if (!originals.has(full)) originals.set(full, data);
commitTransaction({ creates, updates });

try {
  refreshDerived(cwd, !!direct);
} catch (err) {
  for (const [full, data] of originals) { try { atomicWriteFileSync(full, data); } catch {} }
  for (const full of creates.keys()) { try { rmSync(full, { force: true }); } catch {} }
  throw err;
}
