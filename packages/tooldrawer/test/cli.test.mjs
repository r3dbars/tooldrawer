import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { runCli as runHere } from "../src/cli.mjs";
import { writeMonoWav } from "../src/core/audio.mjs";
import { CODES } from "../src/core/errors.mjs";
import { CAPTION_FILES, VIDEO_FILES, VIDEO_MODELS } from "../src/core/video-assets.mjs";
import { UTILITY_COMMANDS } from "../src/suggest.mjs";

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
    // On a busy computer the command can be done before this reaches it.
    child.stdin?.on("error", () => {}).end(stdinText);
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
  assert.equal(payload.error.exitCode, CODES[payload.error.code], `${label}: ${payload.error.code}`);
  if (payload.error.exitCode === 2) assert.ok(payload.error.hint, `${label}: an error in the call says what to do next`);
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
    const examples = res.stdout.split("Quick commands")[1].split("\n\n")[0].split("\n").slice(1);
    assert.equal(examples.length, 5);
    for (const line of examples) assert.match(line, / -o \S+$/, line);
    for (const cmd of [
      "speak",
      "transcribe",
      "cutout",
      "upscale",
      "clean-audio",
      "edit-video",
      "add-captions",
      "reframe-video",
      "find-moments",
      "identify-speakers",
      "remove-music",
      "batch",
      "mcp",
      "list",
      "schema",
      "cache",
    ]) {
      assert.ok(res.stdout.includes(cmd), `--help should list "${cmd}"`);
    }
  });

  it("takes --json and --quiet before the command", async () => {
    const list = await runCli(["--json", "list"]);
    assert.equal(parseCleanJsonStdout(list.stdout, "--json list").count, LOCAL_TOOLS.length);
    const wrong = await runCli(["--quiet", "--json", "spek"]);
    assert.equal(wrong.code, 2);
    assert.match(parseCleanJsonStdout(wrong.stdout, "--json spek").error.hint, /tooldrawer speak/);
    assert.equal(parseCleanJsonStdout((await runCli(["--json"])).stdout, "--json alone").ok, false);
  });

  it("accepts --offline throughout discovery without changing the result", async () => {
    for (const args of [["list", "--index"], ["schema", "speak"], ["capabilities"]]) {
      const plain = await runCli([...args, "--json"]);
      assert.equal(plain.code, 0);
      for (const command of [["--offline", ...args], [...args, "--offline"]]) {
        const offline = await runCli([...command, "--json"]);
        assert.equal(offline.code, 0, offline.stdout);
        assert.equal(offline.stdout, plain.stdout);
      }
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

  it("prints help for every command, and as JSON when asked", async () => {
    const print = async (...args) => {
      let text = "";
      const write = (chunk) => { text += chunk; };
      assert.equal(await runHere(args, { stdout: { write }, stderr: { write } }), 0, `${args.join(" ")}: ${text}`);
      return text.trimEnd();
    };
    assert.deepEqual(JSON.parse(await print("help", "--json")), { ok: true, help: await print("--help") });
    for (const command of [...LOCAL_TOOLS.map((tool) => tool.cliName), ...UTILITY_COMMANDS]) {
      const help = await print("help", command);
      assert.match(help, new RegExp(`^Usage: tooldrawer ${command}\\b`), command);
      assert.deepEqual(JSON.parse(await print("help", command, "--json")), { ok: true, command, help });
      if (command !== "mcp") assert.deepEqual(JSON.parse(await print(command, "--help", "--json")), { ok: true, command, help });
      assert.equal(await print("help", command, "--help"), help);
    }
    // Some callers add the global options to every call.
    for (const words of [["--help"], ["--version"], ["help", "speak"]]) {
      const plain = await print(...words);
      for (const option of ["--offline", "--full", "--quiet"]) {
        assert.equal(await print(option, ...words), plain);
        assert.equal(await print(...words, option), plain);
      }
    }
  });

  it("says that it waits when stdin stays open and empty", async () => {
    const child = spawn(process.execPath, [BIN_PATH, "speak", "--quiet", "--json"], { env: { ...process.env, TOOLDRAWER_DIAGNOSTICS: "0" }, timeout: 30_000 });
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk) => { output.stdout += chunk; });
    child.stderr.on("data", (chunk) => {
      output.stderr += chunk;
      child.stdin.end();
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    assert.match(output.stderr, /^Waiting for text on stdin\. .*--text-file\.\n$/);
    assert.equal(code, 2);
    assert.match(assertValidJsonError(output, "empty stdin").error.message, /empty/);
  });

  it("returns one aborted receipt if interrupted while waiting on stdin", {
    skip: process.platform === "win32" && "requires POSIX signals",
  }, async () => {
    const child = spawn(process.execPath, [BIN_PATH, "speak", "--offline", "--json"], { timeout: 15_000 });
    let stdout = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.once("data", () => child.kill("SIGINT"));
    const code = await new Promise(resolve => child.on("close", resolve));
    assert.equal(code, 1, stdout);
    const result = parseCleanJsonStdout(stdout, "cancelled pipe");
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "aborted");
    assert.equal(result.error.exitCode, code);
  });

  it("rejects a named pipe for --overrides-file without waiting for a writer", {
    skip: process.platform === "win32" && "requires a POSIX FIFO",
  }, () => {
    const pipe = path.join(tmpDir, "private changes.json");
    execFileSync("mkfifo", [pipe]);
    const args = ["reframe-video", "unused.mp4", "--overrides-file", pipe, "--offline", "--json"];
    const result = spawnSync(process.execPath, [BIN_PATH, ...args], {
      encoding: "utf8", timeout: 5000, killSignal: "SIGKILL",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stdout);
    const { error } = parseCleanJsonStdout(result.stdout, "framing overrides");
    assert.equal(error.code, "invalid_input");
    assert.match(error.message, /--overrides-file/);
    assert.doesNotMatch(result.stdout + result.stderr, /private changes/);
  });

  it("rejects empty script paths, binary input and invalid UTF-8 before synthesis", async () => {
    const script = path.join(tmpDir, "unreadable café 旅.txt");
    const env = { TOOLDRAWER_CACHE_DIR: path.join(tmpDir, "empty"), QA_MODEL_DIR: path.join(tmpDir, "no-fallback") };
    const speak = (args, stdinText) => runCli(["speak", ...args, "--offline", "--json"], { env, stdinText });
    for (const args of [["--text-file="], ["--text-file", script]]) {
      const result = await speak(args, "Do not read this instead.");
      assert.equal(result.code, 2, result.stdout);
      assert.match(assertValidJsonError(result, "script path").error.message, /text-file/);
      assert.doesNotMatch(result.stdout + result.stderr, /unreadable café|Do not read/);
    }
    for (const [bytes, message] of [
      [Buffer.from([72, 105, 0xff]), /UTF-8/],
      [Buffer.from("Hi\0there"), /UTF-8/],
      [Buffer.alloc(150_000, 97), /too long/],
    ]) {
      await writeFile(script, bytes);
      for (const result of [await speak(["--text-file", script]), await speak([], bytes)]) {
        assert.equal(result.code, 2, result.stdout);
        assert.match(assertValidJsonError(result, "script contents").error.message, message);
        assert.doesNotMatch(result.stdout + result.stderr, /unreadable café|Hi.there/);
      }
    }
  });

  it("bundles the packages the MCP server imports, so an install never resolves them", async () => {
    const pkg = JSON.parse(await readFile(PKG_PATH, "utf8"));
    const source = await readFile(new URL("../src/mcp-server.mjs", import.meta.url), "utf8");
    const imported = [...source.matchAll(/from "((?:@[^/"]+\/)?[^/".]+)/g)].map((m) => m[1]).filter((name) => !name.startsWith("node:"));
    assert.ok(imported.length >= 2);
    for (const name of imported) assert.ok(pkg.bundleDependencies.includes(name), `${name} is not bundled`);
  });

  it("returns all local tools as clean JSON with list --json", async () => {
    const res = await runCli(["list", "--json"]);
    assert.equal(res.code, 0, res.stderr);
    const data = parseCleanJsonStdout(res.stdout, "list --json");
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.tools), "tools must be an array");
    assert.deepEqual(data.tools.map(tool => tool.id).sort(), LOCAL_TOOLS.map(tool => tool.id).sort());
    const speech = data.tools.find(tool => tool.id === "speak");
    assert.match(speech.inputSummary, /0\.5–2\.0/);

    const names = new Set(
      data.tools.flatMap((t) =>
        typeof t === "string"
          ? [t]
          : [t.id, t.cliName, t.mcpName, t.name, t.command].filter(Boolean),
      ),
    );
    for (const expected of ["speak", "transcribe", "upscale", "cutout", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]) {
      assert.ok(names.has(expected), `list --json should include "${expected}"`);
    }
  });

  it("distinguishes the word timing download from ordinary transcription", async () => {
    const mb = Math.round(CAPTION_FILES.reduce((sum, file) => sum + VIDEO_MODELS[VIDEO_FILES.indexOf(file)].bytes, 0) / 1e6);
    const list = JSON.parse((await runCli(["list", "--json"])).stdout);
    const schema = JSON.parse((await runCli(["schema", "transcribe"])).stdout);
    const help = (await runCli(["transcribe", "--help"])).stdout;
    for (const text of [list.tools.find(t => t.cliName === "transcribe").approxSize,
      schema.input.properties.wordTimestamps.description, help]) {
      assert.ok(text.includes(`${mb} MB`), text);
      assert.match(text, /30 min/);
    }
  });

  it("explains which video exports can use FFmpeg and what a dry run returns", async () => {
    const captions = (await runCli(["add-captions", "--help"])).stdout;
    assert.match(captions, /Chrome by default/);
    assert.match(captions, /--dry-run.*plannedOutput/);
    assert.match(captions, /--preview-duration.*FFmpeg/);
    const edit = JSON.parse((await runCli(["schema", "edit-video"])).stdout);
    assert.match(edit.input.properties.inputPath.description, /FFmpeg.*5 min/);
  });

  it("outputs valid JSON schemas for schema and schema speak", async () => {
    const allRes = await runCli(["schema"]);
    assert.equal(allRes.code, 0, allRes.stderr);
    const allSchema = parseCleanJsonStdout(allRes.stdout, "schema");
    const allSerialized = JSON.stringify(allSchema);
    for (const tool of ["speak", "transcribe", "upscale", "cutout", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]) {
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
      { label: "help for an inherited name", args: ["help", "constructor", "--json"], message: /Unknown command/ },
      { label: "help with an unknown option", args: ["help", "speak", "--nope", "--json"], message: /--nope/ },
      { label: "version with an unknown option", args: ["version", "--nope", "--json"], message: /--nope/ },
      { label: "speak missing text", args: ["speak", "--json"] },
      { label: "invalid speed", args: ["speak", "Hi.", "--speed", "9", "--json"], message: /between 0\.5 and 2/ },
      { label: "both ways to give text", args: ["speak", "Hi.", "--text-file", "script.txt", "--json"], message: /not both/ },
      { label: "invalid detail", args: ["upscale", "photo.png", "--detail", "101", "--json"] },
      { label: "invalid width", args: ["upscale", "photo.png", "--width", "10.5", "--json"] },
      { label: "invalid chunk duration", args: ["transcribe", "audio.wav", "--chunk-sec", "31", "--json"] },
      { label: "pause length without the cleanup", args: ["clean-audio", "audio.wav", "--keep-ms", "100", "--json"], message: /only with --shorten-pauses/ },
      { label: "shortest pause without the cleanup", args: ["clean-audio", "audio.wav", "--min-ms", "800", "--json"], message: /only with --shorten-pauses/ },
      { label: "invalid cache target", args: ["cache", "prepare", "bad", "--json"] },
      { label: "no cache target", args: ["cache", "prepare", "--json"], message: /^.{1,80}$/ },
      { label: "cache option without prepare", args: ["cache", "status", "--offline", "--json"], message: /^Only `cache prepare` .{1,80}$/ },
      { label: "batch missing inputs", args: ["batch", "--steps", "transcribe", "-o", tmpDir, "--json"] },
      { label: "batch missing steps", args: ["batch", tmpDir, "-o", tmpDir, "--json"] },
      { label: "batch missing output folder", args: ["batch", tmpDir, "--steps", "transcribe", "--json"] },
      { label: "batch blank output folder", args: ["batch", tmpDir, "--steps", "transcribe", "--output=  ", "--offline", "--json"], message: /Missing output folder/ },
      { label: "batch unknown step", args: ["batch", tmpDir, "--steps", "translate", "-o", tmpDir, "--json"] },
      { label: "transcribe missing file", args: ["transcribe", "--json"] },
      {
        label: "transcribe nonexistent file",
        args: ["transcribe", path.join(tmpDir, "does-not-exist.wav"), "--json"],
      },
    ];

    for (const tc of cases) {
      const res = await runCli(tc.args);
      assert.equal(
        res.code,
        2,
        `${tc.label}: expected exit code 2, got ${res.code}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
      );
      assert.match(assertValidJsonError(res, tc.label).error.message, tc.message ?? /./, tc.label);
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
      ["server", "mcp"],
      ["Clean Up Audio", "clean-audio"],
      ["clean_up_audio", "clean-audio"],
      ["photo-upscaler", "upscale"],
      ["setup", "install"],
      ["video-editor", "edit-video"],
      ["remove filler words", "edit-video"],
      ["remove-fillers", "edit-video"],
      ["remove-um", "edit-video"],
      ["remove-ums", "edit-video"],
      ["edit-vido", "edit-video"],
      ["reframe-vido", "reframe-video"],
      ["auto-reframe", "reframe-video"],
      ["vertical video", "reframe-video"],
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
    const { error: noSchema } = assertValidJsonError(schema, "schema alias");
    assert.equal(noSchema.details?.suggestion, "cutout");
    assert.match(noSchema.hint, /, batch\.$/, "schema takes batch too");

    const prepare = await runCli(["cache", "prepare", "audio-enhancer", "--json"]);
    assert.equal(assertValidJsonError(prepare, "prepare alias").error.details?.suggestion, "clean-audio");

    const cacheTool = await runCli(["cache", "speak", "--json"]);
    assert.match(assertValidJsonError(cacheTool, "cache tool").error.hint, /tooldrawer cache prepare speak/);
  });

  it("points removal requests to the client's settings without recommending installation", async () => {
    for (const args of [["uninstall"], ["help", "uninstall"]]) {
      const res = await runCli([...args, "--json"]);
      assert.equal(res.code, 2);
      const { error } = assertValidJsonError(res, "uninstall");
      assert.match(error.hint, /tooldrawer-local/);
      assert.doesNotMatch(error.hint, /Did you mean/);
      assert.equal(error.details?.suggestion, undefined);
    }
    const help = await runCli(["install", "--help"]);
    assert.match(help.stdout, /remove.*tooldrawer-local/i);
    assert.match(help.stdout, /npm uninstall -g tooldrawer/);
  });

  it("says where a removed command went", async () => {
    for (const [typed, name] of [["redact", "redact"], ["ocr", "ocr"], ["convert_image", "convert-image"], ["image-info", "image-info"], ["youtube_transcript", "youtube"]]) {
      for (const args of [[typed], ["help", typed], ["schema", typed]]) {
        const res = await runCli([...args, "--json"]);
        assert.equal(res.code, 2);
        const text = res.stdout + res.stderr;
        assert.match(text, /was removed after ToolDrawer 0\.6\.0/, args.join(" "));
        assert.ok(text.includes(`npx -y tooldrawer@0.6.0 ${name}`), args.join(" "));
        assert.doesNotMatch(text, /Did you mean/);
      }
    }
  });

  it("runs add-captions locally instead of pointing to a website-only page", async () => {
    const { error } = assertValidJsonError(await runCli(["add-captions", "--json"]), "add-captions");
    assert.equal(error.exitCode, 2);
    assert.equal(error.message, "Expected one video file path.");
  });

  it("names the required version on an unsupported Node instead of a syntax error", async () => {
    const old = "data:text/javascript," + encodeURIComponent('Object.defineProperty(process, "versions", { value: { ...process.versions, node: "20.11.1" } });');
    const env = { NODE_OPTIONS: `--import=${old}` };
    for (const args of [["--version"], ["doctor"], ["mcp"], ["transcribe", "--", "--json"]]) {
      const res = await runCli(args, { env });
      assert.equal(res.code, 4, args.join(" "));
      assert.equal(res.stdout, "", `${args.join(" ")}: stdout stays clean`);
      assert.match(res.stderr, /needs Node\.js 20\.12\.0 or newer\. This is Node\.js 20\.11\.1/);
    }
    assert.equal(assertValidJsonError(await runCli(["list", "--json"], { env }), "old Node").error.code, "unsupported");
    // Nothing the entry point loads first may use syntax an old Node cannot parse.
    const statics = [...(await readFile(BIN_PATH, "utf8")).matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
    assert.deepEqual(statics, ["../src/core/errors.mjs", "../src/version.mjs"]);
  });

  it("both help pages distinguish media tools from the extra batch call", async () => {
    const list = await runCli(["list", "--json"]);
    const { count } = JSON.parse(list.stdout);
    for (const args of [["--help"], ["mcp", "--help"]]) {
      const { code, stdout } = await runCli(args);
      assert.equal(code, 0);
      assert.match(stdout, new RegExp(count + " (?:local )?tools plus run_batch"));
    }
  });

  it("accepts MCP names in cache prepare", async () => {
    const res = await runCli(["cache", "prepare", "clean_audio", "--offline", "--json"]);
    assert.equal(res.code, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).tool, "clean-audio");
  });

  it("accepts the global --quiet on every command", async () => {
    for (const args of [["list"], ["schema"], ["doctor", "--help"], ["install", "--help"], ["cache", "prepare", "--help"], ["mcp", "--help"], ["speak", "--help"]]) {
      for (const line of [["--quiet", ...args], [...args, "-q"]]) {
        const res = await runCli(line);
        assert.equal(res.code, 0, `${line.join(" ")}: ${res.stderr}`);
        assert.notEqual(res.stdout, "", line.join(" "));
      }
    }
  });

  it("treats an extensionless name after -- as a literal input in a dotted folder", async () => {
    const cwd = await realpath(await mkdtemp(path.join(tmpDir, "takes.v1-")));
    const name = process.platform === "win32" ? "--雪 'take one'" : `--雪 'take "one"'`;
    const input = path.join(cwd, name);
    const samples = new Float32Array(4800);
    await writeMonoWav(input, [samples], samples.length, 48000);
    const original = await readFile(input);

    const res = await runCli(["clean-audio", "--offline", "--json", "--", name], { cwd });
    assert.equal(res.code, 0, res.stdout + res.stderr);
    const receipt = parseCleanJsonStdout(res.stdout, "clean-audio");
    assert.equal(receipt.inputPath, input);
    assert.equal(receipt.path, input + "-clean.wav");
    const saved = await readFile(receipt.path);
    assert.equal(saved.length, original.length);
    assert.equal(receipt.sha256, createHash("sha256").update(saved).digest("hex"));
    assert.deepEqual(await readFile(input), original);
  });

  it("answers a saved file with a short receipt, and adds nothing but fields with --full", async () => {
    const input = path.join(tmpDir, "tone.wav");
    const tone = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i / 20) * 0.2);
    await writeMonoWav(input, [tone], tone.length, 48000);
    const clean = async (...args) => {
      const res = await runCli(["clean-audio", input, "-o", path.join(tmpDir, "tone-clean.wav"), "--overwrite", "--json", ...args]);
      assert.equal(res.code, 0, res.stdout + res.stderr);
      return parseCleanJsonStdout(res.stdout, "clean-audio");
    };
    const [short, full] = [await clean(), await clean("--full")];
    const saved = await readFile(short.path);
    assert.equal(short.bytes, saved.length);
    assert.equal(short.sha256, createHash("sha256").update(saved).digest("hex"));
    assert.equal(short.outputPath, short.path);
    for (const [key, value] of Object.entries(short)) {
      assert.ok(["string", "number", "boolean"].includes(typeof value), `${key} is not one short value`);
      if (key in full) assert.deepEqual(full[key], value, key);
    }
  });

  it("accepts --full on every tool command", async () => {
    const missing = path.join(tmpDir, "missing-input.bin");
    for (const command of ["transcribe", "upscale", "cutout", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]) {
      const payload = assertValidJsonError(await runCli([command, missing, "--full", "--json"]), `${command} --full`);
      assert.match(payload.error.message, /not found/i, `${command}: --full must parse, then fail on the file`);
    }
    const speak = assertValidJsonError(await runCli(["speak", "--full", "--json"]), "speak --full");
    assert.doesNotMatch(speak.error.message, /unknown option/i);
  });

  it("accepts --offline on every tool command", async () => {
    const missing = path.join(tmpDir, "missing-input.bin");
    for (const command of ["transcribe", "upscale", "cutout", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]) {
      const res = await runCli([command, missing, "--offline", "--json"]);
      const payload = assertValidJsonError(res, `${command} --offline`);
      assert.doesNotMatch(res.stdout + res.stderr, /missing-input|tooldrawer-cli-test/);
      assert.match(payload.error.message, /not found/i, `${command}: --offline must parse, then fail on the file`);
    }
  });

  it("gives a file-specific fix before loading a model, in JSON and in the terminal", async () => {
    for (const [command, name, bytes, hint] of [
      ["cutout", "canary.png", "not an image", /PNG or JPEG/],
      ["upscale", "canary.png", "", /complete copy/],
      ["remove-music", "canary.wav", "RIFF\x04\0\0\0WAVE", /PCM WAV/],
      // The media box promises more bytes than the file holds.
      ["find-moments", "canary.mp4", "\0\0\0\x40mdatx", /complete copy/],
    ]) {
      const file = path.join(tmpDir, name);
      await writeFile(file, bytes);
      const result = await runCli([command, file, "--offline", "--json"]);
      assert.equal(result.code, 2, command);
      assert.match(assertValidJsonError(result, command).error.hint, hint);
      assert.doesNotMatch(result.stdout + result.stderr, /canary|tooldrawer-cli-test|--help/);
      const terminal = await runCli([command, file, "--offline"]);
      assert.equal(terminal.code, 2);
      assert.match(terminal.stderr, hint);
      assert.doesNotMatch(terminal.stdout + terminal.stderr, /canary|tooldrawer-cli-test|--help/);
    }
  });

  it("exposes help, aliases and flag validation for find-moments, identify-speakers and remove-music", async () => {
    for (const [cmd, alias] of [
      ["find-moments", "find_moments"],
      ["identify-speakers", "identify_speakers"],
      ["remove-music", "remove_music"],
    ]) {
      const help = await runCli([cmd, "--help"]);
      assert.equal(help.code, 0, `${cmd} --help failed: ${help.stderr}`);
      assert.ok(help.stdout.includes(`Usage: tooldrawer ${cmd}`), `${cmd} --help usage`);
      const aliasHelp = await runCli([alias, "--help"]);
      assert.equal(aliasHelp.code, 0, `${alias} --help failed`);
      assert.equal(aliasHelp.stdout, help.stdout);
      const schemaRes = await runCli(["schema", alias]);
      assert.equal(schemaRes.code, 0, `schema ${alias} failed`);
      assert.equal(parseCleanJsonStdout(schemaRes.stdout, `schema ${alias}`).cliName, cmd);
    }

    const dummy = path.join(tmpDir, "dummy-media.mp4");
    await writeFile(dummy, "dummy");
    for (const [label, args] of [
      ["find-moments bad --top", ["find-moments", dummy, "--top", "99", "--json"]],
      ["find-moments bad --fps", ["find-moments", dummy, "--fps", "5", "--json"]],
      ["identify-speakers bad --max-speakers", ["identify-speakers", dummy, "--max-speakers", "9", "--json"]],
      ["identify-speakers bad --min-turn", ["identify-speakers", dummy, "--min-turn", "0", "--json"]],
      ["remove-music conflicting video flags", ["remove-music", dummy, "--keep-video", "--audio-only", "--json"]],
      ["remove-music bad --stem", ["remove-music", dummy, "--stem", "drums", "--json"]],
    ]) {
      const res = await runCli(args);
      assert.equal(res.code, 2, `${label}: expected exit 2, got ${res.code}`);
      assertValidJsonError(res, label);
    }
  });

  it("names find-moments' own options when they do not fit together", async () => {
    const video = path.join(tmpDir, "search.mp4");
    await writeFile(video, "never decoded");
    for (const [args, message, hint] of [
      [["--start", "20", "--end", "5"], "--end must be later than --start."],
      [["--end", "0"], /--end/],
      [["--quiet", "--out="], "An output filename is required.", "Choose a filename or omit the output path."],
      [["--export-clips="], "--export-clips needs an output folder.", "Pass a folder path or leave out this option."],
      [["--thumbnails", " \t"], "--thumbnails needs an output folder.", "Pass a folder path or leave out this option."],
      [["-q", "a dog", "--image", "dog.jpg"], "Search with words or with a picture, not both.", "Leave out --image or --query."],
      [["-q", "a dog", "--highlights"], /not both/, "Leave out --highlights or --query."],
      [["--image", "dog.jpg", "--highlights"], /not both/, "Leave out --highlights or --image."],
    ]) {
      const { error } = assertValidJsonError(await runCli(["find-moments", video, ...args, "--offline", "--json"]), args.join(" "));
      assert.equal(error.exitCode, 2);
      if (typeof message === "string") assert.equal(error.message, message);
      else assert.match(error.message, message);
      if (hint) assert.equal(error.hint, hint);
      assert.doesNotMatch(JSON.stringify(error), /endSec|startSec|imagePath|a dog/);
    }
  });

  it("says which option's file is missing, and that a script is empty", async () => {
    const video = path.join(tmpDir, "side.mp4"), script = path.join(tmpDir, "empty-script.txt");
    await writeFile(video, "never decoded");
    await writeFile(script, "");
    for (const [command, option] of [["add-captions", "transcript"], ["add-captions", "words"], ["add-captions", "layout-file"],
      ["add-captions", "config"], ["identify-speakers", "transcript"], ["find-moments", "image"]]) {
      const result = await runCli([command, video, `--${option}`, path.join(tmpDir, "private-none.json"), "--offline", "--json"]);
      assert.equal(assertValidJsonError(result, command).error.message, `The --${option} file was not found.`);
      assert.doesNotMatch(result.stdout + result.stderr, /private-none/);
    }
    const { error } = assertValidJsonError(await runCli(["speak", "--text-file", script, "--offline", "--json"]), "empty script");
    assert.equal(error.message, "This file is empty.");
    assert.equal(error.exitCode, 2);
  });

  it("shows an example first in each tool's help, and the file it saves by default", async () => {
    const saved = {
      speak: "heart-1a2b3c4d.wav", cutout: "<name>-cutout.png", "clean-audio": "<name>-clean.wav", upscale: "<name>-upscaled.png",
      "edit-video": "<name>-edited.mp4", "add-captions": "<name>-captioned.mp4", "reframe-video": "<name>-vertical.mp4",
      "identify-speakers": "<name>-speakers", "remove-music": "<name>-voice.wav", transcribe: "printing", "find-moments": "print them",
    };
    for (const command of Object.keys(saved)) {
      const { stdout } = await runCli([command, "--help"]);
      const [usage, example] = stdout.split("\n");
      assert.match(usage, /^Usage: /);
      assert.ok(example.startsWith(`Example: tooldrawer ${command} `), example);
      assert.ok(stdout.includes(saved[command]), command);
    }
  });

  it("keeps malformed transcript and framing data out of JSON errors", async () => {
    const video = path.join(tmpDir, "review.mp4");
    const file = path.join(tmpDir, "private-name 旅.json");
    const text = "SENSITIVE material";
    await writeFile(video, "never decoded");
    await writeFile(file, text);
    for (const args of [
      ["reframe-video", video, "--overrides", text],
      ["reframe-video", video, "--overrides-file", file],
      ["reframe-video", video, "--analysis-in", file],
      ["identify-speakers", video, "--transcript", file],
    ]) {
      const result = await runCli([...args, "--offline", "--json"]);
      assert.equal(result.code, 2);
      const { error } = assertValidJsonError(result, args[2]);
      assert.equal(error.code, "invalid_input");
      assert.ok(error.hint);
      assert.doesNotMatch(result.stdout + result.stderr, /private-name|SENSITIVE|Unexpected token/);
    }
  });

  it("validates reframe-video agent-control flags and exposes new fields in schema", async () => {
    const dummyVideo = path.join(tmpDir, "clip.mp4");
    const dummyOverrides = path.join(tmpDir, "overrides.json");
    await writeFile(dummyVideo, "video");
    await writeFile(dummyOverrides, '[{"scene":1,"layout":"fit"}]');

    const badCases = [
      { label: "bad --size", args: ["reframe-video", dummyVideo, "--size", "500", "--json"] },
      { label: "--analyze-only with -o", args: ["reframe-video", dummyVideo, "--analyze-only", "-o", path.join(tmpDir, "out.mp4"), "--json"] },
      { label: "--overrides with --overrides-file", args: ["reframe-video", dummyVideo, "--overrides", "[]", "--overrides-file", dummyOverrides, "--json"] },
      { label: "malformed --overrides JSON", args: ["reframe-video", dummyVideo, "--overrides", "{bad", "--json"] },
      { label: "invalid override scene 0", args: ["reframe-video", dummyVideo, "--overrides", '[{"scene":0,"layout":"fit"}]', "--json"] },
    ];
    for (const tc of badCases) {
      const res = await runCli(tc.args);
      assert.equal(res.code, 2, `${tc.label}: expected exit code 2, got ${res.code}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
      assertValidJsonError(res, tc.label);
    }

    const nonnumeric = await runCli(["reframe-video", dummyVideo, "--size", "abc", "--json"]);
    assert.equal(nonnumeric.code, 2);
    assert.match(assertValidJsonError(nonnumeric, "size").error.hint, /--size/);
    await writeFile(dummyOverrides, '\uFEFF[{"scene":0,"layout":"fit"}]');
    const bom = await runCli(["reframe-video", dummyVideo, "--overrides-file", dummyOverrides, "--json"]);
    assert.equal(bom.code, 2);
    assert.match(assertValidJsonError(bom, "BOM").error.message, /scene must/);
    const schemaRes = await runCli(["schema", "reframe-video"]);
    assert.equal(schemaRes.code, 0, schemaRes.stderr);
    const schema = parseCleanJsonStdout(schemaRes.stdout, "schema reframe-video");
    for (const prop of ["size", "autoSplit", "analyzeOnly", "overrides"]) {
      assert.ok(prop in schema.input.properties, `schema reframe-video input missing ${prop}`);
    }
    assert.ok("scenes" in schema.output.properties, "schema reframe-video output missing scenes");
    assert.ok(!schema.output.required.includes("scenes"));
    const [short, full, analysis] = schema.output.oneOf;
    assert.ok(short.required.includes("path") && short.required.includes("sceneCount"));
    assert.equal(short.properties.scenes, false);
    assert.ok(full.required.includes("path") && full.required.includes("scenes"));
    assert.ok(analysis.required.includes("analyzedOnly") && analysis.required.includes("scenes"));
    assert.equal(analysis.properties.path, false);
  });

  it("handles leading -q before find-moments as --quiet and accepts repeatable --speaker", async () => {
    // Leading -q must not consume the positional video argument as find-moments --query.
    const missing = await runCli(["-q", "find-moments", path.join(tmpDir, "missing.mp4"), "--json"]);
    assert.equal(missing.code, 2);
    const err = assertValidJsonError(missing, "-q find-moments").error;
    assert.doesNotMatch(err.message, /Missing video file path/);

    const helpWithQuery = await runCli(["-q", "find-moments", "video.mp4", "-q", "red shoe", "--help"]);
    assert.equal(helpWithQuery.code, 0, helpWithQuery.stderr);

    const speakerHelp = await runCli([
      "identify-speakers", "interview.wav", "--speaker", "Host", "--speaker", "Guest", "--format", "text", "--help",
    ]);
    assert.equal(speakerHelp.code, 0, speakerHelp.stderr);
  });
});

describe("generate-image browser handoff", () => {
  const url = "http://127.0.0.1:61548/generate-image?td_probe=audit";
  const beta = { env: { TOOLDRAWER_FLUX_BETA: "1", TOOLDRAWER_FLUX_URL: "https://example.invalid/" } };
  const off = { env: { TOOLDRAWER_FLUX_BETA: undefined } };

  it("requires the exact opt-in for the command and its help", async () => {
    for (const flag of [undefined, "0", "true", "1 "]) {
      for (const args of [["generate-image"], ["help", "generate-image"]]) {
        const result = await runCli([...args, "--json"], { env: { TOOLDRAWER_FLUX_BETA: flag } });
        assert.equal(result.code, 2);
        assert.match(assertValidJsonError(result, "disabled").error.message, /Unknown command/);
        assert.doesNotMatch(result.stdout + result.stderr, /61548/);
      }
    }
  });

  it("prints only a fixed link or a browser handoff receipt", async () => {
    assert.deepEqual(await runCli(["generate-image"], { ...beta, stdinText: "private sample" }),
      { code: 0, stdout: url + "\n", stderr: "" });
    const result = await runCli(["--json", "--offline", "generate-image", "-q"], beta);
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(parseCleanJsonStdout(result.stdout, "handoff"),
      { ok: true, command: "generate-image", mode: "browser-handoff", url, generated: false });
    const help = await runCli(["generate-image", "--help"], beta);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /CLI does not generate images/);
    assert.deepEqual(await runCli(["help", "generate-image"], beta), help);
  });

  it("rejects inputs and destinations without echoing them", async () => {
    for (const args of [["private prompt"], ["--prompt=private"], ["--open"], ["--url", "https://example.invalid/"],
      ["--", "private.png"], ["-o", "private.png"]]) {
      const result = await runCli(["generate-image", "--json", ...args], beta);
      assert.equal(result.code, 2);
      assertValidJsonError(result, "unsupported input");
      assert.doesNotMatch(result.stdout + result.stderr, /private|example\.invalid|61548/);
    }
  });

  it("leaves discovery, aliases and batch unchanged even when enabled", async () => {
    for (const args of [["list", "--json"], ["capabilities"], ["batch", "--help"], ["generate_image", "--json"]]) {
      const original = await runCli(args, off);
      assert.equal(original.code, args[0] === "generate_image" ? 2 : 0);
      assert.deepEqual(await runCli(args, beta), original);
    }
  });
});

it("offline CLI gives a repair hint without exposing a missing package's import path", async () => {
  let output = "";
  const code = await runHere(["batch", "quiet test.wav", "--steps", "transcribe", "--out", "test results", "--offline", "--json"], {
    stdout: { write: chunk => { output += chunk; return true; } },
    runBatch: async () => {
      throw Object.assign(new Error("Cannot find package 'onnxruntime-node' imported from /private folder/transcribe.mjs"),
        { code: "ERR_MODULE_NOT_FOUND" });
    },
  });
  assert.equal(code, CODES.runtime_missing);
  const { error } = JSON.parse(output);
  assert.equal(error.code, "runtime_missing");
  assert.match(error.hint, /npm ci|Reinstall/);
  assert.doesNotMatch(output, /private folder/);
});
