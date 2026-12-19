// Output-path safety: no tool writes over its input or silently replaces an
// existing file, plus redirect limits on model downloads and MCP shutdown.
// Uses redact on plain text files, which needs no model and no network.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fetchWithAllowedRedirects } from "../src/core/assets.mjs";
import { ToolError } from "../src/core/errors.mjs";
import { assertOutputPathAllowed, writeOutputFile } from "../src/core/io.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const ENV = { ...process.env, TOOLDRAWER_DIAGNOSTICS: "0" };
const NOTE = "Call Avery Example at 555-010-1234 or avery@example.com.\n";

function runCli(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [BIN_PATH, ...args, "--json"], { timeout: 30_000, env: ENV }, (error, stdout) => {
      if (error?.killed) return reject(new Error(`timed out: ${args.join(" ")}`));
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, json: JSON.parse(stdout.trim()) });
    });
  });
}

describe("output path safety", () => {
  let dir;
  let note;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-outsafe-"));
    note = path.join(dir, "note.txt");
    await writeFile(note, NOTE);
  });

  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("writeOutputFile refuses existing files unless overwrite, and never the input", async () => {
    const out = path.join(dir, "unit.txt");
    await writeOutputFile(out, Buffer.from("first"));
    assert.equal(await readFile(out, "utf8"), "first");

    await assert.rejects(writeOutputFile(out, Buffer.from("second")), (err) => {
      assert.ok(err instanceof ToolError);
      assert.equal(err.code, "invalid_input");
      assert.match(err.message, /already exists/);
      assert.match(err.hint, /--overwrite/);
      return true;
    });
    assert.equal(await readFile(out, "utf8"), "first");

    await writeOutputFile(out, Buffer.from("second"), { overwrite: true });
    assert.equal(await readFile(out, "utf8"), "second");

    const viaSymlink = path.join(dir, "unit-symlink.txt");
    const viaHardLink = path.join(dir, "unit-hardlink.txt");
    await symlink(out, viaSymlink);
    await link(out, viaHardLink);
    for (const target of [out, viaSymlink, viaHardLink]) {
      await assert.rejects(
        writeOutputFile(target, Buffer.from("clobber"), { overwrite: true, inputPaths: [out] }),
        /output path is the input file/i,
      );
      await assert.rejects(assertOutputPathAllowed(target, { overwrite: true, inputPaths: [out] }), /input file/i);
    }
    assert.equal(await readFile(out, "utf8"), "second");

    await assert.rejects(writeOutputFile(dir, Buffer.from("x"), { overwrite: true }), /is a directory/);
    assert.equal(await assertOutputPathAllowed(path.join(dir, "new.txt")), path.join(dir, "new.txt"));
  });

  it("CLI refuses to replace the input or an existing file without --overwrite", async () => {
    const same = await runCli(["redact", note, "-o", note]);
    assert.equal(same.code, 2);
    assert.match(same.json.error.message, /output path is the input file/i);

    const alias = path.join(dir, "note-alias.txt");
    await symlink(note, alias);
    const viaAlias = await runCli(["redact", note, "-o", alias, "--overwrite"]);
    assert.equal(viaAlias.code, 2);
    assert.equal(await readFile(note, "utf8"), NOTE);

    const out = path.join(dir, "note-redacted.txt");
    await writeFile(out, "keep me\n");
    const blocked = await runCli(["redact", note, "-o", out]);
    assert.equal(blocked.code, 2);
    assert.equal(blocked.json.error.code, "invalid_input");
    assert.match(blocked.json.error.hint, /--overwrite/);
    assert.equal(await readFile(out, "utf8"), "keep me\n");

    const replaced = await runCli(["redact", note, "-o", out, "--overwrite"]);
    assert.equal(replaced.code, 0, JSON.stringify(replaced.json));
    const written = await readFile(out, "utf8");
    assert.doesNotMatch(written, /avery@example\.com|555-010-1234/);
    assert.equal(written, replaced.json.redactedText);
  });

  it("MCP takes overwrite: true and otherwise refuses an existing outputPath", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN_PATH, "mcp"],
      env: { ...getDefaultEnvironment(), TOOLDRAWER_DIAGNOSTICS: "" },
      stderr: "pipe",
    });
    const client = new Client({ name: "tooldrawer-outsafe-test", version: "1.0.0" }, { capabilities: {} });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      for (const tool of tools) {
        if (!tool.inputSchema.properties.outputPath) continue;
        assert.equal(tool.inputSchema.properties.overwrite?.type, "boolean", `${tool.name}.overwrite`);
      }

      const out = path.join(dir, "mcp-redacted.txt");
      await writeFile(out, "keep me\n");
      const blocked = await client.callTool({ name: "redact", arguments: { inputPath: note, outputPath: out } });
      assert.equal(blocked.isError, true);
      assert.match(blocked.content[0].text, /already exists.*overwrite: true/);
      assert.equal(await readFile(out, "utf8"), "keep me\n");

      const self = await client.callTool({ name: "redact", arguments: { inputPath: note, outputPath: note, overwrite: true } });
      assert.equal(self.isError, true);
      assert.equal(await readFile(note, "utf8"), NOTE);

      const ok = await client.callTool({ name: "redact", arguments: { inputPath: note, outputPath: out, overwrite: true } });
      assert.ok(!ok.isError, JSON.stringify(ok.content));
      assert.equal(await readFile(out, "utf8"), ok.structuredContent.redactedText);
    } finally {
      await client.close().catch(() => {});
    }
  });
});

