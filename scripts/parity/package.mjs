// Runs a parity case through the package's two real entry points: the CLI as a subprocess
// (`tooldrawer <cmd> --json --offline`) and the stdio MCP server with a real tools/call.
// Both use the model cache the package already has (TOOLDRAWER_CACHE_DIR, or the repo's
// dist/qa-models), and --offline / offline: true so a missing model fails instead of downloading.
import { spawn } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BIN = ROOT + "packages/tooldrawer/bin/tooldrawer.mjs";
const require = createRequire(ROOT + "packages/tooldrawer/package.json");
const ext = { wav: ".wav", png: ".png", text: ".txt", json: ".json" };

function cli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args, "--json", "--offline", "--quiet"], { cwd: ROOT, env });
    let out = "", err = "";
    child.stdout.on("data", d => (out += d));
    child.stderr.on("data", d => (err += d));
    child.on("error", reject);
    child.on("close", code => {
      let json;
      try { json = JSON.parse(out); } catch { return reject(Error(`tooldrawer ${args[0]} printed no JSON (exit ${code}): ${err.slice(0, 300)}`)); }
      if (code !== 0 || !json.ok) return reject(Error(`tooldrawer ${args[0]} failed (exit ${code}): ${json.error?.code ?? "unknown"}`));
      resolve(json);
    });
  });
}

// One stdio server for the whole run, as an agent's client keeps it.
export async function stdioClient(env) {
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport, getDefaultEnvironment } = require("@modelcontextprotocol/sdk/client/stdio.js");
  const transport = new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp"], cwd: ROOT,
    env: { ...getDefaultEnvironment(), ...env }, stderr: "ignore" });
  const client = new Client({ name: "parity", version: "1.0.0" });
  await client.connect(transport);
  return {
    async call(name, args) {
      const res = await client.callTool({ name, arguments: { ...args, ...(["speak", "transcribe", "cutout", "upscale", "ocr", "redact"].includes(name) ? { offline: true } : {}) } },
        undefined, { timeout: 600_000 });
      if (res.isError) throw Error(`MCP ${name} returned an error`);
      return res.structuredContent ?? JSON.parse(res.content.find(c => c.type === "text").text);
    },
    close: () => client.close(),
  };
}

// Runs one case on one package surface. Writes the result to <dir>/<surface><ext> and returns
// { file, json, ms }. Text results are written as the text itself.
export async function runPackage(c, surface, { inputs, dir, env, mcp }) {
  await mkdir(dir, { recursive: true });
  const input = c.input.file ? join(inputs, c.input.file) : null;
  const file = join(dir, surface + ext[c.output]);
  // Outputs that are files go next to the result; text and JSON results are read from the reply.
  const out = ["wav", "png"].includes(c.output) ? file : undefined;
  const started = performance.now();
  const json = surface === "cli" ? await cli(c.cli({ input, out }), env) : await mcp.call(...c.mcp({ input, out }));
  const ms = performance.now() - started;
  if (c.output === "text") {
    const text = c.pick(json);
    if (typeof text !== "string") throw Error(`${c.tool} ${surface}: no text in the result`);
    await (await import("node:fs/promises")).writeFile(file, text);
  } else if (c.output === "json" || c.fields) {
    const picked = Object.fromEntries(c.fields.map(k => [k, json[k] ?? null]));
    await (await import("node:fs/promises")).writeFile(out ? file.replace(/\.png$/, ".json") : file, JSON.stringify(picked, null, 1));
  }
  // A file result must be the one the tool reported.
  if (out && json.path && json.path !== out) await copyFile(json.path, out);
  return { file, ms };
}
