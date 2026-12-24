// Run from the repo root. Dry by default. See --help.
import { registerOrigins } from "./origins.mjs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { clearRights, frozenFiles, qualify } from "./evidence.mjs";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { main } from "../../../../scripts/new-tool.mjs";
import { findTool } from "../../../../packages/tooldrawer/src/catalog.mjs";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  origins: { type: "string" }, apply: { type: "boolean" }, evidence: { type: "string" }, help: { type: "boolean" },
} });
const usage = "node scaffold.mjs intake.json id title sentence accepts inputExt outputExt [--origins manifest.json] [--apply --evidence checks.json]";
if (values.help) { console.log(usage); process.exit(0); }
const [file, id, title, description, accepts, input, output] = positionals;
const sentence = description?.trim().replace(/\.?$/, ".");
const types = { webp: "image/webp", md: "text/markdown", srt: "application/x-subrip", vtt: "text/vtt", webm: "video/webm", txt: "text/plain", png: "image/png", jpg: "image/jpeg", wav: "audio/wav",
  json: "application/json", mp4: "video/mp4", csv: "text/csv", pdf: "application/pdf" };
if (positionals.length !== 7 || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 40 || !/^[A-Z][^.]*\.$/.test(sentence) || !/^[a-z0-9]+$/.test(input)
    || !Object.hasOwn(types, output) || !["image","text","docs","pdf","video","audio"].includes(accepts)
    || !/^[\w .&-]+$/.test(title) || /[\r\n<>$]/.test(sentence)) throw Error(usage);
const intake = JSON.parse(readFileSync(file, "utf8"));
const { model, status, revision, blocked } = intake;
if (!["candidate", "review"].includes(status) || blocked.length || !/^[\w.-]+\/[\w.-]+$/.test(model)
    || !/^[a-f0-9]{40}$/.test(revision)) throw Error("Blocked or invalid intake");
let run;
if (values.apply) {
  if (!values.evidence) throw Error("Provide --evidence checks.json after rights review and CPU trial");
  const checks = JSON.parse(readFileSync(values.evidence, "utf8"));
  run = qualify(intake, checks, id);
  if (checks.scorer !== undefined) {
    assert.equal(output, "png");
    const path = name => join(dirname(resolve(file)), name);
    const rights = JSON.parse(readFileSync(path("rights.json"), "utf8"));
    const baseline = JSON.parse(readFileSync(path("baseline.json"), "utf8"));
    assert.deepEqual(baseline.clearance, frozenFiles(resolve(file), path("rights.json"), rights, clearRights(intake, rights)));
    assert.equal(rights.cases.length, 2);
    assert(rights.cases.every(c => c.scorer === checks.scorer));
    const hard = rights.cases[1];
    assert(hard.input === run.input && hard.expected === run.expected && hard.modelOff === checks.modelOff);
    assert(rights.licenseEvidence === checks.licenseEvidence && rights.pins.some(p => p.sha256 === run.modelSha256));
  }
}
const root = "packages/tooldrawer/src/";
const snake = id.replaceAll("-", "_");
const camel = id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
if (readFileSync(root + "index.mjs", "utf8").match(new RegExp("\\b" + camel + "\\b")))
  throw Error("Package export already exists: " + camel);
