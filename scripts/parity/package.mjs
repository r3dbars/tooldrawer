// Runs a parity case through the package's two real entry points: the CLI as a subprocess
// (`tooldrawer <cmd> --json --offline`) and the stdio MCP server with a real tools/call.
// Both use the model cache the package already has (TOOLDRAWER_CACHE_DIR, or the repo's
// dist/qa-models), and --offline / offline: true so a missing model fails instead of downloading.
import { spawn } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { savedVideoProblems } from "./media.mjs";
import { recordEnv } from "./encoder.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BIN = ROOT + "packages/tooldrawer/bin/tooldrawer.mjs";
const require = createRequire(ROOT + "packages/tooldrawer/package.json");
const ext = { wav: ".wav", png: ".png", text: ".txt", video: ".mp4" };

// A case with a `timeout` drives a browser, which can hang. SIGTERM lets the command close it.
function cli(args, env, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args, "--json", "--offline", "--quiet"], { cwd: ROOT, env, timeout });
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
    async call(name, args, timeout = 600_000) {
      const res = await client.callTool({ name, arguments: { ...args, ...(name === "clean_audio" ? {} : { offline: true }) } },
        undefined, { timeout });
      if (res.isError) throw Error(`MCP ${name} returned an error`);
      return res.structuredContent ?? JSON.parse(res.content.find(c => c.type === "text").text);
    },
    close: () => client.close(),
  };
}

// Runs one case on one package surface. Writes the result to <dir>/<surface><ext> and returns
// { file, ms, problems }. Text results are written as the text itself. `problems` says what is wrong
// with a saved video on its own, as the browser run checks its videos. The file stays for the comparison.
export async function runPackage(c, surface, { inputs, dir, env, mcp, check = savedVideoProblems }) {
  await mkdir(dir, { recursive: true });
  const input = c.input.file ? join(inputs, c.input.file) : null;
  const file = join(dir, surface + ext[c.output]);
  // Audio and pictures go next to the result; text is read from the reply.
  const out = c.output === "text" ? undefined : file;
  if (c.encoder) env = recordEnv(env, join(dir, surface + ".encoder.json"));
  // The recorder is loaded when a process starts, so a recorded call gets a server of its own.
  const own = c.encoder && surface === "local-mcp" ? await stdioClient(env) : null;
  const started = performance.now();
  let json;
  try {
    json = surface === "cli" ? await cli(c.cli({ input, out }), env, c.timeout) : await (own ?? mcp).call(...c.mcp({ input, out }), c.timeout);
  } finally { await own?.close(); }
  const ms = performance.now() - started;
  if (c.output === "text") {
    const text = c.pick(json);
    if (typeof text !== "string") throw Error(`${c.tool} ${surface}: no text in the result`);
    await writeFile(file, text);
  }
  // A file result must be the one the tool reported.
  if (out && json.path && json.path !== out) await copyFile(json.path, out);
  // A check that cannot run proves nothing about the file, so it counts as a problem too.
  const problems = c.output === "video" ? await check(c, file, inputs, json).catch(e => ["it could not be checked: " + e.message]) : [];
  return { file, ms, problems };
}
