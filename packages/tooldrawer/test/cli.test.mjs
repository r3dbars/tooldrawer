import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const PKG_PATH = fileURLToPath(new URL("../package.json", import.meta.url));

function runCli(args, { env, cwd, timeoutMs = 30_000, stdinText = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [BIN_PATH, ...args],
      {
        cwd,
        env: { ...process.env, ...env, TOOLDRAWER_DIAGNOSTICS: "0" },
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error && error.killed) {
          reject(new Error(`CLI timed out for args ${JSON.stringify(args)}: ${stderr}`));
          return;
        }
        const code = error
          ? typeof error.code === "number"
            ? error.code
            : 1
          : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
    if (child.stdin) {
      child.stdin.end(stdinText);
    }
  });
}

function parseCleanJsonStdout(stdout, label) {
  const trimmed = stdout.trim();
  assert.ok(trimmed.length > 0, `${label}: expected non-empty JSON on stdout`);
  assert.ok(
    trimmed.startsWith("{") && trimmed.endsWith("}"),
    `${label}: stdout must contain only a single JSON object (got: ${trimmed.slice(0, 120)})`,
  );
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    assert.fail(`${label}: stdout is not valid JSON (${err.message}). Raw stdout:\n${stdout}`);
  }
  assert.equal(typeof parsed, "object", `${label}: JSON output must be an object`);
  assert.notEqual(parsed, null, `${label}: JSON output must not be null`);
  assert.ok(!Array.isArray(parsed), `${label}: JSON output must be an object, not an array`);
  return parsed;
}

function assertValidJsonError(result, label) {
  const stdoutTrimmed = result.stdout.trim();
  const stderrTrimmed = result.stderr.trim();

  let payload;
  if (stdoutTrimmed.length > 0) {
    payload = parseCleanJsonStdout(result.stdout, `${label} (stdout)`);
  } else {
    assert.ok(stderrTrimmed.length > 0, `${label}: expected JSON error on stdout or stderr`);
    try {
      payload = JSON.parse(stderrTrimmed);
    } catch (err) {
      assert.fail(`${label}: stderr is not valid JSON (${err.message}). Raw stderr:\n${result.stderr}`);
    }
  }

  assert.equal(payload.ok, false, `${label}: error payload must have ok: false`);
  assert.ok(payload.error, `${label}: error payload must include an error field`);
  return payload;
}