if (/^(await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|import|in|instanceof|let|new|null|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$/.test(camel))
  throw Error("Choose an action name that is not a JavaScript keyword");
const adapter = root + "tools/" + id + ".mjs";
const q = JSON.stringify;
const todo = "TODO(new-tool " + id + ")";
if (["help", "version", "list", "schema", "cache", "doctor", "install", "mcp", "batch", "run-batch"].includes(id)
    || existsSync(adapter) || findTool(id) || findTool(snake)) throw Error("Local name in use");
const updates = new Map();
// Match the repo generator’s single-anchor rule before writing any files.
function insert(name, anchor, code, after = false) {
  const path = /^(src|scripts)\//.test(name) ? name : root + name;
  const source = updates.get(path) ?? readFileSync(path, "utf8");
  if (source.split(anchor).length !== 2) throw Error("Check anchor in " + path);
  updates.set(path, source.replace(anchor, () => after ? anchor + code : code + anchor));
}
const direct = values.origins && registerOrigins({ file: values.origins, graphs: intake.graphs, id, camel, title, model, revision, insert, updates, todo, run });
insert("scripts/check-fast.mjs", "export const PANELS = {\n", '  ' + q(id) + ': ' + q("src/tools/" + id + ".js") + ',\n', true);
insert("src/ui/model-note.js", "export const models = {\n", '  // ' + todo + ': verify model files and wire cache deletion.\n  ' + q(id) + ': { name: ' + q(model.split("/")[1]) + ', repo: ' + q(model) + ' },\n', true);
insert("src/website.js", '  upscale: "Image Upscaler",', '  ' + q(id) + ': ' + q(title) + ',\n');
insert("src/worker/local-events.js", '"upscale","cutout"', q(id) + ",");
insert("src/connectors.js", '  upscale: "npx', '  "' + id + '": "npx -y tooldrawer ' + id + ' ./sample.' + input + ' -o result.' + output + ' --json",\n');
insert("src/connectors.js", '    upscale: "Choose', '    "' + id + '": ' + q(sentence) + ',\n');
insert("index.mjs", "export { upscale }", `export { ${camel} } from "./tools/${id}.mjs";\n`);
if (!direct) insert("core/prepare.mjs", '  "upscale",', `  // ${todo}: map PREPARE_TARGETS in assets.mjs before enabling cache preparation.\n`);
insert("mcp-server.mjs", '  "Saves return', '  ' + q("Use " + snake + " for ."+ input + " files. " + sentence) + ',\n');
insert("catalog.mjs", '  Object.freeze({\n    id: "upscale",', `  Object.freeze({
    id: "${id}", cliName: "${id}", mcpName: "${snake}", title: ${q(title)},
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/${id}" },
    model: "${model}", approxSize: "${direct?.size ?? todo}", summary: ${q(sentence)},
    inputSummary: "Local .${input} file", outputSummary: ".${output} file, bytes and SHA-256",
    exampleCli: "tooldrawer ${id} sample.${input} -o result.${output} --json",
    jsonSchema: {
      input: { type: "object", additionalProperties: false, required: ["inputPath"], properties: {
        inputPath: { type: "string", minLength: 1, description: "Local .${input} file." },\n          outputPath: { type: "string", minLength: 1, description: "Destination .${output} (CLI: --out)." },
        overwrite: { type: "boolean", default: false, description: "Allow replacing the result." },\n          offline: { type: "boolean", default: false, description: "Use only cached files." }, full: FULL,
      } },
      output: { type: "object", required: SAVED, properties: {
        tool: { type: "string", const: "${id}" }, inputPath: { type: "string" }, path: { type: "string" },
        outputPath: OUTPUT_PATH, bytes: { type: "integer" }, sha256: { type: "string" },
      } },
    },
  }),
`);
insert("core/composition.mjs", "  upscale: {", `  // ${todo}: add a proven next step and limits.
  "${id}": { accepts: [".${input}"], produces: [".${output}"], purpose: ${q(sentence)}, next: [] },
`);
insert("core/batch-execute.mjs", "  upscale: async", `  "${id}": async () => (await import("../tools/${id}.mjs")).${camel},
`);
insert("core/receipt.mjs", "  upscale: {", `  "${id}": {},
`);
insert("cli.mjs", "  upscale: [", `  "${id}": ["Usage: tooldrawer ${id} <file> [-o, --out result.${output}] [--overwrite] [--offline] [--json] [--full] [-q, --quiet] [-h, --help]", ${q(sentence)}].join("\\n"),
`);
insert("cli.mjs", '      case "upscale":', `      case "${id}": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
          out: { type: "string", short: "o" }, overwrite: { type: "boolean" }, offline: { type: "boolean" },
          json: { type: "boolean" }, full: { type: "boolean" }, quiet: { type: "boolean", short: "q" },
          help: { type: "boolean", short: "h" },
        } });
        if (values.help) { writeHelp(command); return EXIT_CODES.OK; }
        jsonMode = Boolean(values.json);
        if (positionals.length !== 1) throw inputError("Choose one .${input} file.");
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
insert("mcp-server.mjs", "    upscale: \"Choose", `    "${id}": ${q(sentence)},
`);
insert("mcp-file-tools.mjs", "  // upscale (", `  // ${todo}: include actual model size, limits, sibling exclusions and a tested next step.
  server.registerTool("${snake}", {
    title: ${q(title)}, _meta: { "tooldrawer.app/composition": compositionFor("${id}") },
    description: ${q(sentence)} + " Use it offline after the first model download. The input stays on this device. Replace existing output only when overwrite is true. Pass an absolute .${input} inputPath or {} for guidance. Saves a local .${output} and returns path, bytes and SHA-256.",
    inputSchema: z.strictObject({
      inputPath: z.string().trim().min(1).optional().describe("Absolute local .${input} path."),
      outputPath: z.string().trim().min(1).optional().describe("Destination .${output} path."),
      overwrite: z.boolean().optional().describe("Allow replacing the output file."),
      offline: z.boolean().optional().describe("Require cached model files."), full: FULL_RESULT,
    }),
    annotations: WRITE_LOCAL_ANNOTATIONS,
  }, measured("${id}", async ({ full, ...args }, { signal, onProgress }) =>
    enqueueInference(async () => toolReply("${id}", await jobs.run("${id}", args, { signal, onProgress }), "${types[output]}", { full }), signal)));

`);
updates.set(adapter, `import { extname } from "node:path";
import { inputError, ToolError } from "../core/errors.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";

${direct?.loader ?? ""}
// ${todo}: validate and decode the input, run ${model}@${revision} and return encoded bytes.
async function infer() {
  throw new ToolError("Model adapter pending.");
}

export async function ${camel}({ inputPath, outputPath, overwrite = false, offline = false, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  const input = await ensureReadableFile(inputPath);
  if (extname(input).toLowerCase() !== ".${input}") throw inputError("Choose a .${input} file.");
  const path = await assertOutputPathAllowed(resolveOutputPath(input, outputPath, "${output}", "-${id}"), { overwrite, inputPaths: [input] });
  const data = await infer(input, { offline, signal, onProgress });
  signal?.throwIfAborted();
  if (!(data instanceof Uint8Array) || !data.length) throw inputError("No result to save.");
  await writeOutputFile(path, data, { overwrite, inputPaths: [input], signal });
  return { tool: "${id}", inputPath: input, path, bytes: data.length, sha256: sha256(data) };
}
`);
console.log("Model trial: replace the generated placeholder panel and sample spec with a guarded adapter and export comparison.");
for (const path of updates.keys()) console.log("Local:", path);
main([id, "--root", process.cwd(), "--title", title, "--does", sentence, "--model", model,
  "--accepts", accepts, ...(values.apply ? [] : ["--dry-run"])]);
if (values.apply) {
  for (const [path, source] of updates) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source, { flag: path === adapter || path.startsWith("src/tools/" + id + "/") ? "wx" : "w" });
  }
  if (direct) {
    const drawer = "src/tools/drawers.js";
    writeFileSync(drawer, readFileSync(drawer, "utf8").replace(q(id) + ': "TODO"', q(id) + ": " + q(direct.size)));
    for (const script of ["scripts/sync-cli-shared.mjs", "scripts/model-labels.mjs"])
      execFileSync(process.execPath, [script], { stdio: "inherit" });
  }
}

// The base generator deliberately demonstrates a placeholder export. A model
// trial must never pass on that result. Require an independent expected file.
if (values.apply) {
  const embedded = "tests/qa/embedded.spec.mjs";
  const label = q(id) + ': "Save TXT"';
  writeFileSync(embedded, readFileSync(embedded, "utf8").replace(label, q(id) + ': "Save ' + output.toUpperCase() + '"'));
  const spec = "tests/qa/" + id + ".spec.mjs";
  writeFileSync(spec, `import { readFile, writeFile } from "node:fs/promises";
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
  await panel.locator('input[type="file"]').setInputFiles(TD_TRIAL_INPUT);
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
`);
  const panel = "src/tools/" + id + ".js";
  const header = "// Model trial from " + model + "@" + revision + ". Review the full branch diff before reverting.";
  const text = output === "txt";
  const show = text ? `  const area = editor(await result.text(), "Review result");
  ctx.signal.throwIfAborted();
  ctx.show(area, actions(ctx, area, ctx.tool.id).bar);` : `  // ${todo}: show the result and a meaningful comparison next to this export.
  ctx.show(button("Save ${output.toUpperCase()}", () => save(result, outputName(file.name, "${id}.${output}")), true));`;
  writeFileSync(panel, `${header}
import { ${text ? "actions, editor" : "button, outputName, save"} } from "./controls.js";

// ${todo}: run the pinned CPU worker, pass measured progress and honor ctx.signal.
async function infer() {
  throw Error("Model adapter pending.");
}

export async function run(ctx, [file]) {
  ctx.status("Reading the file…");
  const result = await infer(file, ctx);
  ctx.signal.throwIfAborted();
  if (!(result instanceof Blob) || result.type !== "${types[output]}" || !result.size) throw Error("No usable result.");
  // ${todo}: measure real quality issues before displaying the result.
${show}
}
`);
}
