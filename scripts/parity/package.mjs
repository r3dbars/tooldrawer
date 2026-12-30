// Runs a parity case through the package's two real entry points: the CLI as a subprocess
// (`tooldrawer <cmd> --json --offline`) and the stdio MCP server with a real tools/call.
// Both use the model cache the package already has (TOOLDRAWER_CACHE_DIR, or the repo's
// dist/qa-models), and --offline / offline: true so a missing model fails instead of downloading.
import { spawn } from "node:child_process";
import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { findMomentsProblems, identifySpeakersProblems, removeMusicProblems, savedVideoProblems } from "./media.mjs";
import { recordEnv } from "./encoder.mjs";
import { recordBackend } from "./backend.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BIN = ROOT + "packages/tooldrawer/bin/tooldrawer.mjs";
const require = createRequire(ROOT + "packages/tooldrawer/package.json");
const ext = { wav: ".wav", png: ".png", text: ".txt", json: ".json", video: ".mp4" };

// Every explicit output path a parity package call asks for must stay inside the parity run
// directory so a misconfigured case can never drop stray files (such as undefined.json) in the repo.
export function assertPathInside(dir, target, label) {
  if (typeof target !== "string" || !target.trim()) throw TypeError(`Missing ${label} output path`);
  const rel = relative(resolve(dir), resolve(target));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw Error(`Refusing ${label} output path outside parity dir (${dir}): ${target}`);
  }
}

export function validateCliArgs(args, dir) {
  if (!Array.isArray(args) || !args.length || args.some(a => typeof a !== "string" || !a.length)) {
    throw TypeError(`Invalid CLI args for parity: ${JSON.stringify(args)}`);
  }
  for (let i = 0; i < args.length; i++) {
    if (["-o", "--out", "--output"].includes(args[i])) {
      assertPathInside(dir, args[i + 1], `CLI ${args[0]} ${args[i]}`);
    }
  }
  return args;
}

export function validateMcpCall(call, dir) {
  if (!Array.isArray(call) || typeof call[0] !== "string" || !call[0]) {
    throw TypeError(`Invalid MCP call for parity: ${JSON.stringify(call)}`);
  }
  const [name, args] = call;
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v === undefined) throw TypeError(`Undefined MCP arg "${k}" for ${name}`);
    if (k === "outputPath") assertPathInside(dir, v, `MCP ${name} ${k}`);
  }
  return [name, args];
}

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

function defaultOutputCheck(c, file, inputs, json, videoCheck) {
  if (c.output === "video") return videoCheck(c, file, inputs, json);
  if (c.tool === "find-moments") return findMomentsProblems(file, json);
  if (c.tool === "identify-speakers") return identifySpeakersProblems(file, json);
  if (c.tool === "remove-music") return removeMusicProblems(file, json);
  return Promise.resolve([]);
}

// Runs one case on one package surface. Writes the result to <dir>/<surface><ext> and returns
// { file, ms, problems }. Text results are written as the text itself. `problems` says what is wrong
// with a saved result on its own, as the browser run checks its results. The file stays for the comparison.
export async function runPackage(c, surface, { inputs, dir, env, mcp, check = savedVideoProblems }) {
  if (!ext[c.output]) throw TypeError(`Unsupported parity output type "${c.output}" for ${c.tool}`);
  await mkdir(dir, { recursive: true });
  const input = c.input.file ? join(inputs, c.input.file) : null;
  const file = join(dir, surface + ext[c.output]);
  // Audio, pictures, JSON and video go next to the result; text is read from the reply.
  const out = c.output === "text" ? undefined : file;
  if (c.encoder) env = recordEnv(env, join(dir, surface + ".encoder.json"));
  if (c.tool === "upscale") {
    const record = join(dir, surface + ".backend.json");
    await rm(record, { force: true });
    env = recordBackend(env, record);
  }
  // The recorder is loaded when a process starts, so a recorded call gets a server of its own.
  const own = (c.encoder || c.tool === "upscale") && surface === "local-mcp" ? await stdioClient(env) : null;
  const started = performance.now();
  let json;
  try {
    if (surface === "cli") {
      json = await cli(validateCliArgs(c.cli({ input, out }), dir), env, c.timeout);
    } else {
      const [name, args] = validateMcpCall(c.mcp({ input, out }), dir);
      json = await (own ?? mcp).call(name, args, c.timeout);
    }
  } finally { await own?.close(); }
  const ms = performance.now() - started;
  if (c.output === "text") {
    const text = c.pick(json);
    if (typeof text !== "string") throw Error(`${c.tool} ${surface}: no text in the result`);
    await writeFile(file, text);
  }
  // A file result must be the one the tool reported, and must stay inside the parity dir.
  const reported = json.path ?? json.outputPath;
  if (out && reported) {
    assertPathInside(dir, reported, `${c.tool} ${surface} reported`);
    if (resolve(reported) !== resolve(out)) await copyFile(reported, out);
  }
  if (out) {
    const info = await stat(out).catch(() => null);
    if (!info?.isFile() || !(info.size > 0)) throw Error(`${c.tool} ${surface}: saved no non-empty file at ${out}`);
  }
  // A check that cannot run proves nothing about the file, so it counts as a problem too.
  const problems = await defaultOutputCheck(c, file, inputs, json, check).catch(e => ["it could not be checked: " + e.message]);
  return { file, ms, problems };
}