describe("tooldrawer CLI contract", () => {
  let tmpDir;
  let pkgVersion;

  before(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-cli-test-"));
    const pkg = JSON.parse(await readFile(PKG_PATH, "utf8"));
    pkgVersion = pkg.version;
  });

  after(async () => {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("prints usage and commands with --help", async () => {
    const res = await runCli(["--help"]);
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /tooldrawer/i);
    for (const cmd of [
      "speak",
      "transcribe",
      "cutout",
      "upscale",
      "clean-audio",
      "ocr",
      "redact",
      "youtube",
      "convert-image",
      "image-info",
      "mcp",
      "list",
      "schema",
      "cache",
    ]) {
      assert.ok(res.stdout.includes(cmd), `--help should list "${cmd}"`);
    }
  });

  it("prints the package version with --version", async () => {
    const res = await runCli(["--version"]);
    assert.equal(res.code, 0, res.stderr);
    assert.ok(
      res.stdout.trim().includes(pkgVersion),
      `Expected --version stdout "${res.stdout.trim()}" to include "${pkgVersion}"`,
    );
  });

  it("returns all local tools as clean JSON with list --json", async () => {
    const res = await runCli(["list", "--json"]);
    assert.equal(res.code, 0, res.stderr);
    const data = parseCleanJsonStdout(res.stdout, "list --json");
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.tools), "tools must be an array");
    assert.ok(data.tools.length >= 10, `expected at least 10 tools, got ${data.tools.length}`);

    const names = new Set(
      data.tools.flatMap((t) =>
        typeof t === "string"
          ? [t]
          : [t.id, t.cliName, t.mcpName, t.name, t.command].filter(Boolean),
      ),
    );
    for (const expected of ["speak", "transcribe", "upscale", "cutout", "clean-audio", "ocr", "redact", "youtube", "convert-image", "image-info"]) {
      assert.ok(names.has(expected), `list --json should include "${expected}"`);
    }
  });

  it("outputs valid JSON schemas for schema and schema speak", async () => {
    const allRes = await runCli(["schema"]);
    assert.equal(allRes.code, 0, allRes.stderr);
    const allSchema = parseCleanJsonStdout(allRes.stdout, "schema");
    const allSerialized = JSON.stringify(allSchema);
    for (const tool of ["speak", "transcribe", "upscale", "cutout", "ocr", "redact", "youtube", "convert-image", "image-info"]) {
      assert.ok(allSerialized.includes(tool), `schema should include "${tool}"`);
    }

    const speakRes = await runCli(["schema", "speak"]);
    assert.equal(speakRes.code, 0, speakRes.stderr);
    const speakSchema = parseCleanJsonStdout(speakRes.stdout, "schema speak");
    const speakSerialized = JSON.stringify(speakSchema);
    assert.ok(speakSerialized.includes("voice"), "schema speak should describe voice");
    assert.ok(speakSerialized.includes("text"), "schema speak should describe text");
    assert.ok(speakSerialized.includes("speed"), "schema speak should describe speed");
  });

  it("reports cache directory and respects TOOLDRAWER_CACHE_DIR in cache status --json", async () => {
    const defaultRes = await runCli(["cache", "status", "--json"]);
    assert.equal(defaultRes.code, 0, defaultRes.stderr);
    const defaultData = parseCleanJsonStdout(defaultRes.stdout, "cache status --json");
    assert.equal(defaultData.ok, true);
    assert.equal(typeof defaultData.cacheDir, "string");
    assert.ok(defaultData.cacheDir.length > 0);

    const customCacheDir = path.join(tmpDir, "custom-cache");
    const customRes = await runCli(["cache", "status", "--json"], {
      env: { TOOLDRAWER_CACHE_DIR: customCacheDir },
    });
    assert.equal(customRes.code, 0, customRes.stderr);
    const customData = parseCleanJsonStdout(customRes.stdout, "cache status --json (custom)");
    assert.equal(customData.ok, true);
    assert.equal(path.resolve(customData.cacheDir), path.resolve(customCacheDir));
  });

  it("prepares a bundled tool offline without downloading any assets", async () => {
    const result = await runCli(["cache", "prepare", "clean-audio", "--offline", "--json"]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).hashes, []);
  });

  it("exits with code 2 and valid JSON error for invalid inputs on --json", async () => {
    const cases = [
      { label: "unknown command", args: ["definitely-not-a-command", "--json"] },
      { label: "speak missing text", args: ["speak", "--json"] },
      { label: "invalid detail", args: ["upscale", "photo.png", "--detail", "101", "--json"] },
      { label: "invalid width", args: ["upscale", "photo.png", "--width", "10.5", "--json"] },
      { label: "invalid chunk duration", args: ["transcribe", "audio.wav", "--chunk-sec", "31", "--json"] },
      { label: "invalid cache target", args: ["cache", "prepare", "bad", "--json"] },
      { label: "transcribe missing file", args: ["transcribe", "--json"] },
      {
        label: "transcribe nonexistent file",
        args: ["transcribe", path.join(tmpDir, "does-not-exist.wav"), "--json"],
      },
      {
        label: "redact nonexistent file",
        args: ["redact", path.join(tmpDir, "does-not-exist.png"), "--json"],
      },
      {
        label: "redact conflicting file and --text",
        args: ["redact", path.join(tmpDir, "a.png"), "--text", "hello", "--json"],
      },
      { label: "youtube missing input", args: ["youtube", "--json"] },
    ];

    for (const tc of cases) {
      const res = await runCli(tc.args);
      assert.equal(
        res.code,
        2,
        `${tc.label}: expected exit code 2, got ${res.code}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
      );
      assertValidJsonError(res, tc.label);
    }
  });

  it("suggests the right command for common website names and typos", async () => {
    const cases = [
      ["voice", "speak"],
      ["text-to-speech", "speak"],
      ["read_aloud", "speak"],
      ["speech-to-text", "transcribe"],
      ["transcibe", "transcribe"],
      ["background-remover", "cutout"],
      ["remove-bg", "cutout"],
      ["image-upscaler", "upscale"],
      ["audio-enhancer", "clean-audio"],
      ["extract", "ocr"],
      ["youtube-transcript", "youtube"],
      ["image-converter", "convert-image"],
      ["exif", "image-info"],
      ["server", "mcp"],
    ];
    for (const [typed, expected] of cases) {
      const res = await runCli([typed, "--json"]);
      assert.equal(res.code, 2, `${typed}: unknown names must still fail with exit 2, not run a tool`);
      const payload = assertValidJsonError(res, typed);
      assert.equal(payload.error.code, "invalid_input");
      assert.equal(payload.error.details?.suggestion, expected, `${typed} should suggest ${expected}`);
      assert.ok(payload.error.hint.includes(`tooldrawer ${expected}`), `${typed}: hint names the command`);
    }

    const human = await runCli(["voice", "Hello there"]);
    assert.equal(human.code, 2);
    assert.equal(human.stdout, "");
    assert.match(human.stderr, /Did you mean `tooldrawer speak`\?/);

    const none = await runCli(["xyzzy", "--json"]);
    const nonePayload = assertValidJsonError(none, "no suggestion");
    assert.equal(nonePayload.error.details, undefined, "no guess for unrelated words");

    const help = await runCli(["help", "remove-bg"]);
    assert.equal(help.code, 2);
    assert.match(help.stderr, /tooldrawer cutout/);

    const schema = await runCli(["schema", "background-remover"]);
    assert.equal(assertValidJsonError(schema, "schema alias").error.details?.suggestion, "cutout");

    const prepare = await runCli(["cache", "prepare", "audio-enhancer", "--json"]);
    assert.equal(assertValidJsonError(prepare, "prepare alias").error.details?.suggestion, "clean-audio");

    const cacheTool = await runCli(["cache", "speak", "--json"]);
    assert.match(assertValidJsonError(cacheTool, "cache tool").error.hint, /tooldrawer cache prepare speak/);
  });

  it("accepts MCP names in cache prepare", async () => {
    const res = await runCli(["cache", "prepare", "image_info", "--offline", "--json"]);
    assert.equal(res.code, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).tool, "image-info");
  });

  it("accepts --offline on every tool command", async () => {
    const missing = path.join(tmpDir, "missing-input.bin");
    for (const command of ["transcribe", "upscale", "cutout", "clean-audio", "ocr", "redact", "convert-image", "image-info"]) {
      const res = await runCli([command, missing, "--offline", "--json"]);
      const payload = assertValidJsonError(res, `${command} --offline`);
      assert.match(payload.error.message, /not found/i, `${command}: --offline must parse, then fail on the file`);
    }
    const yt = await runCli(["youtube", "https://youtu.be/dQw4w9WgXcQ", "--offline", "--json"]);
    assert.equal(yt.code, 3, "URL lookups are refused offline");
    assert.equal(assertValidJsonError(yt, "youtube --offline").error.code, "network_error");
  });

  it("redacts emails, phone numbers, and custom --terms in redact --text --json", async () => {
    const basicRes = await runCli([
      "redact",
      "--text",
      "Email alex@example.com or call 555-019-2834",
      "--json",
    ]);
    assert.equal(basicRes.code, 0, basicRes.stderr);
    const basic = parseCleanJsonStdout(basicRes.stdout, "redact --text basic");
    assert.equal(basic.ok, true);
    assert.equal(basic.tool, "redact");
    assert.equal(basic.mode, "text");
    assert.equal(typeof basic.redactedText, "string");
    assert.ok(!basic.redactedText.includes("alex@example.com"), "email must be masked");
    assert.ok(!basic.redactedText.includes("555-019-2834"), "phone must be masked");
    assert.ok(basic.redactedText.includes("[redacted]"), "redacted placeholder expected");
    assert.ok(basic.maskCount >= 2, `expected maskCount >= 2, got ${basic.maskCount}`);

    const customRes = await runCli([
      "redact",
      "--text",
      "Email alex@example.com or call 555-019-2834 regarding SecretProject launch.",
      "--terms",
      "SecretProject",
      "--json",
    ]);
    assert.equal(customRes.code, 0, customRes.stderr);
    const custom = parseCleanJsonStdout(customRes.stdout, "redact --text custom terms");
    assert.equal(custom.ok, true);
    assert.equal(custom.tool, "redact");
    assert.equal(custom.mode, "text");
    assert.ok(!custom.redactedText.includes("alex@example.com"), "email must be masked");
    assert.ok(!custom.redactedText.includes("555-019-2834"), "phone must be masked");
    assert.ok(!custom.redactedText.includes("SecretProject"), "custom term must be masked");
    assert.ok(custom.maskCount >= 3, `expected maskCount >= 3, got ${custom.maskCount}`);
  });

  it("parses timestamped transcripts via youtube --paste-file into JSON, SRT, and VTT", async () => {
    const pastePath = path.join(tmpDir, "pasted-transcript.txt");
    await writeFile(
      pastePath,
      [
        "0:00 Welcome to ToolDrawer local testing.",
        "0:04 Every model runs right on your device.",
        "0:09 No uploads and no API keys required.",
      ].join("\n") + "\n",
      "utf8",
    );

    const srtOutPath = path.join(tmpDir, "pasted.srt");
    const srtRes = await runCli([
      "youtube",
      "--paste-file",
      pastePath,
      "--format",
      "srt",
      "-o",
      srtOutPath,
      "--json",
    ]);
    assert.equal(srtRes.code, 0, srtRes.stderr);
    const srtData = parseCleanJsonStdout(srtRes.stdout, "youtube --paste-file srt");
    assert.equal(srtData.ok, true);
    assert.equal(srtData.tool, "youtube");
    assert.equal(srtData.cueCount, 3);
    assert.ok(Array.isArray(srtData.cues) && srtData.cues.length === 3);
    assert.match(srtData.text, /Welcome to ToolDrawer local testing/i);
    assert.match(srtData.text, /No uploads and no API keys required/i);
    assert.match(srtData.srt, /00:00:00,000\s+-->\s+00:00:04,000/);
    assert.match(srtData.vtt, /^WEBVTT/);
    assert.match(srtData.vtt, /00:00:00\.000\s+-->\s+00:00:04\.000/);

    const savedSrt = await readFile(srtOutPath, "utf8");
    assert.match(savedSrt, /00:00:00,000\s+-->/);
    assert.match(savedSrt, /Welcome to ToolDrawer local testing/);

    const vttOutPath = path.join(tmpDir, "pasted.vtt");
    const vttRes = await runCli([
      "youtube",
      "--paste-file",
      pastePath,
      "--format",
      "vtt",
      "-o",
      vttOutPath,
      "--json",
    ]);
    assert.equal(vttRes.code, 0, vttRes.stderr);
    const vttData = parseCleanJsonStdout(vttRes.stdout, "youtube --paste-file vtt");
    assert.equal(vttData.ok, true);
    assert.equal(vttData.cueCount, 3);

    const savedVtt = await readFile(vttOutPath, "utf8");
    assert.match(savedVtt, /^WEBVTT/);
    assert.match(savedVtt, /00:00:04\.000\s+-->/);
  });
});
