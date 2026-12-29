// Scratch home folders for the install tests. The clients and npx are stand-in
// scripts on PATH, so no real app or setting is ever touched.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "node:test";
import { fileURLToPath } from "node:url";
import { LOCAL_STDIO } from "../src/shared/connectors.js";

export const BIN = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
export const NAME = "tooldrawer-local";
export const ENTRY = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };
export const read = (file) => readFile(file, "utf8");
export const readJson = async (file) => JSON.parse(await read(file));
export const previous = "Previous guide\n";
export const managed = previous + "<!-- tooldrawer-install " + createHash("sha256").update(previous).digest("hex") + " -->\n";

export let home, bin, cursorFile;

// A stand-in program that writes down how it was called.
export async function program(name, body = "") {
  const file = path.join(bin, name);
  await writeFile(file, `#!/bin/sh\necho "${name} $*" >> "${home}/calls.log"\n${body}\n`);
  await chmod(file, 0o755);
}
export const calls = async () => (await read(path.join(home, "calls.log")).catch(() => "")).trim().split("\n").filter(Boolean);
// Like the real `gemini mcp add`: it writes a new file, puts it in place of the old one and always exits 0.
export const gemini = () => program("gemini", `dir="\${GEMINI_CLI_HOME:-$HOME}/.gemini"; file="$dir/settings.json"; tmp="$dir/.settings.tmp"
mkdir -p "$dir"; [ -e "$file" ] || echo '{"mcpServers": {}}' > "$file"
sed 's|"mcpServers": {}|"mcpServers": ${JSON.stringify({ [NAME]: ENTRY })}|' "$file" > "$tmp"
ls -l "$tmp" | cut -c1-10 > "${home}/gemini-mode"; mv -f "$tmp" "$file"; exit 0`);
export let extraEnv, cwd, umask;
// A test changes how the next command runs. The next test starts afresh.
export function sandbox(change) {
  ({ extraEnv = extraEnv, cwd = cwd, umask = umask } = change);
}
export const run = (...args) => new Promise((resolve) => {
  // A strict umask must not strip permissions from an existing config.
  const child = execFile(process.execPath, [`--import=data:text/javascript,process.umask(${umask})`, BIN, "install", ...args], {
    cwd, timeout: 60_000, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...extraEnv },
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  child.stdin.end();
});
export const json = async (...args) => {
  const { code, stdout } = await run(...args, "--json");
  const reply = JSON.parse(stdout);
  assert.equal(Boolean(reply.error?.message && reply.error.hint), !reply.ok, "a failed reply says what to do next");
  return { code, ...reply };
};
export const cursor = async (text) => {
  await mkdir(path.dirname(cursorFile), { recursive: true });
  if (text !== undefined) await writeFile(cursorFile, text);
};

export function useSandbox() {
  beforeEach(async () => {
    home = await realpath(await mkdtemp(path.join(os.tmpdir(), "td-install-")));
    bin = path.join(home, "bin");
    extraEnv = {
      TOOLDRAWER_DIAGNOSTICS: "audit",
      ...(process.env.TOOLDRAWER_QA_RUN && { TOOLDRAWER_QA_RUN: process.env.TOOLDRAWER_QA_RUN }),
    };
    cwd = home;
    umask = 0o077;
    await mkdir(bin);
    cursorFile = path.join(home, ".cursor", "mcp.json");
    // The clients' npx command -> this checkout.
    await program("npx", `shift ${LOCAL_STDIO.args.indexOf("mcp")}\nexec "${process.execPath}" "${BIN}" "$@"`);
  });
  afterEach(() => rm(home, { recursive: true, force: true }));
}