describe("model download redirects", () => {
  const redirect = (location) => ({ status: 302, headers: new Headers({ location }) });
  const ok = { status: 200, headers: new Headers(), ok: true };

  it("follows redirects to the requested host or the model mirror only", async () => {
    const seen = [];
    const hops = [redirect("https://models.tooldrawer.app/v1/abc.bin"), redirect("/v1/abc-2.bin"), ok];
    const response = await fetchWithAllowedRedirects("https://cdn.example.com/eng.traineddata", {}, async (url, init) => {
      seen.push([url, init.redirect]);
      return hops.shift();
    });
    assert.equal(response, ok);
    assert.deepEqual(seen, [
      ["https://cdn.example.com/eng.traineddata", "manual"],
      ["https://models.tooldrawer.app/v1/abc.bin", "manual"],
      ["https://models.tooldrawer.app/v1/abc-2.bin", "manual"],
    ]);
  });

  it("lets a Hugging Face download move to its hf.co file CDN only", async () => {
    const hf = "https://huggingface.co/example/model/resolve/abc/model.onnx";
    const hops = [redirect("https://us.aws.cdn.hf.co/xet/model.onnx"), ok];
    assert.equal(await fetchWithAllowedRedirects(hf, {}, async () => hops.shift()), ok);
    for (const location of ["https://cdn.hf.co.example.net/model.onnx", "http://us.aws.cdn.hf.co/model.onnx"]) {
      await assert.rejects(
        fetchWithAllowedRedirects(hf, {}, async () => redirect(location)),
        (err) => err instanceof ToolError && err.code === "network_error" && /unexpected host/.test(err.message),
      );
    }
    await assert.rejects(
      fetchWithAllowedRedirects("https://models.tooldrawer.app/v1/abc.bin", {}, async () => redirect("https://us.aws.cdn.hf.co/abc.bin")),
      /unexpected host/,
    );
  });

  it("refuses redirects to other hosts, plain HTTP and endless loops", async () => {
    for (const location of ["https://elsewhere.example.net/abc.bin", "http://models.tooldrawer.app/v1/abc.bin"]) {
      await assert.rejects(
        fetchWithAllowedRedirects("https://models.tooldrawer.app/v1/abc.bin", {}, async () => redirect(location)),
        (err) => err instanceof ToolError && err.code === "network_error" && /unexpected host/.test(err.message),
      );
    }
    await assert.rejects(
      fetchWithAllowedRedirects("https://models.tooldrawer.app/a", {}, async () => redirect("/a")),
      /too many times/,
    );
  });
});

describe("stdio MCP process lifecycle", () => {
  function startServer() {
    const child = spawn(process.execPath, [BIN_PATH, "mcp"], { env: ENV, stdio: ["pipe", "pipe", "pipe"] });
    const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
    return { child, exited };
  }

  it("exits cleanly when the host closes stdin", async () => {
    const { child, exited } = startServer();
    child.stdin.end();
    assert.deepEqual(await exited, { code: 0, signal: null });
  });

  it("exits cleanly on SIGTERM", async (t) => {
    if (process.platform === "win32") return t.skip("POSIX signals only");
    const { child, exited } = startServer();
    // Wait until the server answers so its handlers are installed.
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
    await new Promise((resolve) => child.stdout.once("data", resolve));
    child.kill("SIGTERM");
    assert.deepEqual(await exited, { code: 0, signal: null });
  });
});
